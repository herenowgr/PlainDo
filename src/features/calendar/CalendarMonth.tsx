// SPDX-License-Identifier: MIT
import { androidMailTitle } from '../../platform/androidApp.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { offsetDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { monthRow } from '../../calendar/layout.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { windowsDesktop } from '../../platform/windows.ts';
import { WeekdayName } from './WeekdayName.tsx';
import { formatDay, labelDate } from './dayLabels.ts';
import { eventGridColor } from './eventGridColor.ts';
import type { CalendarDragSource } from './useCalendarReschedule.tsx';

const lineGap = 2;

/** Every day shows as many events as its height allows (DS-CAL-11). */
export function CalendarMonth({ start, date, today, now, events, account, onDate, dragSource }: {
  start: string; date: string; today: string; now: Date; events: CalendarOccurrence[]; account: CalendarAccount;
  onDate: (date: string) => void; dragSource: CalendarDragSource;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState({ lines: 2, line: 14, top: 26 });
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    // The real sizes, because Android enlarges text on its own.
    const measure = () => {
      const cell = element.querySelector<HTMLElement>('.calendar-date');
      const list = cell?.querySelector('.calendar-date-events');
      const line = Math.ceil(probe.current?.getBoundingClientRect().height ?? 0);
      if (!cell || !list || !line || !cell.offsetHeight) return;
      const top = Math.ceil(list.getBoundingClientRect().top - cell.getBoundingClientRect().top);
      const lines = Math.max(1, Math.floor((cell.offsetHeight - top - 2 + lineGap) / (line + lineGap)));
      setRoom((old) => old.lines === lines && old.line === line && old.top === top ? old : { lines, line, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (probe.current) observer.observe(probe.current);
    return () => observer.disconnect();
  }, []);

  const colors = new Map(account.calendars.map((calendar) => [calendar.url, calendarDisplayColor(calendar)]));
  return <div className="calendar-month" ref={grid} aria-label="Days of the month"
    style={{ '--month-line': `${room.line}px`, '--month-row': `${room.top + 2 * (room.line + lineGap)}px` } as CSSProperties}>
    {Array.from({ length: 7 }, (_, index) => <span className="calendar-weekday" key={index}><WeekdayName date={labelDate(offsetDays(start, index))} />
      {!index && <span className="calendar-date-event calendar-month-probe" ref={probe} aria-hidden>0</span>}</span>)}
    {Array.from({ length: 6 }, (_, week) => {
      const days = Array.from({ length: 7 }, (_, index) => offsetDays(start, week * 7 + index));
      return monthRow(events, days, room.lines).map(({ count, hidden, bars }, index) => {
        const day = days[index];
        const labels = windowsDesktop ? bars.map(({ event }) => `${event.title}, ${event.allDay ? 'All day' : eventTimeLabel(event)}`) : [];
        return <button type="button" key={day} className="calendar-date" data-outside={day.slice(0, 7) !== date.slice(0, 7) || undefined}
          data-calendar-drop-date={day}
          aria-current={day === today ? 'date' : undefined} aria-pressed={date === day}
          aria-label={[`${formatDay(day)}, ${count} ${count === 1 ? 'event' : 'events'}`, ...labels].join('; ')} onClick={() => onDate(day)}>
          <span className="calendar-date-number">{Number(day.slice(-2))}</span>
          <span className="calendar-date-events" aria-hidden>
            {bars.map(({ event, lane, starts, ends, span }, bar) => <span className="calendar-date-event" key={event.key} title={labels[bar]}
              data-past={isPastEvent(event, now) || undefined} data-from-before={!starts || undefined} data-goes-on={!ends || undefined}
              {...dragSource(event, day)} style={{ ...eventGridColor(colors.get(event.source.calendar)), gridRow: lane + 1 }}>
              {span > 0 && <span style={{ inlineSize: `${span * 100}%` }}>{androidMailTitle(event.title)}</span>}</span>)}
            {hidden > 0 && <small style={{ gridRow: room.lines }}>+{hidden}</small>}
          </span>
        </button>;
      });
    })}
  </div>;
}
