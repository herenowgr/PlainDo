// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Check, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { calendarMoveListDestinations, canMoveEventToList } from '../../application/calendarTransfers.ts';
import { findRescheduledResource, refreshDraggedOccurrence, rescheduleCalendarEvent, undoCalendarReschedule } from '../../application/calendarReschedule.ts';
import type { CalendarReschedule } from '../../application/calendarReschedule.ts';
import { useCalendarTransfers } from './CalendarTransferContext.tsx';
import { eventEditRestriction } from './EventEditor.tsx';
import { findCalendarOccurrence, type CalendarOccurrence } from '../../calendar/events.ts';
import { calendarDisplayColor, canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { formatTime } from '../../design/timeFormat.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { isDesktop } from '../../platform/windows.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';

type Drop = { date: string; minute?: number };
type Notice = { text: string; error?: boolean; undo?: CalendarReschedule; undoLink?: () => Promise<void> };
const collectionDropSelector = '[data-record-drop-list], [data-event-drop-list], [data-event-drop-project]';
const dropListOf = (target: HTMLElement | null) => target?.dataset.recordDropList ?? target?.dataset.eventDropList;
const cannotMoveToList = 'This event cannot be moved to a list. Open it to see the available actions.';
const minuteTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const displayedMinute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const dayStamp = (date: string) => Date.parse(`${date}T00:00:00Z`);
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function slotAt(target: HTMLElement, y: number) {
  const { calendarDropStart, calendarDropMinutes, calendarDropSlot } = target.dataset;
  if (calendarDropMinutes === undefined) return;
  const rect = target.getBoundingClientRect();
  const minutes = Number(calendarDropMinutes);
  const slot = Number(calendarDropSlot) || rect.height * 15 / minutes;
  return Number(calendarDropStart ?? 0) + Math.max(0, Math.min(minutes / 15 - 1, Math.floor((y - rect.top) / slot))) * 15;
}

/** The day under a point, also behind an event bar that covers several days. */
const dayAt = (x: number, y: number) => document.elementsFromPoint(x, y)
  .map((element) => element.closest<HTMLElement>('[data-calendar-drop-date]')).find((element) => !!element) ?? null;

export function useCalendarReschedule(account: CalendarAccount | null | undefined, sync: CalendarSync, preparing: boolean, toolbarNotice = isDesktop) {
  const transfers = useCalendarTransfers();
  const statusId = useId();
  const gesture = useRef<() => void>(undefined);
  const suppressClick = useRef(false);
  const touchRescheduling = useRef(false);
  const writing = useRef(false);
  const [notice, setNotice] = useState<Notice>();
  const [presentedMove, setPresentedMove] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [noticeHeld, setNoticeHeld] = useState(false);
  const showNotice = !!notice && (!notice.undo || notice === presentedMove);
  useEffect(() => () => gesture.current?.(), []);
  useEffect(() => {
    if (!notice?.undo || notice === presentedMove || preparing) return;
    if (!findRescheduledResource(sync.cache, notice.undo)) return;
    // Let the calendar paint the changed position before announcing the move.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setPresentedMove(notice)); });
    return () => cancelAnimationFrame(frame);
  }, [notice, presentedMove, preparing, sync.cache]);
  useEffect(() => {
    if (!showNotice || notice?.error || noticeHeld || busy) return;
    const timer = window.setTimeout(() => setNotice(undefined), undoNoticeTimeout());
    return () => window.clearTimeout(timer);
  }, [notice, noticeHeld, busy, showNotice]);

  function failure(error: unknown) {
    setNotice({ text: error instanceof Error ? error.message : 'The event could not be moved.', error: true });
  }

  async function moveToList(shown: CalendarOccurrence, destination: Parameters<NonNullable<typeof transfers>['moveToList']>[2]) {
    writing.current = true;
    setBusy(true);
    try {
      const event = await refreshDraggedOccurrence(shown, sync.refreshVersion);
      if (!canMoveEventToList(event)) throw new Error(cannotMoveToList);
      transfers?.moveToList(event, false, destination);
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  async function move(shown: CalendarOccurrence, origin: string, drop: Drop) {
    writing.current = true;
    setBusy(true);
    try {
      const { event, data } = await rescheduleCalendarEvent(shown, origin, drop, sync);
      if (!data) {
        setNotice({ text: event.allDay ? 'All-day events move to another day. Open the event to set a time.'
          : drop.minute === undefined ? 'The event is already on this day.' : `The event is already at ${formatTime(event.time)}.` });
        return;
      }
      const moved = findCalendarOccurrence({ ...event.source, data }, event);
      const day = (date: string) => dayLabel.format(new Date(`${date}T00:00:00Z`));
      const endDay = moved && moved.endDate !== moved.date ? day(moved.endDate) + ' ' : '';
      const range = moved && !moved.allDay ? ` · ${formatTime(moved.time)}–${endDay}${formatTime(moved.endTime)}` : '';
      setNotice({ text: `Event moved to ${day(moved?.date ?? drop.date)}${range}`, undo: { event, data } });
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  async function linkToProject(event: CalendarOccurrence, target: string) {
    writing.current = true;
    setBusy(true);
    try {
      const result = await transfers?.linkToProject?.(await refreshDraggedOccurrence(event, sync.refreshVersion), target);
      if (result) setNotice({ text: `Event linked to ${result.title}.`, undoLink: result.undo });
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  async function undo() {
    if (notice?.undoLink && !writing.current) {
      writing.current = true;
      setBusy(true);
      try {
        await notice.undoLink();
        setNotice({ text: 'Link removed.' });
      } catch (error) { failure(error); }
      finally { writing.current = false; setBusy(false); }
      return;
    }
    if (!notice?.undo || writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      const saving = undoCalendarReschedule(sync.cache, notice.undo, sync.save);
      if (!saving) {
        setNotice({ text: 'The event has changed since the move.', error: true });
        return;
      }
      await saving;
      setNotice({ text: 'Event moved back.' });
    } catch (error) { failure(error); }
    finally { writing.current = false; setBusy(false); }
  }

  function start(pointer: ReactPointerEvent<HTMLElement>, event: CalendarOccurrence, shownDay: string) {
    suppressClick.current = false;
    if (pointer.button !== 0 || !pointer.isPrimary || writing.current) return;
    const source = pointer.currentTarget;
    const area = source.closest<HTMLElement>('[data-calendar-reschedule]');
    if (!area) return;
    const calendar = account?.calendars.find(({ url }) => url === event.source.calendar);
    const unversioned = event.editRestriction === 'version' && !!calendar?.visible && canWriteCalendar(calendar) &&
      !event.source.transferring && !event.source.conflicted;
    const restriction = unversioned ? undefined : eventEditRestriction(event, calendar);
    const { clientX, clientY, pointerId } = pointer;
    const touch = pointer.pointerType === 'touch';
    const frame = isDesktop && !touch ? source.closest<HTMLElement>('.desktop-frame') : null;
    const canMoveToList = frame && transfers && !restriction && (unversioned && !event.recurring || canMoveEventToList(event));
    const nativeScroll = touch && area.hasAttribute('data-calendar-touch-navigation');
    const sourceSlot = source.closest<HTMLElement>('[data-calendar-drop-date]');
    // A bar of several days moves from the day that was grabbed.
    const origin = sourceSlot ? shownDay : dayAt(clientX, clientY)?.dataset.calendarDropDate ?? shownDay;
    const grabbed = sourceSlot ? slotAt(sourceSlot, clientY) : undefined;
    const startMinute = displayedMinute(event.time);
    const offset = grabbed === undefined ? 0 : Math.max(0, grabbed - Math.floor(startMinute / 15) * 15);
    gesture.current?.();
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let active = false;
    let target: HTMLElement | null = null;
    let listTarget: HTMLElement | null = null;
    let eligibleLists: HTMLElement[] = [];
    let label: HTMLElement | undefined;
    let ghost: HTMLElement | undefined;
    let ghostMinute: number | undefined;
    let lastPointer: PointerEvent | undefined;
    let openedGroup: HTMLDetailsElement | undefined;
    let timer: number | undefined;
    const displayedDuration = (dayStamp(event.endDate) - dayStamp(event.date)) / 60_000 + displayedMinute(event.endTime) - startMinute;

    function clearTarget() {
      target?.removeAttribute('data-calendar-drop-over');
      ghost?.remove();
      ghost = undefined;
      ghostMinute = undefined;
    }

    function dropMinute(y: number) {
      if (!target || event.allDay || origin !== event.date) return;
      const minute = slotAt(target, y);
      return minute === undefined ? undefined : Math.max(Number(target.dataset.calendarDropStart ?? 0), minute - offset);
    }

    function showGhost(target: HTMLElement, minute: number) {
      if (ghostMinute === minute) return;
      ghostMinute = minute;
      if (!ghost) {
        ghost = document.createElement('span');
        ghost.className = 'calendar-event-drag-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        if (calendar) ghost.style.setProperty('--event-color', calendarDisplayColor(calendar) ?? '');
        const title = document.createElement('strong');
        title.textContent = androidMailTitle(event.title);
        ghost.append(title, document.createElement('small'));
        target.append(ghost);
      }
      const first = Number(target.dataset.calendarDropStart ?? 0);
      const minutes = Number(target.dataset.calendarDropMinutes);
      const quarter = Number(target.dataset.calendarDropSlot);
      const duration = Math.min(displayedDuration > 0 ? displayedDuration : 30, first + minutes - minute);
      const dimension = (value: number) => quarter ? `${value / 15 * quarter}px` : `${value / minutes * 100}%`;
      ghost.style.insetBlockStart = dimension(minute - first);
      ghost.style.blockSize = dimension(duration);
      ghost.toggleAttribute('data-short', duration < 30);
      ghost.lastElementChild!.textContent = formatTime(minuteTime(minute));
    }

    function showLabel() {
      const action = listTarget?.hasAttribute('data-record-drop-over') ? listTarget : target?.matches('.desktop-icon-button') ? target : null;
      if (label?.parentElement === action) return;
      label?.remove();
      if (!action) { label = undefined; return; }
      label = document.createElement('span');
      label.className = 'calendar-event-drop-label';
      label.setAttribute('aria-hidden', 'true');
      label.textContent = action === listTarget ? action.dataset.eventDropProject ? 'Link here' : 'Move here' : 'Keep time';
      action.append(label);
    }

    function clean() {
      window.clearTimeout(timer);
      controller.abort();
      clearTarget();
      listTarget?.removeAttribute('data-record-drop-over');
      eligibleLists.forEach((list) => list.removeAttribute('data-calendar-list-drop'));
      label?.remove();
      if (openedGroup) openedGroup.open = false;
      source.removeAttribute('data-calendar-dragging');
      touchRescheduling.current = false;
      gesture.current = undefined;
    }
    gesture.current = clean;

    function activate() {
      active = true;
      suppressClick.current = true;
      source.setPointerCapture(pointerId);
      if (restriction || event.recurring && !frame) {
        const text = restriction === 'This calendar is read-only.' && calendar
          ? `${calendar.name} is read-only. Event can’t be moved.`
          : restriction ?? 'Open the event to choose which occurrences to move.';
        setNotice({ text, error: true });
        return;
      }
      touchRescheduling.current = touch;
      source.setAttribute('data-calendar-dragging', '');
      if (canMoveToList) {
        eligibleLists = [...frame.querySelectorAll<HTMLElement>(collectionDropSelector)]
          .filter((list) => list.dataset.eventDropProject ? !!transfers.linkToProject : calendarMoveListDestinations.some((file) => file === dropListOf(list)));
        eligibleLists.forEach((list) => list.setAttribute('data-calendar-list-drop', ''));
      }
    }

    function track(eventPointer: PointerEvent) {
      if (eventPointer.pointerId !== pointerId) return;
      if (!active && Math.hypot(eventPointer.clientX - clientX, eventPointer.clientY - clientY) < 6) return;
      if (!active && touch) { clean(); return; }
      if (!active) activate();
      if (restriction || event.recurring && !frame) return;
      lastPointer = eventPointer;
      const hit = document.elementFromPoint(eventPointer.clientX, eventPointer.clientY);
      const group = frame && hit?.closest<HTMLDetailsElement>('[data-record-drop-group]');
      if (group && canMoveToList && frame.contains(group) && !group.open) {
        group.open = true;
        openedGroup = group;
      }
      const candidate = frame && hit?.closest<HTMLElement>(collectionDropSelector);
      const nextList = candidate && frame.contains(candidate) ? candidate : null;
      if (nextList !== listTarget) {
        listTarget?.removeAttribute('data-record-drop-over');
        listTarget = nextList;
        if (listTarget?.hasAttribute('data-calendar-list-drop')) {
          listTarget?.setAttribute('data-record-drop-over', '');
        }
      }
      const next = event.recurring ? null : dayAt(eventPointer.clientX, eventPointer.clientY);
      if (next !== target) {
        clearTarget();
        target = next && area?.contains(next) ? next : null;
        target?.setAttribute('data-calendar-drop-over', '');
      }
      const minute = dropMinute(eventPointer.clientY);
      if (target && minute !== undefined) showGhost(target, minute);
      showLabel();
    }

    if (touch) timer = window.setTimeout(activate, 350);
    if (nativeScroll) {
      window.addEventListener('touchstart', (event) => {
        if (event.touches.length > 1) clean();
      }, { ...options, passive: true });
    }
    window.addEventListener('pointermove', track, options);
    window.addEventListener('scroll', () => { if (lastPointer) track(lastPointer); }, { ...options, capture: true });
    window.addEventListener('pointerup', (eventPointer) => {
      if (eventPointer.pointerId !== pointerId) return;
      if (active) track(eventPointer);
      const date = target?.dataset.calendarDropDate;
      const minute = dropMinute(eventPointer.clientY);
      const destination = calendarMoveListDestinations.find((file) => file === dropListOf(listTarget));
      const projectTarget = listTarget?.hasAttribute('data-calendar-list-drop') && listTarget.dataset.eventDropProject;
      const calendarTarget = event.recurring && frame && dayAt(eventPointer.clientX, eventPointer.clientY);
      clean();
      if (!active || restriction) return;
      if (date) {
        void move(event, origin, { date, minute });
      } else if (projectTarget) {
        void linkToProject(event, projectTarget);
      } else if (destination) {
        if (canMoveToList && transfers) {
          void moveToList(event, { destination, trigger: source });
        } else {
          const text = !transfers ? 'Open a collection before moving this event to a list.' : cannotMoveToList;
          setNotice({ text, error: true });
        }
      } else if (calendarTarget && area.contains(calendarTarget)) {
        setNotice({ text: 'Open the event to choose which occurrences to move.', error: true });
      }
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

  const feedback = showNotice && notice ? <div className="calendar-reschedule-notice" onPointerEnter={() => setNoticeHeld(true)}
    onPointerLeave={(event) => {
      if (!event.currentTarget.contains(document.activeElement)) setNoticeHeld(false);
    }} onFocus={() => setNoticeHeld(true)}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) setNoticeHeld(false);
    }}>
    <span id={statusId} className={notice.error ? 'error' : undefined} role={notice.error ? 'alert' : 'status'}>
      {notice.undo && <Check size={16} aria-hidden />}{notice.text}
    </span>
    {(notice.undo || notice.undoLink) && <button type="button" className="text-button" aria-describedby={statusId} disabled={busy} onClick={() => void undo()}>Undo</button>}
    {notice.error && <button type="button" className="text-button" aria-label="Dismiss calendar message"
      onClick={() => { setNoticeHeld(false); setNotice(undefined); }}><X size={16} aria-hidden /></button>}
  </div> : null;
  const desktopNotice = toolbarNotice ? document.getElementById('desktop-calendar-notice') : null;
  return {
    isTouchRescheduling: () => touchRescheduling.current,
    source: (event: CalendarOccurrence, day: string) => ({
      'data-calendar-drag-source': event.key,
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
