// SPDX-License-Identifier: MIT
import { useEffect, useSyncExternalStore } from 'react';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { overviewDays, overviewEvents } from '../../application/overviewWidget.ts';
import type { OverviewCounts } from '../../application/overviewWidget.ts';
import { publishOverview } from '../../platform/overviewWidget.ts';
import { useCalendarFeed } from '../calendar/useCalendarFeed.ts';
import { emptyCalendarCache } from '../../sync/caldav/offline.ts';
import { useShownCalendars } from '../../platform/calendarDays.ts';
import { formatTime, useTimeFormat } from '../../design/timeFormat.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { readAppearance, watchAppearance } from '../../design/appearance.ts';
import { offsetDays } from '../../calendar/events.ts';

const noCalendars: CalendarAccount = { endpoint: '', username: '', revision: '', calendars: [], defaultCalendar: null };

/** Keeps the Android Overview widget in step with Home, for today and the next days. */
export function OverviewWidget({ today, counts }: { today: string; counts?: OverviewCounts[] }) {
  const state = useCalendar();
  const account = state?.account ?? undefined;
  const shown = useShownCalendars(account ?? noCalendars);
  const { events, preparing } = useCalendarFeed(account, state?.sync.cache ?? emptyCalendarCache, today, offsetDays(today, overviewDays), !!account);
  const format = useTimeFormat();
  const appearance = useSyncExternalStore(watchAppearance, readAppearance);
  const ready = state?.account === null || !!state?.sync.ready && !preparing;
  useEffect(() => {
    if (!counts) return;
    // A calendar that cannot be read must not hold back the list counts.
    const timer = window.setTimeout(() => void publishOverview(appearance, counts.map((day, index) => {
      const date = offsetDays(today, index);
      return { ...day, date, ...overviewEvents(events, shown.calendars, date, (time) => formatTime(time, format)) };
    })).catch(() => undefined), ready ? 300 : 10_000);
    return () => window.clearTimeout(timer);
  }, [today, counts, ready, events, shown, format, appearance]);
  return null;
}
