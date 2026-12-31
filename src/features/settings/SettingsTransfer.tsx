// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { applySettingChanges, openSettingsFile, readDeviceSettings, saveSettingsFile, settingsFileChanges, settingsFileText } from './settingsFile.ts';
import type { SettingChange } from './settingsFile.ts';
import './settings-transfer.css';

const title = 'Transfer settings';
const about = 'Saves choices such as theme, time format and sorting in a file. Accounts, passwords and lists stay out.';

export function SettingsTransfer({ desktop = false, onImported }: { desktop?: boolean; onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<SettingChange[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<React.ReactNode>();
  const [problem, setProblem] = useState('');
  // The button that opened the file picker loses focus while it is disabled, so it gets it back here.
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = () => requestAnimationFrame(() => {
    if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
  });
  const remember = (event: MouseEvent<HTMLButtonElement>) => { if (desktop) trigger.current = event.currentTarget; };
  const cancelImport = () => { setChanges(undefined); restoreFocus(); };

  async function perform(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setStatus('');
    setProblem('');
    try { await action(); }
    catch (error) { setProblem(error instanceof Error ? error.message : failure); }
    finally { setBusy(false); restoreFocus(); }
  }

  const exportFile = () => perform(async () => {
    if (!await saveSettingsFile(settingsFileText(await readDeviceSettings()))) return;
    setStatus('Settings saved to a file.');
    setOpen(false);
  }, 'The file could not be saved. Try again.');

  const chooseFile = () => perform(async () => {
    const text = await openSettingsFile();
    if (text === undefined) return;
    const next = settingsFileChanges(text, await readDeviceSettings());
    if (next.length) setChanges(next);
    else setStatus('This device already has these settings.');
    setOpen(false);
  }, 'The file could not be opened. Try again.');

  const importChanges = () => perform(async () => {
    const failed = await applySettingChanges(changes!);
    setChanges(undefined);
    onImported();
    if (failed.length === changes!.length) throw new Error(`Could not import ${failed.join(', ')}.`);
    if (failed.length) {
      setStatus(<><span className="settings-import-warning">Could not import {failed.join(', ')}.</span>
        <br /><span className="quiet-text">The other settings were imported.</span></>);
      return;
    }
    setStatus('Settings imported.');
  }, 'The settings could not be imported. Try again.');

  const buttonClass = desktop ? 'text-button desktop-secondary-button' : 'text-button';
  const importButton = <button type="button" className={buttonClass} disabled={busy || !isTauri()} onClick={(event) => { remember(event); void chooseFile(); }}>Import</button>;
  const messages = <>
    {status && <p role="status">{status}</p>}
    {problem && <p className="error" role="alert">{problem}</p>}
  </>;

  return <>
    {desktop ? <div className="desktop-preference-row settings-transfer">
      <div><h3>{title}</h3><p>{about}</p>{messages}</div>
      <div className="settings-transfer-actions">
        {importButton}
        <button type="button" className={buttonClass} disabled={busy || !isTauri()} onClick={(event) => { remember(event); void exportFile(); }}>Export</button>
      </div>
    </div> : <>
      <button type="button" className="list-link" onClick={(event) => {
        trigger.current = event.currentTarget;
        setStatus('');
        setProblem('');
        setOpen(true);
      }}>
        {title} <ChevronRight aria-hidden size={16} />
      </button>
      {!open && messages}
    </>}
    {open && <CompactDialog title={title} busy={busy} onCancel={() => setOpen(false)}>
      <p>{about}</p>
      {messages}
      <div className="record-controls settings-transfer-choices">
        <button type="button" className="text-button settings-transfer-cancel" data-android-back disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        {importButton}
        <button type="button" className="primary" disabled={busy || !isTauri()} onClick={() => void exportFile()}>Export</button>
      </div>
    </CompactDialog>}
    {changes && <CompactDialog title="Import settings?" busy={busy} onCancel={cancelImport}>
      <p className="settings-transfer-summary">These choices will change on this device.</p>
      <ul className="settings-transfer-changes" tabIndex={0} aria-label="Changes">
        {changes.map(({ setting, next }) => <li key={setting.key}>
          <span>{setting.label}</span>
          <span>{setting.show(setting.value) ?? setting.value} → {setting.show(next)}</span>
        </li>)}
      </ul>
      <div className="record-controls settings-transfer-confirm">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={cancelImport}>Cancel</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void importChanges()}>Import</button>
      </div>
    </CompactDialog>}
  </>;
}
