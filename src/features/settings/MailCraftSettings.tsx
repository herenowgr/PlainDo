// SPDX-License-Identifier: MIT
import { desktopAdapter } from '../../platform/windows.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { ChevronRight, Copy, ExternalLink, TriangleAlert } from 'lucide-react';
import { chooseMailCraftFolder, connectMailCraft, disconnectMailCraft, mailCraftStatus } from '../../platform/localFolder.ts';
import type { MailCraftStatus } from '../../platform/localFolder.ts';

const launchOptions = '--control 7991 --control-agents-only';
const mailCraftGuide = 'https://github.com/herenowgr/PlainDo-addons/tree/main/plaindo-mailcraft';
const available = !!desktopAdapter?.mail && !!import.meta.env?.TAURI_ENV_PLATFORM && isTauri();
const text = (failure: unknown) => failure instanceof Error ? failure.message : 'MailCraft could not be connected. Try again.';
const missing = ({ helper }: MailCraftStatus) => helper === 'missing' ? 'Install the PlainDo Capture Helper first.'
  : helper === 'outdated' ? 'Install the latest PlainDo Capture Helper first.' : '';

/** Windows: MailCraft in Settings → Add-ons. The helper owns the shortcut and the connection, so saving works while PlainDo is closed. */
export function MailCraftAddOn({ helperUrl }: { helperUrl: string }) {
  const [status, setStatus] = useState<MailCraftStatus>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [choosing, setChoosing] = useState(false);
  const details = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!available) return;
    let active = true;
    mailCraftStatus().then((next) => { if (active) setStatus(next); }, () => { if (active) setStatus({ helper: 'missing' }); });
    return () => { active = false; };
  }, []);
  const shortcut = status?.helper === 'ready' ? status.shortcut : null;
  // The global shortcut can choose an Inbox while this page stays open.
  useEffect(() => {
    if (!shortcut || busy) return;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      mailCraftStatus().then((next) => {
        if (current === request) setStatus(next);
      }, () => { /* Keep the last known status on a transient failure. */ });
    };
    window.addEventListener('focus', refresh);
    return () => {
      request++;
      window.removeEventListener('focus', refresh);
    };
  }, [shortcut, busy]);
  const collection = status?.helper === 'ready' ? status.collection : undefined;
  const label = !available ? '' : !status ? 'Checking…' : !shortcut ? 'Off'
    : collection === undefined ? 'Update helper' : !collection ? 'Finish setup'
    : status.helper === 'ready' && status.open ? 'Connected' : 'Offline';

  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setNote('');
    try { await work(); }
    catch (failure) { setProblem(text(failure)); }
    finally { setBusy(false); }
  }
  const check = () => act(async () => {
    const next = await mailCraftStatus();
    if (next.helper === 'ready' && next.open) {
      setStatus(next.shortcut ? next : await connectMailCraft());
      return;
    }
    setStatus(next);
    setProblem(missing(next) || 'MailCraft did not answer. Close it completely, then start it with the listed control options.');
  });
  const choose = (keys: string) => act(async () => {
    setStatus(await connectMailCraft(keys));
    setChoosing(false);
    change.current?.focus();
  });
  const disconnect = () => act(async () => {
    setStatus(await disconnectMailCraft());
    setChoosing(false);
    setNote('The capture shortcut was removed. To close the control channel, close MailCraft and remove the control options from ArtCraft Launcher or your Windows launch shortcut.');
  });
  const close = () => {
    setOpen(false);
    setChoosing(false);
    setProblem('');
    setNote('');
    toggle.current?.focus();
  };
  const action = open ? 'Close' : shortcut ? 'Manage' : 'Connect';

  return <>
    <div className="desktop-preference-row add-on-row">
      <div><h3>MailCraft</h3><p>{available ? 'Save an email to Inbox with a link to the original.' : 'MailCraft is available in the PlainDo app.'}</p></div>
      {label && <strong role="status">{label}</strong>}
      <button ref={toggle} type="button" className="text-button add-on-toggle" disabled={!status}
        aria-label={`${action} MailCraft`} aria-expanded={open} aria-controls={open ? details : undefined}
        onClick={() => {
          if (open) return close();
          setOpen(true);
          if (shortcut) void act(async () => setStatus(await mailCraftStatus()));
        }}><ChevronRight aria-hidden size={18} /></button>
    </div>
    {open && <div id={details} className="add-on-details"><section className="telegram-card" aria-label="MailCraft settings">
      {shortcut ? <>
        <div className="mailcraft-shortcut">
          <div>
            <p><strong>Save selected email</strong></p>
            <p className="telegram-quiet">Select one email in MailCraft, then press the shortcut. It works even when PlainDo is closed.</p>
          </div>
          {choosing ? <ShortcutField busy={busy} onChoose={(keys) => void choose(keys)} onCancel={() => { setChoosing(false); setProblem(''); change.current?.focus(); }}
            onLeave={() => setChoosing(false)} />
            : <span className="mailcraft-keys">{shortcut.split('+').map((key) => <kbd key={key}>{key}</kbd>)}</span>}
        </div>
        <p className="telegram-quiet">Any program on this computer that reads the channel’s key can read and move your email.</p>
        {collection === undefined
          ? <a className="text-button mailcraft-link" href={helperUrl} target="_blank" rel="noreferrer">Get latest helper <ExternalLink aria-hidden size="1em" /></a>
          : <div className="mailcraft-shortcut">
            <div><p><strong>Inbox folder</strong></p><p className="telegram-quiet">{collection || 'Choose a folder containing inbox.txt.'}</p></div>
            <button type="button" className="text-button" aria-disabled={busy || undefined}
              onClick={() => void act(async () => setStatus(await chooseMailCraftFolder()))}>{collection ? 'Change folder' : 'Choose folder'}</button>
          </div>}
      </> : <>
        <div className="telegram-heading"><h3>Connect MailCraft</h3></div>
        <div className="mailcraft-warning"><TriangleAlert aria-hidden size={18} /><div>
          <p><strong>Other programs could read and move your email</strong></p>
          <p className="telegram-quiet">MailCraft opens a control channel on this computer. Any program that reads the channel’s key can read and move your email. MailCraft asks you before it sends or permanently deletes.</p>
        </div></div>
        <div className="telegram-setup"><ol>
          <li>Install the PlainDo Capture Helper. <a className="text-button mailcraft-link" href={helperUrl} target="_blank" rel="noreferrer">Get helper <ExternalLink aria-hidden size="1em" /></a></li>
          <li>Choose how to start MailCraft. <a className="text-button mailcraft-link" href={mailCraftGuide} target="_blank" rel="noreferrer">MailCraft setup guide <ExternalLink aria-hidden size="1em" /></a></li>
          <li>Add these options in <strong>Launch options…</strong> in ArtCraft Launcher, or after the MailCraft executable in the <strong>Target</strong> of a Windows shortcut.
            <div className="mailcraft-options"><code>{launchOptions}</code><CopyButton /></div></li>
          <li>Close MailCraft completely and start it with those options.</li>
        </ol></div>
      </>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {note && <p className="telegram-quiet" role="status">{note}</p>}
      <div className="telegram-actions">
        {shortcut ? <>
          {status?.helper === 'ready' && !status.open && <button type="button" className="text-button" aria-disabled={busy || undefined}
            onClick={() => void check()}>Check connection</button>}
          <button ref={change} type="button" className="text-button" aria-disabled={busy || undefined}
            onClick={() => { if (!busy) { setProblem(''); setChoosing(true); } }}>Change shortcut</button>
          <button type="button" className="text-button" aria-disabled={busy || undefined} onClick={() => void disconnect()}>Disconnect</button>
        </> : <>
          <button type="button" className="primary" aria-disabled={busy || undefined} onClick={() => void check()}>{busy ? 'Checking…' : 'Check connection'}</button>
          <button type="button" className="text-button" onClick={close}>Cancel</button>
        </>}
      </div>
    </section></div>}
  </>;
}

