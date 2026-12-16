// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { offsetDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { eventGridColor } from './eventGridColor.ts';
import type { CalendarDragSource } from './useCalendarReschedule.tsx';

const minutesPerDay = 24 * 60;
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const fullDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const hourLabel = new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' });

function minutes(time: string) {
  const [hours, mins] = time.split(':').map(Number);
  return hours * 60 + mins;
}

function layoutDay(events: CalendarOccurrence[], day: string) {
  const slots = events.map((event) => {
    const start = event.date < day ? 0 : minutes(event.time);
    const end = event.endDate > day ? minutesPerDay : minutes(event.endTime);
    return { event, start, end: Math.min(minutesPerDay, Math.max(start + 20, end)), lane: 0 };
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  const groups: { slots: typeof slots; laneEnds: number[]; end: number }[] = [];

  for (const slot of slots) {
    let group = groups.at(-1);
    if (!group || slot.start >= group.end) {
      group = { slots: [], laneEnds: [], end: slot.end };
      groups.push(group);
    }
    const freeLane = group.laneEnds.findIndex((end) => end <= slot.start);
    slot.lane = freeLane === -1 ? group.laneEnds.length : freeLane;
    group.laneEnds[slot.lane] = slot.end;
    group.end = Math.max(group.end, slot.end);
    group.slots.push(slot);
  }
  return groups.flatMap(({ slots, laneEnds }) => slots.map((slot) => ({ ...slot, lanes: laneEnds.length })));
}

export function CalendarWeek({ start, selected, today, events, account, onDate, onOpen, dragSource }: {
  start: string; selected: string; today: string; events: CalendarOccurrence[]; account: CalendarAccount;
  onDate: (date: string) => void; onOpen: (event: CalendarOccurrence, date: string) => void;
  dragSource: CalendarDragSource;
}) {
  const hours = useRef<HTMLDivElement>(null);
  const firstHour = useRef<HTMLSpanElement>(null);
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = offsetDays(start, index);
    const daily = events.filter((event) => event.date <= day && event.lastDate >= day);
    return { day, label: new Date(day + 'T00:00:00Z'), allDay: daily.filter((event) => event.allDay),
      timed: layoutDay(daily.filter((event) => !event.allDay), day) };
  });
  const calendars = new Map(account.calendars.map((calendar) => [calendar.url, calendar]));

  useLayoutEffect(() => {
    if (hours.current && firstHour.current) hours.current.scrollTop = firstHour.current.offsetTop;
  }, [start]);

  function eventButton(event: CalendarOccurrence, day: string, placement: CSSProperties = {}) {
    const calendar = calendars.get(event.source.calendar);
    const when = event.allDay ? 'All day' : `${event.time}–${event.endTime}`;
    const label = [event.title, when, calendar?.name].filter(Boolean).join(' · ');
    return <button type="button" className="calendar-week-event" key={event.key} title={label} aria-label={label}
      style={{ ...eventGridColor(calendar && calendarDisplayColor(calendar)), ...placement }}
      {...dragSource(event, day)} onClick={() => onOpen(event, day)}><span>{event.title}</span></button>;
  }

  return <section className="calendar-week" aria-label="Week schedule">
    <div className="calendar-week-columns calendar-week-head">
      <span aria-hidden />
      {days.map(({ day, label }) => <button key={day} type="button" className="text-button calendar-week-date"
        data-calendar-drop-date={day}
        aria-current={day === today ? 'date' : undefined} aria-pressed={day === selected}
        aria-label={fullDay.format(label)} onClick={() => onDate(day)}>
        <span>{weekday.format(label)}</span><strong>{Number(day.slice(-2))}</strong>
      </button>)}
    </div>
    {days.some(({ allDay }) => allDay.length > 0) && <div className="calendar-week-columns calendar-week-all-day">
      <span>All day</span>
      {days.map(({ day, label, allDay }) => <div key={day} data-calendar-drop-date={day} role="group" aria-label={fullDay.format(label)}>
        {allDay.map((event) => eventButton(event, day))}
      </div>)}
    </div>}
    <div className="calendar-week-hours" ref={hours} tabIndex={0} role="region" aria-label="Hours of the week">
      <div className="calendar-week-columns calendar-week-timeline">
        <div className="calendar-week-times" aria-hidden>{Array.from({ length: 24 }, (_, hour) =>
          <span key={hour} ref={hour === 8 ? firstHour : undefined}>{hourLabel.format(Date.UTC(2020, 0, 1, hour))}</span>)}</div>
        {days.map(({ day, label, timed }) => <div key={day} className="calendar-week-lane" role="group" aria-label={fullDay.format(label)}
          data-calendar-drop-date={day} data-calendar-drop-minutes={minutesPerDay}>
          {timed.map(({ event, start, end, lane, lanes }) => eventButton(event, day, {
            insetBlockStart: `${100 * start / minutesPerDay}%`, blockSize: `${100 * (end - start) / minutesPerDay}%`,
            insetInlineStart: `${100 * lane / lanes}%`, inlineSize: `${100 / lanes}%`,
          }))}
        </div>)}
      </div>
    </div>
  </section>;
}
