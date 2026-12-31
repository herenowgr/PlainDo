// SPDX-License-Identifier: MIT
import type { CollectionFile } from '../core/models/document.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { calendarCacheStore, pauseCalendarWrite, withCalendarCache } from '../platform/calendarCacheStore.ts';
import { collectionTransferProjectLinks } from '../platform/transferProjectLinks.ts';
import type { AttachmentService } from '../platform/webdav.ts';
import { recordRemovedElsewhere, syncCalendarTransfers, verifyCalendarDestinations } from '../sync/calendarTransfers.ts';
import type { TransferCalendarSide } from '../sync/calendarTransfers.ts';
import { CalDavError } from '../sync/caldav/discovery.ts';
import { cancelQueuedTransferCreate } from '../sync/caldav/offline.ts';
import { reportConflictCopies } from '../sync/conflictCopies.ts';
import { connectionProblemKind } from '../sync/connectionStatus.ts';
import { syncAttachmentDeletions } from '../sync/webdav/attachmentDeletions.ts';
import { syncAttachmentUploads } from '../sync/webdav/attachments.ts';
import { syncChecklistChecks } from '../sync/webdav/checklists.ts';
import { conditionalWriteProbe, DavError } from '../sync/webdav/client.ts';
import { syncContexts } from '../sync/webdav/contexts.ts';
import { syncCustomViews } from '../sync/webdav/customViews.ts';
import { saveConflictResolution } from '../sync/webdav/resolution.ts';
import type { ConflictChoice, ConflictReview } from '../sync/webdav/resolution.ts';
import { checkCollectionPresent, CollectionListReadError } from '../sync/webdav/pull.ts';
import { syncCollection, WriteVerificationError } from '../sync/webdav/sync.ts';
import type { DavTransport } from '../sync/webdav/types.ts';
import { restoreDeletedList, withoutDeletedLists } from './deletedLists.ts';

type Receive = (journal: JournalDocument) => void;

export type TransferFailure = { message: string; reconnect?: boolean; revision?: string };

type SyncScope = {
  store: JournalStore;
  folder: boolean;
  transportFor: () => Promise<DavTransport>;
  calendarSide: (transfer: CalendarTransfer) => TransferCalendarSide | undefined;
  receive: Receive;
  listRefreshed: (at: string) => void;
};

type CollectionSync = SyncScope & {
  journal: JournalDocument;
  isDesktop: boolean;
  attachments?: AttachmentService;
  startTelegram: () => void;
  message: (error: unknown) => string;
  setChecklistProblem: (problem: string) => void;
  setFilesProblem: (problem: string) => void;
  setTransferFailures: (failures: Map<string, TransferFailure>) => void;
  setViewsProblem: (problem: string) => void;
  setContextsProblem: (problem: string) => void;
};

const syncJobs = {
  checkCollectionPresent, syncAttachmentUploads, syncCollection, syncAttachmentDeletions,
  reportConflictCopies, syncCalendarTransfers, syncCustomViews, syncContexts, syncChecklistChecks,
};

export function classifyCollectionSyncFailure(failure: unknown, folder: boolean, desktop: boolean) {
  const unreadableList = failure instanceof CollectionListReadError ? failure.file : undefined;
  const status = failure instanceof DavError ? failure.status : undefined;
  const folderUnavailable = folder && status === 403;
  return { unreadableList, folderUnavailable, needsCredentials: status === 401 || folderUnavailable && !desktop };
}

function reportTransferFailure(calendarSide: SyncScope['calendarSide'], failures: Map<string, TransferFailure>, item: CalendarTransfer, failure: unknown) {
  const side = calendarSide(item);
  if (!side) return;
  const reason = failure instanceof Error ? failure.message : 'A calendar transfer could not sync.';
  const status = failure instanceof CalDavError || failure instanceof DavError ? failure.status : undefined;
  if (failure instanceof DavError && status === 401 || status === 408 || status === 423 || status === 429 || (status ?? 0) >= 500 ||
    connectionProblemKind(reason) === 'offline' || /could not reach|network error|fetch failed|timed? out|response lost/iu.test(reason)) return;
  failures.set(item.id, { message: reason, reconnect: failure instanceof CalDavError && status === 401,
    revision: side.account.revision });
}

function syncLists({ store, folder, receive, calendarSide, listRefreshed }: SyncScope, transport: DavTransport,
  failures: Map<string, TransferFailure>, sync = syncCollection, probe = conditionalWriteProbe(transport)) {
  return sync(store, transport, receive, (current, operations) => verifyCalendarDestinations(
    current, operations, calendarSide, transport, (item, failure) => reportTransferFailure(calendarSide, failures, item, failure),
    current.webdav && collectionTransferProjectLinks(current.webdav.account, folder, store, transport),
  ), listRefreshed, probe);
}

