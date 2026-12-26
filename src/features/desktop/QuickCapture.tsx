// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { Check, Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { captureInInbox } from '../../application/inboxFlow.ts';
import { addStagedUploads, occupiedAttachmentPaths } from '../../application/attachments.ts';
import { saveRecord } from '../../application/recordEditor.ts';
import { oggOpusSeconds, prepareVoiceNote, recordingParts } from '../../application/voiceNote.ts';
import { attachmentPath } from '../../core/models/attachments.ts';
import { localDate } from '../../core/models/collection.ts';
import { nativeJournalStore } from '../../platform/journalStore.ts';
import { folderTransport, preflightFolderWrite } from '../../platform/localFolder.ts';
import { discardVoiceRecording, stageVoiceRecording } from '../../platform/voiceRecorder.ts';
import { davAttachments } from '../../platform/webdav.ts';
import { journalChange } from '../../repository/localJournal.ts';
import { DavError } from '../../sync/webdav/client.ts';
import { syncCollection } from '../../sync/webdav/sync.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import { syncAttachmentUploads } from '../../sync/webdav/attachments.ts';
import { useVoiceRecorder } from '../inbox/VoiceRecorder.tsx';
import '../inbox/preview.css';
import './desktop.css';

const store = nativeJournalStore('local');

async function syncFolder(account: DavAccount) {
  try { return await syncCollection(store, folderTransport(undefined, account)); }
  catch (failure) {
    if (failure instanceof DavError && failure.status === 403) throw new Error('The collection folder is unavailable. Reconnect it to keep saving changes.');
    throw failure;
  }
}

const close = (saved = false) => invoke<void>('close_quick_capture', { saved });

// @design-system FC-3251
export function CaptureReceipt() {
  return <p className="desktop-capture-receipt" role="status">
    <Check aria-hidden size={14} /> Saved to Inbox
  </p>;
}

