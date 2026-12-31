// SPDX-License-Identifier: MIT
import ICAL from 'ical.js';
import { androidReminderMethodProperty, calendarWallTime, deviceTimeZone, parseCalendar, zoneById } from './events.ts';
import type { CalendarOccurrence, EventDraft } from './events.ts';
import { canWriteCalendar } from './calendars.ts';
import type { CalendarCollection } from './calendars.ts';
import { isStrongEtag } from '../sync/etag.ts';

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

const providerReminderProperty = 'x-plaindo-android-provider-reminder';
export const androidProviderSettingsProperty = 'x-plaindo-android-provider-settings';
const unknownZoneProperty = 'x-plaindo-android-unknown-zone';
const invitationProperty = 'x-plaindo-android-invitation';
const androidProductId = '-//PlainDo//Android Calendar//EN';
export type AndroidEventTextChanges = Partial<Pick<EventDraft, 'title' | 'location'>>;

export function canEditRestrictedAndroidText(event: CalendarOccurrence, calendar?: CalendarCollection) {
  const { source } = event;
  if (!calendar?.visible || calendar.url !== source.calendar || !canWriteCalendar(calendar) ||
      !isAndroidCalendarAddress(source.calendar) || !isStrongEtag(source.etag) ||
      source.pending || source.conflicted || source.transferring || event.recurring || event.recurrence ||
      (event.editRestriction !== 'structure' && event.editRestriction !== 'zone')) return false;
  try {
    const root = parseCalendar(source.data);
    const [item, extra] = root.getAllSubcomponents('vevent');
    return !!item && !extra && root.getFirstPropertyValue('prodid') === androidProductId &&
      root.hasProperty(unknownZoneProperty) && !root.hasProperty(invitationProperty) && !root.hasProperty('method') &&
      item.getFirstPropertyValue('status') !== 'CANCELLED' &&
      !['rrule', 'rdate', 'exrule', 'exdate', 'recurrence-id', 'attendee', 'organizer'].some((key) => item.hasProperty(key));
  } catch { return false; }
}
export function isAndroidDisplayReminder({ minutes, method }: AndroidEvent['reminders'][number]) {
  return minutes >= 0 && (method === 0 || method === 1);
}

function isEditableReminder(reminder: AndroidEvent['reminders'][number]) {
  return isAndroidDisplayReminder(reminder) || reminder.minutes >= 0 && reminder.method === 2;
}

