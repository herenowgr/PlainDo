// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, ChevronRight, Eye, Layers, Tag, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { recordDragType } from './DesktopMove.tsx';
import './desktop.css';

export type DesktopDestination = {
  label: string;
  icon?: LucideIcon;
  current?: boolean;
  disabled?: boolean;
  count?: number;
  open: () => void;
  move?: { accepts: () => boolean; drop: () => void };
};

function NavButton({ label, icon: Icon, current, disabled, count, open, move }: DesktopDestination) {
  const [over, setOver] = useState(false);
  return <button type="button" className="desktop-nav-link" aria-current={current ? 'page' : undefined} disabled={disabled} onClick={open}
    data-drop-over={over || undefined} onDragOver={move && ((event) => {
      if (!event.dataTransfer.types.includes(recordDragType) || !move.accepts()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setOver(true);
    })} onDragLeave={move && ((event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false);
    })} onDrop={move && ((event) => {
      setOver(false);
      if (!event.dataTransfer.types.includes(recordDragType) || !move.accepts()) return;
      event.preventDefault();
      move.drop();
    })}>
    <span>{Icon && <Icon aria-hidden size="1.05em" />}{label}</span>
    {count !== undefined && <small>{count}</small>}
  </button>;
}

export function DesktopFrame({ lists, listGroup, contexts, settings, help, views, calendar, editor, review, children }: {
  lists: DesktopDestination[];
  contexts?: DesktopDestination[];
  listGroup?: DesktopDestination[];
  editor?: ReactNode;
  review?: ReactNode;
  settings?: DesktopDestination;
  help?: DesktopDestination;
  views?: { active: boolean; disabled?: boolean; toggle: () => void };
  calendar?: { open: boolean; mainOpen: boolean; toggle: () => void; openInMain: () => void; body: ReactNode };
  children: ReactNode;
}) {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const change = () => setNarrow(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const showCalendar = !narrow && !editor && !review && !!calendar?.open;
  return <div className="desktop-frame">
    <header className="desktop-bar">
      <span>PlainDo</span>
      <div className="desktop-tools">
        {views && <button type="button" className="desktop-icon-button" aria-label="My Views" title="My Views"
          aria-pressed={views.active} disabled={views.disabled} onClick={views.toggle}>
          <Eye aria-hidden size="1.15em" />
        </button>}
        {calendar && !(narrow && calendar.mainOpen) && <button type="button" className="desktop-icon-button" aria-label="Calendar" title="Calendar"
          aria-expanded={narrow ? undefined : showCalendar} aria-controls={narrow ? undefined : 'desktop-calendar'}
          onClick={narrow ? calendar.openInMain : calendar.toggle}>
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
          {listGroup && <details className="desktop-list-group">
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
            <button type="button" className="desktop-icon-button" aria-label="Close calendar" title="Close calendar" onClick={calendar.toggle}>
              <X aria-hidden size="1.15em" />
            </button>
          </div>
          {calendar.body}
        </>}
      </aside>
    </div>
  </div>;
}