function CopyButton() {
  const [state, setState] = useState<'Copy' | 'Copied' | 'Could not copy'>('Copy');
  return <button type="button" className="text-button" aria-label="Copy launch options" onClick={() => {
    void navigator.clipboard.writeText(launchOptions).then(() => setState('Copied'), () => setState('Could not copy'));
  }}><Copy aria-hidden size={16} /> <span role="status">{state}</span></button>;
}

/** Reads the next key press. Windows shortcuts for programs need Ctrl and Alt. */
function ShortcutField({ busy, onChoose, onCancel, onLeave }: {
  busy: boolean; onChoose: (keys: string) => void; onCancel: () => void; onLeave: () => void;
}) {
  const press = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { onCancel(); return; }
    // The physical key gives the same letter in a Greek or English keyboard layout.
    const key = /^(?:Key([A-Z])|Digit([0-9]))$/u.exec(event.code);
    if (busy || !key || !event.ctrlKey || !event.altKey || event.metaKey) return;
    onChoose(`Ctrl+Alt+${event.shiftKey ? 'Shift+' : ''}${key[1] ?? key[2]}`);
  };
  return <input className="mailcraft-shortcut-field" readOnly autoFocus aria-label="New shortcut" placeholder="Press Ctrl, Alt and a key" onKeyDown={press} onBlur={() => { if (!busy) onLeave(); }} />;
}
