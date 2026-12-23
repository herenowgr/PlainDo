// SPDX-License-Identifier: MIT
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { formatDay } from './dayLabels.ts';

export function CalendarEventList({ now, events, account, onOpen }: {
  now: Date; events: CalendarOccurrence[]; account: CalendarAccount; onOpen: (event: CalendarOccurrence) => void;
}) {
  return <ul className="records calendar-event-list">
    {events.map((event) => {
      const calendar = account.calendars.find(({ url }) => url === event.source.calendar);
      return <li key={event.key}><button className="list-link calendar-event calendar-event-action" type="button"
        data-past={isPastEvent(event, now) || undefined}
        style={{ '--event-color': calendar && calendarDisplayColor(calendar) } as CSSProperties} onClick={() => onOpen(event)}>
        <span className="calendar-name">{event.title}</span>
        <small>{event.allDay ? 'All day' : eventTimeLabel(event)}{event.lastDate > event.date && ` · through ${formatDay(event.lastDate)}`}{calendar && ` · ${calendar.name}`}
          {event.source.transferring ? ' · Transfer pending' : event.source.conflicted ? ' · Sync conflict' : event.source.pending && ' · Pending sync'}</small>
      </button></li>;
    })}
  </ul>;
}
