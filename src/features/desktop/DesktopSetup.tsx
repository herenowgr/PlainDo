// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarConnection } from '../calendar/CalendarHome.tsx';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import './desktop.css';

export type DesktopSetupStep = 'folder' | 'calendar' | 'confirm';
export { desktopSetupPending, setDesktopSetupPending } from '../../application/storageSetup.ts';

export function DesktopSetup({ step, children }: { step: DesktopSetupStep; children: ReactNode }) {
  return <div className="desktop-frame desktop-setup">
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
  return <CompactDialog title="Start setup again?" onCancel={cancel}>
    <p>Start with no folder or calendar selected. PlainDo keeps your list files, calendar events, and saved accounts.</p>
    <div className="record-controls">
      <button type="button" className="text-button" onClick={cancel}>Cancel</button>
      <button type="button" className="primary" onClick={start}>Start again</button>
    </div>
  </CompactDialog>;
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
