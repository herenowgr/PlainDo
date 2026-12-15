// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useMemo, useState } from 'react';
import { collectCalendarFeed } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useTransferCalendarResources } from './CalendarTransferContext.tsx';

export function useCalendarFeed(account: CalendarAccount, cache: CalendarCache, from: string, to: string, enabled = true) {
  const resources = useTransferCalendarResources(account, cache, enabled);
  const visible = useMemo(() => new Set(account.calendars.filter(({ visible }) => visible).map(({ url }) => url)), [account.calendars]);
  const input = useMemo(() => {
    const selected = resources.filter(({ calendar }) => visible.has(calendar));
    return enabled && selected.length ? { resources: selected, from, to, revision: account.revision, visible: JSON.stringify([...visible]) } : undefined;
  }, [enabled, resources, visible, from, to, account.revision]);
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
  const previous = !current && input && completed?.input?.from === input.from && completed?.input?.to === input.to &&
    completed.input.revision === input.revision && completed.input.visible === input.visible ? completed : undefined;
  const retained = previous && input ? new Set(input.resources.map(({ url }) => url)) : undefined;
  return {
    events: current?.events ?? previous?.events.filter((event) => retained?.has(event.source.url)) ?? [],
    invalid: current?.invalid ?? false,
    preparing: !!input && !current,
    missing: enabled && [...visible].some((url) => !cache.calendars.includes(url)),
  };
}
