// SPDX-License-Identifier: MIT
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import { isWeeklyReviewOccurrenceKey } from '../core/models/weeklyReview.ts';
import type { weeklyReview } from '../core/models/weeklyReview.ts';
import { checklistItems, uncheckAll, weeklyReviewTemplate } from '@plaindo/gtdtxt-core/models/checklists';
import { decodeWeeklyChecklistReceipt, weeklyChecklistReceiptPath } from '@plaindo/gtdtxt-core/writing/weeklyReviewChecklist';
import { checkItem, readChecklist, samplePath } from './checklists.ts';
import type { ChecklistFiles, ChecklistText, TextResponse } from './checklists.ts';
import { prepareWeeklyChecklist } from './weeklyReview.ts';

const sessionPath = '.gtd/weekly-review-session.json';
export type ReviewOccurrence = NonNullable<ReturnType<typeof weeklyReview>>;
export type ReviewSession = { run: string; started: string; occurrence?: string; finishing?: true; preserveChecks?: true };
export type ReviewSessionState = { etag?: string; session: ReviewSession | null };
type PreparedReview = { checklist: Awaited<ReturnType<typeof readChecklist>>; notice?: string };
const preparations = new Map<string, Promise<PreparedReview>>();
// Reviews started here whose checks are not cleared yet: the saved copy still has last week's checks.
const awaitingReset = new Set<string>();

export class ReviewOfflineError extends Error {
  constructor() { super('Reconnect to WebDAV to verify the shared Weekly Review.'); }
}

function requireReviewConnection(response: TextResponse) {
  if (response.offline || response.cached) throw new ReviewOfflineError();
  return response;
}

export function weeklyOccurrenceKey({ id, date }: ReviewOccurrence) {
  return `${id}:${date}`;
}

export async function readReviewSession(files: ChecklistFiles): Promise<ReviewSessionState> {
  const { status, text, etag } = requireReviewConnection(await files.readText(sessionPath));
  if (status === 404) return { session: null };
  if (status !== 200 || !text || !etag || !/^"[^"\r\n]*"$/u.test(etag)) {
    throw new Error('Could not read the open Weekly Review.');
  }
  const session: ReviewSession | null = JSON.parse(text);
  if (session !== null && (!/^[a-f0-9]{32}$/u.test(session.run) || typeof session.started !== 'string' ||
      !isCalendarDate(session.started) || (session.finishing !== undefined && session.finishing !== true) ||
      (session.preserveChecks !== undefined && session.preserveChecks !== true) ||
      (session.occurrence !== undefined && !isWeeklyReviewOccurrenceKey(session.occurrence)))) {
    throw new Error('Could not read the open Weekly Review.');
  }
  return { etag, session };
}

export async function writeReviewSession(files: ChecklistFiles, before: ReviewSessionState, session: ReviewSession | null) {
  let result: TextResponse;
  try {
    result = requireReviewConnection(await files.writeText(sessionPath, JSON.stringify(session), before.etag ? { etag: before.etag } : { create: true }));
  } catch (failure) {
    const saved = await readReviewSession(files).catch(() => undefined);
    if (saved?.etag && saved.etag !== before.etag && saved.session?.run === session?.run &&
      saved.session?.started === session?.started && saved.session?.occurrence === session?.occurrence &&
      saved.session?.finishing === session?.finishing && saved.session?.preserveChecks === session?.preserveChecks) return;
    throw failure;
  }
  if (result.status === 412) throw new Error('Weekly Review changed. Open it again.');
  if (result.status < 200 || result.status >= 300) throw new Error('Could not save Weekly Review. Try again.');
}

export async function openReviewSession(files: ChecklistFiles, before: ReviewSessionState, today: string,
  occurrence?: string, fresh = false, alreadyPrepared = false) {
  if (before.session?.finishing) return before.session;
  const legacyChecklist = !before.etag && !fresh ? await readChecklist(files, samplePath) : null;
  if (legacyChecklist?.cached) throw new ReviewOfflineError();
  if (legacyChecklist?.pending) throw new Error('Sync the pending checklist changes before opening Weekly Review.');
  const session: ReviewSession = before.session && !fresh
    ? { ...before.session, occurrence: occurrence ?? before.session.occurrence }
    : { run: crypto.randomUUID().replace(/-/gu, ''), started: today, occurrence,
      preserveChecks: !fresh && (alreadyPrepared ||
        legacyChecklist && checklistItems(legacyChecklist.text).some(({ checked }) => checked)) ? true : undefined };
  if (session.run !== before.session?.run || session.occurrence !== before.session?.occurrence) {
    await writeReviewSession(files, before, session);
    if (session.run !== before.session?.run && !session.preserveChecks) awaitingReset.add(session.run);
  }
  return session;
}

