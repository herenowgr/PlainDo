// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, ChevronRight, Eye, Layers, Tag } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CollectionFile } from '../../core/models/document.ts';
import './desktop.css';

export type DesktopDestination = {
  label: string;
  icon?: LucideIcon;
  current?: boolean;
  disabled?: boolean;
  count?: number;
  open: () => void;
  dropList?: CollectionFile;
};

function NavButton({ label, icon: Icon, current, disabled, count, open, dropList }: DesktopDestination) {
  return <button type="button" className="desktop-nav-link" aria-current={current ? 'page' : undefined} disabled={disabled} onClick={open}
    data-record-drop-list={dropList}>
    <span>{Icon && <Icon aria-hidden size="1.05em" />}{label}</span>
    {count !== undefined && <small>{count}</small>}
  </button>;
}

export function useNarrowDesktop() {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const change = () => setNarrow(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return narrow;
}

export function DesktopFrame({ narrow, lists, listGroup, contexts, settings, help, views, calendar, editor, review, children }: {
  narrow: boolean;
  lists: DesktopDestination[];
  contexts?: DesktopDestination[];
  listGroup?: DesktopDestination[];
  editor?: ReactNode;
  review?: ReactNode;
  settings?: DesktopDestination;
  help?: DesktopDestination;
  views?: { active: boolean; disabled?: boolean; toggle: () => void };
  calendar?: { open: boolean; mainOpen: boolean; toggle: () => void; toggleMain: () => void; body: ReactNode };
  children: ReactNode;
}) {
  const calendarInWorkspace = narrow || !!review;
  const showCalendar = !narrow && !editor && !review && !!calendar?.open;
  const calendarAction = calendarInWorkspace
    ? calendar?.mainOpen ? 'Back to previous view' : 'Open calendars'
    : showCalendar ? 'Hide calendar pane' : 'Show calendar pane';
  return <div className="desktop-frame">
    <header className="desktop-bar">
      <span>PlainDo</span>
      <div id="desktop-calendar-notice" />
      <div className="desktop-tools">
        {views && <button type="button" className="desktop-icon-button" aria-label="My Views" title="My Views"
          aria-pressed={views.active} disabled={views.disabled} onClick={views.toggle}>
          <Eye aria-hidden size="1.15em" />
        </button>}
        {calendar && (!calendar.mainOpen || review) && <button type="button" className="desktop-icon-button"
          aria-label={calendarAction} title={calendarAction}
          aria-expanded={calendarInWorkspace ? undefined : showCalendar} aria-controls={calendarInWorkspace ? undefined : 'desktop-calendar'}
          onClick={calendarInWorkspace ? calendar.toggleMain : calendar.toggle}>
          <CalendarDays aria-hidden size="1.15em" />
        </button>}
      </div>
    </header>
    <div className="desktop-workspace">
      <nav className="desktop-nav" aria-label="PlainDo navigation">
        <div className="desktop-nav-lists">
          {lists.map((item) => <NavButton key={item.label} {...item} />)}
          {contexts && <details className="desktop-contexts">
            <summary><span><Tag aria-hidden size="1.05em" />Contexts</span><ChevronRight aria-hidden size="1em" /></summary>
            {contexts.length ? contexts.map((item) => <NavButton key={item.label} {...item} />)
              : <p className="desktop-nav-empty">No contexts yet</p>}
          </details>}
          {listGroup && <details className="desktop-list-group" data-record-drop-group>
            <summary><span><Layers aria-hidden size="1.05em" />GTD Lists</span><ChevronRight aria-hidden size="1em" /></summary>
            {listGroup.map((item) => <NavButton key={item.label} {...item} />)}
          </details>}
        </div>
        {(settings || help) && <div className="desktop-nav-settings">
          {settings && <NavButton {...settings} />}
          {help && <NavButton {...help} />}
        </div>}
      </nav>
      {children}
      <aside className="desktop-editor desktop-event-editor" id="desktop-event-editor" aria-label="Event editor" />
      {review && <aside className="desktop-review" aria-label="Weekly Review checklist">{review}</aside>}
      {editor && <aside className="desktop-editor" aria-label="Editor">{editor}</aside>}
      <aside className="desktop-calendar" id="desktop-calendar" aria-labelledby="desktop-calendar-heading" hidden={!showCalendar}>
        {showCalendar && calendar && <>
          <div className="desktop-calendar-title">
            <h2 id="desktop-calendar-heading"><CalendarDays aria-hidden size="1em" /> Calendar</h2>
          </div>
          {calendar.body}
        </>}
      </aside>
    </div>
  </div>;
}
