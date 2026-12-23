// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatClock, formatDateTime, useTimeFormat } from '../../design/timeFormat.ts';
import { localCalendarInstallationId } from '../../platform/localCalendar.ts';
import { useModalDialog } from '../useModalDialog.ts';
import './backup-settings.css';

type RestoreMode = 'new' | 'existing';

interface Backup {
  path: string;
  scope: 'lists' | 'full';
  createdAt: number;
  files: number;
  localCalendar?: boolean;
  recoveryPoint?: boolean;
}

interface BackupStatus {
  daily: boolean;
  keepBackups?: number | null;
  retentionWarning?: string;
  destination?: string;
  lastBackup?: Backup;
  history?: Backup[];
}

interface RestorePlan {
  token: string;
  destination: string;
  overwrite: string[];
  add: string[];
}

interface RestoreResult {
  destination: string;
  refreshCollection: boolean;
}

type SettingsAction =
  | { action: 'status' | 'choose_destination' | 'create' | 'export_lists' }
  | { action: 'configure'; daily: boolean }
  | { action: 'configure_retention'; keepBackups: number | null };

type BackupAction = SettingsAction
  | { action: 'choose_backup' }
  | { action: 'select_backup'; path: string }
  | { action: 'choose_restore_destination'; mode: RestoreMode }
  | { action: 'restore'; token: string; confirmOverwrite: boolean }
  | { action: 'restore_local_calendar'; confirmReplace: true };

function backupCommand<T>(payload: BackupAction) {
  return invoke<T>('windows_backup_native', { payload });
}

function displayWindowsPath(path: string) {
  const uncPrefix = '\\\\?\\UNC\\';
  if (path.slice(0, uncPrefix.length).toUpperCase() === uncPrefix) {
    return '\\\\' + path.slice(uncPrefix.length);
  }
  return path.replace(/^\\\\\?\\(?=[a-z]:\\)/iu, '');
}

function backupDate(backup: Backup) {
  return formatDateTime(new Date(backup.createdAt));
}

function backupReceiptDate(date: Date) {
  if (date.toDateString() === new Date().toDateString()) return `today, ${formatClock(date)}`;
  return formatDateTime(date);
}

