// SPDX-License-Identifier: MIT
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import type { CustomView } from '@plaindo/gtdtxt-core/rules/views';
import { collectionFiles } from '../core/models/document.ts';
import { weeklyReview } from '../core/models/weeklyReview.ts';
import { advanceJournal, journalChange, sameCollectionSnapshot } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore, Operation, WeeklyReviewRequest } from '../repository/localJournal.ts';
import type { PreviewState } from '../repository/previewCollection.ts';
import { addStagedUploads, cancelWaitingUpload, redirectUpload, unusedQueuedUploads, waitingFile } from './attachments.ts';
import { attachmentInUse, attachmentKey, attachmentLinks, posixFolder, referencedAttachments, unchangedAttachmentLinks } from './attachmentDeletion.ts';
import type { AttachmentDeletion, SameFile } from './attachmentDeletion.ts';
import { samplePath } from './checklists.ts';
import type { ChecklistFiles } from './checklists.ts';
import { closeRecordChange, retainOccurrenceProof } from './recordLifecycle.ts';
import type { StorageProvider } from './storageSwitch.ts';
import { configureWeeklyReview, openWeeklyReviews } from './weeklyReview.ts';
import type { WeeklyReviewSettings } from './weeklyReview.ts';
import { readReviewSession, weeklyOccurrenceKey, writeReviewSession } from './weeklyReviewSession.ts';

type OnJournal = (current: JournalDocument) => void;
type UndoNotice = PreviewState['undo'] | undefined;
type Discard = (id: string) => Promise<void>;
type Prepare = (current: JournalDocument) => JournalDocument;
type Account = NonNullable<JournalDocument['webdav']>['account'];
type PersistServices = {
  storage?: StorageProvider;
  isDesktop: boolean;
  attachmentRoot?: string;
  sameFile?: SameFile;
  preflightFolderWrite: (endpoint: string, files: readonly string[]) => Promise<void>;
  onJournal: OnJournal;
  followReminders: (before: Collection, after: Collection, undo: boolean) => void;
  onReminderError?: () => void;
  discard?: Discard;
};

function writeWithRetry(store: JournalStore, revision: number, proposed: JournalDocument) {
  return store.compareAndWrite(revision, proposed).catch(() => store.compareAndWrite(revision, proposed));
}

export async function settleAttachmentJobs(store: JournalStore, journal: JournalDocument, undoNotice: UndoNotice,
  attachmentRoot: string | undefined, onJournal: OnJournal, onDeletionError: () => void, discard?: Discard) {
  const state = journal.snapshot;
  const deletions = journal.attachmentDeletions;
  const undoLinks = undoNotice && deletions?.some(({ ready }) => !ready) &&
    referencedAttachments(undoNotice.collection, attachmentRoot);
  const jobs = deletions?.map((job) => job.ready || undoLinks && undoLinks.has(attachmentKey(job.path))
    ? job : { ...job, ready: true });
  const releasesDeletion = jobs?.some((job, index) => job !== deletions?.[index]);
  const snapshot = undoNotice ? state : { ...state, undo: null };
  // Closing Undo and pruning its uploads must share a write so neither change can strand the other.
  const unused = !undoNotice && state.undo ? unusedQueuedUploads({ ...journal, snapshot }) : [];
  if (!releasesDeletion && !unused.length) return;

  try {
    const next = advanceJournal(journal, { snapshot });
    if (releasesDeletion) next.attachmentDeletions = jobs;
    if (unused.length) next.uploads = journal.uploads?.filter((upload) => !unused.includes(upload));
    const { saved, current } = await store.compareAndWrite(journal.revision, next);
    if (current) onJournal(current);
    if (saved) for (const { id } of unused) void discard?.(id).catch(() => undefined);
  } catch {
    if (releasesDeletion) onDeletionError();
  }
}

export async function saveViews(store: JournalStore, journal: JournalDocument, items: CustomView[], onJournal: OnJournal) {
  const proposed = advanceJournal(journal, { views: { base: journal.views?.base ?? [], items } });
  const result = await writeWithRetry(store, journal.revision, proposed);
  if (result.current) onJournal(result.current);
  return result.saved;
}

