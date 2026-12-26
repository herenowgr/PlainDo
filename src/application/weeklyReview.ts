// SPDX-License-Identifier: MIT
import { readRecords } from '../core/models/collection.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { fileLinkForPath } from '../core/models/attachments.ts';
import { checklistName, isTemplatePath, uncheckAll, weeklyReviewTemplate } from '../core/models/checklists.ts';
import { weeklyReview, weeklyReviewDate, weeklyReviewField, weeklyReviewRun } from '../core/models/weeklyReview.ts';
import { metadataToken } from '../core/parser/tokens.ts';
import { rewriteTokens } from '../core/serializer/recordText.ts';
import { newActionId, recordKey } from '../core/rules/relationships.ts';
import { prepareWeeklyChecklist as prepareSharedWeeklyChecklist, weeklyChecklistReceiptPath } from '@plaindo/gtdtxt-core/writing/weeklyReviewChecklist';
import { applyChanges, appendLine } from './collectionEdits.ts';
import { createFromTemplate, explainUncheckError, listChecklists, readChecklist, samplePath, sampleTemplatePath } from './checklists.ts';
import type { ChecklistFiles } from './checklists.ts';
import { closeRecordChange } from './recordLifecycle.ts';

export type WeeklyReviewSettings = { enabled: boolean; day: number; path: string; reset: boolean };
export const defaultWeeklyChecklist = 'template';

/** The Weekly Review row of Home on Windows. Empty hides the row, so it shows only when a review needs attention. */
export function weeklyReviewStatus({ pending, active, due, blocked }: {
  pending: boolean; active: boolean; due: boolean; blocked?: string;
}): string {
  if (pending) return 'Retry Weekly Review';
  if (active) return 'Continue';
  if (!due) return '';
  return blocked ? `Scheduled review blocked: ${blocked} · Start manually` : 'Due today';
}

export function openWeeklyReviews(records: readonly LocatedRecord[]) {
  return records.filter((row) => weeklyReview(row));
}

export function reviewSettings(row?: LocatedRecord): WeeklyReviewSettings {
  const review = row && weeklyReview(row);
  return review ? { enabled: true, day: review.day, path: review.path, reset: review.reset }
    : { enabled: false, day: 0, path: defaultWeeklyChecklist, reset: true };
}

export async function resolveWeeklyChecklist(files: ChecklistFiles, path: string) {
  if (isTemplatePath(path)) {
    const { checklists } = await listChecklists(files);
    return createFromTemplate(files, path, checklistName(path), new Set(checklists));
  }
  if (path !== defaultWeeklyChecklist) {
    if (!await readChecklist(files, path)) throw new Error('This checklist is missing. Choose another checklist.');
    return path;
  }
  if (await readChecklist(files, samplePath)) return samplePath;
  const template = await readChecklist(files, sampleTemplatePath);
  let body: string;
  try { body = uncheckAll(template?.text ?? weeklyReviewTemplate); }
  catch (error) { throw explainUncheckError(error, `Change that line in ${sampleTemplatePath}, then open the Weekly Review again.`); }
  const response = await files.writeText(samplePath, body, { create: true });
  if (response.status < 200 || response.status >= 300) {
    if (response.status !== 412 || !await readChecklist(files, samplePath)) {
      throw new Error('The Weekly Review checklist could not be created. Try again.');
    }
  }
  return samplePath;
}

export function configureWeeklyReview(collection: Collection, settings: WeeklyReviewSettings, today: string) {
  const records = readRecords(collection);
  const reviews = openWeeklyReviews(records);
  if (reviews.length > 1) throw new Error('More than one Weekly Review is open. Resolve the duplicate actions first.');
  const [row] = reviews;
  const current = row && weeklyReview(row);
  if (!settings.enabled) return row
    ? closeRecordChange(collection, row, { outcome: 'cancelled', date: today }).collection : collection;
  const link = fileLinkForPath(settings.path);
  if (!link) throw new Error('Choose a valid checklist path.');
  const date = current?.day === settings.day ? current.date : weeklyReviewDate(today, settings.day);
  if (row && current) {
    const changedChecklist = current.path !== settings.path;
    let updatedLink = false;
    const raw = rewriteTokens(row.raw, (token) => {
      const field = metadataToken(token);
      if (field?.key === 't' || field?.key === 'due') return `${field.key}:${date}`;
      if (field?.key === weeklyReviewField) return `${weeklyReviewField}:${settings.reset ? 'reset' : 'keep'}`;
      if (field?.key === weeklyReviewRun && changedChecklist) return null;
      if (field?.key === 'file' && changedChecklist && !updatedLink) {
        updatedLink = true;
        return `file:${link}`;
      }
      return token;
    }) + (changedChecklist ? ` ${weeklyReviewRun}:${crypto.randomUUID().replace(/-/gu, '')}` : '');
    return applyChanges(collection, new Map([[recordKey(row), raw]]));
  }
  const id = newActionId(records);
  const raw = `${today} Weekly Review t:${date} due:${date} rec:+1w id:${id} file:${link} ${weeklyReviewField}:${settings.reset ? 'reset' : 'keep'}`;
  return { ...collection, 'todo.txt': appendLine(collection['todo.txt'], raw) };
}

export function skipWeeklyReview(collection: Collection, item: LocatedRecord, today: string) {
  const current = openWeeklyReviews(readRecords(collection)).find((row) => row.raw === item.raw);
  const review = current && weeklyReview(current);
  if (!current || !review) throw new Error('The review changed. Open the latest action and try again.');
  const date = weeklyReviewDate(today < review.date ? review.date : today, review.day, true);
  const raw = rewriteTokens(current.raw, (token) => {
    const field = metadataToken(token);
    if (field?.key === weeklyReviewRun) return null;
    return field?.key === 't' || field?.key === 'due' ? `${field.key}:${date}` : token;
  }) + ` ${weeklyReviewRun}:${crypto.randomUUID().replace(/-/gu, '')}`;
  return applyChanges(collection, new Map([[recordKey(current), raw]]));
}
/**
 * Core checks the reset before any write, so a blocked reset leaves the checklist and receipt
 * untouched. Its error keeps the class and line; the message says where to fix it.
 */
export async function prepareWeeklyChecklist(files: ChecklistFiles, review: NonNullable<ReturnType<typeof weeklyReview>>,
  loadChecklist = (path: string) => readChecklist(files, path)) {
  try {
    return await prepareSharedWeeklyChecklist({
      readText: (path) => files.readText(path),
      writeText: (path, text, condition) => files.writeText(path, text, condition),
      readChecklist: (path) => loadChecklist(path),
    }, review);
  } catch (error) {
    throw explainUncheckError(error, `Open ${review.path} from Checklists, change that line, then open the Weekly Review again.`);
  }
}
