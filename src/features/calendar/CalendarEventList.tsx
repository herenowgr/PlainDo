// SPDX-License-Identifier: MIT
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { useCalendarEventStatus } from './CalendarTransferContext.tsx';
import { formatDay } from './dayLabels.ts';

export function CalendarEventList({ now, events, account, onOpen }: {
  now: Date; events: CalendarOccurrence[]; account: CalendarAccount; onOpen: (event: CalendarOccurrence) => void;
}) {
  const eventStatus = useCalendarEventStatus();
  return <ul className="records calendar-event-list">
    {events.map((event) => {
      const calendar = account.calendars.find(({ url }) => url === event.source.calendar);
      const status = eventStatus(event);
      return <li key={event.key}><button className="list-link calendar-event calendar-event-action" type="button"
        data-past={isPastEvent(event, now) || undefined}
        style={{ '--event-color': calendar && calendarDisplayColor(calendar) } as CSSProperties} onClick={() => onOpen(event)}>
        <span className="calendar-name">{androidMailTitle(event.title)}</span>
        <small>{event.allDay ? 'All day' : eventTimeLabel(event)}{event.lastDate > event.date && ` · through ${formatDay(event.lastDate)}`}{calendar && ` · ${calendar.name}`}
          {status && ` · ${status}`}</small>
      </button></li>;
    })}
  </ul>;
}
