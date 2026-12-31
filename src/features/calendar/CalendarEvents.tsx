// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, Columns3, Grid3x3, List, PanelTop, Plus, Search } from 'lucide-react';
import { BackButton } from '../../design/BackButton.tsx';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import { canEditRestrictedAndroidText } from '../../calendar/androidEvents.ts';
import { saveCalendarView } from '../../calendar/lastView.ts';
import type { CalendarMode } from '../../calendar/lastView.ts';
import { startOfWeek, useWeekStart } from '../../calendar/weekStart.ts';
import { findCalendarOccurrence, offsetDays, overlapsCalendarDays } from '../../calendar/events.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useCalendarFeed } from './useCalendarFeed.ts';
import { useNow } from './useNow.ts';
import { useShownCalendars } from '../../platform/calendarDays.ts';
import { createPortal } from 'react-dom';
import { DesktopTimeline } from '../desktop/DesktopTimeline.tsx';
import { HelpTopics } from '../help/Help.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { CalendarConflicts, CalendarMoveStatus, CalendarSyncStatus } from './CalendarSyncPanel.tsx';
import { CalendarDeleteNotice } from './CalendarDeleteNotice.tsx';
import type { CalendarSync } from './useCalendarSync.ts';
import { EventEditor, eventEditRestriction } from './EventEditor.tsx';
import { CalendarWeek } from './CalendarWeek.tsx';
import { CalendarDay } from './CalendarDay.tsx';
import { CalendarEventList } from './CalendarEventList.tsx';
import { CalendarMonth } from './CalendarMonth.tsx';
import { PeriodTitle } from './PeriodTitle.tsx';
import { formatDay, labelDate } from './dayLabels.ts';
import { showNow } from './hours.tsx';
import { CalendarStrip, CalendarMenu, DesktopCalendarVisibility } from './CalendarVisibility.tsx';
import { CalendarConnection } from './CalendarHome.tsx';
import { usePullToRefresh } from '../webdav/usePullToRefresh.ts';
import { isDesktop } from '../../platform/windows.ts';
import { supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { useCalendarReschedule } from './useCalendarReschedule.tsx';
import { useCalendarPeriodSwipe } from './useCalendarPeriodSwipe.ts';
import { isStrongEtag } from '@plaindo/dav-core/etag';
import { useModalDialog } from '../useModalDialog.ts';

type Mode = CalendarMode;
export type CalendarRange = { mode: Mode; date: string };
const modes: Record<Mode, string> = { day: 'Day', week: 'Week', month: 'Month', agenda: 'Agenda' };
const missingServerVersion = 'The server did not provide the version PlainDo needs to save changes safely.';
// Plain frames, so that only Today looks like a calendar page.
const modeIcons = { day: PanelTop, week: Columns3, month: Grid3x3, agenda: List } satisfies Record<Mode, unknown>;
const shortDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthLabels = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const agendaDays = 30;
const periodNames: Record<Mode, string> = { day: 'day', week: 'week', month: 'month', agenda: '30 days' };

/** Without the years, which would not fit when a period crosses New Year. */
function formatRange(from: string, to: string) {
  return from.slice(0, 4) === to.slice(0, 4) ? shortDate.formatRange(labelDate(from), labelDate(to))
    : `${shortDate.format(labelDate(from))} – ${shortDate.format(labelDate(to))}`;
}

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

function shiftMonth(date: string, months: number) {
  const value = new Date(`${monthStart(date)}T00:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
}

// Home shows the calendar as one row: "Calendar · N today".
export function TodayCalendarCount({ account, cache }: { account: CalendarAccount; cache: CalendarCache }) {
  const today = localDate();
  const { events, preparing } = useCalendarFeed(account, cache, today, offsetDays(today, 1));
  return preparing ? null : <>{events.length} today</>;
}

/** A calendar page with today's day number. */
function TodayIcon({ day }: { day: number }) {
  return <svg aria-hidden width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 2v3M16 2v3" /><rect width={18} height={18} x={3} y={4} rx={2} />
    <text x={12} y={17.6} textAnchor="middle" fontSize={11.5} fontWeight={700} stroke="none" fill="currentColor">{day}</text>
  </svg>;
}

/** The four views at the top of the Android calendar menu (DS-CAL-07). */
function CalendarViews({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return <nav className="calendar-views" aria-label="Calendar views">
    {(Object.keys(modes) as Mode[]).map((key) => {
      const Icon = modeIcons[key];
      return <button key={key} type="button" className="text-button" aria-pressed={mode === key} onClick={() => onMode(key)}>
        <Icon aria-hidden size={20} /><span>{modes[key]}</span>{mode === key && <Check aria-hidden size={18} />}</button>;
    })}
  </nav>;
}

export function CalendarEvents({ account: connected, sync, onClose, trigger, singleEvent, initialMode = 'month', initialDate, inline = false, onSearch }: {
  account: CalendarAccount; sync: CalendarSync; onClose: () => void; trigger: HTMLButtonElement | null;
  singleEvent?: { event: CalendarOccurrence; backLabel?: string };
  initialMode?: Mode;
  initialDate?: string;
  inline?: boolean;
  onSearch?: (range: CalendarRange) => void;
}) {
  const account = useShownCalendars(connected);
  const heading = useRef<HTMLHeadingElement>(null);
  const period = useRef<HTMLHeadingElement>(null);
  const browse = useRef<HTMLDivElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const [addSource, setAddSource] = useState(false);
  const [date, setDate] = useState(() => singleEvent?.event.date ?? initialDate ?? localDate());
  const [mode, setMode] = useState<Mode>(initialMode);
  const [dayOrigin, setDayOrigin] = useState<{ mode: 'month' | 'week'; date: string }>();
  const [editing, setEditing] = useState<{ event?: CalendarOccurrence; date?: string; time?: string; copyDraft?: EventDraft } | undefined>(() => singleEvent && { event: singleEvent.event });
  const [versionAttempt, setVersionAttempt] = useState(0);
  const [version, setVersion] = useState<{
    event: CalendarOccurrence; attempt: number; revision: string; refreshed?: CalendarOccurrence; error?: string;
  }>();
  const now = useNow();
  const firstDay = useWeekStart();
  const weekStart = (day: string) => startOfWeek(day, firstDay);
  const today = localDate(now);
  const first = monthStart(date);
  const gridStart = weekStart(first);
  const week = weekStart(date);
  const slides = !inline && supportsAndroidCalendar();
  // Reuse the expanded events when switching views within this month. Periods that slide also need the months next to it.
  const from = slides ? weekStart(shiftMonth(first, -1)) : gridStart;
  const end = offsetDays(shiftMonth(first, slides ? 2 : 1), 29);
  const { events, invalid, missing, preparing } = useCalendarFeed(connected, sync.cache, from, end, !singleEvent);
  const agendaEnd = mode === 'agenda' ? offsetDays(date, agendaDays) : date;
  const showAgendaRange = mode === 'agenda';
  const title = mode === 'month' ? monthLabels.format(labelDate(first))
    : mode === 'week' ? formatRange(week, offsetDays(week, 6))
    : showAgendaRange ? formatRange(date, offsetDays(agendaEnd, -1))
    : inline ? formatDay(date) : shortDay.format(labelDate(date));
  const currentDay = (mode === 'day' || mode === 'agenda') && date === today;
  const writable = account.calendars.some((calendar) => calendar.visible && canWriteCalendar(calendar));
  const selected = editing?.event;
  const selectedCalendar = account.calendars.find(({ url }) => url === selected?.source.calendar);
  const needsVersion = selected && selectedCalendar?.visible && canWriteCalendar(selectedCalendar) &&
    (selected.editRestriction === 'version' || selected.writable && !isStrongEtag(selected.source.etag)) &&
    !selected.source.pending && !selected.source.transferring && !selected.source.conflicted;
  const revision = connected.revision;
  const refreshVersion = useEffectEvent(sync.refreshVersion);

  const dialog = useModalDialog(trigger, null, 'trigger');

  useEffect(() => { if (!editing) heading.current?.focus(); }, [editing]);

  useEffect(() => {
    if (!selected || !needsVersion) return;
    let active = true;
    void refreshVersion(selected.source).then((resource) => {
      if (!active) return;
      if (!isStrongEtag(resource.etag)) throw new Error(missingServerVersion);
      const refreshed = findCalendarOccurrence(resource, selected);
      if (!refreshed) throw new Error('This event changed on the server. Find it again in the calendar.');
      setVersion({ event: selected, attempt: versionAttempt, revision, refreshed });
    }).catch((failure: unknown) => {
      if (active) setVersion({ event: selected, attempt: versionAttempt, revision,
        error: failure instanceof Error ? failure.message : 'The event version could not be checked.' });
    });
    return () => { active = false; };
  }, [selected, needsVersion, versionAttempt, revision]);

  const shifted = (from: string, amount: number) => mode === 'month' ? shiftMonth(from, amount)
    : offsetDays(from, amount * (mode === 'agenda' ? agendaDays : mode === 'week' ? 7 : 1));

  function changeMode(next: Mode) {
    // Opening a day from Week or Month is not a choice of view, so only this function saves one.
    saveCalendarView(next);
    if (next === mode) return;
    setDayOrigin(undefined);
    setMode(next);
  }

  function addEvent(date?: string, time?: string) {
    if (writable) setEditing({ date, time });
    else setAddSource(true);
  }

  function goToToday() {
    setDate(today);
    requestAnimationFrame(() => {
      const root = inline ? browse.current : dialog.current;
      showNow([...root?.querySelectorAll<HTMLElement>('.calendar-week-hours') ?? []].find((hours) => !hours.closest('[inert]')));
    });
  }

  function navigate(amount: number) {
    setDate((current) => shifted(current, amount));
  }

  function openDay(day: string) {
    if (mode === 'month' || mode === 'week') setDayOrigin({ mode, date });
    setDate(day);
    setMode('day');
    requestAnimationFrame(() => { dialog.current?.scrollTo(0, 0); (period.current ?? heading.current)?.focus({ preventScroll: true }); });
  }

  function backToCalendarOrigin() {
    if (!dayOrigin) { onClose(); return; }
    setDate(dayOrigin.date);
    setMode(dayOrigin.mode);
    setDayOrigin(undefined);
    requestAnimationFrame(() => (period.current ?? heading.current)?.focus({ preventScroll: true }));
  }

  const closeEditor = singleEvent ? onClose : () => { setEditing(undefined); setVersion(undefined); };
  const closeStalePreview = useEffectEvent(closeEditor);
  const copyDraft = editing?.copyDraft;
  const staleConflict = !copyDraft && selected?.source.conflicted && !selected.source.transferring &&
    !sync.cache.changes.some(({ url, conflict }) => url === selected.source.url && conflict?.server);
  useEffect(() => { if (staleConflict) closeStalePreview(); }, [staleConflict]);

  const checked = needsVersion && version?.event === selected && version?.attempt === versionAttempt &&
    version.revision === revision ? version : undefined;
  const event = checked?.refreshed ?? selected;
  const versionCheck = needsVersion && !checked?.refreshed ? {
    busy: !checked, error: checked?.error, copyOnly: checked?.error === missingServerVersion,
    retry: () => setVersionAttempt((attempt) => attempt + 1),
  } : undefined;
  const eventCalendar = event && account.calendars.find(({ url }) => url === event.source.calendar);
  const saveEventText = event && canEditRestrictedAndroidText(event, eventCalendar) ? sync.saveEventText : undefined;
  const preview = !copyDraft && (versionCheck || event && !saveEventText && !!eventEditRestriction(event, eventCalendar));
  const reschedule = useCalendarReschedule(connected, sync, preparing, inline);
  const touchNavigationMode = slides && !editing && mode !== 'agenda' ? mode : undefined;
  const periodKey = (date: string) => `${mode} ${mode === 'month' ? monthStart(date) : mode === 'week' ? weekStart(date) : date}`;
  const periodSwipe = useCalendarPeriodSwipe(dialog, touchNavigationMode, periodKey(date), navigate, reschedule.isTouchRescheduling);
  const changePeriod = touchNavigationMode ? periodSwipe.slide : navigate;
  const [showHelp, setShowHelp] = useState(false);
  const { marker, gesture } = usePullToRefresh(!inline && !editing, mode, sync.pullSync, '.calendar-browse-workspace');

  const workspace = editing ? 'calendar-edit-workspace' : `calendar-browse-workspace calendar-${mode}-workspace`;
  const editor = editing && (<EventEditor key={copyDraft ? 'copy' : checked?.refreshed ? 'server-version' : 'cached-version'}
      account={account} event={copyDraft ? undefined : event} date={editing.date ?? date} time={editing.time}
      onCancel={copyDraft ? () => setEditing({ ...editing, copyDraft: undefined }) : closeEditor}
      versionCheck={copyDraft ? undefined : versionCheck}
      heading={inline && singleEvent ? event?.title : undefined} initialDraft={copyDraft} copying={!!copyDraft}
      onCopy={!copyDraft && event && eventCalendar?.visible && canWriteCalendar(eventCalendar) ? () => {
        const { draft } = event;
        setEditing({ ...editing, copyDraft: { ...draft, repeat: '', alarm: draft.alarm === 'existing' ? '' : draft.alarm } });
      } : undefined}
      backLabel={singleEvent?.backLabel} onSave={closeEditor} saveEvent={sync.save} saveEventText={saveEventText}
      prepareDelete={sync.prepareDelete} deleteEvent={sync.deleteEvent} />);
  if (inline && singleEvent) return editor;
  const mobileTitle = <PeriodTitle as="h2" id="calendar-view-title" ref={heading} text={title} date={date} onDate={setDate}
    short={mode === 'month' ? shortMonth.format(labelDate(first)) : mode === 'day' ? title : undefined} current={currentDay && mode === 'day'} />;
  const periodView = (date: string) => mode === 'month'
    ? <CalendarMonth start={weekStart(monthStart(date))} date={date} today={today} now={now} events={events} account={account} onDate={openDay} dragSource={reschedule.source} />
    : mode === 'week' ? <CalendarWeek start={weekStart(date)} selected={date} today={today} now={now} events={events} account={account}
      onDate={openDay} onAdd={addEvent} dragSource={reschedule.source} onOpen={(event, day) => { setDate(day); setEditing({ event }); }} />
      : <CalendarDay day={date} today={today} now={now} events={events.filter((event) => overlapsCalendarDays(event, date))} account={account}
        onOpen={(event) => setEditing({ event })} onAdd={addEvent} dragSource={reschedule.source} />;
  const browser = <>
      <span ref={marker} hidden />
      {gesture && <div className="pull-feedback" aria-hidden="true">
        {gesture === 'ready' ? 'Release to sync' : 'Pull to sync'}
      </div>}
      {sync.manualBusy && <progress className="home-sync-progress" aria-label="Syncing calendar" />}
      {inline ? <header className="calendar-view-header">
        <div className="calendar-back-row">
          <BackButton data-android-back onClick={backToCalendarOrigin}
            aria-label={dayOrigin ? `Back to ${modes[dayOrigin.mode]}` : undefined} />
        </div>
        <div className="title-row">
          <h2 id="calendar-view-title" tabIndex={-1} ref={heading}>Calendars</h2>
          <button type="button" className="primary calendar-add" ref={addTrigger} aria-label="New event" onClick={() => addEvent()}>New Event</button>
        </div>
      </header> : <header className="calendar-bar" data-android={!isDesktop || undefined}>
        <button type="button" className="text-button" data-android-back onClick={backToCalendarOrigin}
          aria-label={dayOrigin ? `Back to ${modes[dayOrigin.mode]}` : 'Back'}><ArrowLeft aria-hidden size={20} /></button>
        {mode !== 'month' && <>
          {mobileTitle}
          <button type="button" className="text-button calendar-step" onClick={() => changePeriod(-1)}>Previous {periodNames[mode]}</button>
          <button type="button" className="text-button calendar-step" onClick={() => changePeriod(1)}>Next {periodNames[mode]}</button>
        </>}
        <button type="button" className="text-button" aria-label="Go to today" onClick={goToToday}><TodayIcon day={Number(today.slice(-2))} /></button>
        {onSearch && <button type="button" className="text-button" aria-label="Search" onClick={() => onSearch({ mode, date })}><Search aria-hidden size={20} /></button>}
        <CalendarMenu views={(close) => <CalendarViews mode={mode} onMode={(next) => { close(); changeMode(next); }} />} />
        {mode === 'month' && <div className="calendar-month-navigation">
          <button type="button" className="text-button" aria-label="Previous month" onClick={() => changePeriod(-1)}><ChevronLeft aria-hidden size={24} /></button>
          {mobileTitle}
          <button type="button" className="text-button" aria-label="Next month" onClick={() => changePeriod(1)}><ChevronRight aria-hidden size={24} /></button>
        </div>}
      </header>}
      {addSource && <CalendarConnection needsWritable trigger={addTrigger.current} onClose={() => setAddSource(false)}
        onDone={() => { setAddSource(false); setEditing({}); }} />}
      <CalendarSyncStatus sync={sync} showAction={false} />
      <CalendarMoveStatus />
      <CalendarConflicts account={connected} sync={sync} />
      {inline && <div className="desktop-calendar-view-controls">
        <nav className="record-controls calendar-modes" aria-label="Calendar views">
          {(Object.entries(modes) as [Mode, string][]).map(([key, label]) => <button key={key} type="button" className="text-button"
            aria-pressed={mode === key} onClick={() => changeMode(key)}>{label}</button>)}
        </nav>
        <DesktopCalendarVisibility fullPage />
      </div>}
      {inline && <div className="desktop-calendar-range">
        <PeriodTitle as="h3" ref={period} text={title} date={date} onDate={setDate} current={currentDay && !showAgendaRange} />
        <div className="record-controls">
          <button type="button" className="desktop-icon-button" aria-label="Previous period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, -1) : undefined} onClick={() => navigate(-1)}><ArrowLeft aria-hidden size={16} /></button>
          <button type="button" className="text-button" onClick={goToToday}>Today</button>
          <button type="button" className="desktop-icon-button" aria-label="Next period" data-calendar-drop-date={mode === 'day' ? offsetDays(date, 1) : undefined} onClick={() => navigate(1)}><ArrowRight aria-hidden size={16} /></button>
        </div>
      </div>}
      {missing && !sync.busy && <p>Some calendars are unavailable on this device.</p>}
      {invalid && <p className="error" role="alert">Some events could not be displayed.</p>}
      {(invalid || (missing && !sync.busy)) && <button type="button" className="text-button" aria-haspopup="dialog"
        onClick={() => setShowHelp(true)}>Calendar help</button>}
      {showHelp && <CompactDialog title="Help" onCancel={() => setShowHelp(false)}>
        <button type="button" className="text-button" data-android-back onClick={() => setShowHelp(false)}>Back to Calendar</button>
        <HelpTopics desktop={isDesktop} calendar />
      </CompactDialog>}
      {touchNavigationMode ? <div className="calendar-pages">
        <div className="calendar-pages-track" ref={periodSwipe.pages}>
          {[-1, 0, 1].map((side) => {
            const shownDate = side ? shifted(date, side) : date;
            // The key keeps a page, and its scroll position, when it becomes the current one.
            return <div key={periodKey(shownDate)} className="calendar-page" data-side={side || undefined} inert={!!side || undefined}>{periodView(shownDate)}</div>;
          })}
        </div>
      </div> : mode !== 'agenda' && (mode !== 'day' || !inline) && periodView(date)}
      {mode === 'agenda' ? <div className="calendar-agenda"><Agenda from={date} today={today} now={now} events={events.filter((event) => overlapsCalendarDays(event, date, agendaEnd))}
        loading={preparing} todayEmpty={currentDay && !preparing && !sync.busy && !missing && !invalid && !events.some((event) => overlapsCalendarDays(event, today))}
        account={account} onOpen={(event) => setEditing({ event })} /></div> : mode === 'day' && inline &&
        <DesktopTimeline events={events.filter((event) => overlapsCalendarDays(event, date))} account={account} date={date}
          dragSource={reschedule.source} spacious={!isDesktop} preparing={preparing} open={(event) => setEditing({ event })} onAdd={addEvent} />}
      {reschedule.feedback}
      <CalendarDeleteNotice sync={sync} toolbar={inline} />
      {!inline && <CalendarStrip />}
      {!inline && <button type="button" className="primary calendar-new-event" ref={addTrigger} aria-label="New event" onClick={() => addEvent()}>
        <Plus aria-hidden size={22} /></button>}
  </>;
  if (inline) {
    const pane = document.getElementById('desktop-event-editor');
    return <section className={mode === 'agenda' ? 'desktop-calendar-view calendar-agenda-workspace' : 'desktop-calendar-view'}
      aria-labelledby="calendar-view-title">
      <div ref={browse} data-calendar-reschedule inert={!!editing || undefined}>{browser}</div>
      {editing && (pane ? createPortal(editor, pane) : editor)}
    </section>;
  }
  return <dialog className={preview ? 'calendar-dialog calendar-event-preview' : `calendar-dialog calendar-workspace ${workspace}`}
    ref={dialog} data-calendar-reschedule data-calendar-touch-navigation={touchNavigationMode}
    {...touchNavigationMode && periodSwipe.handlers}
    aria-labelledby={editing ? 'event-editor-title' : 'calendar-view-title'} onCancel={(event) => {
    event.preventDefault();
    if (!editing) {
      const menu = event.currentTarget.querySelector<HTMLDetailsElement>('.row-menu[open]');
      if (menu) {
        menu.open = false;
        menu.querySelector('summary')?.focus({ preventScroll: true });
      } else backToCalendarOrigin();
      return;
    }
    const action = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
      .find((button) => button.closest('dialog') === event.currentTarget);
    action?.click();
  }}>
    {editing ? editor : browser}
  </dialog>;
}

function Agenda({ from, today, now, events, loading, todayEmpty, account, onOpen }: {
  from: string; today: string; now: Date; events: CalendarOccurrence[]; loading: boolean; todayEmpty: boolean;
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
        {date === today && (!isDesktop || from !== today) && <span className="calendar-current-label">Today · </span>}{formatDay(date)}
      </h3>
      <CalendarEventList now={now} events={rows} account={account} onOpen={onOpen} />
    </section>)}
  </>;
}
