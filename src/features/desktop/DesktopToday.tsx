// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { offsetDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import type { CalendarSync } from '../calendar/useCalendarSync.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { useCalendarFeed } from '../calendar/useCalendarFeed.ts';
import { useShownCalendars } from '../../platform/calendarDays.ts';
import { DesktopTimeline } from './DesktopTimeline.tsx';
import { DesktopCalendarVisibility } from '../calendar/CalendarVisibility.tsx';
import { CalendarConnection } from '../calendar/CalendarHome.tsx';
import { CalendarEvents } from '../calendar/CalendarEvents.tsx';
import { CalendarDeleteNotice } from '../calendar/CalendarDeleteNotice.tsx';
import { EventEditor } from '../calendar/EventEditor.tsx';
import { useCalendarReschedule } from '../calendar/useCalendarReschedule.tsx';
import { useModalDialog } from '../useModalDialog.ts';
import { leaveForm } from '../../application/unsavedChanges.ts';
import { DesktopFrame } from './DesktopFrame.tsx';

const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

type DesktopDayFeed = ReturnType<typeof useCalendarFeed>;
type OpenEvent = (event: CalendarOccurrence, trigger: HTMLButtonElement) => void;

/** An undefined open preference means Next Actions can derive it from the visible day's feed. */
export function DesktopFrameWithCalendar({ today, calendar, children, ...frame }: Omit<ComponentProps<typeof DesktopFrame>, 'calendar' | 'children'> & {
  today: string;
  children: (calendarEmptyToday: boolean) => ReactNode;
  calendar?: {
    workspace: object;
    open?: boolean;
    mainOpen: boolean;
    nextActions?: boolean;
    toggle: (open: boolean) => void;
    toggleMain: () => void;
    onOpenDay: (date: string, connect?: boolean) => void;
    acceptsTask?: boolean;
  };
}) {
  const [selectedDate, setSelectedDate] = useState<string>();
  const [newEvent, setNewEvent] = useState<{ date: string; trigger: HTMLButtonElement; connect: boolean }>();
  const [selectedEvent, setSelectedEvent] = useState<{ event: CalendarOccurrence; trigger: HTMLButtonElement; workspace: object }>();
  const date = (calendar?.open === false ? undefined : selectedDate) ?? today;
  const state = useCalendar();
  const account = state?.account;
  // The pane and the automatic open decision share the same feed, including pending transfers.
  const sidePaneAvailable = !frame.narrow && (!!frame.editor || !frame.review);
  const keepDay = !!calendar && !calendar.mainOpen && calendar.open !== false && sidePaneAvailable;
  const showEmptyStatus = !!calendar?.nextActions && !frame.narrow && !frame.editor && !frame.review;
  const readDay = keepDay || showEmptyStatus;
  const feed = useCalendarFeed(account ?? undefined, state?.sync.cache, date, offsetDays(date, 1), readDay);
  const [lastDefault, setLastDefault] = useState<{ date: string; open: boolean }>();
  const automatic = readDay && calendar?.open === undefined;
  const visibleSources = state?.sources.filter(({ account }) => account?.calendars.some(({ visible }) => visible));
  const unavailable = !state || !!state.caldav.loadError || state.caldav.broken.length > 0
    || visibleSources?.some(({ sync }) => !!sync.error) || feed.invalid;
  const loading = !!state && (!state.loaded || visibleSources?.some(({ sync }) => !sync.ready || sync.busy) || feed.preparing);
  const showDay = selectedDate !== undefined || feed.events.length > 0 || unavailable;
  const dayDefault = !automatic || (!showDay && loading) ? undefined : showDay || feed.missing;

  useEffect(() => {
    if (keepDay) return;
    setSelectedDate(undefined);
    setNewEvent(undefined);
  }, [keepDay]);
  useEffect(() => {
    if (dayDefault !== undefined) setLastDefault({ date, open: dayDefault });
  }, [date, dayDefault]);

  // While refreshing, keep the same day's decision. On the first load, wait before showing the pane.
  const open = calendar?.open ?? dayDefault ?? (lastDefault?.date === date ? lastDefault.open : false);
  const opened = keepDay && open && !frame.editor && selectedEvent?.workspace === calendar?.workspace ? selectedEvent : undefined;
  useEffect(() => { if (!opened) setSelectedEvent(undefined); }, [opened]);
  function closeEvent() {
    setSelectedEvent(undefined);
    requestAnimationFrame(() => { if (opened?.trigger.isConnected) opened.trigger.focus({ preventScroll: true }); });
  }
  const calendarEmptyToday = showEmptyStatus && !open && date === today && !!visibleSources?.length
    && !unavailable && !loading && !feed.missing && feed.events.length === 0;
  const closeNewEvent = () => setNewEvent(undefined);
  return <DesktopFrame {...frame} calendar={calendar && {
    open,
    mainOpen: calendar.mainOpen,
    toggle: () => { if (opened) leaveForm(closeEvent); else calendar.toggle(!open); },
    toggleMain: calendar.toggleMain,
    newEvent: state ? (trigger) => setNewEvent({
      date, trigger,
      connect: !account?.calendars.some((entry) => entry.visible && canWriteCalendar(entry)),
    }) : undefined,
    body: <DesktopToday date={date} setDate={setSelectedDate} feed={feed} onOpenDay={calendar.onOpenDay} acceptsTask={calendar.acceptsTask}
      openEvent={(event, trigger) => leaveForm(() => setSelectedEvent({ event, trigger, workspace: calendar.workspace }))} />,
    eventEditor: opened && account && state && <CalendarEvents account={account} sync={state.sync} inline
      singleEvent={{ event: opened.event }} trigger={null} onClose={closeEvent} />,
  }}>
    {children(calendarEmptyToday)}
    {newEvent && (newEvent.connect
      ? <CalendarConnection needsWritable trigger={newEvent.trigger} onClose={closeNewEvent}
        onDone={() => setNewEvent({ ...newEvent, connect: false })} />
      : account && state && <DesktopNewEvent account={account} sync={state.sync} date={newEvent.date} trigger={newEvent.trigger} close={closeNewEvent} />)}
  </DesktopFrame>;
}

