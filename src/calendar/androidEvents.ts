// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import ICAL from 'ical.js';
import { calendarWallTime, deviceTimeZone, parseCalendar, zoneById } from './events.ts';

type Component = InstanceType<typeof ICAL.Component>;
type Time = InstanceType<typeof ICAL.Time>;
type Column = '_id' | '_sync_id' | 'uid2445' | 'eventStatus' | 'title' | 'description' | 'eventLocation' | 'allDay' |
  'eventTimezone' | 'eventEndTimezone' | 'dtstart' | 'dtend' | 'duration' | 'rrule' | 'exrule' | 'rdate' | 'exdate' |
  'originalInstanceTime' | 'original_id' | 'original_sync_id' | 'hasExtendedProperties' | 'invitation' |
  'accessLevel' | 'availability' | 'eventColor';
export type AndroidEvent = Record<Column, string | null> & {
  key: string;
  etag: string;
  reminders: { minutes: number; method: number }[];
};

function writeTime(root: Component, event: Component, name: string, millis: number, allDay: boolean, zone: string, wallClock: boolean) {
  const instant = new Date(millis);
  if (!Number.isFinite(instant.getTime())) throw new Error('Invalid Android event date.');
  const timezone = allDay ? ICAL.Timezone.utcTimezone : zoneById(root, zone, true);
  const utc = ICAL.Time.fromJSDate(instant, true);
  const local = wallClock && timezone && timezone !== ICAL.Timezone.utcTimezone;
  const value = allDay ? ICAL.Time.fromDateString(instant.toISOString().slice(0, 10))
    : local ? ICAL.Time.fromDateTimeString(calendarWallTime(instant, zone)) : utc;
  const property = event.addPropertyWithValue(name, value);
  if (local) {
    property.setParameter('tzid', timezone.tzid);
    if (name !== 'recurrence-id') property.setParameter('x-plaindo-instant', instant.toISOString());
  }
  // Keep the provider instant exact. A wall clock time can represent two instants during a fall-back.
  if (!wallClock && timezone && timezone !== ICAL.Timezone.utcTimezone) property.setParameter('x-plaindo-zone', zone);
  if (!timezone) root.updatePropertyWithValue('x-plaindo-android-readonly', 'yes');
}

function writeDates(event: Component, name: 'rdate' | 'exdate', dates: string | null, allDay: boolean) {
  if (!dates) return;
  const separator = dates.indexOf(';');
  const zone = separator < 0 ? undefined : dates.slice(0, separator);
  for (const date of dates.slice(separator + 1).split(',')) {
    const time = ICAL.Time.fromString(ICAL.design.icalendar.value[allDay ? 'date' : 'date-time'].fromICAL(date), undefined);
    const property = event.addPropertyWithValue(name, time);
    if (zone && !allDay && !date.endsWith('Z')) property.setParameter('tzid', zone);
  }
}

export function androidEventData(master: AndroidEvent, exceptions: AndroidEvent[] = []) {
  const root = new ICAL.Component('vcalendar');
  root.addPropertyWithValue('version', '2.0');
  root.addPropertyWithValue('prodid', '-//PlainDo//Android Calendar//EN');
  const uid = master.uid2445 || `${master.key}@android-calendar.plaindo.local`;
  if (master.key.startsWith('android-')) root.addPropertyWithValue('x-plaindo-android-external', 'yes');
  for (const row of [master, ...exceptions]) {
    const item = new ICAL.Component('vevent');
    root.addSubcomponent(item);
    item.addPropertyWithValue('uid', uid);
    if (row.eventStatus === '2') item.addPropertyWithValue('status', 'CANCELLED');
    const owned = !row.key.startsWith('android-');
    const description = row.description ?? '';
    const link = /\n\nPlainDo URL: (https?:\/\/[^\s]+)$/u.exec(description)
      ?? (owned ? /\n\nURL: (https?:\/\/[^\s]+)$/u.exec(description) : null);
    const notes = link ? description.slice(0, link.index)
      : /\n\nPlainDo URL: https?:\/\/[^\s]+\n+$/u.test(description) ||
        (owned && /\n\nURL: https?:\/\/[^\s]+\n+$/u.test(description)) ? description.slice(0, -1) : description;
    for (const [field, value] of [['summary', row.title], ['description', notes],
      ['location', row.eventLocation], ['url', link?.[1]]] as const) if (value) item.addPropertyWithValue(field, value);
    const allDay = row.allDay === '1';
    const zone = row.eventTimezone || 'UTC';
    const wallClock = !!(row.rrule || row.rdate);
    if (row.dtstart !== null) writeTime(root, item, 'dtstart', Number(row.dtstart), allDay, zone, wallClock);
    if (row.dtend !== null) writeTime(root, item, 'dtend', Number(row.dtend), allDay, row.eventEndTimezone || zone, wallClock);
    if (row.duration) item.addPropertyWithValue('duration', ICAL.Duration.fromString(row.duration.replace(/^P(\d+)S$/u, 'PT$1S')));
    if (row.rrule) item.addPropertyWithValue('rrule', ICAL.Recur.fromString(row.rrule));
    if (row.exrule) item.addPropertyWithValue('exrule', ICAL.Recur.fromString(row.exrule));
    writeDates(item, 'rdate', row.rdate, allDay);
    writeDates(item, 'exdate', row.exdate, allDay);
    if (row.originalInstanceTime !== null) writeTime(root, item, 'recurrence-id', Number(row.originalInstanceTime),
      master.allDay === '1', master.eventTimezone || 'UTC', true);
    if (row.invitation === '1' || row.hasExtendedProperties === '1' ||
        row.rrule || row.rdate || row.exdate || row.exrule || exceptions.length ||
        row.reminders.some(({ minutes, method }) => minutes < 1 || (method !== 0 && method !== 1))) {
      root.updatePropertyWithValue('x-plaindo-android-readonly', 'yes');
    }
    for (const reminder of row.reminders.filter(({ minutes, method }) => minutes > 0 && (method === 0 || method === 1))) {
      const alarm = new ICAL.Component('valarm');
      alarm.addPropertyWithValue('action', 'DISPLAY');
      alarm.addPropertyWithValue('description', row.title ?? 'Calendar event');
      alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-reminder.minutes * 60));
      item.addSubcomponent(alarm);
    }
  }
  return root.toString();
}

