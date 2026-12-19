// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, Plus } from 'lucide-react';
import { localDate } from '../../core/models/collection.ts';
import { calendarOccurrences, calendarSearchEntries, localMidnight, offsetDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { calendarDisplayColor, canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useCalendarFeed } from './useCalendarFeed.ts';
import { createPortal } from 'react-dom';
import { DesktopTimeline } from '../desktop/DesktopTimeline.tsx';
import { CalendarConflicts, CalendarMoveStatus, CalendarSyncStatus } from './CalendarSyncPanel.tsx';
import type { CalendarSync } from './useCalendarSync.ts';
import { EventEditor, eventEditRestriction } from './EventEditor.tsx';
import { CalendarWeek } from './CalendarWeek.tsx';
import { eventGridColor } from './eventGridColor.ts';
import { CalendarVisibilityButton, DesktopCalendarVisibility } from './CalendarVisibility.tsx';
import { CalendarConnection } from './CalendarHome.tsx';
import { usePullToRefresh } from '../webdav/usePullToRefresh.ts';
import { windowsDesktop } from '../../platform/windows.ts';
import { useCalendarReschedule } from './useCalendarReschedule.tsx';
import type { CalendarDragSource } from './useCalendarReschedule.tsx';

type Mode = 'day' | 'week' | 'month' | 'agenda';
export type CalendarRange = { mode: Mode; date: string };
const modes: Record<Mode, string> = { day: 'Day', week: 'Week', month: 'Month', agenda: 'Agenda' };
const dayLabels = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthLabels = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' });
const weekdayLabels = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const labelDate = (date: string) => new Date(date + 'T00:00:00Z');
const weekStart = (date: string) => offsetDays(date, -((localMidnight(date).getDay() + 6) % 7));
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const agendaDays = 30;

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

function shiftMonth(date: string, months: number) {
  const value = new Date(`${monthStart(date)}T00:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
}

function shownOn(event: CalendarOccurrence, date: string) {
  return event.date <= date && event.lastDate >= date;
}

function formatDay(date: string) {
  return dayLabels.format(labelDate(date));
}

// Home shows the calendar as one row: "Calendar · N today".
export function TodayCalendarCount({ account, cache }: { account: CalendarAccount; cache: CalendarCache }) {
  const today = localDate();
  const { events, preparing } = useCalendarFeed(account, cache, today, offsetDays(today, 1));
  return preparing ? null : <>{events.length} today</>;
}

export function CalendarEvents({ account, sync, onClose, trigger, searchResult, initialMode = 'month', initialDate, inline = false, onManage }: {
  account: CalendarAccount; sync: CalendarSync; onClose: () => void; trigger: HTMLButtonElement | null;
  searchResult?: CalendarOccurrence;
  initialMode?: Mode;
  initialDate?: string;
  inline?: boolean;
  onManage?: (range: CalendarRange) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const period = useRef<HTMLHeadingElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const [addSource, setAddSource] = useState(false);
  const [date, setDate] = useState(() => searchResult?.date ?? initialDate ?? localDate());
  const [mode, setMode] = useState<Mode>(initialMode);
  const [dayOrigin, setDayOrigin] = useState<{ mode: 'month' | 'week'; date: string }>();
  const [editing, setEditing] = useState<{ event?: CalendarOccurrence } | undefined>(() => searchResult && { event: searchResult });
  const [versionAttempt, setVersionAttempt] = useState(0);
  const [version, setVersion] = useState<{
    event: CalendarOccurrence; attempt: number; refreshed?: CalendarOccurrence; error?: string;
  }>();
  const today = localDate();
  const first = monthStart(date);
  const gridStart = weekStart(first);
  const week = weekStart(date);
  // Reuse the expanded events when switching views within this month.
  const end = offsetDays(shiftMonth(first, 1), 29);
  const { events, invalid, missing, preparing } = useCalendarFeed(account, sync.cache, gridStart, end, !searchResult);
  const agendaEnd = mode === 'agenda' ? offsetDays(date, agendaDays) : date;
  const showAgendaRange = mode === 'agenda' && !windowsDesktop;
  const title = mode === 'month' ? monthLabels.format(labelDate(first))
    : mode === 'week' ? shortDate.formatRange(labelDate(week), labelDate(offsetDays(week, 6)))
    : showAgendaRange ? shortDate.formatRange(labelDate(date), labelDate(offsetDays(agendaEnd, -1)))
    : formatDay(date);
  const currentDay = (mode === 'day' || mode === 'agenda') && date === today;
  const writable = account.calendars.some((calendar) => calendar.visible && canWriteCalendar(calendar));
  const selected = editing?.event;
  const selectedCalendar = account.calendars.find(({ url }) => url === selected?.source.calendar);
  const needsVersion = selected?.editRestriction === 'version' && selectedCalendar?.visible && canWriteCalendar(selectedCalendar) &&
    !selected.source.transferring && !selected.source.conflicted;
  const refreshVersion = useEffectEvent(sync.refreshVersion);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (trigger?.isConnected) trigger.focus(); };
  }, [trigger]);

  useEffect(() => { if (!editing) heading.current?.focus(); }, [editing]);

  useEffect(() => {
    if (!selected || !needsVersion) return;
    let active = true;
    void refreshVersion(selected.source).then((resource) => {
      if (!active) return;
      const candidates = selected.recurrence
        ? calendarOccurrences(resource, selected.date, offsetDays(selected.date, 1)) : calendarSearchEntries(resource);
      const refreshed = candidates.find(({ key }) => key === selected.key);
      if (!refreshed) throw new Error('This event changed on the server. Find it again in the calendar.');
      setVersion({ event: selected, attempt: versionAttempt, refreshed });
    }).catch((failure: unknown) => {
      if (active) setVersion({ event: selected, attempt: versionAttempt,
        error: failure instanceof Error ? failure.message : 'The event version could not be checked.' });
    });
    return () => { active = false; };
  }, [selected, needsVersion, versionAttempt]);

  function navigate(amount: number) {
    setDate((current) => mode === 'month' ? shiftMonth(current, amount)
      : offsetDays(current, amount * (mode === 'agenda' ? agendaDays : mode === 'week' ? 7 : 1)));
  }

  function openDay(day: string) {
    if (mode === 'month' || mode === 'week') setDayOrigin({ mode, date });
    setDate(day);
    setMode('day');
    requestAnimationFrame(() => { dialog.current?.scrollTo(0, 0); period.current?.focus({ preventScroll: true }); });
  }

  function backToCalendarOrigin() {
    if (!dayOrigin) { onClose(); return; }
    setDate(dayOrigin.date);
    setMode(dayOrigin.mode);
    setDayOrigin(undefined);
    requestAnimationFrame(() => period.current?.focus({ preventScroll: true }));
  }

  const closeEditor = searchResult ? onClose : () => { setEditing(undefined); setVersion(undefined); };
  const closeStalePreview = useEffectEvent(closeEditor);
  const staleConflict = selected?.source.conflicted && !selected.source.transferring &&
    !sync.cache.changes.some(({ url, conflict }) => url === selected.source.url && conflict?.server);
  useEffect(() => { if (staleConflict) closeStalePreview(); }, [staleConflict]);

  const checked = needsVersion && version?.event === selected && version?.attempt === versionAttempt ? version : undefined;
  const event = checked?.refreshed ?? selected;
  const versionCheck = needsVersion && !checked?.refreshed ? {
    busy: !checked, error: checked?.error, retry: () => setVersionAttempt((attempt) => attempt + 1),
  } : undefined;
  const preview = event && !!eventEditRestriction(event, account.calendars.find(({ url }) => url === event.source.calendar));
  const reschedule = useCalendarReschedule(account, sync, inline);
  const { marker, gesture } = usePullToRefresh(!inline && !editing && !sync.busy, mode, sync.sync, '.calendar-browse-workspace');

  const workspace = editing ? 'calendar-edit-workspace' : `calendar-browse-workspace calendar-${mode}-workspace`;
  const editor = editing && (<EventEditor key={checked?.refreshed ? 'server-version' : 'cached-version'}
      account={account} event={event} date={date} onCancel={closeEditor} versionCheck={versionCheck}
      backLabel={searchResult ? 'Back to search' : undefined} onSave={closeEditor} saveEvent={sync.save} />);
  const browser = <>
      <span ref={marker} hidden />
      {gesture && <div className="pull-feedback" aria-hidden="true">
        {gesture === 'ready' ? 'Release to sync' : 'Pull to sync'}
      </div>}
      {sync.busy && <progress className="home-sync-progress" aria-label="Syncing calendar" />}
      <header className="calendar-view-header">
        <button type="button" className="text-button" data-android-back onClick={backToCalendarOrigin}
          aria-label={dayOrigin ? `Back to ${modes[dayOrigin.mode]}` : undefined}>
          <ArrowLeft aria-hidden size="1.125em" /> Back
        </button>
        <div className="title-row">
          <h2 id="calendar-view-title" tabIndex={-1} ref={heading}>{inline ? 'Calendars' : 'Calendar'}</h2>
          <button type="button" className={inline ? 'primary calendar-add' : 'text-button calendar-add'} ref={addTrigger} aria-label="New event" onClick={() => {
            if (writable) setEditing({});
            else setAddSource(true);
          }}>
            {inline ? 'New Event' : <Plus aria-hidden size={22} />}
          </button>
          {addSource && <CalendarConnection needsWritable trigger={addTrigger.current} onClose={() => setAddSource(false)}
            onDone={() => { setAddSource(false); setEditing({}); }} />}
        </div>
      </header>
      <CalendarSyncStatus sync={sync} showAction={false} />
      <CalendarMoveStatus />
      <CalendarConflicts account={account} sync={sync} />
      <nav className="record-controls calendar-modes" aria-label="Calendar views">
        {(Object.entries(modes) as [Mode, string][]).map(([key, label]) => <button key={key} type="button" className="text-button"
          aria-pressed={mode === key} onClick={() => { if (key !== mode) { setDayOrigin(undefined); setMode(key); } }}>{label}</button>)}
      </nav>
      {inline ? <DesktopCalendarVisibility onManage={onManage && (() => onManage({ mode, date }))} /> : <CalendarVisibilityButton />}
      {inline ? <div className="desktop-calendar-range">
        <h3 ref={period} tabIndex={-1} aria-current={currentDay ? 'date' : undefined}>{title}</h3>
        <div className="record-controls">
          <button type="button" className="desktop-icon-button" aria-label="Previous period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, -1) : undefined} onClick={() => navigate(-1)}><ArrowLeft aria-hidden size={16} /></button>
          <button type="button" className="text-button" onClick={() => setDate(today)}>Today</button>
          <button type="button" className="desktop-icon-button" aria-label="Next period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, 1) : undefined} onClick={() => navigate(1)}><ArrowRight aria-hidden size={16} /></button>
        </div>
      </div> : <div className="calendar-range">
        <button type="button" className="text-button calendar-nav" aria-label="Previous period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, -1) : undefined} onClick={() => navigate(-1)}><ArrowLeft aria-hidden size={18} /></button>
        <h3 ref={period} tabIndex={-1} aria-current={currentDay && !showAgendaRange ? 'date' : undefined}>
          {currentDay && !showAgendaRange && <span className="calendar-current-label">Today · </span>}{title}
        </h3>
        <button type="button" className="text-button calendar-nav" aria-label="Next period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, 1) : undefined} onClick={() => navigate(1)}><ArrowRight aria-hidden size={18} /></button>
      </div>}
      {!inline && (mode === 'agenda' || mode === 'day') && <div className="calendar-view-actions">
        <label>Date <input type="date" value={date}
          onChange={(event) => { if (event.currentTarget.value) setDate(event.currentTarget.value); }} /></label>
      </div>}
      {missing && !sync.busy && <p>Some calendars are unavailable on this device.</p>}
      {invalid && <p className="error" role="alert">Some events could not be displayed.</p>}
      {mode === 'month' && <MonthGrid start={gridStart} date={date} today={today} events={events} account={account} onDate={openDay} dragSource={reschedule.source} />}
      {mode === 'week' && <CalendarWeek start={week} selected={date} today={today} events={events} account={account}
        onDate={openDay} dragSource={reschedule.source} onOpen={(event, day) => { setDate(day); setEditing({ event }); }} />}
      {mode === 'agenda' ? <Agenda from={date} today={today} events={events.filter((event) => event.date < agendaEnd && event.lastDate >= date)}
        loading={preparing} todayEmpty={currentDay && !preparing && !sync.busy && !missing && !invalid && !events.some((event) => shownOn(event, today))}
        account={account} onOpen={(event) => setEditing({ event })} /> : mode === 'day' &&
        <DesktopTimeline events={events.filter((event) => shownOn(event, date))} account={account} date={date}
          dragSource={reschedule.source} spacious={!windowsDesktop} preparing={preparing} open={(event) => setEditing({ event })} />}
      {reschedule.feedback}
  </>;
  if (inline) {
    const pane = document.getElementById('desktop-event-editor');
    return <section className="desktop-calendar-view" aria-labelledby="calendar-view-title">
      <div data-calendar-reschedule inert={!!editing || undefined}>{browser}</div>
      {editing && (pane ? createPortal(editor, pane) : editor)}
    </section>;
  }
  return <dialog className={preview ? 'calendar-dialog calendar-event-preview' : `calendar-dialog calendar-workspace ${workspace}`}
    ref={dialog} data-calendar-reschedule aria-labelledby={editing ? 'event-editor-title' : 'calendar-view-title'} onCancel={(event) => {
    event.preventDefault();
    if (!editing) { backToCalendarOrigin(); return; }
    const action = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
      .find((button) => button.closest('dialog') === event.currentTarget);
    action?.click();
  }}>
    {editing ? editor : browser}
  </dialog>;
}

function MonthGrid({ start, date, today, events, account, onDate, dragSource }: {
  start: string; date: string; today: string; events: CalendarOccurrence[]; account: CalendarAccount;
  onDate: (date: string) => void; dragSource: CalendarDragSource;
}) {
  const colors = new Map(account.calendars.map((calendar) => [calendar.url, calendarDisplayColor(calendar)]));
  return <div className="calendar-month" aria-label="Days of the month">
    {Array.from({ length: 7 }, (_, index) => <span className="calendar-weekday" key={index}>{weekdayLabels.format(labelDate(offsetDays(start, index)))}</span>)}
    {Array.from({ length: 42 }, (_, index) => {
      const day = offsetDays(start, index);
      const daily = events.filter((event) => shownOn(event, day));
      const count = daily.length;
      return <button type="button" key={day} className="calendar-date" data-outside={day.slice(0, 7) !== date.slice(0, 7) || undefined}
        data-calendar-drop-date={day}
        aria-current={day === today ? 'date' : undefined} aria-pressed={date === day}
        aria-label={`${formatDay(day)}, ${count} ${count === 1 ? 'event' : 'events'}`} onClick={() => onDate(day)}>
        <span className="calendar-date-number">{Number(day.slice(-2))}</span>
        <span className="calendar-date-events" aria-hidden>
          {daily.slice(0, 2).map((event) => <span className="calendar-date-event" key={event.key} {...dragSource(event, day)}
            style={eventGridColor(colors.get(event.source.calendar))}>{event.title}</span>)}
          {count > 2 && <small>+{count - 2}</small>}
        </span>
      </button>;
    })}
  </div>;
}

function Agenda({ from, today, events, loading, todayEmpty, account, onOpen }: {
  from: string; today: string; events: CalendarOccurrence[]; loading: boolean; todayEmpty: boolean;
  account: CalendarAccount; onOpen: (event: CalendarOccurrence) => void;
}) {
  const groups = new Map<string, CalendarOccurrence[]>();
  for (const event of events) {
    const date = event.date < from ? from : event.date;
    groups.set(date, [...groups.get(date) ?? [], event]);
  }
  if (!groups.size) return loading ? null : <p className="empty">No events in this period.</p>;
  return <>
    {todayEmpty && <p className="empty calendar-agenda-today">No events today.</p>}
    {[...groups].map(([date, rows]) => <section key={date}>
      <h3 aria-current={date === today ? 'date' : undefined}>
        {date === today && (!windowsDesktop || from !== today) && <span className="calendar-current-label">Today · </span>}{formatDay(date)}
      </h3>
      <EventList events={rows} account={account} onOpen={onOpen} />
    </section>)}
  </>;
}

function EventList({ events, account, onOpen, showCalendarName = true, loading = false }: {
  events: CalendarOccurrence[]; account: CalendarAccount; onOpen?: (event: CalendarOccurrence) => void; showCalendarName?: boolean;
  loading?: boolean;
}) {
  if (!events.length) return loading ? null : <p className="empty">No events on this day.</p>;
  return <ul className="records calendar-event-list">
    {events.map((event) => {
      const calendar = account.calendars.find(({ url }) => url === event.source.calendar);
      const color = calendar && calendarDisplayColor(calendar);
      const content = <>
        <span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{event.title}</span>
        <small>{event.allDay ? 'All day' : `${event.time}–${event.endTime}`}{event.lastDate > event.date && ` · through ${formatDay(event.lastDate)}`}{calendar && showCalendarName && ` · ${calendar.name}`}
          {event.source.transferring ? ' · Transfer pending' : event.source.conflicted ? ' · Sync conflict' : event.source.pending && ' · Pending sync'}</small>
      </>;
      return <li key={event.key}>{onOpen ? <button className="list-link calendar-event calendar-event-action" type="button"
        style={{ '--event-color': color } as CSSProperties} onClick={() => onOpen(event)}>{content}</button>
        : <div className="calendar-event">{content}</div>}</li>;
    })}
  </ul>;
}
