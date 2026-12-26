// SPDX-License-Identifier: MIT
import { createContext, useContext, useMemo } from 'react';
import { calendarCollectionKey } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import type { CalendarOccurrence, EventResource } from '../../calendar/events.ts';
import { sameTransferAccount } from '../../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../../core/models/calendarTransfer.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { visibleCalendarEvents } from '../../sync/caldav/offline.ts';
import type { CalendarCache } from '../../sync/caldav/offline.ts';
import { useCalendar } from './CalendarContext.tsx';

type CalendarTransferContextValue = {
  transfers: readonly CalendarTransfer[] | undefined;
  linkToProject?: (event: CalendarOccurrence, key: string) => Promise<{ title: string; undo: () => Promise<void> } | undefined>;
  moveToList: (event: CalendarOccurrence, copy: boolean, drop?: { destination: EditableFile; trigger: HTMLElement }) => void;
};

export const CalendarTransferContext = createContext<CalendarTransferContextValue | null>(null);

export function useCalendarTransfers() {
  return useContext(CalendarTransferContext);
}

export function useCalendarEventStatus() {
  const transfers = useCalendarTransfers()?.transfers;
  return ({ source }: CalendarOccurrence) => {
    if (source.transferring) {
      const listTransfer = transfers?.some(({ event }) =>
        event.url === source.url && calendarCollectionKey(event.calendar) === calendarCollectionKey(source.calendar));
      return listTransfer ? '' : 'Transfer pending';
    }
    return source.conflicted ? 'Sync conflict' : source.pending ? 'Pending sync' : '';
  };
}

export function useTransferCalendarResources(
  account: CalendarAccount | undefined, cache: CalendarCache | undefined, enabled = true, caldavOnly = false,
) {
  const transfers = useCalendarTransfers()?.transfers;
  const calendar = useCalendar();
  const moves = calendar?.moves.pending;
  const sources = calendar?.sources.filter((source) => !caldavOnly || source.account?.provider !== 'android');
  const cachedResources = cache?.resources;
  const changes = cache?.changes;
  const connected = useMemo(() => sources?.flatMap((source) => source.account ?? []) ?? [],
    [sources?.map((source) => source.account?.revision).join('\n')]);
  return useMemo((): EventResource[] => {
    if (!account || !cachedResources || !changes || !enabled) return [];
    const addresses = new Map(account.calendars.map(({ url }) => [calendarCollectionKey(url), url]));
    const active = transfers?.filter((item) => addresses.has(calendarCollectionKey(item.event.calendar)) &&
      connected.some((source) => sameTransferAccount(source, item.account))) ?? [];
    const toCalendar = new Set(active.filter((item) => item.direction === 'to-calendar').map(({ event }) => event.url));
    const toList = new Set(active.filter((item) => item.direction === 'to-list').map(({ event }) => event.url));
    for (const move of moves ?? []) {
      if (connected.some((owner) => sameTransferAccount(move.origin, owner))) toList.add(move.source.url);
      if (connected.some((owner) => sameTransferAccount(move.target, owner)) &&
          cachedResources.some(({ url }) => url === move.source.url)) toCalendar.add(move.destination.url);
      else if (connected.some((owner) => sameTransferAccount(move.target, owner))) toList.add(move.destination.url);
    }
    // BF-06: an event that is moving to a list stays visible, marked, until the move finishes.
    const resources = visibleCalendarEvents({ resources: cachedResources, changes }).filter(({ url }) => !toCalendar.has(url))
      .map((resource) => toList.has(resource.url) ? { ...resource, transferring: true } : resource);
    return [...resources, ...active.flatMap((item) => item.direction === 'to-calendar'
      ? [{ ...item.event, calendar: addresses.get(calendarCollectionKey(item.event.calendar))!, pending: true, transferring: true }] : [])];
  }, [account, cachedResources, changes, enabled, transfers, connected, moves]);
}