export function QuickCapture() {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<number>();
  const [saved, setSaved] = useState(false);
  const [voiceQueued, setVoiceQueued] = useState(false);
  const saving = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLElement>(null);
  const voiceDraft = useRef<ReturnType<typeof prepareVoiceNote> & { folder: string }>(undefined);
  const voice = useVoiceRecorder({ available: true, recover: false, save: saveVoice, queued: voiceQueued,
    onError: setProblem, saved: () => { void finishCapture(); } });

  useEffect(() => {
    const focus = () => { if (!capture.current?.querySelector('dialog[open]')) input.current?.focus(); };
    focus();
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, []);

  useEffect(() => {
    if (!voice.isOpen) return;
    const dialog = capture.current?.querySelector('dialog');
    if (!dialog) return;
    const fit = (height: number) => void invoke('fit_quick_capture', { height }).catch(() => undefined);
    const measure = () => fit((dialog.scrollHeight + 36) * devicePixelRatio);
    const size = new ResizeObserver(measure);
    for (const child of dialog.children) size.observe(child);
    measure();
    return () => { size.disconnect(); fit(0); };
  }, [voice.isOpen]);

  async function finishCapture() {
    setSaved(true);
    // Both saves have finished. A window failure must never offer another save.
    await close(true).catch(() => undefined);
  }

  async function saveVoice(name: string) {
    const { id } = recordingParts(name);
    const current = await store.read();
    const account = current?.webdav?.account;
    if (!current || !account) throw new Error('Choose a collection folder in the main window first.');
    const attachments = davAttachments(account, true, true);
    let draft = voiceDraft.current;
    if (!draft || draft.upload.id !== id) {
      await preflightFolderWrite(account.endpoint, ['inbox.txt']);
      const seconds = oggOpusSeconds(await stageVoiceRecording(name, account));
      if (!seconds) {
        await discardVoiceRecording(name);
        await attachments.discard(id).catch(() => undefined);
        return false;
      }
      draft = { ...prepareVoiceNote(name, seconds, occupiedAttachmentPaths(current)), folder: account.endpoint };
      voiceDraft.current = draft;
    }
    const { raw, upload, folder } = draft;
    if (folder !== account.endpoint) throw new Error('Return to the collection folder where the recording started to finish saving it.');
    if (!current.acceptedShares?.includes(upload.id)) {
      const collection = saveRecord(current.snapshot.collection, { destination: 'inbox.txt', raw });
      const next = { ...journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit'),
        uploads: addStagedUploads(current, collection, [upload]), acceptedShares: [...current.acceptedShares ?? [], upload.id] };
      const result = await store.compareAndWrite(current.revision, next);
      if (!result.saved) {
        voiceDraft.current = undefined;
        throw new Error('The collection changed. Try saving again.');
      }
    }
    setVoiceQueued(true);
    await syncAttachmentUploads(store, attachments, () => undefined);
    const staged = (await store.read())?.uploads?.find(({ id }) => id === upload.id);
    const path = attachmentPath(upload.path);
    if (!path || staged || !await attachments.destinationExists(path)) {
      throw new Error('The voice note is still on this device. Try saving again.');
    }
    const synced = await syncFolder(account);
    if (!synced.webdav?.files['inbox.txt']?.text.split(/\r?\n/u).includes(raw)) {
      throw new Error('The Inbox changed. Resolve the conflict in the main window and try again.');
    }
    await discardVoiceRecording(name).catch(() => undefined);
    return true;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving.current || saved || voiceQueued || voice.isOpen) return;
    saving.current = true;
    setBusy(true);
    setProblem('');
    try {
      const current = await store.read();
      if (!current?.webdav) throw new Error('Choose a collection folder in the main window first.');
      let revision = queued;
      if (revision === undefined) {
        await preflightFolderWrite(current.webdav.account.endpoint, ['inbox.txt']);
        const collection = captureInInbox(current.snapshot.collection, text, localDate());
        const proposed = journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit');
        const result = await store.compareAndWrite(current.revision, proposed);
        if (!result.saved) throw new Error('The collection changed. Try saving again.');
        revision = proposed.pending.at(-1)?.revision;
        setQueued(revision);
      }
      const result = await syncFolder(current.webdav.account);
      if (result.pending.some((change) => change.revision === revision)) {
        throw new Error('The Inbox changed. Resolve the conflict in the main window and try again.');
      }
      await finishCapture();
    } catch (failure) {
      setProblem(typeof failure === 'string' ? failure : failure instanceof Error ? failure.message : 'The item could not be saved.');
    } finally { saving.current = false; setBusy(false); }
  }

  return <main ref={capture} className="desktop-frame desktop-capture" onKeyDown={(event) => {
    if (event.key === 'Escape' && !voice.isOpen && !saving.current) void close().catch(() => undefined);
  }}>
    <h1>Quick capture</h1>
    <form onSubmit={save}>
      <label>Inbox <input ref={input} value={text} readOnly={saved || queued !== undefined || voiceQueued} placeholder="What’s on your mind?" required
        onChange={(event) => setText(event.currentTarget.value)} /></label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {saved && <p role="status">Saved to Inbox</p>}
      <div className="desktop-move-actions">
        {voice.enabled && !saved && queued === undefined && !voiceQueued && <button type="button" className="desktop-plain-button capture-voice-record"
          disabled={busy || text.trim() !== ''} onClick={() => void voice.startFromEntry()}><Mic aria-hidden size="1em" /> Record</button>}
        {!saved && !voiceQueued && <button type="submit" className="primary" disabled={busy}>{queued === undefined ? 'Save to Inbox' : 'Retry'}</button>}
        <button type="button" className="desktop-plain-button" disabled={busy} onClick={() => void close().catch(() => undefined)}>
          {saved || queued !== undefined || voiceQueued ? 'Close' : 'Cancel'}
        </button>
      </div>
    </form>
    {voice.dialog}
  </main>;
}