function DesktopNewEvent({ account, sync, date, trigger, close }: {
  account: CalendarAccount; sync: CalendarSync; date: string; trigger: HTMLButtonElement; close: () => void;
}) {
  const dialog = useModalDialog(trigger);
  useEffect(() => { dialog.current?.querySelector('input')?.focus(); }, [dialog]);
  return <dialog ref={dialog} className="calendar-dialog" aria-labelledby="event-editor-title" onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dialog.current?.querySelector('button[type="submit"]:disabled')) leaveForm(close);
  }}>
    <EventEditor account={account} date={date} onCancel={close} onSave={close} saveEvent={sync.save} />
  </dialog>;
}

function DesktopToday({ date, setDate, feed, onOpenDay, acceptsTask, openEvent }: {
  date: string;
  setDate: (date: string | undefined) => void;
  feed: DesktopDayFeed;
  onOpenDay: (date: string, connect?: boolean) => void;
  openEvent: OpenEvent;
  acceptsTask?: boolean;
}) {
  const calendar = useCalendar();
  const account = calendar?.account;
  return <div data-calendar-reschedule>
    <div className="desktop-day-picker">
      <button type="button" className="desktop-icon-button" aria-label="Previous day" data-calendar-drop-date={offsetDays(date, -1)} onClick={() => setDate(offsetDays(date, -1))}>
        <ChevronLeft aria-hidden size="1em" />
      </button>
      <details>
        <summary>{shortDate.format(new Date(`${date}T00:00:00Z`)).replace(',', '')}</summary>
        <label>Go to date<input type="date" value={date} onChange={(event) => {
          if (event.currentTarget.value) setDate(event.currentTarget.value);
        }} /></label>
      </details>
      <button type="button" className="desktop-icon-button" aria-label="Next day" data-calendar-drop-date={offsetDays(date, 1)} onClick={() => setDate(offsetDays(date, 1))}>
        <ChevronRight aria-hidden size="1em" />
      </button>
    </div>
    <div className="desktop-day-links">
      <button type="button" className="text-button" onClick={() => setDate(undefined)}>Today</button>
      <button type="button" className="text-button" onClick={() => onOpenDay(date)}>Open day</button>
    </div>
    {account && calendar ? <>
      <DesktopCalendarVisibility />
      <DayEvents account={account} sync={calendar.sync} date={date} feed={feed} open={openEvent} acceptsTask={acceptsTask} />
    </> : calendar && <button type="button" className="text-button" onClick={() => onOpenDay(date, true)}>Connect calendar</button>}
  </div>;
}

function DayEvents({ account, sync, date, feed, open, acceptsTask }: {
  account: CalendarAccount; sync: CalendarSync; date: string; feed: DesktopDayFeed; open: OpenEvent; acceptsTask?: boolean;
}) {
  const reschedule = useCalendarReschedule(account, sync, feed.preparing);
  const shown = useShownCalendars(account);
  return <>{reschedule.feedback}
    <CalendarDeleteNotice sync={sync} toolbar />
    <DesktopTimeline events={feed.events} account={shown} date={date} open={open} preparing={feed.preparing}
      acceptsTask={acceptsTask} dragSource={reschedule.source} fullDay />
  </>;
}
