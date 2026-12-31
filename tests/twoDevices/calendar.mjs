import { pair, day } from './harness.mjs';
import { beginMoveToCalendar, beginMoveToList } from '../../src/application/calendarTransfers.ts';
import { calendarOccurrences, calendarSearchEntries, editCalendarEvent, emptyEventDraft, newCalendarEvent } from '../../src/calendar/events.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { queueCalendarEvent, resolveCalendarConflict } from '../../src/sync/caldav/offline.ts';
import { syncCalendarMove } from '../../src/sync/caldav/moves.ts';
import { calendarEventUrl } from '../../src/sync/caldav/events.ts';
export async function start(fields = {}, lists = {}, options) {
  const env = await pair(lists, options);
  const work = env.a.calendars[0].url;
  if (fields) env.server.writeEvent('/cal/work/e1.ics', newCalendarEvent({ ...emptyEventDraft(day, work), title: 'Dentist', zone: 'UTC', ...fields }, 'e1'));
  await env.a.syncEvents(); await env.b.syncEvents();
  return { ...env, work };
}
export const event = async (d) => (await d.cacheStore.read()).resources[0];
export const occurrences = (source) => calendarOccurrences(source, day, '2026-12-28');
export async function edit(d, change, index) {
  const source = await event(d);
  const occurrence = index === undefined ? calendarSearchEntries(source)[0] : occurrences({ ...source, writable: true })[index];
  const data = editCalendarEvent({ ...occurrence, writable: true }, index === undefined ? 'series' : 'instance', change === null ? null : { ...(index === undefined ? occurrence.series : occurrence.draft), ...change });
  await queueCalendarEvent(d.cacheStore, d.account, { source, data });
}
export const summary = (env) => [...env.server.events].map(([p, { text }]) => p + ' ' + text.split(/\r?\n/u).filter((l) => /^(SUMMARY|LOCATION|DTSTART|RRULE|EXDATE|RECURRENCE-ID)/u.test(l)).join(' | '));
export const once = (env, match, act) => { let done = false; env.server.hook = async (e) => { if (!done && match(e)) { done = true; return act(e); } }; };
