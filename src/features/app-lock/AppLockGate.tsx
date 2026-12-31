// SPDX-License-Identifier: MIT
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { LockKeyhole } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { fitQuickCapture, isDesktop } from '../../platform/windows.ts';
import { appLockAction, checkAppLockAgain, isCovered, useAppLock } from './appLockStore.ts';
import '../inbox/preview.css';
import '../desktop/desktop.css';
import './app-lock.css';

/**
 * Privacy gate in front of every PlainDo window. Content mounts only after the first unlock.
 * A later lock keeps the mounted interface, with its drafts, in a hidden inert subtree.
 */
export function AppLockGate({ children, onCancel }: { children: ReactNode; onCancel?: () => void }) {
  const state = useAppLock();
  const covered = isCovered(state);
  const [mounted, setMounted] = useState(!covered);
  if (!covered && !mounted) setMounted(true);

  return <>
    {mounted && <div className="app-lock-content" hidden={covered} inert={covered}>{children}</div>}
    {state.phase === 'checking' && <div className="app-lock-pending" aria-busy="true" />}
    {(state.phase === 'failed' || (state.phase === 'ready' && state.status.locked)) &&
      <LockScreen failed={state.phase === 'failed'} onCancel={onCancel} />}
  </>;
}

function LockScreen({ failed, onCancel }: { failed: boolean; onCancel?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();

  // A modal dialog keeps the cover above any dialog already open in the hidden interface.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Return focus to the control used before the lock, once the interface is interactive again.
    const previous = document.activeElement;
    const show = () => { try { if (!element.open) element.showModal(); } catch { /* not connected */ } };
    show();
    const observer = new MutationObserver((changes) => {
      if (!changes.some(({ target }) => target !== element && target instanceof HTMLDialogElement && target.open)) return;
      observer.disconnect();
      element.close();
      show();
      observe();
    });
    const observe = () => observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    observe();
    return () => {
      observer.disconnect();
      element.close();
      queueMicrotask(() => {
        if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) previous.focus({ preventScroll: true });
      });
    };
  }, []);

  // Quick Capture opens in a small window. It grows until every lock control fits and shrinks back after the unlock.
  const quickCapture = isDesktop && !!onCancel;
  useLayoutEffect(() => {
    const body = dialog.current?.querySelector('main');
    if (!quickCapture || !body) return;
    const resize = (height: number) => void fitQuickCapture(height * devicePixelRatio).catch(() => undefined);
    const measure = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(body);
      const content = document.createRange();
      content.selectNodeContents(body);
      resize(parseFloat(paddingTop) + parseFloat(paddingBottom) + content.getBoundingClientRect().height);
    };
    // Sizes change with the font, the children with messages and Forgot passcode.
    const sizes = new ResizeObserver(measure);
    for (const child of body.children) sizes.observe(child);
    const changes = new MutationObserver(measure);
    changes.observe(body, { childList: true, characterData: true, subtree: true });
    return () => { sizes.disconnect(); changes.disconnect(); resize(0); };
  }, [quickCapture]);

  return <dialog ref={dialog} className={isDesktop ? 'app-lock-screen desktop-frame' : 'app-lock-screen'} aria-labelledby={heading}
    onCancel={(event) => {
      event.preventDefault();
      onCancel?.();
    }}>
    {!isDesktop && <header className="app-lock-bar">PlainDo</header>}
    <main className="app-lock-body">
      {isDesktop ? <PasscodeUnlock heading={heading} failed={failed} onCancel={onCancel} />
        : <DeviceUnlock heading={heading} failed={failed} onCancel={onCancel} />}
    </main>
  </dialog>;
}

function CheckAgain({ failed }: { failed: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!failed) return null;
  return <>
    <p className="error" role="alert">PlainDo could not check App Lock, so it stays locked.</p>
    <button type="button" className="text-button" disabled={busy} onClick={() => {
      setBusy(true);
      void checkAppLockAgain().finally(() => setBusy(false));
    }}>{busy ? 'Checking…' : 'Check again'}</button>
  </>;
}

function DeviceUnlock({ heading, failed, onCancel }: { heading: string; failed: boolean; onCancel?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function unlock() {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const status = await appLockAction('unlock');
      if (status.locked) setMessage('PlainDo is still locked.');
    } catch {
      setMessage('Verification is not available right now. PlainDo stays locked.');
    } finally { setBusy(false); }
  }

  return <>
    <span className="app-lock-icon" aria-hidden><LockKeyhole size={26} strokeWidth={1.7} /></span>
    <h1 id={heading}>PlainDo is locked</h1>
    <p className="app-lock-quiet">Verify with your device to open PlainDo.</p>
    <button type="button" className="app-lock-button" autoFocus aria-disabled={busy || undefined} onClick={() => void unlock()}>Unlock</button>
    <p className="app-lock-quiet" role="status">{message}</p>
    <CheckAgain failed={failed} />
    {onCancel && <button type="button" className="text-button" onClick={onCancel}>Cancel</button>}
  </>;
}

function PasscodeUnlock({ heading, failed, onCancel }: { heading: string; failed: boolean; onCancel?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [recovery, setRecovery] = useState(false);
  const recoveryId = useId();
  const problemId = useId();

  function reject(message: string) {
    setProblem(message);
    input.current?.focus();
  }

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = input.current;
    if (!field || busy) return;
    // Read the passcode once and clear the field; it is never stored or logged.
    const passcode = field.value;
    field.value = '';
    if (!passcode) { reject('Enter your PlainDo passcode.'); return; }
    setBusy(true);
    setProblem('');
    try {
      const status = await appLockAction('unlock', passcode);
      if (status.locked) reject('That passcode did not unlock PlainDo.');
    } catch (error) {
      // Rebuild the message so an unexpected native error cannot reveal the passcode.
      const retry = typeof error === 'string'
        ? /^Try again in ([1-9][0-9]{0,2}) seconds\.$/u.exec(error)
        : null;
      const seconds = Number(retry?.[1] ?? 0);
      reject(seconds > 0 && seconds <= 300 && getCurrentWebviewWindow().label === 'main'
        ? `Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`
        : 'That passcode did not unlock PlainDo.');
    } finally { setBusy(false); }
  }

  return <>
    <h1 id={heading}>PlainDo is locked</h1>
    <form className="app-lock-form" onSubmit={(event) => void unlock(event)} autoComplete="off">
      <label>PlainDo passcode
        <input ref={input} type="password" autoComplete="off" autoFocus spellCheck={false} readOnly={busy}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined} />
      </label>
      {problem && <p className="error" id={problemId} role="alert">{problem}</p>}
      <button type="submit" className="app-lock-button" aria-disabled={busy || undefined}>{busy ? 'Unlocking…' : 'Unlock'}</button>
      {onCancel && <button type="button" className="app-lock-button app-lock-secondary" onClick={onCancel}>Cancel</button>}
    </form>
    <CheckAgain failed={failed} />
    <button type="button" className="text-button app-lock-link" aria-expanded={recovery} aria-controls={recoveryId}
      onClick={() => setRecovery((open) => !open)}>Forgot passcode?</button>
    <section className="app-lock-recovery" id={recoveryId} aria-label="Passcode recovery" hidden={!recovery}>
      <h2>Start with a clean PlainDo profile</h2>
      <p>Close PlainDo and launch it once with <code>--new-local-profile</code>. In the setup wizard, reopen your existing collection.</p>
      <p className="app-lock-quiet">Keep the old profile for unsynced changes. If your collection is inside it, leave the folder in place.</p>
    </section>
  </>;
}
