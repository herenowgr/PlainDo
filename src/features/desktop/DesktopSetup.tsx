// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarConnection } from '../calendar/CalendarHome.tsx';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import './desktop.css';

export type DesktopSetupStep = 'folder' | 'calendar' | 'confirm';
const pendingKey = 'plaindo-windows-first-setup';

export function desktopSetupPending() {
  try { return localStorage.getItem(pendingKey) === 'pending'; }
  catch { return false; }
}

export function setDesktopSetupPending(pending: boolean) {
  try {
    if (pending) localStorage.setItem(pendingKey, 'pending');
    else localStorage.removeItem(pendingKey);
  } catch { /* The active setup can still finish if preferences are unavailable. */ }
}

export function DesktopSetup({ step, children }: { step: DesktopSetupStep; children: ReactNode }) {
  return <div className="desktop-frame desktop-setup">
    <header className="desktop-bar">PlainDo</header>
    <main className="desktop-setup-main" aria-labelledby="desktop-setup-title">
      {step !== 'confirm' && <ol className="desktop-setup-steps" aria-label="Setup steps">
        <li aria-current={step === 'folder' ? 'step' : undefined}>1. Folder</li>
        <li aria-current={step === 'calendar' ? 'step' : undefined}>2. Calendar</li>
      </ol>}
      {children}
    </main>
  </div>;
}

export function DesktopSetupReset({ start, cancel }: { start: () => void; cancel: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <>
    <h1 id="desktop-setup-title" ref={heading} tabIndex={-1}>Start setup again?</h1>
    <p>Start with fresh setup choices. Your list files, calendar events, and saved accounts are kept.</p>
    <footer className="desktop-setup-actions">
      <button type="button" className="text-button" onClick={cancel}>Cancel</button>
      <button type="button" className="primary" onClick={start}>Start again</button>
    </footer>
  </>;
}

export function DesktopSetupCalendar({ back, finish }: { back: () => void; finish: () => void }) {
  const calendar = useCalendar();
  const [choice, setChoice] = useState<'local' | 'caldav'>();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const connect = useRef<HTMLButtonElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  const useLocal = async () => {
    if (!calendar || busy) return;
    setBusy(true);
    setProblem('');
    try { await calendar.addLocal(); finish(); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The local calendar could not be opened.'); }
    finally { setBusy(false); }
  };

  return <>
    <h1 id="desktop-setup-title" ref={heading} tabIndex={-1}>Set up your calendar</h1>
    <p>Calendar setup is optional. You can connect one later in Settings.</p>
    <fieldset className="desktop-setup-options" aria-label="Calendar source" disabled={busy}>
      <label><input type="radio" name="setup-calendar" checked={choice === 'local'} onChange={() => setChoice('local')} />
        <span><strong>Local calendar</strong><small>Keep events on this computer.</small></span></label>
      <label><input type="radio" name="setup-calendar" checked={choice === 'caldav'} onChange={() => setChoice('caldav')} />
        <span><strong>CalDAV</strong><small>Sync with a calendar account you already use.</small></span></label>
    </fieldset>
    {problem && <p className="error" role="alert">{problem}</p>}
    <footer className="desktop-setup-actions">
      <button type="button" className="text-button" disabled={busy} onClick={back}>Back</button>
      <button type="button" className="text-button" disabled={busy} onClick={finish}>
        {calendar?.account ? 'Keep current calendars' : 'Skip for now'}
      </button>
      <button ref={connect} type="button" className="primary" disabled={!choice || busy || !calendar && choice === 'local'}
        onClick={() => { if (choice === 'caldav') setConnecting(true); else void useLocal(); }}>
        {choice === 'caldav' ? 'Connect CalDAV' : busy ? 'Opening calendar…' : 'Open PlainDo'}
      </button>
    </footer>
    {connecting && <CalendarConnection initial="caldav" trigger={connect.current} onClose={() => setConnecting(false)} onDone={finish} />}
  </>;
}
