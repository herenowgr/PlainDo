// SPDX-License-Identifier: MIT
import { captureChanged, checkCaptureFile, prepareCaptureDelete, prepareRecordDelete, recordDeleteQuestion,
  reviewRecordFiles, transferLock, verifyCaptureDelete } from '../../application/recordDeletion.ts';
import { archiveLegacyChange, archiveListChange, archiveOrigin, cancellationQuestion, canRestoreAsDuplicate,
  closeRecordAction, completionQuestion, keepDateValue, removeMissingPrerequisites, removeParentLink,
  reopenClosedChange, restoreRecord } from '../../application/recordLifecycle.ts';
import type { DescendantChoice, DescendantRecurrenceRequest, DescendantRecurrenceSelection, RecurrenceSelection } from '../../application/recordLifecycle.ts';
import type { OccurrenceProof } from '../../application/recurringActions.ts';
import { skipWeeklyReview } from '../../application/weeklyReview.ts';
import { localDate, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { CollectionFile } from '../../core/models/document.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import type { DestructiveRequest, LifecycleRequest } from './LifecyclePanel.tsx';
import { capturedMediaPath } from './Attachments.tsx';
import { archiveOnCompletion } from '../settings/completion.ts';
import { list, browse } from './page.ts';
import type { ListPage, EditorOrigin } from './page.ts';
import type { LifecycleAction } from './RecordRow.tsx';
import { listTitle } from './listLabels.ts';
import type { RefObject, Dispatch, SetStateAction } from 'react';
import type { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import type { Page } from './page.ts';
import type { collectionSaving } from './collectionSaving.ts';
import type { useCollectionFocus } from './useCollectionFocus.ts';

export type RecordDialog = {
  item: LocatedRecord; from: ListPage; fromProject?: string; returnTo?: EditorOrigin;
  request: DestructiveRequest | (LifecycleRequest & { kind: 'complete' }); trigger: HTMLElement | null;
  captureBase?: JournalDocument;
  afterDelete?: () => void;
  afterDeletePage?: (collection: Collection) => Page;
};

function completionHaptic() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate?.(12); } catch { /* not available */ }
}

