// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import ICAL from 'ical.js';
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../../calendar/androidEvents.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { parseCalendar } from '../../calendar/events.ts';
import type { CalendarOccurrence, EventResource } from '../../calendar/events.ts';
import { isStrongEtag } from '../etag.ts';
import { changeCalendarEvent, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData, writeCalendarEvent } from './events.ts';
import type { EventTransport } from './events.ts';
import type { CalendarCache } from './offline.ts';

type MoveAccount = Pick<CalendarAccount, 'endpoint' | 'username'>;
export type CalendarMove = {
  id: string;
  title: string;
  source: EventResource;
  origin: MoveAccount;
  destination: EventResource;
  target: MoveAccount;
  targetTag?: string;
};

export function canMoveCalendarEvent(event: CalendarOccurrence) {
  const { source } = event;
  if (!event.writable || event.recurring || source.pending || source.transferring || source.restrictTransfer || !isStrongEtag(source.etag)) return false;
  const root = parseCalendar(source.data);
  const entries = root.getAllSubcomponents('vevent');
  return entries.length === 1 && !root.hasProperty('method') && !entries[0].hasProperty('organizer') &&
    !entries[0].hasProperty('attendee') && !entries[0].hasProperty('recurrence-id');
}

const androidFields = new Set([
  'uid', 'summary', 'description', 'location', 'url', 'dtstart', 'dtend', 'duration',
  'dtstamp', 'created', 'last-modified', 'sequence',
]);
const androidDefaults = { class: 'PUBLIC', transp: 'OPAQUE', priority: 0 };
const androidDateParameters = new Set(['tzid', 'value', 'x-plaindo-zone']);

/** Android can round-trip ordinary fields and display reminders. Keep other iCalendar data in CalDAV. */
export function fitsAndroidCalendar(data: string) {
  const root = parseCalendar(data);
  const [event, ...others] = root.getAllSubcomponents('vevent');
  if (!event || others.length || root.getAllSubcomponents().some(({ name }) => name !== 'vevent' && name !== 'vtimezone') ||
      root.getAllProperties().some((property) => Object.keys(property.jCal[1]).length ||
        (!['version', 'prodid', 'x-plaindo-android-external'].includes(property.name) &&
          !(property.name === 'calscale' && property.getFirstValue() === 'GREGORIAN')))) return false;
  const properties = event.getAllProperties();
  return new Set(properties.map(({ name }) => name)).size === properties.length &&
    properties.every((property) => {
      const { name, jCal } = property;
      const dates = name === 'dtstart' || name === 'dtend';
      if (Object.keys(jCal[1]).some((parameter) => !dates || !androidDateParameters.has(parameter))) return false;
      if (dates) {
        const time = property.getFirstValue();
        const tzid = property.getParameter('tzid');
        // Android stores timed events as fixed instants. A floating event has no instant to preserve.
        if (!(time instanceof ICAL.Time) || (typeof tzid === 'string' && !root.getTimeZoneByID(tzid)) ||
            (!time.isDate && typeof tzid !== 'string' && time.zone === ICAL.Timezone.localTimezone)) return false;
      }
      return androidFields.has(name) ||
        (Object.hasOwn(androidDefaults, name) && androidDefaults[name as keyof typeof androidDefaults] === property.getFirstValue());
    }) &&
    event.getAllSubcomponents().every((alarm) => {
      const fields = alarm.getAllProperties();
      return alarm.name === 'valarm' && alarm.getFirstPropertyValue('action') === 'DISPLAY' &&
        alarm.getFirstPropertyValue('description') === event.getFirstPropertyValue('summary') &&
        new Set(fields.map(({ name }) => name)).size === fields.length &&
        fields.every(({ name, jCal }) => ['uid', 'description', 'action', 'trigger'].includes(name) && Object.keys(jCal[1]).length === 0);
    });
}

type MoveSide = { account: CalendarAccount; transport: EventTransport; readCache: () => Promise<CalendarCache> };

export async function syncCalendarMove(move: CalendarMove, origin: MoveSide, target: MoveSide,
  rememberTarget: (etag: string) => Promise<void>) {
  const { source, destination, targetTag } = move;
  const targetIsAndroid = isAndroidCalendarAddress(destination.calendar);
  if (targetIsAndroid && !fitsAndroidCalendar(destination.data)) {
    throw new Error('Some event details cannot be moved to Android calendars. The original has been kept.');
  }
  const writable = (side: MoveSide, ref: EventResource) => side.account.calendars.some((calendar) =>
    calendar.url === ref.calendar && canWriteCalendar(calendar));
  if (!writable(origin, source) || !writable(target, destination)) throw new Error('Both calendars must be writable to finish this move.');
  const hasChanges = async (side: MoveSide, ref: EventResource) =>
    (await side.readCache()).changes.some(({ url }) => url === ref.url);
  if (await hasChanges(origin, source) || await hasChanges(target, destination)) {
    throw new Error('Sync pending edits to this event before continuing the move.');
  }
  const readSource = () => readCalendarEvent(origin.transport, source.calendar, source.url);
  const readTarget = () => readCalendarEvent(target.transport, destination.calendar, destination.url);
  const original = await readSource();
  if (original ? original.etag !== source.etag || !isStrongEtag(source.etag) || !sameCalendarData(original.data, source.data) : !targetTag) {
    throw new Error('The original event changed or is unavailable. The move has paused.');
  }
  let saved = await readTarget();
  if (!saved && !targetTag) {
    await writeCalendarEvent(target.transport, destination.calendar, destination.url, null, destination.data);
    saved = await readTarget();
  }
  const matches = saved && (sameCalendarData(saved.data, destination.data) ||
    (targetIsAndroid ? matchesAndroidWrite(saved.data, destination.data)
      : matchesOpenXchangeWrite(saved.data, destination.data)));
  if (!matches || !saved?.etag || targetTag && saved.etag !== targetTag) {
    throw new Error('The destination did not confirm the event or has changed. The move has paused.');
  }
  if (!targetTag) {
    await rememberTarget(saved.etag);
    if ((await readTarget())?.etag !== saved.etag) throw new Error('The destination event changed. The original has been kept.');
  }
  if (original) {
    await changeCalendarEvent(origin.transport, original, null);
    if (await readSource()) throw new Error('The original calendar has not confirmed removal.');
  }
  return saved;
}