function problemText(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return typeof error === 'string' ? error : fallback;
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

export function BackupSettings({ onActiveCollectionRestored }: { onActiveCollectionRestored: () => void }) {
  useTimeFormat();
  const [status, setStatus] = useState<BackupStatus>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [backupLimitDraft, setBackupLimitDraft] = useState<string>();
  const restoreTrigger = useRef<HTMLButtonElement>(null);

  async function change(operation: SettingsAction) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setResult('');
    try {
      if ((operation.action === 'create' || operation.action === 'export_lists') && !status?.destination) {
        const chosen = await backupCommand<BackupStatus>({ action: 'choose_destination' });
        setStatus(chosen);
        if (!chosen.destination) return;
      }
      // An existing Local calendar journal gets its identity before the backup copies it. Never creates a calendar.
      if (operation.action === 'create') await localCalendarInstallationId();
      const next = await backupCommand<BackupStatus>(operation);
      setStatus(next);
      if (operation.action === 'configure_retention') setBackupLimitDraft(undefined);
      if (operation.action === 'create') setResult('Backup completed.');
      if (operation.action === 'export_lists') setResult('Lists exported.');
    } catch (error) {
      setProblem(problemText(error, 'Could not complete the backup operation.'));
    } finally {
      setBusy(false);
    }
  }

  async function openRestore() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setResult('');
    try {
      setStatus(await backupCommand<BackupStatus>({ action: 'status' }));
      setRestoring(true);
    } catch (error) {
      setProblem(problemText(error, 'Could not load the saved backups. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    void backupCommand<BackupStatus>({ action: 'status' }).then((next) => {
      if (active) setStatus(next);
    }, (error) => {
      if (active) setProblem(problemText(error, 'Could not load backup settings.'));
    });
    return () => { active = false; };
  }, []);

  const lastBackup = status?.lastBackup?.scope === 'full' && !status.lastBackup.recoveryPoint ? status.lastBackup : undefined;
  const lastBackupDate = lastBackup && new Date(lastBackup.createdAt);
  const destination = status?.destination && displayWindowsPath(status.destination);
  const folderName = destination && destination.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1);
  const limitValue = backupLimitDraft ?? String(status?.keepBackups ?? '');
  const hasLimit = backupLimitDraft !== undefined || status?.keepBackups != null;
  const limitNumber = Number(limitValue);
  const validLimit = Number.isInteger(limitNumber) && limitNumber >= 1 && limitNumber <= 999;

  return <section className="desktop-backup-settings" aria-labelledby="desktop-backup-heading">
    <div className="desktop-backup-header">
      <h2 id="desktop-backup-heading">Backup and restore</h2>
      <div className="desktop-backup-controls">
        <button type="button" className="primary" disabled={busy || !status}
          onClick={() => void change({ action: 'create' })}>Back up now</button>
        <button ref={restoreTrigger} type="button" className="text-button desktop-secondary-button" disabled={busy}
          onClick={() => void openRestore()}>Restore</button>
      </div>
    </div>
    {!status && !problem && !busy && <p role="status">Loading backup settings…</p>}
    {status && <>
      <p className="desktop-backup-receipt">
        <span>{lastBackupDate ? <>Last backup: <time dateTime={lastBackupDate.toISOString()}>{backupReceiptDate(lastBackupDate)}</time></>
          : 'No full backup yet.'}</span>
        {folderName && <><span aria-hidden="true">·</span><span>{folderName}</span></>}
      </p>
      <details className="desktop-backup-preferences">
        <summary>Backup settings <ChevronRight aria-hidden="true" size="1em" /></summary>
        <div className="desktop-backup-preference-rows">
          <div className="desktop-backup-row">
            <div>
              <h3>Backup destination</h3>
              {destination ? <code className="desktop-backup-path">{destination}</code> : <p>No folder selected.</p>}
            </div>
            <button type="button" className="text-button desktop-secondary-button" disabled={busy}
              onClick={() => void change({ action: 'choose_destination' })}>{destination ? 'Change folder' : 'Choose folder'}</button>
          </div>
          <div className="desktop-backup-row desktop-backup-schedule">
            <label className="desktop-backup-check"><input type="checkbox" checked={status.daily} disabled={busy || !destination}
              onChange={(event) => void change({ action: 'configure', daily: event.currentTarget.checked })} /> Back up daily</label>
            <p className="quiet">Runs while PlainDo is open.</p>
          </div>
          <div className="desktop-backup-retention">
            <label htmlFor="desktop-backup-retention">Keep backups</label>
            <select id="desktop-backup-retention" value={hasLimit ? 'limit' : 'all'} disabled={busy}
              onChange={(event) => {
                if (event.currentTarget.value === 'limit') setBackupLimitDraft('');
                else if (status.keepBackups == null) { setBackupLimitDraft(undefined); setProblem(''); }
                else void change({ action: 'configure_retention', keepBackups: null });
              }}>
              <option value="all">Keep all</option>
              <option value="limit">Keep the last…</option>
            </select>
            {hasLimit && <>
              <label htmlFor="desktop-backup-retention-count">Number of backups</label>
              <input id="desktop-backup-retention-count" type="number" min="1" max="999" step="1"
                disabled={busy} value={limitValue} onChange={(event) => setBackupLimitDraft(event.currentTarget.value)} />
              <button type="button" className="text-button desktop-secondary-button"
                disabled={busy || !validLimit || limitNumber === status.keepBackups}
                onClick={() => void change({ action: 'configure_retention', keepBackups: limitNumber })}>Save limit</button>
              <p className="quiet">After the next verified backup, removes older verified backups of this collection. Unmanaged copies, exports and recovery copies stay.</p>
            </>}
          </div>
          <p className="quiet">Includes the entire collection and the Local calendar when available.</p>
          <button type="button" className="text-button desktop-backup-utility" disabled={busy}
            onClick={() => void change({ action: 'export_lists' })}>Export lists</button>
        </div>
      </details>
    </>}
    <div className="desktop-backup-warning" role="status">{status?.retentionWarning && <p>{status.retentionWarning}</p>}</div>
    {problem && <p className="error" role="alert">{problem}</p>}
    {!status && problem && <button type="button" className="text-button desktop-secondary-button" disabled={busy}
      onClick={() => void change({ action: 'status' })}>Retry backup settings</button>}
    {(busy || result) && <p role="status">{busy ? 'Working…' : result}</p>}
    {restoring && <RestorePreview history={status?.history ?? (lastBackup ? [lastBackup] : [])} trigger={restoreTrigger.current}
      close={() => setRestoring(false)}
      restored={({ destination, refreshCollection }) => {
        setRestoring(false);
        setResult('Backup restored to ' + displayWindowsPath(destination) + '.');
        if (refreshCollection) onActiveCollectionRestored();
      }} />}
  </section>;
}

const overwritePreviewSize = 3;

function RestorePreview({ history, trigger, close, restored }: {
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
        {backup && plan && <p className="quiet">Backup verified · {backup.files} {backup.files === 1 ? 'file' : 'files'}</p>}
      </div>
      <button type="button" className="text-button desktop-secondary-button" disabled={busy}
        onClick={() => void browse()}>Browse for backup</button>
    </div>
    {backup && <>
      <div className="desktop-backup-row">
        <div><h3>{mode === 'new' ? 'Restore to a new folder' : 'Restore into an existing collection'}</h3>
          <p>{plan ? displayWindowsPath(plan.destination) : mode === 'new' ? 'Choose an empty folder.' : 'Choose the collection folder.'}</p></div>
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
