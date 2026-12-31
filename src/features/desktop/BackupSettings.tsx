// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatClock, formatDateTime, useTimeFormat } from '../../design/timeFormat.ts';
import { localCalendarInstallationId } from '../../platform/localCalendar.ts';
import { backupCommand } from '../../platform/windowsBackup.ts';
import type { BackupStatus, SettingsAction } from '../../platform/windowsBackup.ts';
import { displayWindowsPath, problemText } from './backupPresentation.ts';
import { RestorePreview } from './RestorePreview.tsx';
import './backup-settings.css';

function backupReceiptDate(date: Date) {
  if (date.toDateString() === new Date().toDateString()) return `today, ${formatClock(date)}`;
  return formatDateTime(date);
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
      <p className="quiet">Includes the entire collection and the Local calendar when available.</p>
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
            <label className="desktop-backup-check">Back up daily<input type="checkbox" role="switch" aria-describedby="daily-backup-help" checked={status.daily} disabled={busy || !destination}
              onChange={(event) => void change({ action: 'configure', daily: event.currentTarget.checked })} /></label>
            <p id="daily-backup-help" className="quiet">Runs while PlainDo is open.</p>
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
