// SPDX-License-Identifier: MIT
import { captureInInbox } from './inboxFlow.ts';
import { addStagedUploads, occupiedAttachmentPaths } from './attachments.ts';
import { saveRecord } from './recordEditor.ts';
import { oggOpusSeconds, prepareVoiceNote, recordingParts } from './voiceNote.ts';
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import { nativeJournalStore } from '../platform/journalStore.ts';
import { folderTransport, preflightFolderWrite } from '../platform/localFolder.ts';
import { discardVoiceRecording, stageVoiceRecording } from '../platform/voiceRecorder.ts';
import { davAttachments } from '../platform/webdav.ts';
import { journalChange } from '../repository/localJournal.ts';
import { DavError } from '../sync/webdav/client.ts';
import { syncCollection } from '../sync/webdav/sync.ts';
import type { DavAccount } from '../sync/webdav/types.ts';
import { syncAttachmentUploads } from '../sync/webdav/attachments.ts';

const store = nativeJournalStore('local');

async function syncFolder(account: DavAccount) {
  try { return await syncCollection(store, folderTransport(undefined, account)); }
  catch (failure) {
    if (failure instanceof DavError && failure.status === 403) throw new Error('The collection folder is unavailable. Reconnect it to keep saving changes.');
    throw failure;
  }
}

const draftKey = 'plaindo.quickCapture';
const textIdPrefix = 'quick-capture:';
const newTextId = () => textIdPrefix + crypto.randomUUID();
type TextDraft = { text: string; id: string; folder?: string; revision?: number; queued?: boolean };

function readDraft(): TextDraft | undefined {
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
    if (typeof draft?.text === 'string' && typeof draft.id === 'string' && draft.id &&
        (draft.folder === undefined || typeof draft.folder === 'string') &&
        (draft.revision === undefined || Number.isSafeInteger(draft.revision)) &&
        (draft.queued === undefined || typeof draft.queued === 'boolean')) return draft;
  } catch { return undefined; }
}

export function createQuickCapture() {
  let textDraft = readDraft();
  let voiceDraft: (ReturnType<typeof prepareVoiceNote> & { folder: string }) | undefined;

  function remember(next?: TextDraft) {
    if (next) localStorage.setItem(draftKey, JSON.stringify(next));
    else localStorage.removeItem(draftKey);
    textDraft = next;
  }

  async function restoreText() {
    if (!textDraft) return '';
    const { id, text, queued } = textDraft;
    if (!queued) {
      const current = await store.read();
      if (!current?.acceptedShares?.includes(id)) return text;
    }
    if (readDraft()?.id === id) localStorage.removeItem(draftKey);
    textDraft = undefined;
    return '';
  }

  function editText(text: string) {
    if (!textDraft) return;
    if (!text) return remember();
    remember({ text, id: textDraft.folder ? newTextId() : textDraft.id });
  }

  async function saveText(text: string, setQueued: (queued: boolean) => void) {
    const item = textDraft ?? { text, id: newTextId() };
    if (!textDraft) remember(item);
    const current = await store.read();
    if (!current?.webdav) throw new Error('Choose a collection folder in the main window first.');
    const { account } = current.webdav;
    if (item.folder && item.folder !== account.endpoint) throw new Error('Connect to the collection already saved on this device.');
    if (!current.acceptedShares?.includes(item.id)) {
      if (item.queued) throw new Error('The collection changed. Try saving again.');
      await preflightFolderWrite(account.endpoint, ['inbox.txt']);
      const collection = captureInInbox(current.snapshot.collection, text, localDate());
      const proposed = journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit');
      // Only the latest text capture can have an unanswered save in the single draft slot.
      proposed.acceptedShares = (current.acceptedShares ?? []).filter(id => !id.startsWith(textIdPrefix));
      proposed.acceptedShares.push(item.id);
      // The window can close after the journal commits but before the reply arrives.
      item.folder = account.endpoint;
      item.revision = proposed.revision;
      remember(item);
      const result = await store.compareAndWrite(current.revision, proposed).catch(async failure => {
        // Editing would assign a new ID before we know whether the old one was accepted.
        const latest = await store.read().catch(() => undefined);
        if (latest === undefined || latest?.acceptedShares?.includes(item.id)) setQueued(true);
        throw failure;
      });
      if (!result.saved) throw new Error('The collection changed. Try saving again.');
    }
    setQueued(true);
    textDraft = { ...item, queued: true };
    localStorage.removeItem(draftKey);
    const result = await syncFolder(account);
    if (result.pending.some((change) => change.revision === item.revision)) {
      throw new Error('The Inbox changed. Resolve the conflict in the main window and try again.');
    }
  }

  async function saveVoice(name: string, setQueued: (queued: boolean) => void) {
    const { id } = recordingParts(name);
    const current = await store.read();
    const account = current?.webdav?.account;
    if (!current || !account) throw new Error('Choose a collection folder in the main window first.');
    const attachments = davAttachments(account, true, true);
    let draft = voiceDraft;
    if (!draft || draft.upload.id !== id) {
      await preflightFolderWrite(account.endpoint, ['inbox.txt']);
      const seconds = oggOpusSeconds(await stageVoiceRecording(name, account));
      if (!seconds) {
        await discardVoiceRecording(name);
        await attachments.discard(id).catch(() => undefined);
        return false;
      }
      draft = { ...prepareVoiceNote(name, seconds, occupiedAttachmentPaths(current)), folder: account.endpoint };
      voiceDraft = draft;
    }
    const { raw, upload, folder } = draft;
    if (folder !== account.endpoint) throw new Error('Return to the collection folder where the recording started to finish saving it.');
    if (!current.acceptedShares?.includes(upload.id)) {
      const collection = saveRecord(current.snapshot.collection, { destination: 'inbox.txt', raw });
      const next = { ...journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit'),
        quickVoice: { id, path: upload.path },
        uploads: addStagedUploads(current, collection, [upload]), acceptedShares: [...current.acceptedShares ?? [], upload.id] };
      const result = await store.compareAndWrite(current.revision, next);
      if (!result.saved) {
        voiceDraft = undefined;
        throw new Error('The collection changed. Try saving again.');
      }
    }
    setQueued(true);
    await syncAttachmentUploads(store, attachments, () => undefined);
    const saved = await store.read();
    // Home may have redirected and finished this exact upload before Retry.
    const destination = saved?.quickVoice?.id === id ? saved.quickVoice.path : upload.path;
    const path = attachmentPath(destination);
    if (!path || saved?.webdav?.account.endpoint !== folder || saved.uploads?.some((item) => item.id === id) ||
        !await attachments.destinationExists(path)) {
      throw new Error('The voice note is still on this device. Try saving again.');
    }
    const synced = await syncFolder(account);
    const expected = raw.replace(`file:${upload.path}`, () => `file:${destination}`);
    if (!synced.webdav?.files['inbox.txt']?.text.split(/\r?\n/u).includes(expected)) {
      throw new Error('The Inbox changed. Resolve the conflict in the main window and try again.');
    }
    await discardVoiceRecording(name).catch(() => undefined);
    return true;
  }

  return { hasDraft: !!textDraft, restoreText, editText, saveText, saveVoice };
}