export async function writeContext(store: JournalStore, journal: JournalDocument, change: Prepare, onJournal: OnJournal) {
  const current = await store.read();
  if (!current) throw new Error('Could not open the collection.');
  const displayedAccount = journal.webdav?.account;
  const currentAccount = current.webdav?.account;
  if (displayedAccount?.endpoint !== currentAccount?.endpoint || displayedAccount?.username !== currentAccount?.username) {
    onJournal(current);
    throw new Error('The active collection changed. Review the context and try again.');
  }
  const proposed = change(current);
  if (proposed === current) return;
  const result = await writeWithRetry(store, current.revision, proposed);
  if (result.current) onJournal(result.current);
  if (!result.saved) throw new Error('The collection changed. Review the context and try again.');
}

export async function saveWeeklyReview(store: JournalStore, settings: WeeklyReviewSettings,
  localDate: () => string, onJournal: OnJournal) {
  const path = settings.path === 'template' ? samplePath : settings.path;
  const current = await store.read();
  if (!current) throw new Error('Could not open the collection.');
  const collection = configureWeeklyReview(current.snapshot.collection,
    { ...settings, path, reset: path === samplePath ? false : settings.reset }, localDate());
  const proposed = journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit');
  const result = await writeWithRetry(store, current.revision, proposed);
  if (result.current) onJournal(result.current);
  if (!result.saved) throw new Error('The collection changed. Try saving Weekly Review again.');
}

export async function saveReviewRequest(store: JournalStore, checklistAccount: Account | undefined,
  expected: WeeklyReviewRequest | undefined, request: WeeklyReviewRequest | undefined, onJournal: OnJournal) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.read();
    if (!current?.webdav || !checklistAccount || current.webdav.account.endpoint !== checklistAccount.endpoint ||
      current.webdav.account.username !== checklistAccount.username) throw new Error('The saved WebDAV collection changed.');
    if (current.weeklyReviewRequest?.id !== expected?.id) throw new Error('The pending Weekly Review changed. Try again.');
    const result = await store.compareAndWrite(current.revision, advanceJournal(current, { weeklyReviewRequest: request }));
    if (result.current) onJournal(result.current);
    if (result.saved) return;
  }
  throw new Error('Could not save the pending Weekly Review. Try again.');
}

export async function finishReview(store: JournalStore, checklists: ChecklistFiles, run: string,
  availability: Pick<Parameters<typeof closeRecordChange>[2], 'unconfirmedLists'> | undefined,
  localDate: () => string, archiveOnCompletion: () => boolean, onJournal: OnJournal) {
  let before = await readReviewSession(checklists);
  if (before.session?.run !== run) throw new Error('Weekly Review changed. Go back and open it again.');
  const occurrence = before.session.occurrence;
  if (occurrence && !before.session.finishing) {
    await writeReviewSession(checklists, before, { ...before.session, finishing: true });
    before = await readReviewSession(checklists);
    if (before.session?.run !== run) return false;
  }
  // If the action already advanced before an interrupted finish, only close the session.
  const current = occurrence ? await store.read() : undefined;
  if (occurrence && !current) throw new Error('Could not open the collection.');
  const row = current && openWeeklyReviews(readRecords(current.snapshot.collection)).find((candidate) => {
    const scheduled = weeklyReview(candidate);
    return scheduled && weeklyOccurrenceKey(scheduled) === occurrence;
  });
  if (current && row) {
    let closed: ReturnType<typeof closeRecordChange>;
    try {
      closed = closeRecordChange(current.snapshot.collection, row, { ...availability, outcome: 'completed', date: localDate(),
        archiveCompleted: archiveOnCompletion() });
    } catch (failure) {
      if (before.session?.finishing) await writeReviewSession(checklists, before, { ...before.session, finishing: undefined });
      throw failure;
    }
    const { collection, proof } = closed;
    const candidates = [...(current.snapshot.occurrences ?? []), ...(proof ? [proof] : [])];
    const records = readRecords(collection);
    const result = await store.compareAndWrite(current.revision, journalChange(current, {
      ...current.snapshot, collection, occurrences: candidates.filter((candidate) => retainOccurrenceProof(records, candidate)), undo: null,
    }, 'edit'));
    if (result.current) onJournal(result.current);
    if (!result.saved) throw new Error('The collection changed. Try finishing Weekly Review again.');
  }
  await writeReviewSession(checklists, before, null);
  return true;
}

