// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { eventEditRestriction } from './EventEditor.tsx';
import { rescheduleDraft } from '../../calendar/reschedule.ts';
import { editCalendarEvent } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { visibleCalendarEvents } from '../../sync/caldav/offline.ts';
import { sameCalendarData } from '../../sync/caldav/events.ts';
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../../calendar/androidEvents.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { windowsDesktop } from '../../platform/windows.ts';

type Drop = { date: string; minute?: number };
type Notice = { text: string; error?: boolean; undo?: { event: CalendarOccurrence; data: string } };
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function slotAt(target: HTMLElement, y: number) {
  const { calendarDropStart, calendarDropMinutes, calendarDropSlot } = target.dataset;
  if (calendarDropMinutes === undefined) return;
  const rect = target.getBoundingClientRect();
  const minutes = Number(calendarDropMinutes);
  const slot = Number(calendarDropSlot) || rect.height * 15 / minutes;
  return Number(calendarDropStart ?? 0) + Math.max(0, Math.min(minutes / 15 - 1, Math.floor((y - rect.top) / slot))) * 15;
}

export function useCalendarReschedule(account: CalendarAccount | null | undefined, sync: CalendarSync, toolbarNotice = windowsDesktop) {
  const gesture = useRef<() => void>(undefined);
  const suppressClick = useRef(false);
  const writing = useRef(false);
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [noticeHeld, setNoticeHeld] = useState(false);
  useEffect(() => () => gesture.current?.(), []);
  useEffect(() => {
    if (!notice || notice.error || noticeHeld || busy) return;
    const timer = window.setTimeout(() => setNotice(undefined), undoNoticeTimeout());
    return () => window.clearTimeout(timer);
  }, [notice, noticeHeld, busy]);

  function failure(error: unknown) {
    setNotice({ text: error instanceof Error ? error.message : 'The event could not be moved.', error: true });
  }

  async function move(event: CalendarOccurrence, origin: string, drop: Drop) {
    writing.current = true;
    setBusy(true);
    try {
      const draft = rescheduleDraft(event, origin, drop.date, drop.minute);
      if (draft.date === event.draft.date && draft.start === event.draft.start) return;
      const data = editCalendarEvent(event, 'series', draft);
      if (!data) throw new Error('The event could not be moved.');
      await sync.save({ source: event.source, data });
      const date = dayLabel.format(new Date(`${drop.date}T00:00:00Z`));
      const time = drop.minute === undefined ? event.time : `${String(Math.floor(drop.minute / 60)).padStart(2, '0')}:${String(drop.minute % 60).padStart(2, '0')}`;
      setNotice({ text: `Event moved to ${date}${event.allDay ? '' : ` · ${time}`}`, undo: { event, data } });
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  async function undo() {
    if (!notice?.undo || writing.current) return;
    const { event, data } = notice.undo;
    const current = visibleCalendarEvents(sync.cache).find(({ url }) => url === event.source.url);
    const matches = (saved: string) => sameCalendarData(saved, data) ||
      isAndroidCalendarAddress(event.source.calendar) && matchesAndroidWrite(saved, data);
    if (!current?.data || current.conflicted || current.transferring || !matches(current.data)) {
      setNotice({ text: 'The event has changed since the move.', error: true });
      return;
    }
    writing.current = true;
    setBusy(true);
    try {
      await sync.save({ source: current, data: event.source.data });
      setNotice({ text: 'Event moved back.' });
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  function start(pointer: ReactPointerEvent<HTMLElement>, event: CalendarOccurrence, origin: string) {
    suppressClick.current = false;
    if (pointer.button !== 0 || !pointer.isPrimary || writing.current) return;
    const source = pointer.currentTarget;
    const area = source.closest<HTMLElement>('[data-calendar-reschedule]');
    if (!area) return;
    const calendar = account?.calendars.find(({ url }) => url === event.source.calendar);
    const restriction = eventEditRestriction(event, calendar);
    const { clientX, clientY, pointerId } = pointer;
    const touch = pointer.pointerType === 'touch';
    const sourceSlot = source.closest<HTMLElement>('[data-calendar-drop-date]');
    const grabbed = sourceSlot ? slotAt(sourceSlot, clientY) : undefined;
    const startMinute = Number(event.time.slice(0, 2)) * 60 + Number(event.time.slice(3, 5));
    const offset = grabbed === undefined ? 0 : Math.max(0, grabbed - Math.floor(startMinute / 15) * 15);
    gesture.current?.();
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let active = false;
    let target: HTMLElement | null = null;
    let timer: number | undefined;

    function clearTarget() {
      target?.removeAttribute('data-calendar-drop-over');
      target?.style.removeProperty('--calendar-drop-position');
    }

    function clean() {
      window.clearTimeout(timer);
      controller.abort();
      clearTarget();
      source.removeAttribute('data-calendar-dragging');
      gesture.current = undefined;
    }
    gesture.current = clean;

    function activate() {
      active = true;
      suppressClick.current = true;
      source.setPointerCapture(pointerId);
      if (restriction || event.recurring) {
        const text = restriction === 'This calendar is read-only.' && calendar
          ? `${calendar.name} is read-only. Event can’t be moved.`
          : restriction ?? 'Open the event to choose which occurrences to move.';
        setNotice({ text, error: true });
        return;
      }
      source.setAttribute('data-calendar-dragging', '');
    }

    function track(eventPointer: PointerEvent) {
      if (eventPointer.pointerId !== pointerId) return;
      if (!active && Math.hypot(eventPointer.clientX - clientX, eventPointer.clientY - clientY) < 6) return;
      if (!active && touch) { clean(); return; }
      if (!active) activate();
      if (restriction || event.recurring) return;
      const hit = document.elementFromPoint(eventPointer.clientX, eventPointer.clientY);
      const next = hit?.closest<HTMLElement>('[data-calendar-drop-date]') ?? null;
      if (next !== target) {
        clearTarget();
        target = next && area?.contains(next) ? next : null;
        target?.setAttribute('data-calendar-drop-over', '');
      }
      if (target && !event.allDay && origin === event.date) {
        const minute = slotAt(target, eventPointer.clientY);
        if (minute !== undefined) {
          const first = Number(target.dataset.calendarDropStart ?? 0);
          const minutes = Number(target.dataset.calendarDropMinutes);
          const position = target.dataset.calendarDropSlot
            ? `${Math.max(0, minute - offset - first) / 15 * Number(target.dataset.calendarDropSlot)}px`
            : `${Math.max(0, minute - offset - first) / minutes * 100}%`;
          target.style.setProperty('--calendar-drop-position', position);
        }
      }
    }

    if (touch) timer = window.setTimeout(activate, 350);
    window.addEventListener('pointermove', track, options);
    window.addEventListener('pointerup', (eventPointer) => {
      if (eventPointer.pointerId !== pointerId) return;
      if (active) track(eventPointer);
      const date = target?.dataset.calendarDropDate;
      const minute = target && !event.allDay ? slotAt(target, eventPointer.clientY) : undefined;
      const start = Number(target?.dataset.calendarDropStart ?? 0);
      clean();
      if (date) void move(event, origin, { date, minute: minute === undefined ? undefined : Math.max(start, minute - offset) });
    }, options);
    window.addEventListener('pointercancel', clean, options);
    window.addEventListener('blur', clean, options);
    window.addEventListener('keydown', (key) => {
      if (key.key === 'Escape' && active) {
        key.preventDefault();
        key.stopPropagation();
        clean();
      }
    }, { ...options, capture: true });
  }

  const feedback = notice ? <div className="calendar-reschedule-notice" onPointerEnter={() => setNoticeHeld(true)}
    onPointerLeave={(event) => {
      if (!event.currentTarget.contains(document.activeElement)) setNoticeHeld(false);
    }} onFocus={() => setNoticeHeld(true)}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) setNoticeHeld(false);
    }}>
    <span role={notice.error ? 'alert' : 'status'}>{notice.text}</span>
    {notice.undo && <button type="button" className="text-button" disabled={busy} onClick={() => void undo()}>Undo</button>}
    {notice.error && <button type="button" className="text-button" aria-label="Dismiss calendar message"
      onClick={() => { setNoticeHeld(false); setNotice(undefined); }}><X size={16} aria-hidden /></button>}
  </div> : null;
  const desktopNotice = toolbarNotice ? document.getElementById('desktop-calendar-notice') : null;
  return {
    source: (event: CalendarOccurrence, day: string) => ({
      'data-calendar-drag-source': '',
      onPointerDown: (pointer: ReactPointerEvent<HTMLElement>) => start(pointer, event, day),
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        if (suppressClick.current) event.preventDefault();
      },
      onClickCapture: (click: React.MouseEvent<HTMLElement>) => {
        if (!suppressClick.current || !click.detail) return;
        suppressClick.current = false;
        click.preventDefault();
        click.stopPropagation();
      },
    }),
    feedback: feedback && desktopNotice ? createPortal(feedback, desktopNotice) : feedback,
  };
}

export type CalendarDragSource = ReturnType<typeof useCalendarReschedule>['source'];
