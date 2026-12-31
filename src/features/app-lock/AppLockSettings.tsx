// SPDX-License-Identifier: MIT
import { isWindows } from '../../platform/windows.ts';
import { ChevronRight, Lock } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { appLockAction, lockNow, useAppLock } from './appLockStore.ts';
import './app-lock.css';

/**
 * Toolbar action for Windows while App Lock is on. The interface, and so the action, is visible only while unlocked.
 * It stays mounted under the lock so focus can return to it after unlocking.
 */
export function useLockNowDestination() {
  const state = useAppLock();
  if (state.phase !== 'ready' || !state.status.enabled) return undefined;
  return { label: 'Lock now', icon: Lock, open: () => void lockNow() };
}

type Dialog = 'setup' | 'disable';

/** Settings → Privacy → App Lock. `desktop` selects the Windows passcode flow. */
export function AppLockSettings({ desktop }: { desktop: boolean }) {
  const state = useAppLock();
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const status = state.phase === 'ready' ? state.status : undefined;
  const label = !status ? (state.phase === 'browser' ? 'Unavailable' : '') : !status.supported ? 'Unavailable' : status.enabled ? 'On' : 'Off';

  async function deviceAction(action: 'enable' | 'disable') {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      const next = await appLockAction(action);
      if (next.enabled === (action === 'disable')) setNotice(action === 'enable' ? 'App Lock is still off.' : 'App Lock is still on.');
    } catch {
      setProblem(action === 'enable' ? 'App Lock could not be turned on. Try again.' : 'App Lock could not be turned off. Try again.');
    } finally { setBusy(false); }
  }

  const body = (() => {
    if (state.phase === 'browser') return <>
      <p>App Lock is available in the PlainDo app.</p>
      <p className="app-lock-quiet">It hides the PlainDo interface. Collection files remain accessible outside PlainDo.</p>
    </>;
    if (!status) return <p className="app-lock-quiet" role="status">Checking App Lock…</p>;
    if (!status.supported && !status.enabled) return <>
      <p>{desktop ? 'App Lock is not available on this computer.' : 'App Lock needs a screen lock on this device.'}</p>
      <p className="app-lock-quiet">It hides the PlainDo interface. Collection files remain accessible outside PlainDo.</p>
    </>;
    if (!status.enabled) return <>
      <p>{desktop ? 'Unlock PlainDo with your own passcode. You can use four digits.' : 'Unlock PlainDo with your device PIN or biometric.'}</p>
      <p className="app-lock-quiet">It hides the PlainDo interface. Collection files remain accessible outside PlainDo.</p>
      <div className="app-lock-actions">
        <button type="button" className="app-lock-button" aria-disabled={busy || undefined}
          onClick={() => desktop ? setDialog('setup') : void deviceAction('enable')}>Set up App Lock</button>
      </div>
    </>;
    return <>
      <p>{desktop ? isWindows ? 'Locks when you start PlainDo or lock Windows.' : 'Locks when you start PlainDo or lock this computer.' : 'Locks when you start PlainDo or your device goes to sleep.'}</p>
      <p className="app-lock-quiet">{desktop ? 'Unlock with your PlainDo passcode. Switching apps keeps your session open.'
        : 'Unlock with your device PIN or biometric. Switching apps keeps your session open.'}</p>
      <p className="app-lock-quiet">It hides the PlainDo interface. Collection files remain accessible outside PlainDo.</p>
      <div className="app-lock-actions">
        {!desktop && <button type="button" className="app-lock-button" onClick={() => void lockNow()}>Lock now</button>}
        <button type="button" className="text-button" aria-disabled={busy || undefined}
          onClick={() => desktop ? setDialog('disable') : void deviceAction('disable')}>Turn off App Lock</button>
      </div>
    </>;
  })();

  return <details className="app-lock-card">
    <summary className="list-link app-lock-row">
      <span>App Lock</span>
      <span className="app-lock-state">{label}<ChevronRight aria-hidden size={16} /></span>
    </summary>
    <div className="app-lock-detail">
      {body}
      {notice && <p className="app-lock-quiet" role="status">{notice}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
    </div>
    {dialog === 'setup' && <PasscodeSetup onClose={() => setDialog(undefined)} />}
    {dialog === 'disable' && <PasscodeDisable onClose={() => setDialog(undefined)} />}
  </details>;
}

function PasscodeSetup({ onClose }: { onClose: () => void }) {
  const passcode = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: 'passcode' | 'confirm' | 'form'; message: string }>();
  const problemId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !passcode.current || !confirm.current) return;
    const first = passcode.current.value;
    const second = confirm.current.value;
    if (first.length < 4) {
      setProblem({ field: 'passcode', message: 'Use at least four characters.' });
      passcode.current.focus();
      return;
    }
    if (first !== second) {
      confirm.current.value = '';
      setProblem({ field: 'confirm', message: 'The passcodes do not match.' });
      confirm.current.focus();
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      const status = await appLockAction('enable', first);
      if (status.enabled) { onClose(); return; }
      setProblem({ field: 'form', message: 'App Lock could not be turned on. Try again.' });
    } catch {
      setProblem({ field: 'form', message: 'App Lock could not be turned on. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  const described = (field: 'passcode' | 'confirm') => problem?.field === field ? problemId : undefined;
  return <CompactDialog title="Set a PlainDo passcode" busy={busy} onCancel={onClose}>
    <form className="editor app-lock-dialog" onSubmit={(event) => void submit(event)} autoComplete="off">
      <label>PlainDo passcode
        <input ref={passcode} type="password" autoComplete="off" autoFocus spellCheck={false} readOnly={busy}
          aria-invalid={problem?.field === 'passcode' || undefined} aria-describedby={described('passcode')} />
      </label>
      <label>Confirm passcode
        <input ref={confirm} type="password" autoComplete="off" spellCheck={false} readOnly={busy}
          aria-invalid={problem?.field === 'confirm' || undefined} aria-describedby={described('confirm')} />
      </label>
      {problem && <p className="error" id={problemId} role="alert">{problem.message}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" onClick={() => { if (!busy) onClose(); }}>Cancel</button>
        <button type="submit" className="primary" aria-disabled={busy || undefined}>Continue</button>
      </div>
    </form>
  </CompactDialog>;
}

function PasscodeDisable({ onClose }: { onClose: () => void }) {
  const passcode = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const problemId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = passcode.current;
    if (busy || !field) return;
    const value = field.value;
    field.value = '';
    if (!value) { setProblem('Enter your PlainDo passcode.'); field.focus(); return; }
    setBusy(true);
    setProblem('');
    try {
      const status = await appLockAction('disable', value);
      if (!status.enabled) { onClose(); return; }
      setProblem('That passcode did not turn off App Lock.');
    } catch {
      setProblem('That passcode did not turn off App Lock.');
    } finally {
      setBusy(false);
    }
    field.focus();
  }

  return <CompactDialog title="Turn off App Lock" busy={busy} onCancel={onClose}>
    <form className="editor app-lock-dialog" onSubmit={(event) => void submit(event)} autoComplete="off">
      <label>PlainDo passcode
        <input ref={passcode} type="password" autoComplete="off" autoFocus spellCheck={false} readOnly={busy}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined} />
      </label>
      {problem && <p className="error" id={problemId} role="alert">{problem}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" onClick={() => { if (!busy) onClose(); }}>Cancel</button>
        <button type="submit" className="primary" aria-disabled={busy || undefined}>Turn off</button>
      </div>
    </form>
  </CompactDialog>;
}