export async function persist(store: JournalStore, journal: JournalDocument, change: PreviewState | ((current: JournalDocument) => PreviewState),
  kind: Operation, staged: AttachmentUpload[], shareId: string | undefined, deletions: AttachmentDeletion[],
  { storage, isDesktop, attachmentRoot, sameFile, preflightFolderWrite, onJournal, followReminders, onReminderError, discard }: PersistServices): Promise<boolean> {
  const rebase = typeof change === 'function' ? change : undefined;
  const startingJournal = rebase ? await store.read() : journal;
  if (!startingJournal) throw new Error('Could not open the collection.');
  let base: JournalDocument = startingJournal;
  const localFolder = storage === 'folder';
  for (let attempt = 0; attempt < (isDesktop || localFolder ? 4 : 1); attempt++) {
    if (shareId && base.acceptedShares?.includes(shareId)) {
      onJournal(base);
      return true;
    }
    const next = typeof change === 'function' ? change(base) : change;
    if (next === base.snapshot) {
      onJournal(base);
      return true;
    }
    if (isDesktop && localFolder && base.webdav && kind !== 'activateTicklers' && (!attempt || rebase)) {
      const changed = collectionFiles.filter((file) => next.collection[file] !== base.snapshot.collection[file]);
      await preflightFolderWrite(base.webdav.account.endpoint, changed);
    }
    let proposed = { ...journalChange(base, next, kind), uploads: addStagedUploads(base, next.collection, staged) };
    for (const { path, version } of deletions) if (version === waitingFile) proposed = { ...proposed, ...cancelWaitingUpload(proposed, path) };
    const saved = deletions.filter(({ version }) => version !== waitingFile);
    if (base.attachmentDeletions?.length || saved.length) {
      const links = sameFile ? attachmentLinks(next.collection, attachmentRoot) : referencedAttachments(next.collection, attachmentRoot);
      const queued = new Map<string, AttachmentDeletion>();
      for (const job of [...base.attachmentDeletions ?? [], ...saved]) {
        const key = sameFile && posixFolder(attachmentRoot) ? job.path : attachmentKey(job.path);
        if (queued.has(key)) continue;
        let shared;
        try {
          shared = sameFile ? await attachmentInUse(links, job.path, sameFile) : links.has(key);
        } catch (failure) {
          if (saved.includes(job) || !unchangedAttachmentLinks(base.snapshot.collection, next.collection, job.path, attachmentRoot)) throw failure;
          // Keep the existing job for sync to recheck before deletion.
          queued.set(key, job);
          continue;
        }
        if (shared) {
          if (job.ready) throw new Error('A file is being deleted. Wait for sync and try again.');
          if (sameFile && saved.includes(job)) throw new Error('Another item links to this file. It was not deleted.');
        } else queued.set(key, job);
      }
      proposed.attachmentDeletions = [...queued.values()];
    }
    if (shareId) proposed.acceptedShares = [...(base.acceptedShares ?? []), shareId];
    const unused = unusedQueuedUploads(proposed);
    if (unused.length) proposed.uploads = proposed.uploads?.filter((upload) => !unused.includes(upload));
    const result = await writeWithRetry(store, base.revision, proposed);
    if (result.current) onJournal(result.current);
    if (result.saved) {
      try { followReminders(base.snapshot.collection, next.collection, kind === 'undo'); }
      catch { onReminderError?.(); }
      const remaining = new Set(proposed.uploads?.map(({ id }) => id));
      for (const { id } of [...unused, ...staged]) {
        if (!remaining.has(id)) void discard?.(id).catch(() => undefined);
      }
      return true;
    }
    const current = result.current;
    if (shareId && current?.acceptedShares?.includes(shareId)) return true;
    // A device-folder refresh can advance the journal between consecutive list actions.
    // Keep the new journal metadata and retry only if the visible collection is still the same.
    if (!current) break;
    if (rebase) {
      base = current;
      continue;
    }
    if ((!localFolder && (!isDesktop || current.token !== base.token)) ||
      !sameCollectionSnapshot(base, current)) break;
    base = current;
  }
  return false;
}

export async function saveTransfer(store: JournalStore, prepare: Prepare, onJournal: OnJournal) {
  let current = await store.read();
  for (let attempt = 0; current && attempt < 8; attempt++) {
    const proposed = prepare(current);
    const expected = current.revision;
    const answer = await writeWithRetry(store, expected, proposed);
    current = answer.current;
    if (current) onJournal(current);
    if (answer.saved) return;
  }
  throw new Error('The collection changed while saving the transfer. Try again.');
}

export async function changeUploadDestination(store: JournalStore, journal: JournalDocument, id: string, path: string, onJournal: OnJournal) {
  const proposed = redirectUpload(journal, id, path);
  const result = await writeWithRetry(store, journal.revision, proposed);
  if (result.current) onJournal(result.current);
  return result.saved;
}
