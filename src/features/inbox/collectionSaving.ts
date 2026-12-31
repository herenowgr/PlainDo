// SPDX-License-Identifier: MIT
import { changeUploadDestination as writeUploadDestination, persist as persistCollection, saveTransfer as writeTransfer,
  saveViews as writeViews, writeContext as writeCollectionContext } from '../../application/collectionWrites.ts';
import { followTaskReminders } from '../../application/taskReminders.ts';
import { addContext, changeContext, removeReusableContext } from '../../application/contextCatalog.ts';
import type { AttachmentDeletion } from '../../application/attachmentDeletion.ts';
import { prepareFileDelete, prepareFileLinkChange } from '../../application/fileLinkActions.ts';
import { retainOccurrenceProof } from '../../application/recordLifecycle.ts';
import type { OccurrenceProof } from '../../application/recurringActions.ts';
import { holdRestoredTicklers, retainedTicklerHold } from '../../application/ticklers.ts';
import { localDate, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import { collectionFiles } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { omitMetadata } from '@plaindo/gtdtxt-core/serializer/recordText';
import type { CustomView } from '@plaindo/gtdtxt-core/rules/views';
import type { AttachmentService } from '../../platform/webdav.ts';
import type { JournalDocument, JournalStore, Operation } from '../../repository/localJournal.ts';
import type { PreviewState } from '../../repository/previewCollection.ts';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { groupedUndo } from '../../application/undoGroup.ts';
import { isDesktop } from '../../platform/windows.ts';
import { preflightFolderWrite } from '../../platform/localFolder.ts';
import type { Page } from './page.ts';
import { relocateParentDraft } from './page.ts';
import type { RefObject, Dispatch, SetStateAction } from 'react';

const fileMetadata = new Set(['file']);
type LinkChange = { collection: Collection; message: string; jobs?: AttachmentDeletion[] };

export function collectionSaving({
  store, journal, storage, attachments, attachmentRoot, saving, receive, setError, navigate,
  page, setPage, reminderCollection, onReminderError, inTransfer, undoNotice, pendingUndoNotice,
}: {
  store: JournalStore;
  journal: JournalDocument;
  storage?: StorageProvider;
  attachments?: AttachmentService;
  attachmentRoot?: string;
  saving: RefObject<boolean>;
  receive: (journal: JournalDocument) => void;
  setError: (message: string) => void;
  navigate: (next: Page) => void;
  page: Page;
  setPage: Dispatch<SetStateAction<Page>>;
  reminderCollection: string;
  onReminderError: () => void;
  inTransfer: (row: LocatedRecord) => boolean;
  undoNotice: PreviewState['undo'];
  pendingUndoNotice: RefObject<number | undefined>;
}) {
  const state = journal.snapshot;
  function snapshot() {
    return { collection: state.collection, occurrences: state.occurrences, ticklerHold: state.ticklerHold };
  }

  async function saveViews(items: CustomView[], next?: Page) {
    if (saving.current) {
      setError('Another change is being saved. Try again.');
      return;
    }
    saving.current = true;
    try {
      const saved = await writeViews(store, journal, items, receive);
      if (!saved) setError('Saved views changed. Review them and try again.');
      else if (next) navigate(next);
      else setError('');
      return saved;
    } catch { setError('The view could not be saved. Try again.'); }
    finally { saving.current = false; }
  }

  async function writeContext(change: (current: JournalDocument) => JournalDocument) {
    if (saving.current) throw new Error('Another change is being saved. Try again.');
    saving.current = true;
    try {
      await writeCollectionContext(store, journal, change, receive);
    } finally { saving.current = false; }
  }

  const contextActions = {
    onAdd: (name: string) => writeContext((current) => addContext(current, name)),
    onRemove: (name: string) => writeContext((current) => removeReusableContext(current, name)),
  };
  const saveContext = (name: string, replacement: string | null, confirmedCount?: number) =>
    writeContext((current) => changeContext(current, name, replacement, confirmedCount));

  async function persist(change: PreviewState | ((current: JournalDocument) => PreviewState),
    kind: Operation, staged: AttachmentUpload[] = [], shareId?: string, deletions: AttachmentDeletion[] = []): Promise<boolean> {
    if (saving.current) {
      if (kind !== 'activateTicklers') setError('Another change is being saved. Try again.');
      return false;
    }
    saving.current = true;
    try {
      const saved = await persistCollection(store, journal, change, kind, staged, shareId, deletions, {
        storage, isDesktop, attachmentRoot, sameFile: attachments?.sameFile, preflightFolderWrite, onJournal: receive,
        followReminders: (before, after, undo) => followTaskReminders(reminderCollection, before, after, undo),
        onReminderError,
        discard: attachments && ((id) => attachments.discard(id)),
      });
      // Activation runs again with the latest data.
      if (!saved && kind !== 'activateTicklers') setError('The collection changed in another window. Review the latest data and try again.');
      return saved;
    } catch (failure) {
      setError((isDesktop || staged.length || deletions.length || journal.attachmentDeletions?.length) && failure instanceof Error
        ? failure.message : 'The collection could not be saved. Try again.');
      return false;
    } finally {
      saving.current = false;
    }
  }

  async function commit(collection: Collection, message: string, pageAfter: Page, proof?: OccurrenceProof,
    staged?: AttachmentUpload[], shareId?: string, deletions?: AttachmentDeletion[], verify?: (current: JournalDocument) => void) {
    const changed = collectionFiles.some((file) => collection[file] !== state.collection[file]);
    if (!changed) {
      navigate(pageAfter);
      return;
    }
    const candidates = [...(state.occurrences ?? []), ...(proof ? [proof] : [])];
    const updatedRows = candidates.length ? readRecords(collection) : [];
    const occurrences = candidates.filter((candidate) => retainOccurrenceProof(updatedRows, candidate));
    const undoUntil = Date.now() + undoNoticeTimeout();
    const ownsNotice = !saving.current;
    if (ownsNotice) pendingUndoNotice.current = undoUntil;
    const change = {
      collection, occurrences, ticklerHold: retainedTicklerHold(collection, localDate(), state.ticklerHold),
      undo: { ...groupedUndo(state.undo, !!undoNotice, snapshot(), message), noticeUntil: undoUntil },
    };
    if (await persist(verify ? (current) => { verify(current); return change; } : change, 'edit', staged, shareId, deletions)) {
      navigate(pageAfter);
      return true;
    }
    if (ownsNotice && pendingUndoNotice.current === undoUntil) pendingUndoNotice.current = undefined;
    return false;
  }

  async function saveCapturedInbox(change: (current: JournalDocument) => Collection, message: string,
    uploads?: AttachmentUpload[], id?: string) {
    if (id) {
      for (let wait = 0; saving.current && wait < 50; wait++) await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    return persist((current) => {
      const before = current.snapshot;
      const collection = change(current);
      if (collection === before.collection) return before;
      const group = !!undoNotice && before.undo?.noticeUntil === undoNotice.noticeUntil;
      const snapshot = { collection: before.collection, occurrences: before.occurrences, ticklerHold: before.ticklerHold };
      return { ...before, collection, ticklerHold: retainedTicklerHold(collection, localDate(), before.ticklerHold), undo: {
        ...groupedUndo(before.undo, group, snapshot, message), noticeUntil: Date.now() + undoNoticeTimeout(),
      } };
    }, 'edit', uploads, id);
  }

  async function saveTransfer(prepare: (current: JournalDocument) => JournalDocument) {
    if (saving.current) throw new Error('Another change is being saved. Try again.');
    saving.current = true;
    try {
      await writeTransfer(store, prepare, receive);
    } finally { saving.current = false; }
  }

  function followProjectAfterFileChange(previous: Page, collection: Collection) {
    if (previous.kind !== 'project') return;
    const rawWithoutFiles = omitMetadata(previous.raw, fileMetadata);
    const matches = parseDocument(collection['projects.txt']).lines.filter(({ raw, record }) =>
      record?.status === 'open' && omitMetadata(raw, fileMetadata) === rawWithoutFiles);
    if (matches.length !== 1 || matches[0].raw === previous.raw) return;
    setPage((active) => active.kind === 'project' && active.raw === previous.raw
      ? { ...active, raw: matches[0].raw } : active);
  }

  async function changeLink(row: LocatedRecord, prepare: () => LinkChange | Promise<LinkChange> | undefined,
    fallback: string) {
    try {
      const change = await prepare();
      if (!change) return true;
      const { collection, message, jobs } = change;
      const saved = await persist({ ...state, collection, undo: {
        ...snapshot(), message, noticeUntil: Date.now() + undoNoticeTimeout(),
      } }, 'edit', undefined, undefined, jobs);
      if (saved) {
        if (row.file === 'projects.txt' && page.kind === 'project' && page.raw === row.raw) followProjectAfterFileChange(page, collection);
        setError('');
      }
      return saved;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : fallback);
      return false;
    }
  }
  const relink = (row: LocatedRecord, index: number, path: string | null) =>
    changeLink(row, () => prepareFileLinkChange(state.collection, row, index, { kind: 'file', path }), 'Could not change the file link.');
  const removeExternal = (row: LocatedRecord, index: number) =>
    changeLink(row, () => prepareFileLinkChange(state.collection, row, index, { kind: 'external' }), 'Could not change the file link.');
  const deleteFile = (row: LocatedRecord, link: string, version: string) =>
    changeLink(row, () => prepareFileDelete(state.collection, row, link, version, attachmentRoot, inTransfer(row), attachments?.sameFile),
      'Could not delete the file.');

  async function changeUploadDestination(id: string, path: string) {
    if (saving.current) return false;
    saving.current = true;
    try {
      const saved = await writeUploadDestination(store, journal, id, path, receive);
      setError(saved ? '' : 'The collection changed. Review the upload and try again.');
      return saved;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not change the file destination.');
      return false;
    } finally { saving.current = false; }
  }

  async function undo() {
    if (!undoNotice || !state.undo) return;
    const { collection, occurrences, ticklerHold, activated } = state.undo;
    const hold = activated ? holdRestoredTicklers(localDate(), activated, ticklerHold) : ticklerHold;
    if (await persist({ collection, occurrences, ticklerHold: hold, undo: null }, 'undo')) {
      followProjectAfterFileChange(page, collection);
      if (page.kind === 'editor' && page.subtaskChange) {
        setPage((active) => active === page ? relocateParentDraft(page, readRecords(state.collection), readRecords(collection)) : active);
      }
      setError('');
    }
  }

  return {
    commit, persist, saveCapturedInbox, saveTransfer, saveViews, saveContext, contextActions,
    relink, removeExternal, deleteFile, changeUploadDestination, undo,
  };
}
