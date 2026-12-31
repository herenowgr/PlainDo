// SPDX-License-Identifier: MIT
import type { CalendarAccount } from '../calendar/calendars.ts';
import { androidEventFields, canEditRestrictedAndroidText } from '../calendar/androidEvents.ts';
import type { AndroidEventTextChanges } from '../calendar/androidEvents.ts';
import { androidCalendarVersion, fetchAndroidEvents, patchAndroidEventText } from '../platform/androidCalendar.ts';
import type { CalendarOccurrence, EventResource } from '../calendar/events.ts';
import { calendarCacheStore, isCalendarWritePaused, savedCalendarMoves, withCalendarCache } from '../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../platform/caldav.ts';
import { CalendarDeletionChanged, enqueueCalendarDeletion, finishCalendarDeletions, holdCalendarDeletion,
  removeCalendarDeletion, trackCalendarDeletionWrites, undoCalendarDeletion, verifyDeletionCollection } from '../platform/calendarDeletion.ts';
import { queueProjectCalendarLinks } from '../platform/projectCalendarLinkJournal.ts';
import { calendarVersion, fetchCalendarChanges, fetchCalendarEvents } from '../sync/caldav/events.ts';
import { flushCalendarChanges, queueCalendarEvent, refreshCalendarEventVersion, resolveCalendarConflict, syncCalendarCache } from '../sync/caldav/offline.ts';

import type { LinkedProjects } from '../platform/calendarDeletion.ts';

type Store = ReturnType<typeof calendarCacheStore>;

export function prepareCalendarSync(account: CalendarAccount, store: Store, isActive: () => boolean,
  paused: () => boolean, linksQueued: () => void) {
  const provider = calendarEventTransport(account);
  const transport = trackCalendarDeletionWrites(store, provider);
  let held = new Set<string>();
  const serialize = <T,>(task: () => Promise<T>) => withCalendarCache(account, async () => {
    held = new Set((await store.readDeletions()).filter(({ phase }) => phase === 'held').map(({ source }) => source.url));
    const result = await task();
    if (isActive() && !paused()) await finishCalendarDeletions(store, provider, async (collection, operations) => {
      await queueProjectCalendarLinks(collection, operations);
      linksQueued();
    });
    return result;
  });
  const canWrite = (url: string) => isActive() && !paused() && !held.has(url) && !isCalendarWritePaused(account, url);

  return {
    flush: (reload: () => Promise<void>, reportError: (error: string) => void) => serialize(async () => {
      if (!isActive() || paused()) return;
      const { errors } = await flushCalendarChanges(store, account, transport, canWrite);
      await reload();
      if (errors.size) reportError([...errors].join(' '));
    }),
    refresh(refreshed: (at: number) => void) {
      const fetchEvents = account.provider === 'android'
        ? (_transport: ReturnType<typeof calendarEventTransport>, calendar: string) => fetchAndroidEvents(account, calendar)
        : fetchCalendarEvents;
      const version = account.provider === 'android' ? () => androidCalendarVersion(account) : calendarVersion;
      return syncCalendarCache(store, account, transport, fetchEvents, version, refreshed,
        canWrite, serialize, isActive, undefined, account.provider ? undefined : fetchCalendarChanges);
    },
  };
}

export function expireCalendarDeletions(account: CalendarAccount, store: Store, isActive: () => boolean,
  keepHeld: (id: string) => boolean, undoTimeout: () => number, onChanged: (error: unknown) => void) {
  return withCalendarCache(account, async () => {
    if (!isActive()) return false;
    const now = Date.now();
    let queued = false;
    for (const deletion of await store.readDeletions()) {
      if (deletion.phase !== 'held' || deletion.until > now) continue;
      if (keepHeld(deletion.id)) {
        await store.updateDeletions((current) => current.map((item) => item.id === deletion.id && item.phase === 'held'
          ? { ...item, until: now + undoTimeout() } : item));
      } else {
        try { await enqueueCalendarDeletion(store, account, deletion); queued = true; }
        catch (error) {
          if (!(error instanceof CalendarDeletionChanged)) throw error;
          await removeCalendarDeletion(store, deletion.id);
          onChanged(error);
        }
      }
    }
    return queued;
  });
}

export function scheduleCalendarDeletion(account: CalendarAccount, store: Store, event: CalendarOccurrence,
  scope: 'series' | 'instance', linked: LinkedProjects, isActive: () => boolean, undoTimeout: () => number) {
  return withCalendarCache(account, async () => {
    await verifyDeletionCollection(linked);
    if (!isActive()) throw new Error('Open the calendar again before deleting.');
    await holdCalendarDeletion(store, account, event, scope, linked, Date.now() + undoTimeout());
  });
}

export function undoScheduledCalendarDeletion(account: CalendarAccount, store: Store, id: string) {
  return withCalendarCache(account, () => undoCalendarDeletion(store, id));
}

export function saveCalendarEvent(account: CalendarAccount, store: Store, entry: Parameters<typeof queueCalendarEvent>[2]) {
  if (account.provider === 'android' && entry.data) androidEventFields(entry.data);
  return queueCalendarEvent(store, account, entry);
}

export async function saveAndroidCalendarText(account: CalendarAccount, store: Store, event: CalendarOccurrence,
  changes: AndroidEventTextChanges, isActive: () => boolean, reload: () => Promise<void>, onError: (error: unknown) => void,
  requestSync: () => void) {
  const source = event.source;
  const calendar = account.calendars.find(({ url }) => url === source.calendar);
  if (account.provider !== 'android' || !canEditRestrictedAndroidText(event, calendar)) {
    throw new Error('Use your calendar app to edit this event.');
  }
  const sameVersion = (entry: EventResource) => entry.url === source.url &&
    entry.calendar === source.calendar && entry.etag === source.etag && entry.data === source.data;
  try {
    await withCalendarCache(account, async () => {
      const [cache, moves] = await Promise.all([store.read(), savedCalendarMoves()]);
      if (!isActive() || isCalendarWritePaused(account, source.url) ||
          moves.some((move) => move.source.url === source.url || move.destination.url === source.url) ||
          cache.changes.some(({ url }) => url === source.url) || !cache.resources.some(sameVersion)) {
        throw new Error('The event changed. Reopen it before saving.');
      }
      const saved = await patchAndroidEventText(account, source, changes);
      if (!isActive()) return;
      // The provider write has committed. A fresh sync can repair a failed cache write.
      await store.update((current) => current.resources.some(sameVersion)
        ? { ...current, resources: current.resources.map((entry) => sameVersion(entry) ? saved : entry) }
        : current, source.url).catch((error) => onError(error));
      await reload().catch((error) => onError(error));
    });
  } finally { requestSync(); }
}

export function resolveCalendarEventConflict(account: CalendarAccount, store: Store, url: string, id: string,
  choice: 'server' | 'device') {
  return withCalendarCache(account, () => resolveCalendarConflict({
    read: store.read,
    update: (edit) => store.resolveDeletion(url, choice, edit),
  }, account, url, id, choice));
}

export function refreshCalendarVersion(account: CalendarAccount, store: Store, source: EventResource,
  isActive: () => boolean, reload: () => Promise<void>) {
  return withCalendarCache(account, async () => {
    if (!isActive()) throw new Error('Reconnect the calendar before editing.');
    const transport = calendarEventTransport(account);
    const resource = await refreshCalendarEventVersion(store, account, transport, source);
    if (!isActive()) throw new Error('The calendar connection changed. Open the event again.');
    await reload();
    return resource;
  });
}

export { emptyCalendarCache } from '../sync/caldav/offline.ts';