function timeFrom(root: Component, component: Component, name: string) {
  const property = component.getFirstProperty(name);
  const time = property?.getFirstValue();
  if (!(time instanceof ICAL.Time)) return;
  const id = property?.getParameter('tzid');
  if (typeof id === 'string') time.zone = zoneById(root, id) ?? time.zone;
  return time;
}

function millis(time: Time) {
  if (time.isDate) return Date.parse(time.toString() + 'T00:00:00Z');
  return time.toJSDate().getTime();
}

export function androidEventFields(data: string) {
  const root = parseCalendar(data);
  const events = root.getAllSubcomponents('vevent');
  const [event] = events;
  if (!event || events.length !== 1 || root.hasProperty('x-plaindo-android-readonly') ||
      ['recurrence-id', 'rdate', 'exdate', 'rrule', 'attendee', 'organizer'].some((key) => event.hasProperty(key))) {
    throw new Error('Android calendar editing supports standalone events. Edit this series or invitation in your calendar app.');
  }
  const start = timeFrom(root, event, 'dtstart');
  let end = timeFrom(root, event, 'dtend');
  const duration = event.getFirstPropertyValue('duration');
  if (!end && start && duration instanceof ICAL.Duration) {
    end = start.clone();
    end.addDuration(duration);
  }
  if (!start || !end || millis(end) <= millis(start)) throw new Error('Choose a valid start and end for this Android event.');
  const zone = (time: Time, property: string) => {
    const original = event.getFirstProperty(property)?.getParameter('x-plaindo-zone');
    return time.isDate ? 'UTC' : typeof original === 'string' ? original : time.zone.tzid === 'floating' ? deviceTimeZone() : time.zone.tzid;
  };
  const value = (name: string) => String(event.getFirstPropertyValue(name) ?? '');
  const reminders = event.getAllSubcomponents('valarm').map((alarm) => {
    const trigger = alarm.getFirstPropertyValue('trigger');
    if (!(trigger instanceof ICAL.Duration)) throw new Error('Use a reminder before the start of the event.');
    const minutes = -trigger.toSeconds() / 60;
    if (minutes < 1 || !Number.isInteger(minutes)) throw new Error('Use a reminder before the start of the event.');
    return minutes;
  }).sort((a, b) => a - b);
  const url = value('url');
  if (url && !/^https?:\/\/[^\s]+$/u.test(url)) throw new Error('Use an HTTP or HTTPS link for an Android event.');
  const notes = value('description');
  const escapeSuffix = /\n\nPlainDo URL: https?:\/\/[^\s]+\n*$/u.test(notes) ||
    (!root.hasProperty('x-plaindo-android-external') && /\n\nURL: https?:\/\/[^\s]+\n*$/u.test(notes));
  const description = url ? notes + '\n\nPlainDo URL: ' + url : escapeSuffix ? notes + '\n' : notes;
  return { uid: value('uid'), title: value('summary'), location: value('location') || null,
    notes: description || null, allDay: start.isDate,
    start: millis(start), end: millis(end), zone: zone(start, 'dtstart'),
    endZone: zone(end, event.hasProperty('dtend') ? 'dtend' : 'dtstart'), reminders };
}

export function matchesAndroidWrite(received: string | null, sent: string | null) {
  if (!received || !sent) return false;
  try {
    if (parseCalendar(received).getFirstPropertyValue('prodid') !== '-//PlainDo//Android Calendar//EN') return false;
    return JSON.stringify(androidEventFields(received)) === JSON.stringify(androidEventFields(sent));
  } catch { return false; }
}

export function isAndroidCalendarAddress(url: string) {
  return /^https:\/\/android-[0-9a-f-]{36}\.android-calendar\.invalid\/\d+\/(?:[0-9a-f]{32}\/)?$/u.test(url);
}
