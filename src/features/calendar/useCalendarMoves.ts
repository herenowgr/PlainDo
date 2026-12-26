// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import { androidEventFields, isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import { calendarCollectionKey, canWriteCalendar } from '../../calendar/calendars.ts';
import { editCalendarEvent } from '../../calendar/events.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { sameTransferAccount } from '../../core/models/calendarTransfer.ts';
import { calendarCacheStore, savedCalendarMoves, updateCalendarMoves, withCalendarCache } from '../../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../../platform/caldav.ts';
import { calendarEventUrl, sameCalendarData } from '../../sync/caldav/events.ts';
import { canMoveCalendarEvent, fitsAndroidCalendar, syncCalendarMove } from '../../sync/caldav/moves.ts';
import type { CalendarMove } from '../../sync/caldav/moves.ts';
import { cacheTransferReceipt } from '../../sync/caldav/offline.ts';
import type { CalendarSource } from './CalendarContext.tsx';

const message = (failure: unknown) => failure instanceof Error ? failure.message : 'The calendar move could not sync.';

export function useCalendarMoves(sources: CalendarSource[]) {
  const [pending, setPending] = useState<CalendarMove[]>();
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState('');
  const [stopping, setStopping] = useState<string>();
  const latest = useRef(sources);
  latest.current = sources;
  const sequence = useRef<Promise<unknown>>(Promise.resolve());
  const running = useRef(false);
  const runAgain = useRef(false);
  const findSide = (calendar: string, owner?: CalendarMove['origin']) => latest.current.find(({ account }) => account &&
    (!owner || sameTransferAccount(owner, account)) &&
    account.calendars.some(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(calendar)));
  const publish = (next: CalendarMove[]) =>
    setPending((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);

  function serialize<T>(task: () => Promise<T>) {
    const result = sequence.current.then(task);
    sequence.current = result.catch(() => undefined);
    return result;
  }

  async function change(edit: Parameters<typeof updateCalendarMoves>[0]) {
    publish(await updateCalendarMoves(edit));
  }

  function sync(repeat = false) {
    if (running.current) {
      runAgain.current ||= repeat;
      return;
    }
    running.current = true;
    void serialize(async () => {
      const moves = await savedCalendarMoves();
      publish(moves);
      setLoadError('');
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
          from.sync.sync();
          if (from !== to) to.sync.sync();
        } catch (failure) { failures[move.id] = message(failure); }
      }
      setProblems((current) => JSON.stringify(current) === JSON.stringify(failures) ? current : failures);
    }).catch((failure) => setLoadError(message(failure))).finally(() => {
      running.current = false;
      if (runAgain.current) {
        runAgain.current = false;
        sync();
      }
    });
  }

  const connections = sources.map(({ account }) => account?.revision).join('\n');
  useEffect(() => {
    const resume = () => { if (!document.hidden) sync(); };
    resume();
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    const timer = window.setInterval(resume, 60_000);
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      window.clearInterval(timer);
    };
  }, [connections]);

  async function move(event: CalendarOccurrence, draft: EventDraft) {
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
    sync(true);
  }

  async function stop(id: string) {
    setStopping(id);
    try { await serialize(() => change((moves) => moves.filter((item) => item.id !== id))); }
    catch (failure) { setProblems((current) => ({ ...current, [id]: message(failure) })); }
    finally { setStopping(undefined); }
  }

  return { pending, problems, loadError, stopping, sync, move, stop };
}
