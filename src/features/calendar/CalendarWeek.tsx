// SPDX-License-Identifier: MIT
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import { offsetDays, overlapsCalendarDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { aboveHours, layoutDay, minutesPerDay, packDays } from '../../calendar/layout.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { WeekdayName } from './WeekdayName.tsx';
import { eventGridColor } from './eventGridColor.ts';
import { HourLabels, NowLine, emptyHour, useOpeningHours } from './hours.tsx';
import type { AddAt } from './hours.tsx';
import type { CalendarDragSource } from './useCalendarReschedule.tsx';

const fullDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

export function CalendarWeek({ start, selected, today, now, events, account, onDate, onOpen, onAdd, dragSource }: {
  start: string; selected: string; today: string; now: Date; events: CalendarOccurrence[]; account: CalendarAccount;
  onDate: (date: string) => void; onOpen: (event: CalendarOccurrence, date: string) => void; onAdd: AddAt;
  dragSource: CalendarDragSource;
}) {
  const hours = useOpeningHours(start);
  const days = Array.from({ length: 7 }, (_, index) => offsetDays(start, index));
  const label = (day: string) => new Date(day + 'T00:00:00Z');
  const bars = packDays(events.filter(aboveHours), days);
  const lines = Math.max(1, ...bars.map(({ lane }) => lane + 1));
  const timed = events.filter((event) => !aboveHours(event));
  const calendars = new Map(account.calendars.map((calendar) => [calendar.url, calendar]));

  function eventButton(event: CalendarOccurrence, day: string, placement: CSSProperties, bar?: { before: boolean; after: boolean }) {
    const calendar = calendars.get(event.source.calendar);
    const title = androidMailTitle(event.title);
    const when = event.allDay ? 'All day' : eventTimeLabel(event);
    const through = bar && event.lastDate > event.date ? `through ${fullDay.format(label(event.lastDate))}` : '';
    const name = [title, when, through, calendar?.name].filter(Boolean).join(' · ');
    return <button type="button" className="calendar-week-event" data-past={isPastEvent(event, now) || undefined} key={event.key} title={name} aria-label={name}
      data-from-before={bar?.before || undefined} data-goes-on={bar?.after || undefined}
      style={{ ...eventGridColor(calendar && calendarDisplayColor(calendar)), ...placement }}
      {...dragSource(event, day)} onClick={() => onOpen(event, day)}><span>{title}</span></button>;
  }

  return <section className="calendar-week" aria-label="Week schedule">
    <div className="calendar-week-columns calendar-week-head">
      <span aria-hidden />
      {days.map((day) => <button key={day} type="button" className="text-button calendar-week-date"
        data-calendar-drop-date={day}
        aria-current={day === today ? 'date' : undefined} aria-pressed={day === selected}
        aria-label={fullDay.format(label(day))} onClick={() => onDate(day)}>
        <WeekdayName date={label(day)} /><strong>{Number(day.slice(-2))}</strong>
      </button>)}
    </div>
    {bars.length > 0 && <div className="calendar-week-columns calendar-week-all-day" role="group" aria-label="All day">
      <span aria-hidden>All day</span>
      {days.map((day, index) => <div key={day} data-calendar-drop-date={day} aria-hidden
        style={{ gridColumn: index + 2, gridRow: `1 / span ${lines}` }} />)}
      {bars.map(({ event, from, to, lane }) => eventButton(event, days[from], { gridColumn: `${from + 2} / ${to + 3}`, gridRow: lane + 1 },
        { before: event.date < days[from], after: event.lastDate > days[to] }))}
    </div>}
    <div className="calendar-week-hours" ref={hours} tabIndex={0} role="region" aria-label="Hours of the week">
      <div className="calendar-week-columns calendar-week-timeline">
        <HourLabels />
        {days.map((day) => <div key={day} className="calendar-week-lane" role="group" aria-label={fullDay.format(label(day))}
          data-calendar-drop-date={day} data-calendar-drop-minutes={minutesPerDay} onClick={emptyHour(day, onAdd)}>
          {layoutDay(timed.filter((event) => overlapsCalendarDays(event, day)), day).flatMap(({ slots, lanes }) =>
            slots.map(({ event, start, end, lane }) => eventButton(event, day, {
              insetBlockStart: `${100 * start / minutesPerDay}%`, blockSize: `${100 * (end - start) / minutesPerDay}%`,
              insetInlineStart: `${100 * lane / lanes}%`, inlineSize: `${100 / lanes}%`,
            })))}
        </div>)}
        {days.includes(today) && <NowLine now={now} column={days.indexOf(today)} />}
      </div>
    </div>
  </section>;
}