export function runCollectionSync(scope: CollectionSync, jobs: typeof syncJobs = syncJobs) {
  const { store, folder, transportFor, calendarSide, receive, journal, isDesktop, attachments, startTelegram,
    message, setChecklistProblem, setFilesProblem, setTransferFailures, setViewsProblem, setContextsProblem } = scope;
  const account = journal.webdav?.account;
  const pendingFiles = journal.uploads?.length;
  const pendingDeletions = journal.attachmentDeletions?.length;
  const pendingChecklists = journal.checklistChecks;
  // Telegram records can reach the collection on a later refresh.
  startTelegram();
  if (!folder && account && attachments && pendingChecklists?.length) {
    void jobs.syncChecklistChecks(store, account, attachments, receive).then(
      () => setChecklistProblem(''),
      (failure) => setChecklistProblem(message(failure)),
    );
  }
  return (async () => {
    const transport = await transportFor();
    const probe = conditionalWriteProbe(transport);
    try {
      if (attachments && pendingFiles) {
        await jobs.checkCollectionPresent(store, transport);
        await jobs.syncAttachmentUploads(store, attachments, receive);
      }
      setFilesProblem('');
    } catch (failure) { setFilesProblem(message(failure)); }
    const failures = new Map<string, TransferFailure>();
    let verificationProblem = false;
    try { await syncLists(scope, transport, failures, jobs.syncCollection, probe); }
    catch (failure) {
      if (!(failure instanceof WriteVerificationError)) throw failure;
      if (failure.cause instanceof DavError && failure.cause.status === 401) throw failure.cause;
      verificationProblem = true;
    }
    if (attachments && pendingDeletions && !verificationProblem) {
      try {
        const warning = await jobs.syncAttachmentDeletions(store, transport, attachments, folder, receive);
        if (warning) setFilesProblem(warning);
      } catch (failure) { setFilesProblem(message(failure)); }
    }
    if (folder && isDesktop && attachments) {
      // A failed listing never blocks the lists: the next refresh looks again.
      const listing = await attachments.list('').catch(() => undefined);
      const next = listing && await jobs.reportConflictCopies(store, listing.entries.flatMap(({ path, directory }) => directory ? [] : [path]));
      if (next) receive(next);
    }
    await jobs.syncCalendarTransfers(store, transport, calendarSide, receive,
      (item, failure) => reportTransferFailure(calendarSide, failures, item, failure),
      account && collectionTransferProjectLinks(account, folder, store, transport));
    setTransferFailures(failures);
    try {
      const next = await jobs.syncCustomViews(store, transport, probe);
      if (next) receive(next);
      setViewsProblem('');
    } catch (failure) {
      if (failure instanceof DavError && failure.status === 401) throw failure;
      setViewsProblem(message(failure));
    }
    try {
      const next = await jobs.syncContexts(store, transport, probe);
      if (next) receive(next);
      setContextsProblem('');
    } catch (failure) {
      if (failure instanceof DavError && failure.status === 401) throw failure;
      setContextsProblem(message(failure));
    }
  })();
}

export async function stageAndSyncConflict(scope: SyncScope, review: ConflictReview, choice: ConflictChoice,
  transferFailures: ReadonlyMap<string, TransferFailure>, callbacks: {
    staged: (next: JournalDocument) => void;
    reportFailures: (failures: Map<string, TransferFailure>) => void;
    failed: (error: unknown, staged: boolean) => void;
    finished: () => void;
  }) {
  let staged = false;
  try {
    const transport = await scope.transportFor();
    const next = await saveConflictResolution(scope.store, transport, review, choice);
    staged = true;
    callbacks.staged(next);
    const failures = new Map(transferFailures);
    try { await syncLists(scope, transport, failures); }
    finally { callbacks.reportFailures(failures); }
  } catch (failure) { callbacks.failed(failure, staged); }
  finally { callbacks.finished(); }
}

export async function cancelCollectionTransfer({ store, receive, calendarSide }: Pick<SyncScope, 'store' | 'receive' | 'calendarSide'>,
  id: string, callbacks: { cancelled: () => void; failed: (error: unknown) => void; finished: () => void }) {
  try {
    const current = await store.read();
    const transfer = current?.calendarTransfers?.find((item) => item.id === id);
    if (!current || !transfer || (transfer.direction === 'to-calendar' && transfer.removal !== undefined && !recordRemovedElsewhere(current, transfer))) {
      throw new Error('The transfer changed. Sync and try again.');
    }
    const { account, event } = transfer;
    const release = pauseCalendarWrite(account, event.url);
    try {
      await withCalendarCache(account, async () => {
        const latest = await store.read();
        const active = latest?.calendarTransfers?.find((item) => item.id === id);
        if (!latest || !active || (active.direction === 'to-calendar' && active.removal !== undefined && !recordRemovedElsewhere(latest, active))) {
          throw new Error('The transfer changed. Sync and try again.');
        }
        if (transfer.direction === 'to-calendar') {
          await cancelQueuedTransferCreate(calendarCacheStore(account), event.url, event.calendar, event.data);
        }
        const result = await store.compareAndWrite(latest.revision, advanceJournal(latest, {
          calendarTransfers: latest.calendarTransfers?.filter((item) => item.id !== id),
        }));
        if (result.current) receive(result.current);
        if (!result.saved) throw new Error('The collection changed. Try again.');
      });
    } finally { release(); }
    calendarSide(transfer)?.refresh();
    callbacks.cancelled();
  } catch (failure) { callbacks.failed(failure); }
  finally { callbacks.finished(); }
}

export async function dismissNotices(store: JournalStore, receive: Receive) {
  const current = await store.read();
  if (!current?.webdav?.notices?.length) return;
  const result = await store.compareAndWrite(current.revision, withoutDeletedLists(current));
  if (result.current) receive(result.current);
}

export async function restoreList(store: JournalStore, receive: Receive, file: CollectionFile) {
  const current = await store.read();
  if (!current?.webdav) return;
  const result = await store.compareAndWrite(current.revision, restoreDeletedList(current, file));
  if (result.current) receive(result.current);
  if (!result.saved) throw new Error('The collection changed. Try again.');
}
