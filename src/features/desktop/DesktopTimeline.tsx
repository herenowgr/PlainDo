// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { recordDragType } from './DesktopMove.tsx';

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function DesktopTimeline({ events, account, date, open, preparing, drop }: {
  events: CalendarOccurrence[]; account: CalendarAccount; date: string; open: (event: CalendarOccurrence) => void; preparing: boolean; drop?: (time: string) => void;
}) {
  const allDay = events.filter((event) => event.allDay);
  const timed = events.filter((event) => !event.allDay);
  const start = (event: CalendarOccurrence) => event.date < date ? 0 : minutes(event.time);
  const end = (event: CalendarOccurrence) => event.endDate > date ? 24 * 60 : minutes(event.endTime);
  const early = Math.min(9, ...timed.map((event) => Math.floor(start(event) / 60)));
  const late = Math.max(17, ...timed.map((event) => Math.ceil(end(event) / 60)));
  const hours = Array.from({ length: late - early }, (_, index) => early + index);
  const color = (event: CalendarOccurrence) => {
    const source = account.calendars.find(({ url }) => url === event.source.calendar);
    return source && calendarDisplayColor(source);
  };

  if (preparing) return <p role="status">Opening day…</p>;
  return <>
    {allDay.map((event) => <button type="button" className="desktop-timeline-event desktop-all-day" key={event.key}
      style={{ '--desktop-event-color': color(event) } as CSSProperties} onClick={() => open(event)}>{event.title}</button>)}
    <div className="desktop-timeline" aria-label="Day schedule" style={{ gridTemplateRows: `repeat(${hours.length * 4}, 15px)` }}
      onDragOver={drop && ((event) => {
        if (event.dataTransfer.types.includes(recordDragType)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }
      })} onDrop={drop && ((event) => {
        if (!event.dataTransfer.types.includes(recordDragType)) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        const quarter = Math.max(0, Math.min(hours.length * 4 - 1, Math.floor((event.clientY - bounds.top) / 15)));
        const minute = early * 60 + quarter * 15;
        drop(`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
      })}>
      {hours.map((hour, index) => <div className="desktop-hour" key={hour} style={{ gridRow: 1 + index * 4 }}>
        <span>{String(hour).padStart(2, '0')}:00</span><span aria-hidden="true" />
      </div>)}
      {timed.map((event) => {
        const row = 1 + Math.floor((start(event) - early * 60) / 15);
        const span = Math.max(2, Math.ceil((end(event) - early * 60) / 15) - row + 1);
        return <button type="button" className="desktop-timeline-event" key={event.key} onClick={() => open(event)}
          style={{ gridRow: `${row} / span ${span}`, '--desktop-event-color': color(event) } as CSSProperties}>
          <strong>{event.title}</strong><small>{event.time} – {event.endTime}</small>
        </button>;
      })}
    </div>
  </>;
}
