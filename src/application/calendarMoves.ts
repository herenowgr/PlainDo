// SPDX-License-Identifier: MIT
import { androidEventFields, isAndroidCalendarAddress } from '../calendar/androidEvents.ts';
import { calendarCollectionKey, canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { editCalendarEvent } from '../calendar/events.ts';
import type { CalendarOccurrence, EventDraft } from '../calendar/events.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import { calendarCacheStore, savedCalendarMoves, updateCalendarMoves, withCalendarCache } from '../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../platform/caldav.ts';
import { calendarEventUrl, sameCalendarData } from '../sync/caldav/events.ts';
import { canMoveCalendarEvent, fitsAndroidCalendar, syncCalendarMove } from '../sync/caldav/moves.ts';
import type { CalendarMove } from '../sync/caldav/moves.ts';
import { cacheTransferReceipt } from '../sync/caldav/offline.ts';

export const calendarMoveError = (failure: unknown) => failure instanceof Error ? failure.message : 'The calendar move could not sync.';

type MoveSide = {
  account: CalendarAccount | null | undefined;
  sync: { reloadCache: () => Promise<void>; refresh: () => void };
};
type FindSide = (calendar: string, owner?: CalendarMove['origin']) => MoveSide | undefined;
type ChangeMoves = (edit: Parameters<typeof updateCalendarMoves>[0]) => Promise<void>;

export function findCalendarMoveSide(sources: readonly MoveSide[], calendar: string, owner?: CalendarMove['origin']) {
  return sources.find(({ account }) => account &&
    (!owner || sameTransferAccount(owner, account)) &&
    account.calendars.some(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(calendar)));
}

export async function changeCalendarMoves(edit: Parameters<typeof updateCalendarMoves>[0], publish: (moves: CalendarMove[]) => void) {
  publish(await updateCalendarMoves(edit));
}

export async function syncCalendarMoves(findSide: FindSide, change: ChangeMoves,
  publish: (moves: CalendarMove[]) => void, loaded: () => void, report: (failures: Record<string, string>) => void) {
  const moves = await savedCalendarMoves();
  publish(moves);
  loaded();
  const failures: Record<string, string> = {};
  for (const move of moves) {
    const from = findSide(move.source.calendar, move.origin);
    const to = findSide(move.destination.calendar, move.target);
    const origin = from?.account;
    const target = to?.account;
    if (!origin || !target) {
      failures[move.id] = 'Reconnect both calendars to continue this move.';
      continue;
    }
    try {
      const originStore = calendarCacheStore(origin);
      const targetStore = calendarCacheStore(target);
      const transfer = async () => {
        const saved = await syncCalendarMove(move,
          { account: origin, transport: calendarEventTransport(origin), readCache: originStore.read },
          { account: target, transport: calendarEventTransport(target), readCache: targetStore.read },
          (targetTag) => change((current) => current.map((item) => item.id === move.id ? { ...item, targetTag } : item)),
          (removing) => change((current) => current.map((item) => item.id === move.id ? { ...item, removing } : item)));
        await cacheTransferReceipt(targetStore, saved.url, saved);
        await cacheTransferReceipt(originStore, move.source.url, null);
        await from.sync.reloadCache();
        if (from !== to) await to.sync.reloadCache();
        await change((current) => current.filter(({ id }) => id !== move.id));
      };
      await withCalendarCache(origin, () => sameTransferAccount(origin, target) ? transfer() : withCalendarCache(target, transfer));
      from.sync.refresh();
      if (from !== to) to.sync.refresh();
    } catch (failure) { failures[move.id] = calendarMoveError(failure); }
  }
  report(failures);
}

export async function queueCalendarMove(event: CalendarOccurrence, draft: EventDraft, findSide: FindSide,
  change: ChangeMoves, requestSync: () => void) {
  const { source } = event;
  const origin = findSide(source.calendar)?.account;
  const target = findSide(draft.calendar)?.account;
  const writable = (account: typeof origin, url: string) =>
    account?.calendars.some((calendar) =>
      calendarCollectionKey(calendar.url) === calendarCollectionKey(url) && calendar.visible && canWriteCalendar(calendar));
  if (!origin || !target || !writable(origin, source.calendar) || !writable(target, draft.calendar) ||
    calendarCollectionKey(source.calendar) === calendarCollectionKey(draft.calendar) || draft.repeat || !canMoveCalendarEvent(event)) {
    throw new Error('Choose a writable calendar for this standalone event.');
  }
  const data = editCalendarEvent(event, 'series', draft)!;
  if (isAndroidCalendarAddress(draft.calendar)) {
    if (!fitsAndroidCalendar(data)) throw new Error('Choose a CalDAV calendar to keep all the details of this event.');
    androidEventFields(data);
  }
  const id = crypto.randomUUID();
  await change((moves, cacheFor) => {
    const cache = cacheFor(origin);
    const current = cache.resources.find(({ url }) => url === source.url);
    if (!current || current.etag !== source.etag || !sameCalendarData(current.data, source.data) ||
        cache.changes.some(({ url }) => url === source.url)) {
      throw new Error('The original event changed. Open it again before moving it.');
    }
    if (moves.some((item) => item.source.url === source.url || item.destination.url === source.url)) {
      throw new Error('A move is already pending for this event.');
    }
    return [...moves, { id, title: draft.title, source,
      origin: { endpoint: origin.endpoint, username: origin.username },
      target: { endpoint: target.endpoint, username: target.username },
      destination: { calendar: draft.calendar, url: calendarEventUrl(draft.calendar, id), data } }];
  });
  requestSync();
}
