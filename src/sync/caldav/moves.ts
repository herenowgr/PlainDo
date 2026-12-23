// SPDX-License-Identifier: MIT
import ICAL from 'ical.js';
import { parseCalendar } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { androidProviderSettingsProperty, isAndroidCalendarAddress, matchesAndroidWrite } from '../../calendar/androidEvents.ts';
import { canMoveCalendarEvent as canMove, syncCalendarMove as syncMove } from '@plaindo/dav-core/moves';
import type { CalendarWritePolicy } from '@plaindo/dav-core/offline';

export type { CalendarMove } from '@plaindo/dav-core/moves';

export function canMoveCalendarEvent(event: CalendarOccurrence) {
  if (!canMove(event)) return false;
  const { calendar, data } = event.source;
  return !isAndroidCalendarAddress(calendar) ||
    !parseCalendar(data).getFirstSubcomponent('vevent')?.hasProperty(androidProviderSettingsProperty);
}

const androidWritePolicy: CalendarWritePolicy = (calendar) => isAndroidCalendarAddress(calendar)
  ? { matchesWrite: matchesAndroidWrite, versionOnly: true }
  : undefined;

export async function syncCalendarMove(move: Parameters<typeof syncMove>[0], origin: Parameters<typeof syncMove>[1],
  target: Parameters<typeof syncMove>[2], rememberTarget: Parameters<typeof syncMove>[3],
  rememberRemoval?: Parameters<typeof syncMove>[5]) {
  if (isAndroidCalendarAddress(move.destination.calendar) && !fitsAndroidCalendar(move.destination.data)) {
    throw new Error('Some event details cannot be moved to Android calendars. The original has been kept.');
  }
  return syncMove(move, origin, target, rememberTarget, androidWritePolicy, rememberRemoval);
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
