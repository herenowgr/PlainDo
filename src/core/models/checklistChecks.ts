// SPDX-License-Identifier: MIT
import { appendChecklistItem, checklistItems, isChecklistPath, isTemplatePath, templateFolder, weeklyReviewTemplate } from '@plaindo/gtdtxt-core/models/checklists';
import { isStrongEtag } from '../../sync/etag.ts';

export type ChecklistCheck = { line: number; checked: boolean };
export type ChecklistAddition = { text: string; checked: boolean };
export type PendingChecklistChecks = {
  id: string;
  path: string;
  base: { text: string; etag: string };
  changes: ChecklistCheck[];
  additions?: ChecklistAddition[];
  attempt?: { etag: string; text: string };
  remove?: true;
  create?: 'queued' | 'sending';
  provisionWeeklyTemplate?: true;
  conflict?: true;
};

export const withoutChecklistBom = (text: string) => text.startsWith('\uFEFF') ? text.slice(1) : text;

export function toggleChecklistItem(text: string, line: number, checked: boolean) {
  return applyChecklistChecks(text, [{ line, checked }]);
}

export function applyChecklistChecks(text: string, changes: readonly ChecklistCheck[]) {
  const body = withoutChecklistBom(text);
  const checks = new Map(changes.map(({ line, checked }) => [line, checked]));
  return (body === text ? '' : '\uFEFF') + body.split('\n').map((item, line) => {
    const checked = checks.get(line);
    if (checked === undefined || /^[ \t]*\r?$/u.test(item) || item.startsWith('x ') === checked) return item;
    return checked ? `x ${item}` : item.slice(2);
  }).join('\n');
}

export function uncheckVisibleItems(text: string): ChecklistCheck[] {
  return checklistItems(withoutChecklistBom(text)).filter(({ checked }) => checked)
    .map(({ line }) => ({ line, checked: false }));
}

export function appendChecklistItems(text: string, additions: readonly ChecklistAddition[]) {
  if (!additions.length) return text;
  const appended = additions.reduce((body, item) => appendChecklistItem(body, item.text), text);
  const lastItems = checklistItems(withoutChecklistBom(appended)).slice(-additions.length);
  return applyChecklistChecks(appended, lastItems.map(({ line }, index) => ({ line, checked: additions[index].checked })));
}

export function checklistDraft(job: PendingChecklistChecks) {
  return appendChecklistItems(applyChecklistChecks(job.base.text, job.changes), job.additions ?? []);
}

export function isPendingChecklistChecks(value: unknown): value is PendingChecklistChecks {
  const job = value as PendingChecklistChecks | null;
  if (!job || typeof job.id !== 'string' || !job.id || typeof job.path !== 'string' || !isChecklistPath(job.path) ||
    typeof job.base?.text !== 'string' ||
    (job.conflict !== undefined && job.conflict !== true) || !Array.isArray(job.changes)) return false;
  if (job.create !== undefined) return (job.create === 'queued' || job.create === 'sending') &&
    job.base.etag === '' && !job.changes.length && job.additions === undefined &&
    job.attempt === undefined && job.remove === undefined &&
    (job.provisionWeeklyTemplate === undefined || job.provisionWeeklyTemplate === true &&
      job.path === `${templateFolder}/weekly-review.txt` && job.base.text === weeklyReviewTemplate && job.conflict === undefined);
  if (job.provisionWeeklyTemplate !== undefined || !isStrongEtag(job.base.etag)) return false;
  if (job.remove === true) return !job.changes.length && job.additions === undefined && job.attempt === undefined;
  if (job.remove !== undefined || isTemplatePath(job.path) ||
    (job.additions !== undefined && (!Array.isArray(job.additions) || !job.additions.every((item) =>
      item && typeof item.text === 'string' && !!item.text && item.text === item.text.trim() && !/[\r\n]/u.test(item.text) &&
      typeof item.checked === 'boolean'))) ||
    (!job.changes.length && !job.additions?.length) ||
    (job.attempt !== undefined && (!job.additions?.length || !isStrongEtag(job.attempt?.etag) ||
      typeof job.attempt?.text !== 'string'))) return false;
  const lines = new Set(checklistItems(withoutChecklistBom(job.base.text)).map(({ line }) => line));
  return job.changes.every((change) => !!change && lines.has(change.line) && typeof change.checked === 'boolean') &&
    new Set(job.changes.map(({ line }) => line)).size === job.changes.length;
}

function uniqueItemLines(items: ReturnType<typeof checklistItems>) {
  const lines = new Map<string, number | undefined>();
  for (const { line, text } of items) lines.set(text, lines.has(text) ? undefined : line);
  return lines;
}

/** Rebase only when every touched item can still be identified. */
export function rebaseChecklistChecks(base: string, changes: readonly ChecklistCheck[], remote: string) {
  const target = applyChecklistChecks(base, changes);
  if (remote === base || remote === target) return target;
  const before = checklistItems(withoutChecklistBom(base));
  const latest = checklistItems(withoutChecklistBom(remote));
  const beforeText = new Map(before.map(({ line, text }) => [line, text]));
  const oldLines = uniqueItemLines(before);
  const newLines = uniqueItemLines(latest);
  const rebased = [];
  for (const change of changes) {
    const text = beforeText.get(change.line);
    if (text === undefined || oldLines.get(text) === undefined) return;
    const line = newLines.get(text);
    if (line === undefined) return;
    rebased.push({ line, checked: change.checked });
  }
  return applyChecklistChecks(remote, rebased);
}
