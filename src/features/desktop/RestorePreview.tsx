// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { formatDateTime } from '../../design/timeFormat.ts';
import { backupCommand } from '../../platform/windowsBackup.ts';
import type { Backup, RestoreMode, RestorePlan, RestoreResult } from '../../platform/windowsBackup.ts';
import { useModalDialog } from '../useModalDialog.ts';
import { displayWindowsPath, problemText } from './backupPresentation.ts';

function backupDate(backup: Backup) {
  return formatDateTime(new Date(backup.createdAt));
}

async function guardedRestore<T>(operation: () => Promise<T>): Promise<T> {
  const detail: { allowed: boolean; problem?: string } = { allowed: false };
  window.dispatchEvent(new CustomEvent('plaindo:collection-restore-start', { detail }));
  if (!detail.allowed) throw new Error(detail.problem ?? 'Wait for the collection to finish saving, then try again.');
  try {
    return await operation();
  } finally {
    window.dispatchEvent(new Event('plaindo:collection-restore-end'));
  }
}

const overwritePreviewSize = 3;

export function RestorePreview({ history, trigger, close, restored }: {
  history: Backup[];
  trigger: HTMLButtonElement | null;
  close: () => void;
  restored: (result: RestoreResult) => void;
}) {
  const dialog = useModalDialog(trigger);
  const verifiedBackupPath = useRef<string>(undefined);
  const [chosenBackup, setBackup] = useState<Backup>();
  const [browsedBackups, setBrowsedBackups] = useState<Backup[]>([]);
  const latest = history.find(entry => !entry.recoveryPoint);
  const backup = chosenBackup ?? latest ?? history[0];
  const versions = [...history, ...browsedBackups.filter(entry => !history.some(saved => saved.path === entry.path))];
  const [mode, setMode] = useState<RestoreMode>('new');
  const [plan, setPlan] = useState<RestorePlan>();
  const [confirmed, setConfirmed] = useState(false);
  const [calendarConfirmed, setCalendarConfirmed] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const overwrite = plan?.overwrite ?? [];
  const overwriteCount = overwrite.length;
  const additions = plan?.add ?? [];

  function clearPlan() {
    setPlan(undefined);
    setConfirmed(false);
    setShowFiles(false);
  }

  function chooseBackup(next: Backup) {
    setBackup(next);
    clearPlan();
    setCalendarConfirmed(false);
    setProblem('');
    setResult('');
  }

  async function perform(operation: () => Promise<void>, fallback: string) {
    setBusy(true);
    setProblem('');
    setResult('');
    try {
      await operation();
    } catch (error) {
      setProblem(problemText(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  async function browse() {
    await perform(async () => {
      const { backup: selected } = await backupCommand<{ backup?: Backup }>({ action: 'choose_backup' });
      if (!selected) return;
      verifiedBackupPath.current = selected.path;
      setBrowsedBackups(current => [...current.filter(entry => entry.path !== selected.path), selected]);
      chooseBackup(selected);
    }, 'Could not open this backup.');
  }

  async function verifyBackup() {
    if (!backup) throw new Error('Choose a backup first.');
    if (verifiedBackupPath.current === backup.path) return;
    const { backup: verified } = await backupCommand<{ backup?: Backup }>({ action: 'select_backup', path: backup.path });
    if (!verified) throw new Error('This backup is no longer available. Browse to choose a backup.');
    verifiedBackupPath.current = verified.path;
    setBackup(verified);
  }

  async function selectFolder() {
    clearPlan();
    await perform(async () => {
      await verifyBackup();
      const { plan: selected } = await backupCommand<{ plan?: RestorePlan }>({ action: 'choose_restore_destination', mode });
      setPlan(selected);
    }, 'Could not inspect the destination folder.');
  }

  async function apply() {
    if (!plan || (overwriteCount > 0 && !confirmed)) return;
    await perform(async () => {
      const result = await guardedRestore(() => backupCommand<RestoreResult>({
        action: 'restore', token: plan.token, confirmOverwrite: confirmed,
      }).catch(error => {
        clearPlan();
        throw error;
      }));
      restored(result);
    }, 'Could not restore this backup. Review the destination and try again.');
  }

  async function applyCalendar() {
    if (!backup?.localCalendar || !calendarConfirmed) return;
    await perform(async () => {
      await verifyBackup();
      await guardedRestore(() => backupCommand({ action: 'restore_local_calendar', confirmReplace: true }));
      setCalendarConfirmed(false);
      setResult('Local calendar restored.');
      window.dispatchEvent(new Event('plaindo:local-calendar-restored'));
    }, 'Could not restore the Local calendar.');
  }

  const restoreLabel = mode === 'new' ? 'Restore to new folder' : overwriteCount > 0 ? 'Restore and overwrite' : 'Restore into collection';

  return <dialog ref={dialog} className="desktop-move-dialog desktop-backup-restore" aria-labelledby="desktop-restore-title"
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }}>
    <h2 id="desktop-restore-title">Restore from a backup</h2>
    <div className="desktop-backup-row">
      <div>
        {backup && versions.length > 1 ? <label className="desktop-backup-version">
          <strong>Backup version</strong>
          <select value={backup.path} disabled={busy} onChange={(event) => {
            const next = versions.find(entry => entry.path === event.currentTarget.value);
            if (next) chooseBackup(next);
          }}>
            {versions.map(entry => <option key={entry.path} value={entry.path}>{backupDate(entry)}
              {entry.recoveryPoint ? ' · Before restore' : entry.path === latest?.path ? ' · Latest'
                : !history.some(saved => saved.path === entry.path) ? ' · Browsed backup' : ''}
            </option>)}
          </select>
        </label> : <>
          <h3>Backup</h3>
          <p>{backup ? backupDate(backup) : 'Choose the folder containing your backup.'}{backup?.recoveryPoint && ' · Before restore'}</p>
        </>}
        {backup && <p className="quiet">{backup.scope === 'lists' ? 'Lists only' : 'Entire collection'}{backup.localCalendar ? ' · Local calendar included' : ''}</p>}
        {backup?.scope === 'lists' && !backup.localCalendar && <p className="desktop-backup-warning">Local calendar not included.</p>}
        {backup && plan && <p className="quiet">Backup verified · {backup.files} {backup.files === 1 ? 'file' : 'files'}</p>}
      </div>
      <button type="button" className="text-button desktop-secondary-button" disabled={busy}
        onClick={() => void browse()}>Browse for backup</button>
    </div>
    {backup && <>
      <div className="desktop-backup-row">
        <div><h3>{mode === 'new' ? 'Restore to a new folder' : 'Restore into an existing collection'}</h3>
          <p>{plan ? displayWindowsPath(plan.destination) : mode === 'new' ? 'Choose an empty folder.' : 'Choose the collection folder.'}</p>
          {mode === 'new' && <p className="quiet">Your current collection stays unchanged.</p>}
        </div>
        <button type="button" className="text-button desktop-secondary-button" disabled={busy}
          onClick={() => void selectFolder()}>Choose folder</button>
        <button type="button" className="text-button desktop-backup-utility desktop-backup-mode" disabled={busy}
          onClick={() => {
            setMode(mode === 'new' ? 'existing' : 'new');
            clearPlan();
            setProblem('');
          }}>{mode === 'new' ? 'Use an existing collection' : 'Use a new folder'}</button>
      </div>
      {mode === 'existing' && plan && <div className="desktop-backup-review">
        {overwriteCount > 0 ? <>
          <p><strong>{overwriteCount} {overwriteCount === 1 ? 'file will be replaced.' : 'files will be replaced.'}</strong></p>
          <ul aria-label="Files to overwrite">{(showFiles ? overwrite : overwrite.slice(0, overwritePreviewSize)).map(file => <li key={file}>{file}</li>)}</ul>
          <p>PlainDo saves a recovery copy next to the selected backup before replacing these files.</p>
          <label className="desktop-backup-check"><input type="checkbox" checked={confirmed} disabled={busy}
            onChange={(event) => setConfirmed(event.currentTarget.checked)} /> I confirm replacing {overwriteCount} {overwriteCount === 1 ? 'file' : 'files'}.</label>
        </> : <p>No existing files will be overwritten.</p>}
        <p className="quiet">Files unique to the current collection will be kept.</p>
      </div>}
      {plan && <div className="desktop-backup-review">
        <p>{additions.length} {additions.length === 1 ? 'file will be added.' : 'files will be added.'}</p>
        {showFiles && additions.length > 0 && <ul aria-label="Files to add">{additions.map(file => <li key={file}>{file}</li>)}</ul>}
        {(overwriteCount > overwritePreviewSize || additions.length > 0) && <button className="text-button desktop-backup-utility" type="button"
          aria-expanded={showFiles} disabled={busy} onClick={() => setShowFiles(!showFiles)}>
          {showFiles ? 'Show fewer files' : 'Show all affected files'}
        </button>}
      </div>}
      {backup.localCalendar && <details className="desktop-backup-calendar" key={backup.path}>
        <summary>Restore Local calendar</summary>
        <p>Restoring files leaves your Local calendar as it is. This action replaces the Local calendar on this PC with the saved copy.</p>
        <label className="desktop-backup-check"><input type="checkbox" checked={calendarConfirmed} disabled={busy}
          onChange={(event) => setCalendarConfirmed(event.currentTarget.checked)} /> I confirm replacing the Local calendar.</label>
        <button type="button" className="text-button desktop-secondary-button" disabled={busy || !calendarConfirmed}
          onClick={() => void applyCalendar()}>Replace Local calendar</button>
      </details>}
    </>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {(busy || result) && <p role="status">{busy ? 'Working…' : result}</p>}
    <div className="desktop-backup-actions">
      <button type="button" className="text-button desktop-secondary-button" autoFocus disabled={busy} onClick={close}>Cancel</button>
      {backup && <button type="button" className="primary" disabled={busy || !plan || (overwriteCount > 0 && !confirmed)}
        onClick={() => void apply()}>{restoreLabel}</button>}
    </div>
  </dialog>;
}
