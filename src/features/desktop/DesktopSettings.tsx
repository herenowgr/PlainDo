// SPDX-License-Identifier: MIT
import { Bell, CalendarDays, ClipboardCheck, FolderOpen, Puzzle, Settings, ShieldCheck, Tag } from 'lucide-react';
import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { openQuickCapture, setCaptureShortcut, useCaptureShortcut } from './captureShortcut.ts';

export type DesktopSetting = 'Storage' | 'Calendar' | 'Add-ons' | 'Contexts' | 'Weekly Review' | 'Reminders' | 'Appearance' | 'Privacy' | 'Setup';

const categories = {
  Storage: FolderOpen,
  Calendar: CalendarDays,
  Contexts: Tag,
  'Weekly Review': ClipboardCheck,
  Reminders: Bell,
  Appearance: Settings,
  Privacy: ShieldCheck,
  'Add-ons': Puzzle,
  Setup: Settings,
} satisfies Record<DesktopSetting, typeof Settings>;

// @design-system FC-37351
export function DesktopSettingsCategories({ active, open }: { active: DesktopSetting; open: (section: DesktopSetting) => void }) {
  return <nav className="desktop-settings-categories" aria-label="Settings categories">
    {(Object.keys(categories) as DesktopSetting[]).map((section) => {
      const Icon = categories[section];
      return <button key={section} type="button" className="desktop-nav-link" aria-current={section === active ? 'page' : undefined}
        onClick={() => { if (section !== active) open(section); }}>
        <span><Icon aria-hidden size="1.05em" />{section}</span>
      </button>;
    })}
  </nav>;
}

export function DesktopSetupSettings({ setup }: {
  setup?: (reset: boolean, trigger: HTMLButtonElement) => void;
}) {
  if (!setup) return <p>Setup is available in the Windows app.</p>;
  return <>
    <div className="desktop-preference-row">
      <div><h3>Run setup wizard</h3><p>Review the current folder and calendar setup.</p></div>
      <button type="button" className="text-button desktop-secondary-button" onClick={(event) => setup(false, event.currentTarget)}>Run wizard</button>
    </div>
    <div className="desktop-preference-row">
      <div><h3>Reset first-run setup</h3><p>Start the wizard with fresh choices. Your files, calendar events, and saved accounts are kept.</p></div>
      <button type="button" className="text-button desktop-secondary-button" onClick={(event) => setup(true, event.currentTarget)}>Reset setup</button>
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
      <p role="status">Active shortcut: {shortcut.label}</p>
      {shortcut.unavailable && <p>Windows could not register the saved shortcut.</p>}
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
