// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const quarterHeight = 16;

export function DesktopTimeline({ events, account, date, open, preparing, acceptsTask }: {
  events: CalendarOccurrence[]; account: CalendarAccount; date: string; open: (event: CalendarOccurrence) => void; preparing: boolean; acceptsTask?: boolean;
}) {
  const allDay = events.filter((event) => event.allDay);
  const timed = events.filter((event) => !event.allDay).map((event) => ({ event,
    start: event.date < date ? 0 : minutes(event.time),
    end: event.endDate > date ? 24 * 60 : minutes(event.endTime),
  })).sort((a, b) => a.start - b.start);
  const early = Math.min(9, ...timed.map(({ start }) => Math.floor(start / 60)));
  const late = Math.max(16, ...timed.map(({ end }) => Math.ceil(end / 60)));
  const hours = Array.from({ length: late - early + 1 }, (_, index) => early + index);
  const lanes: number[] = [];
  const blocks = timed.map(({ event, start, end }) => {
    const row = 1 + Math.floor((start - early * 60) / 15);
    const endRow = Math.max(row + 2, 1 + Math.ceil((end - early * 60) / 15));
    const available = lanes.findIndex((lastRow) => lastRow <= row);
    const lane = available === -1 ? lanes.length : available;
    lanes[lane] = endRow;
    return { event, row, endRow, lane, showTime: end - start > 30 };
  });
  const color = (event: CalendarOccurrence) => {
    const source = account.calendars.find(({ url }) => url === event.source.calendar);
    return source && calendarDisplayColor(source);
  };

  if (preparing) return <p role="status">Opening day…</p>;
  return <>
    {allDay.map((event) => <button type="button" className="desktop-timeline-event desktop-all-day" key={event.key}
      style={{ '--desktop-event-color': color(event) } as CSSProperties} onClick={() => open(event)}>{event.title}</button>)}
    <div className="desktop-timeline" aria-label="Day schedule" data-record-drop-date={acceptsTask ? date : undefined}
      data-record-drop-start={early * 60} data-record-drop-quarters={(late - early) * 4} data-record-drop-slot={quarterHeight} style={{
      gridTemplateColumns: `2.9rem repeat(${Math.max(1, lanes.length)}, minmax(0, 1fr))`, gridAutoRows: `${quarterHeight}px`,
    }}>
      {hours.map((hour, index) => <div className="desktop-hour" key={hour} style={{ gridRow: 1 + index * 4 }} aria-hidden="true">
        <span>{String(hour).padStart(2, '0')}:00</span><span />
      </div>)}
      {blocks.map(({ event, row, endRow, lane, showTime }) => (
        <button type="button" className="desktop-timeline-event" key={event.key} onClick={() => open(event)}
          title={event.title} aria-label={`${event.title}, ${event.time}–${event.endTime}`}
          style={{ gridRow: `${row} / ${endRow}`, gridColumn: 2 + lane, '--desktop-event-color': color(event) } as CSSProperties}>
          <strong>{event.title}</strong>{showTime && <small>{event.time}–{event.endTime}</small>}
        </button>
      ))}
    </div>
  </>;
}
