// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { offsetDays } from '../../calendar/events.ts';
import { localDate } from '../../core/models/collection.ts';
import type { CalendarSync } from '../calendar/useCalendarSync.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { useCalendarFeed } from '../calendar/useCalendarFeed.ts';
import { DesktopTimeline } from './DesktopTimeline.tsx';
import { DesktopCalendarVisibility } from '../calendar/CalendarVisibility.tsx';
import { useCalendarReschedule } from '../calendar/useCalendarReschedule.tsx';

const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function DesktopToday({ onOpenDay, acceptsTask }: { onOpenDay: (date: string, connect?: boolean) => void; acceptsTask?: boolean }) {
  const [date, setDate] = useState(localDate);
  const calendar = useCalendar();
  const account = calendar?.account;
  return <div data-calendar-reschedule>
    <div className="desktop-day-picker">
      <button type="button" className="desktop-icon-button" aria-label="Previous day" data-calendar-drop-date={offsetDays(date, -1)} onClick={() => setDate(offsetDays(date, -1))}>
        <ChevronLeft aria-hidden size="1em" />
      </button>
      <details>
        <summary>{shortDate.format(new Date(`${date}T00:00:00Z`)).replace(',', '')}</summary>
        <label>Go to date<input type="date" value={date} onChange={(event) => {
          if (event.currentTarget.value) setDate(event.currentTarget.value);
        }} /></label>
      </details>
      <button type="button" className="desktop-icon-button" aria-label="Next day" data-calendar-drop-date={offsetDays(date, 1)} onClick={() => setDate(offsetDays(date, 1))}>
        <ChevronRight aria-hidden size="1em" />
      </button>
    </div>
    <div className="desktop-day-links">
      <button type="button" className="text-button" onClick={() => setDate(localDate())}>Today</button>
      <button type="button" className="text-button" onClick={() => onOpenDay(date)}>Open day</button>
    </div>
    {account && calendar ? <>
      <DesktopCalendarVisibility />
      <DayEvents account={account} sync={calendar.sync} date={date} open={() => onOpenDay(date)} acceptsTask={acceptsTask} />
    </> : calendar && <button type="button" className="text-button" onClick={() => onOpenDay(date, true)}>Connect calendar</button>}
  </div>;
}

function DayEvents({ account, sync, date, open, acceptsTask }: { account: CalendarAccount; sync: CalendarSync; date: string; open: () => void; acceptsTask?: boolean }) {
  const { events, preparing } = useCalendarFeed(account, sync.cache, date, offsetDays(date, 1));
  const reschedule = useCalendarReschedule(account, sync);
  return <>{reschedule.feedback}
    <DesktopTimeline events={events} account={account} date={date} open={open} preparing={preparing}
      acceptsTask={acceptsTask} dragSource={reschedule.source} />
  </>;
}
