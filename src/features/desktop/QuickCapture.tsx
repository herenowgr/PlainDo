// SPDX-License-Identifier: MIT
import { closeQuickCapture, fitQuickCapture } from '../../platform/windows.ts';
import { Check, Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createQuickCapture } from '../../application/quickCapture.ts';
import { useVoiceRecorder } from '../inbox/VoiceRecorder.tsx';
import '../inbox/preview.css';
import './desktop.css';

// @design-system FC-3251
export function CaptureReceipt() {
  return <p className="desktop-capture-receipt" role="status">
    <Check aria-hidden size={14} /> Saved to Inbox
  </p>;
}

export function QuickCapture() {
  const [session] = useState(createQuickCapture);
  const [text, setText] = useState(session.hasDraft ? undefined : '');
  const restoring = text === undefined;
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [saved, setSaved] = useState(false);
  const [voiceQueued, setVoiceQueued] = useState(false);
  const saving = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLElement>(null);
  const voice = useVoiceRecorder({ available: true, recover: false, save: (name) => session.saveVoice(name, setVoiceQueued), queued: voiceQueued,
    onError: setProblem, saved: () => { void finishCapture(); } });

  useEffect(() => {
    if (!restoring || problem) return;
    let active = true;
    void session.restoreText().then(
      value => { if (active) setText(value); },
      () => { if (active) setProblem('Could not check whether the item was saved.'); },
    );
    return () => { active = false; };
  }, [session, restoring, problem]);

  useEffect(() => {
    const focus = () => { if (!capture.current?.querySelector('dialog[open]')) input.current?.focus(); };
    focus();
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [restoring]);

  useEffect(() => {
    if (!voice.isOpen) return;
    const dialog = capture.current?.querySelector('dialog');
    if (!dialog) return;
    const fit = (height: number) => void fitQuickCapture(height).catch(() => undefined);
    const measure = () => fit((dialog.scrollHeight + 36) * devicePixelRatio);
    const size = new ResizeObserver(measure);
    for (const child of dialog.children) size.observe(child);
    measure();
    return () => { size.disconnect(); fit(0); };
  }, [voice.isOpen]);

  async function finishCapture() {
    setSaved(true);
    // Both saves have finished. A window failure must never offer another save.
    await closeQuickCapture(true).catch(() => undefined);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (restoring) { setProblem(''); return; }
    if (saving.current || saved || voiceQueued || voice.isOpen) return;
    saving.current = true;
    setBusy(true);
    setProblem('');
    try {
      await session.saveText(text, setQueued);
      await finishCapture();
    } catch (failure) {
      const message = typeof failure === 'string' ? failure : failure instanceof Error ? failure.message : '';
      // The Inbox line inserts the date between a leading priority and the description.
      const description = text.trim().replace(/^\([A-Z]\)\s+/u, '');
      setProblem(message && !(description && message.includes(description)) ? message : 'The item could not be saved.');
    } finally { saving.current = false; setBusy(false); }
  }

  if (restoring && !problem) return null;

  return <main ref={capture} className="desktop-frame desktop-capture" onKeyDown={(event) => {
    if (event.key === 'Escape' && !voice.isOpen && !saving.current) void closeQuickCapture().catch(() => undefined);
  }}>
    <h1>Quick capture</h1>
    <form onSubmit={save}>
      {!restoring && <label>Inbox <input ref={input} value={text} readOnly={busy || saved || queued || voiceQueued} placeholder="What’s on your mind?" required
        onChange={(event) => {
          const value = event.currentTarget.value;
          try {
            session.editText(value);
            setText(value);
          } catch { setProblem('The item could not be saved.'); }
        }} /></label>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {saved && <p role="status">Saved to Inbox</p>}
      <div className="desktop-move-actions">
        {!restoring && voice.enabled && !saved && !queued && !voiceQueued && <button type="button" className="desktop-plain-button capture-voice-record"
          disabled={busy || text.trim() !== ''} onClick={() => void voice.startFromEntry()}><Mic aria-hidden size="1em" /> Record</button>}
        {!saved && !voiceQueued && <button type="submit" className="primary" disabled={busy} autoFocus={restoring}>{restoring || queued ? 'Retry' : 'Save to Inbox'}</button>}
        <button type="button" className="desktop-plain-button" disabled={busy} onClick={() => void closeQuickCapture().catch(() => undefined)}>
          {restoring || saved || queued || voiceQueued ? 'Close' : 'Cancel'}
        </button>
      </div>
    </form>
    {voice.dialog}
  </main>;
}
