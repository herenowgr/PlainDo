// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { captureInInbox } from '../../application/inboxFlow.ts';
import { localDate } from '../../core/models/collection.ts';
import { nativeJournalStore } from '../../platform/journalStore.ts';
import { folderTransport, preflightFolderWrite } from '../../platform/localFolder.ts';
import { journalChange } from '../../repository/localJournal.ts';
import { syncCollection } from '../../sync/webdav/sync.ts';
import '../inbox/preview.css';
import './desktop.css';

const store = nativeJournalStore('local');
const close = (saved = false) => invoke<void>('close_quick_capture', { saved });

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
  const saving = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focus = () => input.current?.focus();
    focus();
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving.current || saved) return;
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
      const result = await syncCollection(store, folderTransport(undefined, current.webdav.account));
      if (result.pending.some((change) => change.revision === revision)) {
        throw new Error('The Inbox changed. Resolve the conflict in the main window and try again.');
      }
      setSaved(true);
      // The Inbox write has finished. A window failure must never offer another save.
      await close(true).catch(() => undefined);
    } catch (failure) {
      setProblem(typeof failure === 'string' ? failure : failure instanceof Error ? failure.message : 'The item could not be saved.');
    } finally { saving.current = false; setBusy(false); }
  }

  return <main className="desktop-frame desktop-capture" onKeyDown={(event) => {
    if (event.key === 'Escape' && !saving.current) void close().catch(() => undefined);
  }}>
    <h1>Quick capture</h1>
    <form onSubmit={save}>
      <label>Inbox <input ref={input} value={text} readOnly={saved || queued !== undefined} placeholder="What’s on your mind?" required
        onChange={(event) => setText(event.currentTarget.value)} /></label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {saved && <p role="status">Saved to Inbox</p>}
      <div className="desktop-move-actions">
        {!saved && <button type="submit" className="primary" disabled={busy}>{queued === undefined ? 'Save to Inbox' : 'Retry'}</button>}
        <button type="button" className="desktop-plain-button" disabled={busy} onClick={() => void close().catch(() => undefined)}>
          {saved || queued !== undefined ? 'Close' : 'Cancel'}
        </button>
      </div>
    </form>
  </main>;
}
