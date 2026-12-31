// SPDX-License-Identifier: MIT
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../calendar/androidEvents.ts';
import { editCalendarEvent, findCalendarOccurrence } from '../calendar/events.ts';
import type { CalendarOccurrence, EventResource } from '../calendar/events.ts';
import { rescheduleDraft } from '../calendar/reschedule.ts';
import { sameCalendarData } from '../sync/caldav/events.ts';
import { visibleCalendarEvents } from '../sync/caldav/offline.ts';
import type { CalendarCache } from '../sync/caldav/offline.ts';

type RefreshVersion = (source: EventResource) => Promise<EventResource>;
type Save = (entry: { source: EventResource; data: string }) => Promise<void>;
export type CalendarReschedule = { event: CalendarOccurrence; data: string };

export async function refreshDraggedOccurrence(event: CalendarOccurrence, refresh: RefreshVersion) {
  if (event.editRestriction !== 'version') return event;
  const found = findCalendarOccurrence(await refresh(event.source), event);
  if (!found || found.date !== event.date || found.time !== event.time || found.endDate !== event.endDate || found.endTime !== event.endTime) {
    throw new Error('This event changed on the server. Check its new time before moving it.');
  }
  return found;
}

export async function rescheduleCalendarEvent(shown: CalendarOccurrence, origin: string,
  drop: { date: string; minute?: number }, { refreshVersion, save }: { refreshVersion: RefreshVersion; save: Save }) {
  const event = await refreshDraggedOccurrence(shown, refreshVersion);
  const draft = rescheduleDraft(event, origin, drop.date, drop.minute);
  if (draft.date === event.draft.date && draft.start === event.draft.start) return { event };
  const data = editCalendarEvent(event, 'series', draft);
  if (!data) throw new Error('The event could not be moved.');
  await save({ source: event.source, data });
  return { event, data };
}

export function findRescheduledResource(cache: CalendarCache, { event, data }: CalendarReschedule) {
  const current = visibleCalendarEvents(cache).find(({ url }) => url === event.source.url);
  if (current?.data && (sameCalendarData(current.data, data) ||
      isAndroidCalendarAddress(event.source.calendar) && matchesAndroidWrite(current.data, data))) return current;
}

export function undoCalendarReschedule(cache: CalendarCache, move: CalendarReschedule, save: Save) {
  const current = findRescheduledResource(cache, move);
  if (!current || current.conflicted || current.transferring) return;
  return save({ source: current, data: move.event.source.data });
}
