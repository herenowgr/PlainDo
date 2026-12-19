// SPDX-License-Identifier: MIT
import { collectionFiles } from '../core/models/document.ts';
import type { CollectionFile } from '../core/models/document.ts';
import { isCustomViews } from '../core/rules/views.ts';
import { contextNames, isSavedContext, uniqueContexts } from '../core/models/contexts.ts';
import type { CustomView } from '../core/rules/views.ts';
import { isAttachmentUpload } from '../core/models/attachments.ts';
import type { AttachmentUpload } from '../core/models/attachments.ts';
import { isCalendarTransfer } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import { isPendingChecklistChecks } from '../core/models/checklistChecks.ts';
import type { PendingChecklistChecks } from '../core/models/checklistChecks.ts';
import { isWeeklyReviewOccurrenceKey } from '../core/models/weeklyReview.ts';
import { isPreviewState } from './previewCollection.ts';
import type { PreviewState } from './previewCollection.ts';
import { isStrongEtag } from '../sync/etag.ts';
import type { DavPlan, DavState } from '../sync/webdav/types.ts';

type FileChange = { file: CollectionFile; before: string; after: string };
export type Operation = 'edit' | 'undo' | 'activateTicklers';

export type PendingOperation = {
  revision: number;
  kind: Operation;
  files: FileChange[];
};
export type WeeklyReviewRequest = { id: string; occurrence?: string };

export type JournalDocument = {
  format: 1;
  revision: number;
  token: string;
  snapshot: PreviewState;
  pending: PendingOperation[];
  webdav?: DavState;
  views?: { base: CustomView[]; items: CustomView[] };
  contexts?: { saved: string[]; pending: string[]; removed?: string[] };
  uploads?: AttachmentUpload[];
  calendarTransfers?: CalendarTransfer[];
  checklistChecks?: PendingChecklistChecks[];
  weeklyReviewRequest?: WeeklyReviewRequest;
  acceptedShares?: string[];
};

export type CommitResult = { saved: boolean; current: JournalDocument | null };
export type JournalStore = {
  read(): Promise<JournalDocument | null>;
  compareAndWrite(expected: number | null, next: JournalDocument): Promise<CommitResult>;
};

const knownFiles = new Set<string>(collectionFiles);
const kinds = new Set<string>(['edit', 'undo', 'activateTicklers']);

function isDavState(value: DavState, pending: PendingOperation[]): boolean {
  const validFile = (file: unknown) => {
    const record = file as { text?: unknown; etag?: unknown } | null;
    return !!record && typeof record.text === 'string' && isStrongEtag(record.etag);
  };
  const validPlan = (plan: DavPlan) => !!plan && Array.isArray(plan.writes) &&
    (plan.uncertainSource === undefined || plan.writes.some((write) => write?.file === plan.uncertainSource)) &&
    pending.some((entry) => entry.revision === plan.operation && entry.files.length === plan.writes.length &&
      entry.files.every((change) => plan.writes.some((write) => write && write.file === change.file &&
        validFile(write.observed) && typeof write.target === 'string')));
  return !!value?.account && typeof value.account.endpoint === 'string' && typeof value.account.username === 'string' &&
    !!value.files && collectionFiles.every((file) => validFile(value.files[file])) &&
    (value.plan === undefined || validPlan(value.plan)) &&
    (value.parked === undefined || (Array.isArray(value.parked) && value.parked.every(validPlan) &&
      new Set(value.parked.map(({ operation }) => operation)).size === value.parked.length &&
      value.parked.every(({ operation }) => operation !== value.plan?.operation))) &&
    (value.resolution === undefined || (!!value.resolution && Array.isArray(value.resolution.operations) &&
      Array.isArray(value.resolution.writes) && value.resolution.writes.length > 0 &&
      new Set(value.resolution.operations).size === value.resolution.operations.length &&
      new Set(value.resolution.writes.map((write) => write?.file)).size === value.resolution.writes.length &&
      value.resolution.operations.every((revision) => pending.some((entry) => entry.revision === revision &&
        entry.files.every((change) => value.resolution!.writes.some((write) => write?.file === change.file)))) &&
      value.resolution.writes.every((write) => write && knownFiles.has(write.file) &&
        (write.observed === null || validFile(write.observed)) && typeof write.target === 'string'))) &&
    (value.notices === undefined || (Array.isArray(value.notices) && value.notices.every((notice) => typeof notice === 'string'))) &&
    (value.conflict === undefined || (!!value.conflict && knownFiles.has(value.conflict.file) &&
      typeof value.conflict.base === 'string' && typeof value.conflict.local === 'string' &&
      (typeof value.conflict.server === 'string' || value.conflict.server === null) &&
      (value.conflict.uncertainMove === undefined || value.conflict.uncertainMove === true))) &&
    (value.lastSync === undefined || typeof value.lastSync === 'string');
}

