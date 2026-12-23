// SPDX-License-Identifier: MIT
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { openExternalLink } from '../../platform/androidApp.ts';
import { checkAppUpdate, downloadPage, saveAutomaticUpdateCheck, useAppUpdate } from '../../platform/appUpdate.ts';
import './version-settings.css';

const messages = {
  idle: '',
  checking: 'Checking for updates…',
  current: 'Your version is up to date',
  failed: 'Could not check for updates. Try again.',
  unopened: 'Could not open the download page. Try again.',
};

/** Desktop Settings → Setup. The update itself is in the toolbar. */
export function InstalledVersion({ version }: { version: string }) {
  return <p className="version-settings">PlainDo {version}</p>;
}

/** The end of Android Settings. */
export function VersionSettings({ version }: { version: string }) {
  const [status, setStatus] = useState<keyof typeof messages>('idle');
  const available = useAppUpdate().result?.version;

  async function checkForUpdates() {
    setStatus('checking');
    try {
      setStatus(await checkAppUpdate() === null ? 'current' : 'idle');
    } catch {
      setStatus('failed');
    }
  }

  return <section className="version-settings" aria-label="App version">
    <div className="version-settings-row">
      <span>PlainDo {version}</span>
      {available ? <button type="button" className="version-settings-button" onClick={() => {
        setStatus('idle');
        void openExternalLink(downloadPage).catch(() => setStatus('unopened'));
      }}>Download <ExternalLink aria-hidden size="1em" /></button>
        : <button type="button" className="version-settings-button" disabled={status === 'checking'}
          onClick={() => void checkForUpdates()}>Check for updates</button>}
    </div>
    <p className="version-settings-status" data-update-state={available && status !== 'unopened' ? 'available' : status} role="status">
      {available && status !== 'unopened' ? `New version available: ${available}` : messages[status]}
    </p>
  </section>;
}

/** Settings → Privacy: whether PlainDo asks GitHub by itself. */
export function UpdateCheckSettings({ desktop }: { desktop: boolean }) {
  const { automatic } = useAppUpdate();
  const [problem, setProblem] = useState(false);
  return <div className={desktop ? 'update-check-settings desktop-update-check' : 'update-check-settings'}>
    <label>
      <span>Look for new versions<small>Once a day, PlainDo asks GitHub for its latest version.</small></span>
      <input type="checkbox" checked={automatic} onChange={(event) => {
        setProblem(false);
        try { saveAutomaticUpdateCheck(event.currentTarget.checked); } catch { setProblem(true); }
      }} />
    </label>
    {problem && <p className="error" role="alert">The setting could not be saved.</p>}
  </div>;
}
