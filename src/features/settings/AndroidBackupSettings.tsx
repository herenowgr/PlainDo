// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import {
  androidBackupStatus, chooseAndroidBackup, chooseAndroidRestoreDestination, createAndroidBackup,
  resetAndroidRestore, restoreAndroidBackup,
} from '../../platform/androidBackup.ts';
import type { AndroidBackupSummary, AndroidRestoredCollection } from '../../platform/androidBackup.ts';
import { formatDateTime, useTimeFormat } from '../../design/timeFormat.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import { useModalDialog } from '../useModalDialog.ts';

export function AndroidBackupSettings({ collection, backupBlocker, openRestoredCollection }: {
  collection?: string;
  backupBlocker?: () => Promise<string | undefined>;
  openRestoredCollection: (restored: AndroidRestoredCollection) => void | Promise<void>;
}) {
  useTimeFormat();
  const [backup, setBackup] = useState<AndroidBackupSummary | null>();
  const [loading, setLoading] = useState(!!collection);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [restoring, setRestoring] = useState(false);
  const backupInProgress = useRef(false);
  const restoreTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!collection) return;
    let active = true;
    void androidBackupStatus().then(({ lastBackup }) => {
      if (active) setBackup(lastBackup ?? null);
    }, (failure: unknown) => {
      if (active && failure instanceof Error) setProblem(failure.message);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [collection]);

  async function backUp() {
    if (!collection || loading || restoring || backupInProgress.current) return;
    backupInProgress.current = true;
    setSaving(true);
    setProblem('');
    try {
      const blocker = await backupBlocker?.();
      if (blocker) throw new Error(blocker);
      const { backup: created } = await createAndroidBackup(collection);
      if (created) setBackup(created);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'Could not save this backup.');
    } finally {
      backupInProgress.current = false;
      setSaving(false);
    }
  }

  const restore = <button ref={restoreTrigger} type="button" className="text-button" disabled={saving}
    onClick={() => { if (!backupInProgress.current) setRestoring(true); }}>{collection ? 'Restore' : 'Restore from backup'}</button>;
  return <>
    {collection ? <SettingsGroup title="Backup and restore" id="android-backup-title" className="android-backup-settings">
      {(saving || loading || backup !== undefined) && <p role="status">{saving ? 'Saving backup…' : loading ? 'Checking backups…'
        : backup ? <>Last backup · <time dateTime={new Date(backup.createdAt).toISOString()}>{formatDateTime(new Date(backup.createdAt))}</time></>
        : 'No successful backup yet.'}</p>}
      <p>Saves your collection’s lists, checklists and files.</p>
      <div className="record-controls">
        <button type="button" className="primary" disabled={loading || saving || restoring}
          onClick={() => void backUp()}>Back up now</button>
        {restore}
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
    </SettingsGroup> : restore}
    {restoring && <AndroidRestoreDialog trigger={restoreTrigger.current} onboarding={!collection}
      onClose={() => setRestoring(false)} openRestoredCollection={openRestoredCollection} />}
  </>;
}

function AndroidRestoreDialog({ trigger, onboarding, onClose, openRestoredCollection }: {
  trigger: HTMLButtonElement | null;
  onboarding: boolean;
  onClose: () => void;
  openRestoredCollection: (restored: AndroidRestoredCollection) => void | Promise<void>;
}) {
  const dialog = useModalDialog(trigger);
  const operationInProgress = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [backup, setBackup] = useState<AndroidBackupSummary>();
  const [destination, setDestination] = useState<string>();
  const [restored, setRestored] = useState<AndroidRestoredCollection>();

  async function perform(action: () => Promise<void>) {
    if (operationInProgress.current) return;
    operationInProgress.current = true;
    setBusy(true);
    setProblem('');
    try { await action(); }
    catch (failure) { setProblem(failure instanceof Error ? failure.message : 'Could not continue the restore.'); }
    finally {
      operationInProgress.current = false;
      setBusy(false);
    }
  }

  function close() {
    void perform(async () => {
      await resetAndroidRestore().catch(() => undefined);
      onClose();
    });
  }

  useEffect(() => {
    if (!onboarding) return;
    const previous = window.plainDoBack;
    const back = () => {
      dialog.current?.dispatchEvent(new Event('cancel', { cancelable: true }));
      return true;
    };
    window.plainDoBack = back;
    return () => {
      if (window.plainDoBack === back) window.plainDoBack = previous;
    };
  }, [dialog, onboarding]);

  async function selectBackup() {
    await perform(async () => {
      setBackup(undefined);
      setDestination(undefined);
      setBackup((await chooseAndroidBackup()).backup);
    });
  }

  async function selectDestination() {
    await perform(async () => {
      setDestination(undefined);
      setDestination((await chooseAndroidRestoreDestination()).destination);
    });
  }

  async function apply() {
    if (!backup || !destination) return;
    await perform(async () => {
      try { setRestored(await restoreAndroidBackup()); }
      catch (failure) { setDestination(undefined); throw failure; }
    });
  }

  async function openCollection() {
    if (!restored) return;
    await perform(async () => {
      await resetAndroidRestore().catch(() => undefined);
      await openRestoredCollection(restored);
      onClose();
    });
  }

  return <dialog ref={dialog} className="compact-dialog" aria-labelledby="android-restore-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <h2 id="android-restore-title" aria-live="polite">{restored ? 'Collection restored' : 'Restore from backup'}</h2>
    <div className="editor" aria-busy={busy}>
      {restored ? <p role="status"><strong>New collection</strong><br />{restored.destination}</p>
        : <>
          <p>PlainDo creates a collection inside the empty folder you choose. Your current collection stays as it is.</p>
          {backup && <>
            <div className="restore-backup-source">
              <p><strong>{backup.name}</strong><br />{formatDateTime(new Date(backup.createdAt))}
                {backup.scope === 'lists' && <> · Lists only</>}</p>
              <button type="button" className="text-button" disabled={busy}
                onClick={() => void selectBackup()}>Change backup</button>
            </div>
            {backup.localCalendar ? <p>This restores the collection files. Calendar data stays in the backup.</p>
              : backup.scope === 'lists' && <p className="record-editor-warning">Local calendar not included.</p>}
          </>}
        </>}
      {destination && !restored && <p>New collection in <strong>{destination}</strong>.</p>}
      {problem && <p className="error" role="alert" id="restore-problem">{problem}</p>}
      {busy && <p role="status">Working…</p>}
      <div className="record-controls">
        <button type="button" className="text-button" autoFocus data-android-back disabled={busy}
          onClick={close}>{restored ? 'Done' : 'Cancel'}</button>
        {restored ? <button type="button" className="primary" disabled={busy}
          onClick={() => void openCollection()}>Open collection</button>
          : <button type="button" className="primary" disabled={busy}
            aria-describedby={problem ? 'restore-problem' : undefined}
            onClick={() => void (!backup ? selectBackup() : destination ? apply() : selectDestination())}>
            {!backup ? 'Choose backup' : destination ? 'Restore' : 'Choose empty folder'}
          </button>}
      </div>
    </div>
  </dialog>;
}
