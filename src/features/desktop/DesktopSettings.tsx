// SPDX-License-Identifier: MIT
import { CalendarDays, ChevronRight, CircleHelp, ClipboardCheck, FolderOpen, Settings, Tag } from 'lucide-react';
import { captureShortcutLabel, useCaptureShortcut } from './captureShortcut.ts';

export type DesktopSetting = 'Storage' | 'Calendar' | 'Contexts' | 'Appearance';

const categories = {
  Storage: FolderOpen,
  Calendar: CalendarDays,
  Contexts: Tag,
  Appearance: Settings,
} satisfies Record<DesktopSetting, typeof Settings>;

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

export function DesktopSettings({ folder, calendars, contexts, schedule, appearance, collectionReady = true, open, setup }: {
  folder?: string;
  calendars: string;
  contexts: number;
  schedule?: string;
  appearance: string;
  collectionReady?: boolean;
  open: (page: DesktopSetting | 'Weekly Review' | 'Help') => void;
  setup?: (reset: boolean, trigger: HTMLButtonElement) => void;
}) {
  const shortcut = useCaptureShortcut();
  const groups = [
    { title: 'Collection', rows: [{ label: 'Storage', icon: categories.Storage, value: folder }, { label: 'Calendar', icon: categories.Calendar, value: calendars }] },
    { title: 'Workflow', rows: [{ label: 'Contexts', icon: categories.Contexts, value: `${contexts} ${contexts === 1 ? 'context' : 'contexts'}` }, { label: 'Weekly Review', icon: ClipboardCheck, value: schedule }] },
    { title: 'App', rows: [{ label: 'Appearance', icon: categories.Appearance, value: appearance }, { label: 'Help', icon: CircleHelp }] },
  ] as const;
  return <div className="desktop-settings-groups">
    <p role="status">Quick Capture · {shortcut.label}</p>
    {shortcut.unavailable && <p>Windows could not register {captureShortcutLabel}.</p>}
    {groups.filter(({ title }) => collectionReady || title !== 'Workflow').map(({ title, rows }) => <section key={title} className="desktop-settings-group">
      <h2>{title}</h2>
      <div className="desktop-settings-card">
        {rows.map((entry) => <button key={entry.label} type="button" className="list-link" onClick={() => open(entry.label)}>
          <span className="list-name"><entry.icon aria-hidden size="1.05em" />{entry.label}</span>
          <span className="desktop-settings-value">{'value' in entry && <small>{entry.value}</small>}<ChevronRight aria-hidden size="1em" /></span>
        </button>)}
      </div>
    </section>)}
    {setup && <section className="desktop-settings-group">
      <h2>Setup</h2>
      <div className="desktop-settings-card">
        <button type="button" className="list-link" onClick={(event) => setup(false, event.currentTarget)}>
          <span className="list-name"><Settings aria-hidden size="1.05em" />Run setup wizard</span><ChevronRight aria-hidden size="1em" />
        </button>
        <button type="button" className="list-link" onClick={(event) => setup(true, event.currentTarget)}>
          <span className="list-name"><Settings aria-hidden size="1.05em" />Reset first-run setup</span><ChevronRight aria-hidden size="1em" />
        </button>
      </div>
    </section>}
  </div>;
}