// Older scheduled actions also let other clients prepare the shared checklist.
// Claim that occurrence before the Android session becomes editable.
export async function acknowledgeScheduledReset(files: ChecklistFiles, occurrence: ReviewOccurrence) {
  if (!occurrence.reset) return false;
  const path = weeklyChecklistReceiptPath(occurrence);
  for (let attempt = 0; attempt < 2; attempt++) {
    const receipt = requireReviewConnection(await files.readText(path));
    if (receipt.status === 200 && receipt.text) {
      if (decodeWeeklyChecklistReceipt(receipt.text, occurrence.path).status === 'done') return true;
      throw new Error('Another client started preparing this checklist. Finish that reset, then open Weekly Review again.');
    }
    if (receipt.status !== 404) break;
    const result = requireReviewConnection(await files.writeText(path, JSON.stringify({ path: occurrence.path, status: 'done' }), { create: true }));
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

export function checkReviewItem(files: ChecklistFiles, session: ReviewSession, checklist: ChecklistText, line: number, checked: boolean, replacement?: string) {
  return checkItem({
    ...files,
    async writeText(path, text, condition) {
      const current = await requireCurrentSession(files, session);
      if (current.finishing) throw new Error('Finish this review before making more changes.');
      return files.writeText(path, text, condition);
    },
  }, checklist, line, checked, replacement);
}

/** The checklist copy saved on this device, to show while the server is checked. It is never edited or written. */
export async function savedChecklistText(files: ChecklistFiles, path: string, session?: ReviewSession) {
  try {
    const saved = await files.readSavedText?.(path);
    if (saved?.status !== 200 || !saved.text) return;
    return session && awaitingReset.has(session.run) ? uncheckAll(saved.text) : saved.text;
  } catch { /* Without a saved copy the screen waits for the server. */ }
}

export function prepareReviewSession(files: ChecklistFiles, session: ReviewSession): Promise<PreparedReview> {
  const active = preparations.get(session.run);
  if (active) return active;
  const pending = prepareCurrentReview(files, session).then((prepared) => {
    awaitingReset.delete(session.run);
    return prepared;
  }).finally(() => preparations.delete(session.run));
  preparations.set(session.run, pending);
  return pending;
}

async function prepareCurrentReview(files: ChecklistFiles, session: ReviewSession): Promise<PreparedReview> {
  // Both reads are independent. Gate the first result on the session check, before any reset or write.
  let first = true;
  async function readAfterVerification(path: string) {
    if (!first) return files.readText(path);
    first = false;
    const [response] = await Promise.all([files.readText(path), requireCurrentSession(files, session)]);
    return response;
  }
  const review = {
    path: samplePath, id: session.run.slice(0, 6), date: session.started, run: session.run,
    day: new Date(session.started + 'T00:00:00Z').getUTCDay(), reset: !session.preserveChecks,
  };
  let opened = false;
  let preservedConcurrentCopy = false;
  async function verifiedChecklist(path: string) {
    const checklist = await readChecklist({ ...files, readText: readAfterVerification }, path);
    if (checklist?.cached) throw new ReviewOfflineError();
    if (checklist?.pending) throw new Error('Sync the pending checklist changes before opening Weekly Review.');
    return checklist;
  }
  async function loadChecklist(path: string) {
    const firstRead = !opened;
    opened = true;
    const checklist = await verifiedChecklist(path);
    if (checklist || !firstRead) return checklist;
    await requireCurrentSession(files, session);
    let restored;
    let raced = false;
    try {
      const { status } = requireReviewConnection(await files.writeText(path, weeklyReviewTemplate, { create: true }));
      if (status !== 412 && (status < 200 || status >= 300)) throw new Error('Could not restore the Weekly Review checklist.');
      raced = status === 412;
    } catch (failure) {
      restored = await verifiedChecklist(path).catch(() => null);
      if (!restored) throw failure;
      raced = restored.text !== weeklyReviewTemplate;
    }
    restored ??= await verifiedChecklist(path);
    if (raced && restored && review.reset) {
      await requireCurrentSession(files, session);
      await acknowledgeScheduledReset(files, review);
      preservedConcurrentCopy = true;
    }
    return restored;
  }
  const notice = await prepareWeeklyChecklist({
    ...files,
    async readText(path) { return requireReviewConnection(await readAfterVerification(path)); },
    async writeText(path, text, condition) {
      if (path === samplePath) await requireCurrentSession(files, session);
      return requireReviewConnection(await files.writeText(path, text, condition));
    },
  }, review, loadChecklist);
  const checklist = opened ? await verifiedChecklist(samplePath) : await loadChecklist(samplePath);
  await requireCurrentSession(files, session);
  return { checklist, notice: preservedConcurrentCopy ? 'Another device saved the checklist. Its latest checks were kept.' : notice };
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