export function recordActions({
  state, availability, completionFocus, records, commit, setError, recordDialog, setRecordDialog, store,
  attachmentRoot, attachments, inTransfer, journal, unconfirmedList, verified, today, actions, page, content,
}: {
  state: JournalDocument['snapshot'];
  availability: Parameters<typeof actionViews>[2];
  completionFocus: ReturnType<typeof useCollectionFocus>['completionFocus'];
  records: readonly LocatedRecord[];
  commit: ReturnType<typeof collectionSaving>['commit'];
  setError: (message: string) => void;
  recordDialog?: RecordDialog;
  setRecordDialog: Dispatch<SetStateAction<RecordDialog | undefined>>;
  store: JournalStore;
  attachmentRoot?: string;
  attachments?: AttachmentService;
  inTransfer: (row: LocatedRecord) => boolean;
  journal: JournalDocument;
  unconfirmedList?: CollectionFile;
  verified: ReadonlyMap<string, OccurrenceProof>;
  today: string;
  actions: ReturnType<typeof actionViews>;
  page: Page;
  content: RefObject<HTMLDivElement | null>;
}) {
  function applyClose(
    item: LocatedRecord, outcome: 'completed' | 'cancelled', from: ListPage, fromProject?: string,
    descendants?: DescendantChoice, cancelExclusive?: boolean, recurrence?: RecurrenceSelection,
    shown?: readonly DescendantRecurrenceRequest[], picked?: DescendantRecurrenceSelection[], returnTo?: EditorOrigin,
    completionTrigger?: HTMLElement | null,
  ) {
    try {
      const { collection, proof, message } = closeRecordAction(state.collection, item,
        { outcome, descendants, cancelExclusive, recurrence, shown, picked }, availability, localDate, archiveOnCompletion);
      let focus: typeof completionFocus.current;
      if (outcome === 'completed') {
        completionHaptic();
        const active = document.activeElement;
        const trigger = completionTrigger ?? active;
        if (active?.matches(':focus-visible') && trigger instanceof HTMLButtonElement && trigger.matches('.completion-button')) {
          const list = trigger.closest('ul.records');
          if (list) {
            const buttons = [...list.querySelectorAll<HTMLButtonElement>('.completion-button:not(:disabled)')]
              .filter((button) => button.closest('ul.records') === list);
            // File and line keys shift when a record is removed. Match surviving lines in file order.
            const identity = (row: LocatedRecord) => `${row.file}:${row.raw}`;
            const savedKeys = new Map<string, string[]>();
            for (const row of readRecords(collection).reverse()) {
              const key = identity(row);
              const matches = savedKeys.get(key) ?? [];
              matches.push(recordKey(row));
              savedKeys.set(key, matches);
            }
            const survivors = new Map<string, string>();
            for (const row of records) {
              const key = recordKey(row);
              if (key === trigger.dataset.completionRecord) continue;
              const savedKey = savedKeys.get(identity(row))?.pop();
              if (savedKey !== undefined) survivors.set(key, savedKey);
            }
            completionFocus.current = focus = {
              trigger, collection, list,
              next: buttons.slice(buttons.indexOf(trigger) + 1).flatMap((button) => {
                const key = survivors.get(button.dataset.completionRecord!);
                return key === undefined ? [] : [key];
              }),
            };
          }
        }
      }
      void commit(collection, message, browse(from, item.file === 'projects.txt' ? undefined : fromProject, returnTo), proof)
        .then((saved) => {
          if (!saved && completionFocus.current === focus) completionFocus.current = undefined;
        });
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function applyDelete(item: LocatedRecord, from: ListPage, fromProject: string | undefined,
    files: Extract<DestructiveRequest, { kind: 'delete' }>['attachments'], selectedFiles: readonly string[], returnTo?: EditorOrigin,
    afterDeletePage?: RecordDialog['afterDeletePage']) {
    try {
      const { collection, message, jobs } = prepareRecordDelete(state.collection, item, files, selectedFiles);
      return commit(collection, message, afterDeletePage?.(collection) ?? browse(from, item.file === 'projects.txt' ? undefined : fromProject, returnTo),
        undefined, undefined, undefined, jobs);
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  async function confirmCaptureDelete(active: NonNullable<typeof recordDialog>, request: Extract<DestructiveRequest, { kind: 'delete' }>) {
    const path = request.capturePath;
    const reviewed = request.attachments?.[0];
    if (!path || !reviewed || reviewed.unchecked || request.captureBusy) return;
    setRecordDialog({ ...active, request: { ...request, captureBusy: true } });
    const { item, from, fromProject, returnTo } = active;
    try {
      const { current, verify } = verifyCaptureDelete(active.captureBase, await store.read(), item, reviewed);
      const file = await checkCaptureFile(current, item, path, attachmentRoot, attachments);
      const { collection, message, jobs } = prepareCaptureDelete(current, item, reviewed, file);
      const saved = await commit(collection, message, active.afterDeletePage?.(collection) ?? browse(from, fromProject, returnTo),
        undefined, undefined, undefined, jobs, verify);
      setRecordDialog(undefined);
      if (saved) { active.afterDelete?.(); setError(''); }
    } catch (failure) {
      setRecordDialog(undefined);
      setError(failure instanceof Error ? failure.message : captureChanged);
    }
  }

  function lifecycle(item: LocatedRecord, action: LifecycleAction, from: ListPage, fromProject?: string, returnTo?: EditorOrigin,
    afterDelete?: () => void, afterDeletePage?: RecordDialog['afterDeletePage']) {
    if (inTransfer(item)) { setError(transferLock); return; }
    function confirmRecord(request: NonNullable<typeof recordDialog>['request']) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const menu = active?.closest('details');
      if (menu) menu.open = false;
      setError('');
      const captureBase = request.kind === 'delete' && request.capturePath ? journal : undefined;
      setRecordDialog({ item, from, fromProject, returnTo, request, captureBase, afterDelete, afterDeletePage, trigger: menu?.querySelector('summary') ?? active });
    }
    try {
      if (typeof action === 'object') {
        void commit(keepDateValue(state.collection, item, action.keep, action.index),
          action.keep === 't' ? 'Start date kept' : 'Due date kept', browse(from, fromProject, returnTo));
      } else if (action === 'skipReview') {
        void commit(skipWeeklyReview(state.collection, item, localDate()), 'Weekly Review rescheduled', browse(from, fromProject, returnTo));
      } else if (action === 'unlinkParent') {
        void commit(removeParentLink(state.collection, item), 'Parent link removed', browse(from, fromProject, returnTo));
      } else if (action === 'unlinkMissing') {
        if (unconfirmedList) throw new Error(`Sync ${unconfirmedList} before removing an unconfirmed prerequisite.`);
        void commit(removeMissingPrerequisites(state.collection, item), 'Dependency removed', browse(from, fromProject, returnTo));
      } else if (action === 'restore') {
        const destination = archiveOrigin(item);
        if (!destination) throw new Error('This archive entry has no valid original list.');
        const proof = verified.get(item.raw);
        const duplicate = canRestoreAsDuplicate(item) && !proof;
        const collection = restoreRecord(state.collection, item, duplicate ? { duplicateOn: localDate() } : { proof });
        const destinationName = listTitle(destination);
        const message = duplicate ? `Added as a new action to ${destinationName}` : `Restored to ${destinationName}`;
        void commit(collection, message, list('done.txt'));
      } else if (action === 'delete' || action === 'deleteCapture' || action === 'cancel') {
        const capturePath = action === 'deleteCapture' ? capturedMediaPath(item) : undefined;
        const request: DestructiveRequest = action !== 'cancel'
          ? recordDeleteQuestion(state.collection, item, capturePath)
          : cancellationQuestion(state.collection, item);
        confirmRecord(request);
        if (request.kind === 'delete' && capturePath) {
          void checkCaptureFile(journal, item, capturePath, attachmentRoot, attachments)
            .catch(() => ({ path: capturePath, shared: false, unchecked: true }))
            .then((file) => setRecordDialog((active) => active?.request === request
              ? { ...active, request: { ...request, attachments: [file] } } : active));
        } else if (request.kind === 'delete') {
          void reviewRecordFiles(journal, item, attachmentRoot, attachments)?.then((files) => setRecordDialog((active) => active?.request === request
            ? { ...active, request: { ...request, attachments: files } } : active));
        }
      } else {
        const request = completionQuestion(state.collection, item, today, availability, actions.completionBlock(item));
        if (request) confirmRecord(request);
        else applyClose(item, 'completed', from, fromProject, undefined, undefined, undefined, undefined, undefined, returnTo);
      }
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function archiveLegacy(item: LocatedRecord) {
    try {
      const { collection, message } = archiveLegacyChange(state.collection, item);
      void commit(collection, message, page.kind === 'list' ? page : list('done.txt'));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function reopenClosed(item: LocatedRecord, proof: OccurrenceProof | undefined, duplicate: boolean) {
    try {
      const { collection, message } = reopenClosedChange(state.collection, item, proof, duplicate, localDate);
      void commit(collection, message, page.kind === 'list' ? page : list(item.file));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function archiveList(source: CollectionFile, from: ListPage) {
    try {
      const change = archiveListChange(state.collection, source);
      if (change) void commit(change.collection, change.message, list(from)).then((saved) => {
        if (saved) requestAnimationFrame(() => content.current?.querySelector('h1')?.focus({ preventScroll: true }));
      });
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function sortArchive(expected: string, sorted: string) {
    if (state.collection['done.txt'] !== expected) {
      setError('The archive changed. Review it before sorting again.');
      return;
    }
    const dav = journal.webdav;
    const isArchive = ({ file }: { file: CollectionFile }) => file === 'done.txt';
    if (unconfirmedList === 'done.txt' || dav?.conflict?.file === 'done.txt' ||
      dav?.deletedLists?.some(isArchive) || dav?.resolution?.writes.some(isArchive) ||
      dav && journal.pending.some(({ files }) => files.some(isArchive))) {
      setError('Sync done.txt before sorting the archive.');
      return;
    }
    if (sorted !== expected) void commit({ ...state.collection, 'done.txt': sorted }, 'Sorted done.txt by date', page);
  }

  return { applyClose, applyDelete, confirmCaptureDelete, lifecycle, archiveLegacy, reopenClosed, archiveList, sortArchive };
}
