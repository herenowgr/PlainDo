// SPDX-License-Identifier: MIT
import type { CSSProperties } from 'react';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { formatHour, formatTime } from '../../design/timeFormat.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { localDate } from '../../core/models/collection.ts';
import { isPastEvent } from '../../calendar/pastEvents.ts';
import type { CalendarDragSource } from '../calendar/useCalendarReschedule.tsx';
import { useNow } from '../calendar/useNow.ts';
import { hourTime } from '../calendar/hours.tsx';
import type { AddAt } from '../calendar/hours.tsx';
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function DesktopTimeline({ events, account, date, open, preparing, acceptsTask, dragSource, spacious, onAdd }: {
  events: CalendarOccurrence[]; account: CalendarAccount; date: string; open: (event: CalendarOccurrence) => void; preparing: boolean; acceptsTask?: boolean;
  dragSource?: CalendarDragSource;
  spacious?: boolean;
  onAdd?: AddAt;
}) {
  const now = useNow();
  const quarterHeight = spacious ? 24 : 16;
  const allDay = events.filter((event) => event.allDay);
  const timed = events.filter((event) => !event.allDay).map((event) => ({ event,
    start: event.date < date ? 0 : minutes(event.time),
    end: event.endDate > date ? 24 * 60 : minutes(event.endTime),
  })).sort((a, b) => a.start - b.start);
  // Today opens an hour before now. Events that ended by then stay one line each above the hours.
  const opening = date === localDate(now) ? Math.max(0, now.getHours() - 1) : undefined;
  const past = opening === undefined ? [] : timed.filter(({ end }) => end <= opening * 60);
  const shown = timed.filter((entry) => !past.includes(entry));
  // An empty hour before the first event and after the last one leaves room to drag them earlier or later.
  const early = Math.max(0, Math.min(opening ?? 9, ...shown.map(({ start }) => Math.floor(start / 60) - 1)));
  const late = Math.min(24, Math.max(opening === undefined ? 16 : early + 6, ...shown.map(({ end }) => Math.ceil(end / 60) + 1)));
  const hours = Array.from({ length: late - early + 1 }, (_, index) => early + index);
  const current = now.getHours() * 60 + now.getMinutes() - early * 60;
  const showsNow = opening !== undefined && current >= 0 && current <= (late - early) * 60;
  const lanes: number[] = [];
  const blocks = shown.map(({ event, start, end }) => {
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
  const details = (event: CalendarOccurrence) => {
    const name = spacious && account.calendars.find(({ url }) => url === event.source.calendar)?.name;
    const status = event.source.transferring ? 'Transfer pending' : event.source.conflicted ? 'Sync conflict'
      : event.source.pending ? 'Pending sync' : '';
    return [name, status].filter(Boolean).join(' · ');
  };

  if (preparing && !events.length) return <p role="status">Opening day…</p>;
  if (spacious && !events.length) return <p className="empty">No events on this day.</p>;
  return <>
    {allDay.map((event) => <button type="button" className="desktop-timeline-event desktop-all-day" data-past={isPastEvent(event, now) || undefined} key={event.key}
      style={{ '--desktop-event-color': color(event) } as CSSProperties}
      {...dragSource?.(event, date)} onClick={() => open(event)}>
      {event.title}{details(event) && <small>{details(event)}</small>}
    </button>)}
    {past.length > 0 && <section className="desktop-timeline-past" aria-label="Earlier today">
      {past.map(({ event }) => <button type="button" key={event.key} {...dragSource?.(event, date)} onClick={() => open(event)}
        style={{ '--desktop-event-color': color(event) } as CSSProperties}>
        <small>{formatTime(event.time)}</small><span>{event.title}</span>
      </button>)}
    </section>}
    <div className="desktop-timeline" aria-label="Day schedule" data-record-drop-date={acceptsTask ? date : undefined}
      data-calendar-drop-date={dragSource ? date : undefined} data-calendar-drop-start={early * 60}
      data-calendar-drop-minutes={(late - early) * 60} data-calendar-drop-slot={quarterHeight}
      data-record-drop-start={early * 60} data-record-drop-quarters={(late - early) * 4} data-record-drop-slot={quarterHeight}
      onClick={onAdd && ((event) => {
        if ((event.target as Element).closest('button')) return;
        const hour = early + Math.floor((event.clientY - event.currentTarget.getBoundingClientRect().top) / (4 * quarterHeight));
        if (hour < late) onAdd(date, hourTime(hour));
      })} style={{
      gridTemplateColumns: `2.9rem repeat(${Math.max(1, lanes.length)}, minmax(0, 1fr))`, gridAutoRows: `${quarterHeight}px`,
    }}>
      {hours.map((hour, index) => <div className="desktop-hour" key={hour} style={{ gridRow: 1 + index * 4 }} aria-hidden="true">
        <span>{formatHour(hour)}</span><span />
      </div>)}
      {blocks.map(({ event, row, endRow, lane, showTime }) => {
        const info = details(event);
        const time = eventTimeLabel(event);
        return <button type="button" className="desktop-timeline-event" data-past={isPastEvent(event, now) || undefined} key={event.key} {...dragSource?.(event, date)} onClick={() => open(event)}
          title={event.title} aria-label={[event.title, time, info].filter(Boolean).join(', ')}
          style={{ gridRow: `${row} / ${endRow}`, gridColumn: 2 + lane, '--desktop-event-color': color(event) } as CSSProperties}>
          <strong>{event.title}</strong>{(showTime || spacious || info) && <small>{[time, info].filter(Boolean).join(' · ')}</small>}
        </button>;
      })}
      {showsNow && <div className="calendar-now" aria-hidden style={{ insetBlockStart: `${current / 15 * quarterHeight}px` }}><span /></div>}
    </div>
  </>;
}
