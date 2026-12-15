// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { CalendarDays, ChevronRight, CircleHelp, ClipboardCheck, FolderOpen, Settings, Tag } from 'lucide-react';

export type DesktopSetting = 'Storage' | 'Calendar' | 'Contexts' | 'Appearance';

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
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (isTauri()) void invoke<number>('capture_shortcut_status').then((status) => setUnavailable(status === 2)).catch(() => undefined);
  }, []);
  const groups = [
    { title: 'Collection', rows: [{ label: 'Storage', icon: FolderOpen, value: folder }, { label: 'Calendar', icon: CalendarDays, value: calendars }] },
    { title: 'Workflow', rows: [{ label: 'Contexts', icon: Tag, value: `${contexts} ${contexts === 1 ? 'context' : 'contexts'}` }, { label: 'Weekly Review', icon: ClipboardCheck, value: schedule }] },
    { title: 'App', rows: [{ label: 'Appearance', icon: Settings, value: appearance }, { label: 'Help', icon: CircleHelp }] },
  ] as const;
  return <div className="desktop-settings-groups">
    {unavailable && <p role="status">Windows could not register Ctrl+Shift+Space for Quick capture.</p>}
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
