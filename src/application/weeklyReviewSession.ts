// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { isCalendarDate } from '../core/models/collection.ts';
import type { weeklyReview } from '../core/models/weeklyReview.ts';
import { checklistItems, weeklyReviewTemplate } from '../core/models/checklists.ts';
import { decodeWeeklyChecklistReceipt, weeklyChecklistReceiptPath } from '../../packages/gtdtxt-core/src/writing/weeklyReviewChecklist.ts';
import { checkItem, readChecklist, samplePath } from './checklists.ts';
import type { ChecklistFiles, ChecklistText } from './checklists.ts';
import { prepareWeeklyChecklist } from './weeklyReview.ts';

const sessionPath = '.gtd/weekly-review-session.json';
export type ReviewOccurrence = NonNullable<ReturnType<typeof weeklyReview>>;
export type ReviewSession = { run: string; started: string; occurrence?: string; finishing?: true; preserveChecks?: true };
export type ReviewSessionState = { etag?: string; session: ReviewSession | null };

export function weeklyOccurrenceKey({ id, date }: ReviewOccurrence) {
  return `${id}:${date}`;
}

export async function readReviewSession(files: ChecklistFiles): Promise<ReviewSessionState> {
  const { status, text, etag } = await files.readText(sessionPath);
  if (status === 404) return { session: null };
  if (status !== 200 || !text || !etag || !/^"[^"\r\n]*"$/u.test(etag)) {
    throw new Error('Could not read the open Weekly Review.');
  }
  const session: ReviewSession | null = JSON.parse(text);
  if (session !== null && (!/^[a-f0-9]{32}$/u.test(session.run) || typeof session.started !== 'string' ||
      !isCalendarDate(session.started) || (session.finishing !== undefined && session.finishing !== true) ||
      (session.preserveChecks !== undefined && session.preserveChecks !== true) || (session.occurrence !== undefined &&
        (typeof session.occurrence !== 'string' || !/^[a-z0-9]{6}:\d{4}-\d{2}-\d{2}$/u.test(session.occurrence))))) {
    throw new Error('Could not read the open Weekly Review.');
  }
  return { etag, session };
}

export async function writeReviewSession(files: ChecklistFiles, before: ReviewSessionState, session: ReviewSession | null) {
  const result = await files.writeText(sessionPath, JSON.stringify(session), before.etag ? { etag: before.etag } : { create: true });
  if (result.status === 412) throw new Error('Weekly Review changed. Open it again.');
  if (result.status < 200 || result.status >= 300) throw new Error('Could not save Weekly Review. Try again.');
}

export async function openReviewSession(files: ChecklistFiles, before: ReviewSessionState, today: string,
  occurrence?: string, fresh = false, alreadyPrepared = false) {
  if (before.session?.finishing) return before.session;
  const legacyChecklist = !before.etag && !fresh ? await readChecklist(files, samplePath) : null;
  const session: ReviewSession = before.session && !fresh
    ? { ...before.session, occurrence: occurrence ?? before.session.occurrence }
    : { run: crypto.randomUUID().replace(/-/gu, ''), started: today, occurrence,
      preserveChecks: !fresh && (alreadyPrepared ||
        legacyChecklist && checklistItems(legacyChecklist.text).some(({ checked }) => checked)) ? true : undefined };
  if (session.run !== before.session?.run || session.occurrence !== before.session?.occurrence) {
    await writeReviewSession(files, before, session);
  }
  return session;
}

// Older scheduled actions also let other clients prepare the shared checklist.
// Claim that occurrence before the Android session becomes editable.
export async function acknowledgeScheduledReset(files: ChecklistFiles, occurrence: ReviewOccurrence) {
  if (!occurrence.reset) return false;
  const path = weeklyChecklistReceiptPath(occurrence);
  for (let attempt = 0; attempt < 2; attempt++) {
    const receipt = await files.readText(path);
    if (receipt.status === 200 && receipt.text) {
      if (decodeWeeklyChecklistReceipt(receipt.text, occurrence.path).status === 'done') return true;
      throw new Error('Another client started preparing this checklist. Finish that reset, then open Weekly Review again.');
    }
    if (receipt.status !== 404) break;
    const result = await files.writeText(path, JSON.stringify({ path: occurrence.path, status: 'done' }), { create: true });
    if (result.status === 412) continue;
    if (result.status >= 200 && result.status < 300) return false;
    break;
  }
  throw new Error('Could not prepare the scheduled Weekly Review. Try again.');
}

async function requireCurrentSession(files: ChecklistFiles, session: ReviewSession) {
  const { session: current } = await readReviewSession(files);
  if (current?.run !== session.run) throw new Error('Weekly Review changed. Go back and open it again.');
  return current;
}

export function checkReviewItem(files: ChecklistFiles, session: ReviewSession, checklist: ChecklistText, line: number, checked: boolean) {
  return checkItem({
    ...files,
    async writeText(path, text, condition) {
      const current = await requireCurrentSession(files, session);
      if (current.finishing) throw new Error('Finish this review before making more changes.');
      return files.writeText(path, text, condition);
    },
  }, checklist, line, checked);
}

export async function prepareReviewSession(files: ChecklistFiles, session: ReviewSession) {
  await requireCurrentSession(files, session);
  let opened = false;
  async function loadChecklist(path: string) {
    const firstRead = !opened;
    opened = true;
    const checklist = await readChecklist(files, path);
    if (checklist || !firstRead) return checklist;
    const { status } = await files.writeText(path, weeklyReviewTemplate, { create: true });
    if (status !== 412 && (status < 200 || status >= 300)) throw new Error('Could not restore the Weekly Review checklist.');
    return readChecklist(files, path);
  }
  const notice = await prepareWeeklyChecklist({
    ...files,
    async writeText(path, text, condition) {
      if (path === samplePath) await requireCurrentSession(files, session);
      return files.writeText(path, text, condition);
    },
  }, {
    path: samplePath, id: session.run.slice(0, 6), date: session.started, run: session.run,
    day: new Date(session.started + 'T00:00:00Z').getUTCDay(), reset: !session.preserveChecks,
  }, loadChecklist);
  const checklist = opened ? await readChecklist(files, samplePath) : await loadChecklist(samplePath);
  return { checklist, notice };
}

const destinations = [
  'inbox', 'inbox', 'captureInbox', 'next', 'lastWeek', 'upcoming', 'waiting', 'projects', 'checklists', 'someday', 'captureIdea',
] as const;
export type ReviewDestination = (typeof destinations)[number];
const builtInItems = checklistItems(weeklyReviewTemplate);
const steps = new Map(builtInItems.map(({ text }, index) => [text, destinations[index]]));

export function weeklyReviewDestination(text: string) {
  return steps.get(text);
}

export function weeklyReviewGroupLabels(items: ReturnType<typeof checklistItems>) {
  if (items.length !== builtInItems.length || items.some(({ text }, index) => text !== builtInItems[index].text)) return undefined;
  return new Map([[items[0].line, 'Get Clear'], [items[3].line, 'Get Current'], [items[9].line, 'Get Creative']]);
}
