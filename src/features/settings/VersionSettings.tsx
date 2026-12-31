// SPDX-License-Identifier: MIT
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { formatClock, useTimeFormat } from '../../design/timeFormat.ts';
import { openExternalLink } from '../../platform/androidApp.ts';
import { automaticUpdateLabel, checkAppUpdate, releasePage, saveAutomaticUpdateCheck, useAppUpdate } from '../../platform/appUpdate.ts';
import { useNow } from '../calendar/useNow.ts';
import { useUpdateButton } from '../desktop/UpdateButton.tsx';
import './version-settings.css';

function lastChecked(checkedAt: number | undefined, now: Date) {
  if (checkedAt === undefined) return '';
  const date = new Date(checkedAt);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return `Last checked today, ${formatClock(date)}`;
  if (date.toDateString() === yesterday.toDateString()) return `Last checked yesterday, ${formatClock(date)}`;
  return `Last checked ${date.toLocaleDateString(undefined, { dateStyle: 'short' })}`;
}

export function VersionSettings({ version, desktop = false }: { version: string; desktop?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'checking' | 'current' | 'available' | 'failed'>('idle');
  const [openProblem, setOpenProblem] = useState<'download' | 'release'>();
  const { automatic, result } = useAppUpdate();
  // With automatic checks off, reopening Settings lets the user check again even if a cached release was retired.
  const offer = automatic || status === 'available' ? result?.version : undefined;
  const update = useUpdateButton(desktop ? 'settings' : 'android', offer);
  const available = update?.version ?? offer;
  const now = useNow();
  useTimeFormat();

  async function checkForUpdates() {
    setStatus('checking');
    try {
      setStatus(await checkAppUpdate() === null ? 'current' : 'available');
    } catch {
      setStatus('failed');
    }
  }

  function open(url: string, page: 'download' | 'release') {
    setOpenProblem(undefined);
    void openExternalLink(url).catch(() => setOpenProblem(page));
  }

  const action = available
    ? desktop && !update?.external ? update : { label: openProblem === 'download' ? 'Try again' : 'Download', external: true, run: () => open(releasePage(available), 'download') }
    : { label: status === 'failed' ? 'Try again' : 'Check for updates', external: false,
      run: status === 'checking' ? undefined : checkForUpdates };
  const message = available ? `Version ${available} is available`
    : status === 'checking' ? 'Checking...'
      : status === 'failed' ? "Couldn't check for updates"
        : status === 'current' ? 'PlainDo is up to date' : '';
  const checked = lastChecked(result?.checkedAt, now);
  const release = available ? releasePage(available) : undefined;

  return <section className="version-settings" aria-label="App version" data-desktop={desktop || undefined}>
    <div>
      PlainDo {version}
      <div className="version-settings-status">
        <span role="status" className={status === 'failed' && !available ? 'error' : undefined} data-available={available ? true : undefined}>{message}</span>
        {release && <> <a href={release} onClick={(event) => {
          event.preventDefault();
          open(release, 'release');
        }}>What's new</a></>}
        {checked && <div>{checked}</div>}
        {available && openProblem && <div className="error" role="alert">Could not open the {openProblem} page.</div>}
      </div>
    </div>
    <button type="button" className={desktop ? 'text-button desktop-secondary-button' : 'version-settings-button'}
      aria-disabled={!action?.run || undefined} onClick={action?.run}>
      {action?.label ?? 'Update'}
      {action?.external && <ExternalLink aria-hidden size="1em" />}
    </button>
  </section>;
}

/** Settings: whether PlainDo asks GitHub by itself. */
export function UpdateCheckSettings({ desktop }: { desktop: boolean }) {
  const { automatic } = useAppUpdate();
  const [problem, setProblem] = useState(false);
  return <div className={desktop ? 'update-check-settings desktop-update-check' : 'update-check-settings'}>
    <label>
      <span>{automaticUpdateLabel}</span>
      <input type="checkbox" role="switch" checked={automatic} onChange={(event) => {
        setProblem(false);
        try { saveAutomaticUpdateCheck(event.currentTarget.checked); } catch { setProblem(true); }
      }} />
    </label>
    {problem && <p className="error" role="alert">The setting could not be saved.</p>}
  </div>;
}
