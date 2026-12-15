// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { offsetDays } from '../../calendar/events.ts';
import { localDate } from '../../core/models/collection.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { useCalendarFeed } from '../calendar/useCalendarFeed.ts';
import { DesktopTimeline } from './DesktopTimeline.tsx';
import { CalendarVisibilityButton } from '../calendar/CalendarVisibility.tsx';

const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function DesktopToday({ onOpenDay, onDrop }: { onOpenDay: (date: string, connect?: boolean) => void; onDrop?: (date: string, time: string) => void }) {
  const [date, setDate] = useState(localDate);
  const calendar = useCalendar();
  const account = calendar?.account;
  return <>
    <div className="desktop-day-picker">
      <button type="button" className="desktop-icon-button" aria-label="Previous day" onClick={() => setDate(offsetDays(date, -1))}>
        <ChevronLeft aria-hidden size="1em" />
      </button>
      <details>
        <summary>{shortDate.format(new Date(`${date}T00:00:00Z`)).replace(',', '')}</summary>
        <label>Go to date<input type="date" value={date} onChange={(event) => {
          if (event.currentTarget.value) setDate(event.currentTarget.value);
        }} /></label>
      </details>
      <button type="button" className="desktop-icon-button" aria-label="Next day" onClick={() => setDate(offsetDays(date, 1))}>
        <ChevronRight aria-hidden size="1em" />
      </button>
    </div>
    <div className="desktop-day-links">
      <button type="button" className="text-button" onClick={() => setDate(localDate())}>Today</button>
      <button type="button" className="text-button" onClick={() => onOpenDay(date)}>Open day</button>
    </div>
    {account && calendar ? <>
      <CalendarVisibilityButton />
      <DayEvents account={account} cache={calendar.sync.cache} date={date} open={() => onOpenDay(date)}
        drop={onDrop && ((time) => onDrop(date, time))} />
    </> : calendar && <button type="button" className="text-button" onClick={() => onOpenDay(date, true)}>Connect calendar</button>}
  </>;
}

function DayEvents({ account, cache, date, open, drop }: { account: CalendarAccount; cache: CalendarCache; date: string; open: () => void; drop?: (time: string) => void }) {
  const { events, preparing } = useCalendarFeed(account, cache, date, offsetDays(date, 1));
  return <DesktopTimeline events={events} account={account} date={date} open={open} preparing={preparing} drop={drop} />;
}
