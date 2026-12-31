// SPDX-License-Identifier: MIT
import { desktopAdapter, isWindows } from '../../platform/windows.ts';
import { Bell, CalendarDays, ClipboardCheck, FolderOpen, Puzzle, RefreshCw, Settings, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { openQuickCapture, setCaptureShortcut, useCaptureShortcut } from './captureShortcut.ts';

export type DesktopSetting = 'Storage' | 'Calendar' | 'Add-ons' | 'Contexts' | 'Lists' | 'Reminders' | 'Appearance' | 'Privacy' | 'Updates' | 'Setup';

const categories = {
  Storage: FolderOpen,
  Calendar: CalendarDays,
  Lists: ClipboardCheck,
  Reminders: Bell,
  Appearance: Settings,
  Privacy: ShieldCheck,
  Updates: RefreshCw,
  'Add-ons': Puzzle,
  Setup: Settings,
} satisfies Record<Exclude<DesktopSetting, 'Contexts'>, typeof Settings>;

// @design-system FC-37351
export function DesktopSettingsCategories({ active, open }: { active: DesktopSetting; open: (section: DesktopSetting) => void }) {
  return <nav className="desktop-settings-categories" aria-label="Settings categories">
    {(Object.keys(categories) as (keyof typeof categories)[]).map((section) => {
      if (section === 'Reminders' && !desktopAdapter?.reminders) return null;
      if (section === 'Updates' && !desktopAdapter?.updates) return null;
      const Icon = categories[section];
      return <button key={section} type="button" className="desktop-nav-link" aria-current={section === active ? 'page' : undefined}
        onClick={() => { if (section !== active) open(section); }}>
        <span><Icon aria-hidden size="1.05em" />{section}</span>
      </button>;
    })}
  </nav>;
}

export function DesktopSetupSettings({ setup, children }: {
  children: ReactNode;
  setup?: (reset: boolean, trigger: HTMLButtonElement) => void;
}) {
  if (!setup) return <><p>Setup is available in the Windows app.</p>{children}</>;
  return <>
    <div className="desktop-preference-row">
      <div><h3>Current setup</h3><p>Review the current folder and calendar setup.</p></div>
      <button type="button" className="text-button desktop-secondary-button" onClick={(event) => setup(false, event.currentTarget)}>Review setup</button>
    </div>
    {children}
    <div className="desktop-preference-row">
      <div><h3>Start setup again</h3><p>Reset the folder and calendar selections. Your files, calendar events, and saved accounts are kept.</p></div>
      <button type="button" className="text-button desktop-secondary-button" onClick={(event) => setup(true, event.currentTarget)}>Start again</button>
    </div>
  </>;
}

export function CaptureShortcutSettings() {
  const shortcut = useCaptureShortcut();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  function record(event: KeyboardEvent<HTMLInputElement>) {
    if (['Tab', 'Escape', 'Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat) return;
    const key = event.key === ' ' ? 'Space' : event.key.toUpperCase();
    if (event.metaKey || event.getModifierState('AltGraph') || !(event.ctrlKey || event.altKey) ||
        (key !== 'Space' && !/^[A-Z0-9]$/u.test(key))) {
      setProblem('Use Ctrl or Alt with a letter, number or Space. Shift is optional.');
      return;
    }
    setDraft([event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+'));
    setProblem('');
  }

  async function save() {
    setBusy(true);
    setProblem('');
    try {
      shortcut.setStatus(await setCaptureShortcut(draft));
      setDraft('');
    } catch (error) {
      setProblem(typeof error === 'string' ? error : 'Could not change the shortcut. Try again.');
    } finally { setBusy(false); }
  }

  return <section className="desktop-settings-group" aria-labelledby="capture-shortcut-heading">
    <h3 id="capture-shortcut-heading">Quick Capture</h3>
    <div className="editor">
      <p role="status">{shortcut.activeLabel && 'Active shortcut: '}{shortcut.label}</p>
      {shortcut.unavailable && <p>{isWindows ? 'Windows' : 'PlainDo'} could not register the saved shortcut.</p>}
      <label>New shortcut
        <input readOnly value={draft} placeholder="Press a shortcut" onKeyDown={record}
          disabled={!shortcut.available || busy} aria-describedby="capture-shortcut-hint" />
      </label>
      <p id="capture-shortcut-hint">Use Ctrl or Alt with a letter, number or Space. Shift is optional.</p>
      <div className="record-controls">
        <button type="button" className="primary" disabled={!shortcut.available || busy || !draft || draft === shortcut.activeLabel}
          onClick={() => void save()}>{busy ? 'Saving…' : 'Save shortcut'}</button>
        <button type="button" className="text-button desktop-secondary-button" disabled={!shortcut.native}
          onClick={() => void openQuickCapture().catch(() => setProblem('Could not open Quick Capture. Try again.'))}>Try Quick Capture</button>
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
    </div>
  </section>;
}