export function decodeJournal(value: unknown): JournalDocument | null {
  if (value === null || value === undefined) return null;
  const document = value as JournalDocument;
  if (document.format === 1 && Number.isSafeInteger(document.revision) && document.revision >= 0 &&
      typeof document.token === 'string' && document.token.length > 0 && isPreviewState(document.snapshot) &&
      (document.acceptedShares === undefined || (Array.isArray(document.acceptedShares) &&
        document.acceptedShares.every((id) => typeof id === 'string'))) &&
      (document.calendarTransfers === undefined || (Array.isArray(document.calendarTransfers) &&
        document.calendarTransfers.every(isCalendarTransfer) &&
        new Set(document.calendarTransfers.map(({ id }) => id)).size === document.calendarTransfers.length)) &&
      (document.checklistChecks === undefined || (!!document.webdav && Array.isArray(document.checklistChecks) &&
        document.checklistChecks.every(isPendingChecklistChecks) &&
        new Set(document.checklistChecks.map(({ path }) => path)).size === document.checklistChecks.length)) &&
      (document.weeklyReviewRequest === undefined || (!!document.webdav && !!document.weeklyReviewRequest &&
        typeof document.weeklyReviewRequest.id === 'string' && document.weeklyReviewRequest.id.length > 0 &&
        (document.weeklyReviewRequest.occurrence === undefined ||
          isWeeklyReviewOccurrenceKey(document.weeklyReviewRequest.occurrence)))) &&
      (document.views === undefined || (!!document.views && isCustomViews(document.views.base) && isCustomViews(document.views.items))) &&
      (document.contexts === undefined || (!!document.contexts && Array.isArray(document.contexts.saved) &&
        Array.isArray(document.contexts.pending) && [...document.contexts.saved, ...document.contexts.pending].every(isSavedContext) &&
        (document.contexts.removed === undefined || (Array.isArray(document.contexts.removed) && document.contexts.removed.every(isSavedContext))))) &&
      (document.uploads === undefined || (Array.isArray(document.uploads) && document.uploads.every(isAttachmentUpload) &&
        new Set(document.uploads.map(({ id }) => id)).size === document.uploads.length &&
        new Set(document.uploads.map(({ path }) => path)).size === document.uploads.length)) &&
      Array.isArray(document.pending) && document.pending.every((entry, index, entries) =>
        entry && Number.isSafeInteger(entry.revision) && entry.revision > (entries[index - 1]?.revision ?? 0) &&
        entry.revision <= document.revision && kinds.has(entry.kind) && Array.isArray(entry.files) &&
        entry.files.length > 0 && entry.files.every((change) => change && knownFiles.has(change.file) &&
          typeof change.before === 'string' && typeof change.after === 'string' && change.before !== change.after) &&
        new Set(entry.files.map((file) => file.file)).size === entry.files.length)) {
    const contents = { ...document.snapshot.collection };
    for (let index = document.pending.length - 1; index >= 0; index--) {
      for (const { file, before, after } of document.pending[index].files) {
        if (contents[file] !== after) throw new Error('Pending changes do not match the saved collection.');
        contents[file] = before;
      }
    }
    if (document.webdav === undefined || (isDavState(document.webdav, document.pending) &&
      collectionFiles.every((file) => document.webdav!.files[file].text === contents[file]))) return document;
  }
  throw new Error('The saved collection journal could not be read.');
}

export async function openJournal(store: JournalStore, initial: () => PreviewState): Promise<JournalDocument> {
  const current = await store.read();
  if (current) return current;
  const seed: JournalDocument = { format: 1, revision: 0, token: crypto.randomUUID(), snapshot: initial(), pending: [] };
  const result = await store.compareAndWrite(null, seed);
  if (!result.current) throw new Error('Could not initialize the collection journal.');
  return result.current;
}

export function journalChange(current: JournalDocument, snapshot: PreviewState, kind: Operation): JournalDocument {
  const files = collectionFiles.flatMap((file) => {
    const before = current.snapshot.collection[file];
    const after = snapshot.collection[file];
    return before === after ? [] : [{ file, before, after }];
  });
  const saved = current.contexts?.saved ?? [];
  const additions = uniqueContexts(files.flatMap(({ before, after }) => [...contextNames(before), ...contextNames(after)]))
    .filter((name) => !saved.includes(name));
  const contexts = additions.length
    ? { ...current.contexts, saved, pending: uniqueContexts([...current.contexts?.pending ?? [], ...additions]) }
    : current.contexts;
  const proposed = advanceJournal(current, { snapshot, ...(contexts && { contexts }) });
  const pending = [...current.pending];
  const last = pending.at(-1);
  // The pending list in this repository contains changes that have not been sent.
  const undoesLast = kind === 'undo' && last && last.revision !== current.webdav?.plan?.operation &&
    !current.webdav?.parked?.some(({ operation }) => operation === last.revision) &&
    !current.webdav?.resolution?.operations.includes(last.revision) && last.files.length === files.length &&
    files.every(({ file, before, after }) => last.files.some((change) =>
      change.file === file && before === change.after && after === change.before));
  if (undoesLast) pending.pop();
  else if (files.length) pending.push({ revision: proposed.revision, kind, files });
  return { ...proposed, pending };
}

export function advanceJournal(current: JournalDocument, changes: Partial<Pick<JournalDocument, 'snapshot' | 'pending' | 'webdav' | 'views' | 'contexts' | 'uploads' | 'calendarTransfers' | 'checklistChecks' | 'weeklyReviewRequest'>>): JournalDocument {
  const revision = current.revision + 1;
  if (!Number.isSafeInteger(revision)) throw new Error('Collection journal revision limit reached.');
  return { ...current, ...changes, revision, token: crypto.randomUUID() };
}
