// SPDX-License-Identifier: MIT
import { ExternalLink } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { checkUpdateInstall, clearInstallNote, downloadUpdate, finishedUpdate, installState, installUpdate, openUpdateDownload, watchInstallState } from '../../platform/appInstall.ts';
import { toolbarUpdateVersion, useAppUpdate } from '../../platform/appUpdate.ts';

export function useUpdateButton(surface: 'toolbar' | 'settings' | 'android' = 'toolbar', offer?: string | null) {
  const updates = useAppUpdate();
  const { installs, step, percent, note, version: pending } = useSyncExternalStore(watchInstallState, installState);
  const toolbarVersion = toolbarUpdateVersion(updates, step !== 'available');
  const version = step !== 'available' && surface !== 'android' ? pending
    : surface === 'settings' ? offer : surface === 'toolbar' ? toolbarVersion : undefined;
  useEffect(() => {
    if (version) checkUpdateInstall(version);
  }, [version]);
  useEffect(() => {
    if (!note || surface !== 'toolbar') return;
    const timer = window.setTimeout(clearInstallNote, 8000);
    return () => window.clearTimeout(timer);
  }, [note, surface]);
  if (!version || pending !== version || installs === undefined) return null;
  if (!installs) return { version, note, label: 'Download', external: true,
    run: () => openUpdateDownload(version) };
  if (step === 'downloading') return { version, note, label: `Downloading ${percent}%` };
  if (step === 'starting') return { version, note, label: 'Restarting…' };
  return step === 'ready' ? { version, note, label: 'Restart to update', run: () => {
    if (installState().step === 'ready') void installUpdate();
  } } : { version, note, label: 'Update', run: () => {
    if (installState().step === 'available' && installState().installs) void downloadUpdate(version);
  } };
}

// Read once at startup, so a remounted toolbar still shows it and a later one does not.
let finished: string | null | undefined;

export function UpdateButton() {
  const update = useUpdateButton();
  const [updated, setUpdated] = useState(() => finished === undefined ? finished = finishedUpdate() : finished);
  useEffect(() => {
    if (!updated) return;
    const timer = window.setTimeout(() => { finished = null; setUpdated(null); }, 8000);
    return () => window.clearTimeout(timer);
  }, [updated]);
  const note = update?.note || (updated ? `Updated to ${updated}` : '');
  return <>
    <span className="desktop-update-note" role="status">{note}</span>
    {update && <button type="button" className={update.run ? 'desktop-update-button' : 'desktop-update-progress'}
      title={`New version ${update.version}`} aria-disabled={!update.run || undefined} onClick={update.run}>
      {update.label}{update.external && <ExternalLink aria-hidden size="1em" />}
    </button>}
  </>;
}
