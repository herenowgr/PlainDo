// SPDX-License-Identifier: MIT
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { holidayCalendar, birthdayCalendar } from '../../calendar/days.ts';
import { aboveHours, layoutDay, minutesPerDay } from '../../calendar/layout.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { CalendarEventList } from './CalendarEventList.tsx';
import { useCalendarEventStatus } from './CalendarTransferContext.tsx';
import { formatDay } from './dayLabels.ts';
import { eventGridColor } from './eventGridColor.ts';
import { HourLabels, NowLine, emptyHour, useOpeningHours } from './hours.tsx';
import type { AddAt } from './hours.tsx';
import type { CalendarDragSource } from './useCalendarReschedule.tsx';

const sideBySide = 4;
/** The height of one line of text, in minutes of the grid. */
const oneLine = 27;

/** Android Day: the hours, with all-day events above them (DS-CAL-12). */
export function CalendarDay({ day, today, now, events, account, onOpen, onAdd, dragSource }: {
  day: string; today: string; now: Date; events: CalendarOccurrence[]; account: CalendarAccount;
  onOpen: (event: CalendarOccurrence) => void; onAdd: AddAt; dragSource: CalendarDragSource;
}) {
  const hours = useOpeningHours(day);
  const eventStatus = useCalendarEventStatus();
  const [more, setMore] = useState<CalendarOccurrence[]>();
  const allDay = events.filter(aboveHours);

  function eventButton(event: CalendarOccurrence, className: string, placement?: CSSProperties, minutes = 0) {
    const calendar = account.calendars.find(({ url }) => url === event.source.calendar);
    const title = androidMailTitle(event.title);
    const status = eventStatus(event);
    const when = event.allDay ? '' : eventTimeLabel(event);
    const through = event.lastDate > event.date ? `through ${formatDay(event.lastDate)}` : '';
    const details = [when, className === 'calendar-day-all' && through, status].filter(Boolean).join(' · ');
    return <button type="button" key={event.key} className={className} data-past={isPastEvent(event, now) || undefined}
      data-short={minutes && minutes < 2 * oneLine ? '' : undefined}
      aria-label={[title, when || 'All day', through, calendar?.name, status].filter(Boolean).join(' · ')}
      style={{ ...eventGridColor(calendar && calendarDisplayColor(calendar)), ...placement }}
      {...dragSource(event, day)} onClick={() => onOpen(event)}><strong>{title}</strong>{details && <small>{details}</small>}</button>;
  }

  return <section className="calendar-day" aria-label={`Day schedule, ${events.length} ${events.length === 1 ? 'event' : 'events'}`}>
    {allDay.length > 0 && <div className="calendar-day-top" role="group" aria-label="All day" data-calendar-drop-date={day}>
      {allDay.map(event => <div className="calendar-week-columns" key={event.key}>
        <span className="calendar-day-kind">{event.source.calendar === holidayCalendar.url ? 'Holiday'
          : event.source.calendar === birthdayCalendar.url ? 'Birthday' : event.allDay ? 'All day' : ''}</span>
        {eventButton(event, 'calendar-day-all')}
      </div>)}
    </div>}
    <div className="calendar-week-hours" ref={hours} tabIndex={0} role="region" aria-label="Hours of the day">
      <div className="calendar-week-columns calendar-week-timeline">
        <HourLabels />
        <div className="calendar-week-lane" data-calendar-drop-date={day} data-calendar-drop-minutes={minutesPerDay} onClick={emptyHour(day, onAdd)}>
          {layoutDay(events.filter((event) => !aboveHours(event)), day, oneLine).flatMap(({ slots, lanes }) => {
            const full = lanes > sideBySide;
            const width = 100 / Math.min(lanes, sideBySide);
            const rest = full ? slots.filter(({ lane }) => lane >= sideBySide - 1) : [];
            return [...slots.filter((slot) => !rest.includes(slot)).map(({ event, start, end, lane }) => eventButton(event, 'calendar-day-event', {
              insetBlockStart: `${100 * start / minutesPerDay}%`, blockSize: `${100 * (end - start) / minutesPerDay}%`,
              insetInlineStart: `${width * lane}%`, inlineSize: `${width}%`,
            }, end - start)), rest.length > 0 && <button type="button" key={`more ${rest[0].event.key}`} className="calendar-day-more"
              aria-label={`${rest.length} more events at this time`} onClick={() => setMore(rest.map(({ event }) => event))} style={{
                insetBlockStart: `${100 * Math.min(rest[0].start, minutesPerDay - 48) / minutesPerDay}%`, insetInlineStart: `${width * (sideBySide - 1)}%`, inlineSize: `${width}%`,
              }}>+{rest.length}</button>];
          })}
          {day === today && <NowLine now={now} />}
        </div>
      </div>
    </div>
    {more && <CompactDialog title="More events" onCancel={() => setMore(undefined)}>
      <div className="calendar-day-rest"><CalendarEventList now={now} events={more} account={account} onOpen={onOpen} /></div>
      <div className="record-controls"><button type="button" className="text-button" onClick={() => setMore(undefined)}>Close</button></div>
    </CompactDialog>}
  </section>;
}
