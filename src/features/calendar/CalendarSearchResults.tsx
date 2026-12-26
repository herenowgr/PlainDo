// SPDX-License-Identifier: MIT
import { androidMailTitle } from '../../platform/androidApp.ts';
import { lazy, Suspense, useMemo, useState } from 'react';
import { formatTime } from '../../design/timeFormat.ts';
import { calendarDisplayColor, canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { localMidnight } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { indexCalendarEvents, searchCalendarEvents } from '../../calendar/search.ts';
import { useCalendarEventStatus, useTransferCalendarResources } from './CalendarTransferContext.tsx';
import { CalendarDeleteNotice } from './CalendarDeleteNotice.tsx';
import type { CalendarSync } from './useCalendarSync.ts';

const CalendarEvents = lazy(() => import('./CalendarEvents.tsx').then((module) => ({ default: module.CalendarEvents })));
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export function useCalendarResults(account: CalendarAccount | undefined, sync: CalendarSync | undefined, query: string) {
  const calendars = account?.calendars;
  const cache = sync?.cache;
  const hasText = !!query.trim();
  const resources = useTransferCalendarResources(account, cache, hasText);
  const index = useMemo(() => calendars ? indexCalendarEvents(resources, calendars) : [], [calendars, resources]);
  return useMemo(() => searchCalendarEvents(index, query), [index, query]);
}

export function calendarSearchState(account: CalendarAccount, sync: CalendarSync) {
  if (!sync.ready && (sync.busy || !sync.error)) return 'loading';
  const hasCache = account.calendars.some(({ url, visible }) => visible && sync.cache.calendars.includes(url));
  return !hasCache && sync.error ? 'unavailable' : 'ready';
}

export function CalendarSearchResults({ account, sync, rows, query, fallbackFocus }: {
  account: CalendarAccount;
  sync: CalendarSync;
  rows: ReturnType<typeof searchCalendarEvents>;
  query: string;
  fallbackFocus: () => void;
}) {
  const [opened, setOpened] = useState<{ event: CalendarOccurrence; trigger: HTMLButtonElement }>();
  const eventStatus = useCalendarEventStatus();
  const state = calendarSearchState(account, sync);
  const noResults = !query.trim() ? 'Enter a search term to find calendar events.'
    : state === 'loading' ? 'Opening saved calendar events…'
    : state === 'unavailable' ? 'No events from visible calendars are available on this device.'
    : 'No matching calendar events.';

  function close() {
    setOpened(undefined);
    requestAnimationFrame(() => { if (!opened?.trigger.isConnected) fallbackFocus(); });
  }

  return <section aria-labelledby="calendar-search-heading">
    <h2 id="calendar-search-heading">Calendar</h2>
    {!rows.length ? <p className="empty" role={state === 'loading' ? 'status' : undefined}>{noResults}</p> :
      <ul className="records calendar-event-list">
        {rows.map(({ event, calendar }) => {
          const color = calendarDisplayColor(calendar);
          const day = dateLabel.format(localMidnight(event.date));
          const date = event.recurring && !event.recurrence ? `Series starts ${day}` : day;
          const status = eventStatus(event);
          return <li key={event.key}>
            <button type="button" className="list-link calendar-event" onClick={(click) => setOpened({ event, trigger: click.currentTarget })}>
              <span className="calendar-name">{color && <span className="calendar-color" aria-hidden style={{ backgroundColor: color }} />}{androidMailTitle(event.title)}</span>
              <small>{calendar.name} · {date} · {event.allDay ? 'All day' : formatTime(event.time)}
                {status && ` · ${status}`}
                {(!canWriteCalendar(calendar) || (!event.writable && event.editRestriction !== 'version')) &&
                  !event.source.transferring && !event.source.conflicted && ' · Read-only'}</small>
            </button>
          </li>;
        })}
      </ul>}
    {!opened && <CalendarDeleteNotice sync={sync} />}
    {opened && <Suspense fallback={<p role="status">Opening event…</p>}>
      <CalendarEvents account={account} sync={sync} singleEvent={{ event: opened.event, backLabel: 'Back to search' }} onClose={close} trigger={opened.trigger} />
    </Suspense>}
  </section>;
}
