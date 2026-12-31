// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from 'react';
import { collectCalendarFeed, overlapsCalendarDays } from '../../calendar/events.ts';
import type { CalendarOccurrence, EventResource } from '../../calendar/events.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useTransferCalendarResources } from './CalendarTransferContext.tsx';
import { useCalendar } from './CalendarContext.tsx';
import { useCalendarDays } from '../../platform/calendarDays.ts';
import { useTimeZone } from './useNow.ts';

type Feed = { resources: EventResource[]; events: CalendarOccurrence[]; invalid: boolean; from: string; to: string };

// A settings save can reload identical resources as new objects. Never reuse an edited or pending version.
function unchanged(before: EventResource[], after: EventResource[]) {
  return before.length === after.length && before.every((item, index) => {
    const next = after[index];
    return item === next || (item.url === next.url && item.data === next.data && item.etag === next.etag &&
      item.pending === next.pending && item.conflicted === next.conflicted && item.transferring === next.transferring &&
      item.restrictTransfer === next.restrictTransfer);
  });
}

export function useCalendarFeed(account: CalendarAccount | undefined, cache: CalendarCache | undefined, from: string, to: string, enabled = true) {
  const resources = useTransferCalendarResources(account, cache, enabled);
  // Event times are worked out in the device's time zone, so a new zone needs a new feed.
  const zone = useTimeZone();
  const visible = useMemo(() => new Set(account?.calendars.filter(({ visible }) => visible).map(({ url }) => url)), [account?.calendars]);
  const sources = useCalendar()?.sources;
  const scope = JSON.stringify([zone, ...(sources?.map(source => source.account) ?? [account]).map(owner =>
    owner && [owner.id, owner.provider, owner.connectionId, owner.endpoint, owner.username])]);
  const [completed, setCompleted] = useState<{ scope: string; feeds: Map<string, Feed> }>();
  const view = useMemo(() => {
    const groups = new Map<string, EventResource[]>();
    for (const resource of resources) {
      const group = groups.get(resource.calendar);
      if (group) group.push(resource);
      else groups.set(resource.calendar, [resource]);
    }
    const keep = new Map<string, Feed>();
    const pending = new Map<string, EventResource[]>();
    const events: CalendarOccurrence[] = [];
    let invalid = false;
    for (const { url } of account?.calendars ?? []) {
      const group = groups.get(url);
      if (!group) continue;
      const previous = completed?.scope === scope ? completed.feeds.get(url) : undefined;
      const feed = previous && unchanged(previous.resources, group) ? previous : undefined;
      // Keep at most one range per calendar, including ones just hidden in the strip.
      if (feed && feed.from === from && feed.to === to) keep.set(url, feed);
      if (!visible.has(url)) continue;
      if (!keep.has(url)) pending.set(url, group);
      if (feed) {
        invalid ||= feed.invalid;
        for (const event of feed.events) if (overlapsCalendarDays(event, from, to)) events.push(event);
      }
    }
    events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    return { keep, pending, events, invalid };
  }, [resources, account?.calendars, scope, visible, from, to, completed]);
  useEffect(() => {
    if (!view.pending.size) {
      if (completed && completed.feeds.size !== view.keep.size) setCompleted({ scope, feeds: view.keep });
      return;
    }
    const controller = new AbortController();
    async function prepare() {
      const feeds = new Map(view.keep);
      for (const [url, group] of view.pending) {
        const feed = await collectCalendarFeed(group, from, to, controller.signal);
        if (!feed || controller.signal.aborted) return;
        feeds.set(url, { ...feed, resources: group, from, to });
      }
      setCompleted({ scope, feeds });
    }
    void prepare();
    return () => controller.abort();
  }, [view, scope, from, to, completed]);
  const days = useCalendarDays(from, to, enabled && !!account);
  const { events, invalid } = view;
  return {
    events: days.length ? [...days, ...events].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)) : events,
    invalid,
    preparing: !!view.pending.size,
    missing: enabled && [...visible].some((url) => !cache?.calendars.includes(url)),
  };
}
