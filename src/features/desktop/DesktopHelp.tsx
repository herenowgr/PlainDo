// SPDX-License-Identifier: MIT
import { desktopAdapter } from '../../platform/windows.ts';
import { isTauri } from '@tauri-apps/api/core';
import { useState } from 'react';
import { BackButton } from '../../design/BackButton.tsx';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { HelpTopics } from '../help/Help.tsx';
import { openQuickCapture, useCaptureShortcut } from './captureShortcut.ts';

export function DesktopHelp({ storage, backLabel, onBack }: {
  storage?: StorageProvider; backLabel: string; onBack: () => void;
}) {
  const shortcut = useCaptureShortcut();
  const [problem, setProblem] = useState('');

  async function tryCapture() {
    setProblem('');
    if (!isTauri()) {
      setProblem('Quick Capture opens in the desktop app.');
      return;
    }
    try { await openQuickCapture(); }
    catch { setProblem('Could not open Quick Capture. Try again.'); }
  }

  return <section className="desktop-help" aria-labelledby="help-heading">
    <header className="page-header">
      <BackButton data-android-back onClick={onBack}>{backLabel}</BackButton>
      <h1 id="help-heading" tabIndex={-1}>Help</h1>
    </header>
    <HelpTopics desktop storage={storage} capture={desktopAdapter?.capture && <div>
      <div className="help-capture">
        <span>Quick Capture <kbd>{shortcut.label}</kbd></span>
        <button type="button" className="text-button" onClick={() => void tryCapture()}>Try Quick Capture</button>
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
    </div>} />
  </section>;
}
