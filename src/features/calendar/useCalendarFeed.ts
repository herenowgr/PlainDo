// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from 'react';
import { collectCalendarFeed } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useTransferCalendarResources } from './CalendarTransferContext.tsx';
import { useCalendarDays } from '../../platform/calendarDays.ts';
import { useTimeZone } from './useNow.ts';

export function useCalendarFeed(account: CalendarAccount | undefined, cache: CalendarCache | undefined, from: string, to: string, enabled = true) {
  const resources = useTransferCalendarResources(account, cache, enabled);
  // Event times are worked out in the device's time zone, so a new zone needs a new feed.
  const zone = useTimeZone();
  const visible = useMemo(() => new Set(account?.calendars.filter(({ visible }) => visible).map(({ url }) => url)), [account?.calendars]);
  const input = useMemo(() => {
    const selected = resources.filter(({ calendar }) => visible.has(calendar));
    return enabled && selected.length ? { resources: selected, from, to, revision: account?.revision, visible: JSON.stringify([...visible]), zone } : undefined;
  }, [enabled, resources, visible, from, to, account?.revision, zone]);
  const [completed, setCompleted] = useState<{ input: typeof input; events: CalendarOccurrence[]; invalid: boolean }>();
  useEffect(() => {
    if (!input) return;
    const controller = new AbortController();
    void collectCalendarFeed(input.resources, input.from, input.to, controller.signal).then((feed) => {
      if (!feed || controller.signal.aborted) return;
      feed.events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      setCompleted({ input, ...feed });
    });
    return () => controller.abort();
  }, [input]);
  const current = completed?.input === input ? completed : undefined;
  // Until a new range is ready, show what the previous one already has for it.
  const previous = !current && input && completed?.input &&
    completed.input.revision === input.revision && completed.input.visible === input.visible ? completed : undefined;
  const retained = previous && input ? new Set(input.resources.map(({ url }) => url)) : undefined;
  const days = useCalendarDays(from, to, enabled && !!account);
  const events = current?.events ?? previous?.events.filter((event) => retained?.has(event.source.url) && event.date < to && event.lastDate >= from) ?? [];
  return {
    events: days.length ? [...days, ...events].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)) : events,
    invalid: current?.invalid ?? false,
    preparing: !!input && !current,
    missing: enabled && [...visible].some((url) => !cache?.calendars.includes(url)),
  };
}