export function hasAndroidProviderReminders(data: string) {
  return parseCalendar(data).getAllSubcomponents('vevent').some((event) => event.hasProperty(providerReminderProperty));
}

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
    property.setParameter('x-plaindo-instant', instant.toISOString());
  }
  // Keep the provider instant exact. A wall clock time can represent two instants during a fall-back.
  if (!wallClock && timezone && timezone !== ICAL.Timezone.utcTimezone) property.setParameter('x-plaindo-zone', zone);
  if (!timezone) {
    root.updatePropertyWithValue('x-plaindo-android-readonly', 'yes');
    root.updatePropertyWithValue(unknownZoneProperty, 'yes');
  }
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
  root.addPropertyWithValue('prodid', androidProductId);
  const uid = master.uid2445 || `${master.key}@android-calendar.plaindo.local`;
  if (master.key.startsWith('android-')) root.addPropertyWithValue('x-plaindo-android-external', 'yes');
  for (const row of [master, ...exceptions]) {
    const item = new ICAL.Component('vevent');
    root.addSubcomponent(item);
    item.addPropertyWithValue('uid', uid);
    if (row.eventStatus === '0') item.addPropertyWithValue('status', 'TENTATIVE');
    if (row.eventStatus === '2') item.addPropertyWithValue('status', 'CANCELLED');
    if (row.hasExtendedProperties === '1' || row.eventColor || !row.reminders.every(isAndroidDisplayReminder) ||
        [row.accessLevel, row.availability].some((value) => typeof value === 'string' && value !== '0')) {
      item.addPropertyWithValue(androidProviderSettingsProperty, 'yes');
    }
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
    // An in-place update preserves the master's extended properties. Editing a
    // series can replace or remove exception rows, so those still need protection.
    const providerReminders = row.reminders.filter((reminder) => !isEditableReminder(reminder));
    if (row.invitation === '1') root.updatePropertyWithValue(invitationProperty, 'yes');
    if (row.invitation === '1' || (row !== master && row.hasExtendedProperties === '1') ||
        (providerReminders.length && (master.rrule || master.rdate || exceptions.length))) {
      root.updatePropertyWithValue('x-plaindo-android-readonly', 'yes');
    }
    for (const { minutes, method } of providerReminders) {
      item.addPropertyWithValue(providerReminderProperty, `${minutes}:${method}`);
    }
    for (const reminder of row.reminders.filter(isEditableReminder)) {
      const alarm = new ICAL.Component('valarm');
      alarm.addPropertyWithValue('action', 'DISPLAY');
      if (reminder.method === 2) alarm.addPropertyWithValue(androidReminderMethodProperty, 'EMAIL');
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

function providerMillis(event: Component, name: string, value: Time) {
  const stated = event.getFirstProperty(name)?.getParameter('x-plaindo-instant');
  const exact = typeof stated === 'string' ? Date.parse(stated) : NaN;
  return Number.isFinite(exact) ? exact : millis(value);
}

function providerDates(root: Component, event: Component, name: 'rdate' | 'exdate') {
  const keys = event.getAllProperties(name).flatMap((property) => property.getValues().map((time) => {
    if (!(time instanceof ICAL.Time)) throw new Error('Android cannot save a custom recurrence period.');
    const zone = property.getParameter('tzid');
    const value = time.clone();
    if (typeof zone === 'string') value.zone = zoneById(root, zone) ?? value.zone;
    return value.isDate ? value.toICALString() : value.convertToZone(ICAL.Timezone.utcTimezone).toICALString();
  }));
  return keys.length ? [...new Set(keys)].sort().join(',') : null;
}

export function androidEventFields(data: string) {
  const root = parseCalendar(data);
  const events = root.getAllSubcomponents('vevent');
  const masters = events.filter((event) => !event.hasProperty('recurrence-id'));
  const [master] = masters;
  if (!master || masters.length !== 1 || root.hasProperty('x-plaindo-android-readonly') ||
      events.some((event) => ['attendee', 'organizer'].some((key) => event.hasProperty(key)) ||
        event.getFirstPropertyValue('uid') !== master.getFirstPropertyValue('uid'))) {
    throw new Error('Android Calendar cannot edit this event format or invitation.');
  }
  const fields = androidComponentFields(root, master);
  if (fields.providerReminders.length && (fields.repeat || fields.recurrenceDates || events.length > 1)) {
    throw new Error('Use your calendar app to repeat an event with provider-managed reminders.');
  }
  const exceptions = events.filter((event) => event !== master).map((event) => {
    const anchor = timeFrom(root, event, 'recurrence-id');
    if (!anchor) throw new Error('Choose a valid occurrence of this Android event.');
    return { ...androidComponentFields(root, event), originalStart: providerMillis(event, 'recurrence-id', anchor) };
  }).sort((a, b) => a.originalStart - b.originalStart);
  if (new Set(exceptions.map(({ originalStart }) => originalStart)).size !== exceptions.length) {
    throw new Error('Android Calendar cannot edit a series with duplicate occurrence exceptions.');
  }
  return { ...fields, exceptions };
}

function androidComponentFields(root: Component, event: Component) {
  const start = timeFrom(root, event, 'dtstart');
  let end = timeFrom(root, event, 'dtend');
  const duration = event.getFirstPropertyValue('duration');
  if (!end && start && duration instanceof ICAL.Duration) {
    end = start.clone();
    end.addDuration(duration);
  }
  // A timed event without an end or a duration has no length.
  if (!end && start && !start.isDate && !duration) end = start.clone();
  if (!start || !end) throw new Error('Choose a valid start and end for this Android event.');
  const startMillis = providerMillis(event, 'dtstart', start);
  const endMillis = !event.hasProperty('dtend') && duration instanceof ICAL.Duration
    ? startMillis + duration.toSeconds() * 1000 : event.hasProperty('dtend') ? providerMillis(event, 'dtend', end) : startMillis;
  if (endMillis < startMillis || (start.isDate && endMillis === startMillis)) throw new Error('Choose a valid start and end for this Android event.');
  const zone = (time: Time, property: string) => {
    const original = event.getFirstProperty(property)?.getParameter('x-plaindo-zone');
    return time.isDate ? 'UTC' : typeof original === 'string' ? original : time.zone.tzid === 'floating' ? deviceTimeZone() : time.zone.tzid;
  };
  const value = (name: string) => String(event.getFirstPropertyValue(name) ?? '');
  const repeat = value('rrule') || null;
  const recurrenceDates = providerDates(root, event, 'rdate');
  const alarms = event.getAllSubcomponents('valarm').map((alarm) => {
    const trigger = alarm.getFirstPropertyValue('trigger');
    if (!(trigger instanceof ICAL.Duration)) throw new Error('Use a reminder before the start of the event.');
    const minutes = -trigger.toSeconds() / 60 || 0;
    if (minutes < 0 || !Number.isInteger(minutes) || minutes > 2_147_483_647) {
      throw new Error('Use a reminder at or before the start of the event.');
    }
    return { minutes, email: alarm.getFirstPropertyValue(androidReminderMethodProperty) === 'EMAIL' };
  });
  const selectedMinutes = (email: boolean) => alarms.filter((alarm) => alarm.email === email).map(({ minutes }) => minutes).sort((a, b) => a - b);
  const url = value('url');
  if (url && !/^https?:\/\/[^\s]+$/u.test(url)) throw new Error('Use an HTTP or HTTPS link for an Android event.');
  const notes = value('description');
  const escapeSuffix = /\n\nPlainDo URL: https?:\/\/[^\s]+\n*$/u.test(notes) ||
    (!root.hasProperty('x-plaindo-android-external') && /\n\nURL: https?:\/\/[^\s]+\n*$/u.test(notes));
  const description = url ? notes + '\n\nPlainDo URL: ' + url : escapeSuffix ? notes + '\n' : notes;
  return { uid: value('uid'), title: value('summary'), location: value('location') || null,
    notes: description || null, allDay: start.isDate,
    start: startMillis, end: endMillis, zone: zone(start, 'dtstart'),
    endZone: zone(end, event.hasProperty('dtend') ? 'dtend' : 'dtstart'), reminders: selectedMinutes(false),
    emailReminders: selectedMinutes(true),
    providerReminders: event.getAllProperties(providerReminderProperty).map((property) => String(property.getFirstValue())).sort(),
    repeat, recurrenceDates, exclusionRule: value('exrule') || null, exclusionDates: providerDates(root, event, 'exdate'),
    duration: repeat || recurrenceDates ? (start.isDate ? `P${(endMillis - startMillis) / 86_400_000}D`
      : `PT${(endMillis - startMillis) / 1000}S`) : null,
    cancelled: value('status') === 'CANCELLED' };
}

export function matchesAndroidWrite(received: string | null, sent: string | null) {
  if (!received || !sent) return false;
  try {
    if (parseCalendar(received).getFirstPropertyValue('prodid') !== androidProductId) return false;
    return JSON.stringify(androidEventFields(received)) === JSON.stringify(androidEventFields(sent));
  } catch { return false; }
}

export function isAndroidCalendarAddress(url: string) {
  return /^https:\/\/android-[0-9a-f-]{36}\.android-calendar\.invalid\/\d+\/(?:[0-9a-f]{32}\/)?$/u.test(url);
}
