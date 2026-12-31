// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { CalendarDays, ChevronRight, CircleHelp, Eye, Layers, Lock, Plus, Settings, Tag } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CollectionFile } from '../../core/models/document.ts';
import { DesktopEventDraft } from '../../design/UnsavedChanges.tsx';
import { desktopAdapter } from '../../platform/windows.ts';
import type { ContextActionsProps, ContextEntry } from '../settings/ContextActions.tsx';
import { useContextMenu } from './ContextMenu.tsx';
import { UpdateButton } from './UpdateButton.tsx';
import './desktop.css';

export type DesktopDestination = {
  label: string;
  icon?: LucideIcon;
  current?: boolean;
  disabled?: boolean;
  count?: number;
  open: () => void;
  dropList?: CollectionFile;
  /** A list that accepts calendar events only, for a derived view such as Next Actions. */
  eventDropList?: CollectionFile;
};

function NavButton({ label, icon: Icon, current, disabled, count, open, dropList, eventDropList, onContextMenu }: DesktopDestination & {
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
}) {
  return <button type="button" className="desktop-nav-link" aria-current={current ? 'page' : undefined} disabled={disabled} onClick={open}
    onContextMenu={onContextMenu} data-record-drop-list={dropList} data-event-drop-list={eventDropList}>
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

// @design-system FC-12722
// @design-system FC-20298
export function DesktopFrame({ narrow, lists, listGroup, contexts, contextActions, lock, settings, help, views, calendar, editor, review, undoNotice, children }: {
  narrow: boolean;
  lists: DesktopDestination[];
  contexts?: (DesktopDestination & { context: ContextEntry })[];
  contextActions: ContextActionsProps & { onManage: () => void };
  listGroup?: DesktopDestination[];
  editor?: ReactNode;
  review?: ReactNode;
  undoNotice?: ReactNode;
  /** App Lock's Lock now action, shown in the toolbar while App Lock is on. */
  lock?: DesktopDestination;
  settings?: DesktopDestination;
  help?: { current: boolean; open: () => void };
  views?: { active: boolean; disabled?: boolean; toggle: () => void };
  calendar?: {
    open: boolean; mainOpen: boolean; toggle: () => void; toggleMain: () => void; body: ReactNode;
    eventEditor?: ReactNode;
    newEvent?: (trigger: HTMLButtonElement) => void;
  };
  children: ReactNode;
}) {
  const contextsSummary = useRef<HTMLElement>(null);
  const eventEditorPane = useRef<HTMLElement>(null);
  const contextMenu = useContextMenu({ ...contextActions, fallbackFocus: () => contextsSummary.current?.focus({ preventScroll: true }) });
  const SettingsIcon = settings?.icon ?? Settings;
  const LockIcon = lock?.icon ?? Lock;
  const calendarInWorkspace = narrow || !!review;
  const calendarOpen = !narrow && !editor && !review && !!calendar?.open;
  const editingEvent = calendarOpen && !!calendar?.eventEditor;
  const showCalendar = calendarOpen && !editingEvent;
  useEffect(() => {
    if (editingEvent) eventEditorPane.current?.querySelector<HTMLElement>('input:not([type="hidden"]), [data-android-back]')?.focus();
  }, [editingEvent]);
  // Keep the selected day and the event focus target while the editor covers the pane.
  const keepCalendarMounted = calendarOpen || (!narrow && !!editor && !!calendar?.open);
  const calendarAction = calendarInWorkspace
    ? calendar?.mainOpen ? 'Back to previous view' : 'Open calendars'
    : editingEvent ? 'Back to calendar pane' : showCalendar ? 'Hide calendar pane' : 'Show calendar pane';
  return <div className="desktop-frame">
    <header className="desktop-bar">
      <div className="desktop-notices">
        {undoNotice}
        <div id="desktop-calendar-notice" />
      </div>
      <div className="desktop-tools">
        {desktopAdapter?.updates && <UpdateButton />}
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
        {lock && <button type="button" className="desktop-icon-button" aria-label={lock.label} title={lock.label} onClick={lock.open}>
          <LockIcon aria-hidden size="1.15em" />
        </button>}
        {settings && <button type="button" className="desktop-icon-button" aria-label={settings.label} title={settings.label}
          aria-current={settings.current ? 'page' : undefined} disabled={settings.disabled} onClick={settings.open}>
          <SettingsIcon aria-hidden size="1.15em" />
        </button>}
        {help && <button type="button" className="desktop-icon-button" aria-label="Help" title="Help"
          aria-current={help.current ? 'page' : undefined} onClick={help.open}>
          <CircleHelp aria-hidden size="1.15em" />
        </button>}
      </div>
    </header>
    <div className="desktop-workspace">
      <nav className="desktop-nav" aria-label="PlainDo navigation">
        <div className="desktop-nav-lists">
          {lists.map((item) => <NavButton key={item.label} {...item} />)}
          {contexts && <details className="desktop-contexts">
            <summary ref={contextsSummary}><span><Tag aria-hidden size="1.05em" />Contexts</span><ChevronRight aria-hidden size="1em" /></summary>
            {contexts.length ? contexts.map((item) => <NavButton key={item.label} {...item}
              onContextMenu={(event) => contextMenu.open(event, item.context)} />)
              : <p className="desktop-nav-empty">No contexts yet</p>}
            {contextMenu.menu}
          </details>}
          {listGroup && <details className="desktop-list-group" data-record-drop-group>
            <summary><span><Layers aria-hidden size="1.05em" />GTD Lists</span><ChevronRight aria-hidden size="1em" /></summary>
            {listGroup.map((item) => <NavButton key={item.label} {...item} />)}
          </details>}
        </div>
      </nav>
      {children}
      <aside ref={eventEditorPane} className="desktop-editor desktop-event-editor" id="desktop-event-editor" aria-label="Event editor"
        onKeyDown={(event) => {
          if (!editingEvent || event.key !== 'Escape' || event.defaultPrevented ||
            !event.currentTarget.contains(event.target as Node)) return;
          const back = event.currentTarget.querySelector<HTMLButtonElement>('[data-android-back]:not(:disabled)');
          if (back) { event.preventDefault(); back.click(); }
        }}>{editingEvent && <DesktopEventDraft.Provider value>{calendar?.eventEditor}</DesktopEventDraft.Provider>}</aside>
      {review && <aside className="desktop-review" aria-label="Weekly Review checklist">{review}</aside>}
      {editor && <aside className="desktop-editor" aria-label="Editor">{editor}</aside>}
      <aside className="desktop-calendar" id="desktop-calendar" aria-labelledby="desktop-calendar-heading" hidden={!showCalendar}>
        {keepCalendarMounted && calendar && <>
          <div className="desktop-calendar-title">
            <h2 id="desktop-calendar-heading"><CalendarDays aria-hidden size="1em" /> Calendar</h2>
            {calendar.newEvent && <button type="button" className="text-button desktop-secondary-button desktop-new-event"
              aria-label="Add event" aria-haspopup="dialog" onClick={(event) => calendar.newEvent?.(event.currentTarget)}>
              <Plus aria-hidden size="1em" /> Event
            </button>}
          </div>
          {calendar.body}
        </>}
      </aside>
    </div>
  </div>;
}
