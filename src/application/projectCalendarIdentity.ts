// SPDX-License-Identifier: MIT
import ICAL from 'ical.js';
import { calendarCollectionKey } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { offsetDays, parseCalendar } from '../calendar/events.ts';
import type { CalendarOccurrence } from '../calendar/events.ts';
import type { LinkAddition, LinkOccurrence, LinkSnapshot, LinkSource } from './projectCalendarLinks.ts';

type CalendarTime = NonNullable<CalendarOccurrence['recurrence']>;
type CalendarItem = InstanceType<typeof ICAL.Event>;
type OccurrenceIdentity = Pick<LinkAddition, 'source' | 'uid' | 'occurrence'>;
type LinkIdentityOptions = { installationId?: string };
type LinkAdditionOptions = LinkIdentityOptions & { checkedAt?: Date };
export type ObservedProjectCalendarEvent = { event: CalendarOccurrence; account: CalendarAccount; checkedAt: Date };
export type MatchedProjectCalendarLink = { kind: 'live'; event: CalendarOccurrence; snapshot: LinkSnapshot }
  | { kind: 'snapshot'; snapshot: LinkSnapshot };

/** Earlier releases kept the Local calendar identity only in this per-profile key. */
const localInstallationKey = 'plaindo-project-calendar-installation';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|\p{Cs}/gu;
const encoder = new TextEncoder();

/**
 * Local Calendar addresses have the same default value on every installation, so links add an identity.
 * Chooses the Local calendar identity kept in its journal, so it travels with backup and restore.
 * A valid journal identity always wins. A journal without one adopts this profile's earlier identity,
 * which keeps existing links valid; otherwise it receives a new one. The earlier identity is only read,
 * never replaced, so a later restore of an older backup from this profile can still adopt it.
 */
export function settleProjectCalendarInstallation(
  stored: unknown, storage?: Pick<Storage, 'getItem'>,
): { id: string; persist: boolean } {
  if (typeof stored === 'string' && isInstallationId(stored)) return { id: stored, persist: false };
  let earlier: string | null = null;
  try { earlier = (storage ?? globalThis.localStorage)?.getItem(localInstallationKey) ?? null; }
  catch { /* Without readable storage, a new identity is the only option. */ }
  return { id: isInstallationId(earlier) ? earlier : crypto.randomUUID(), persist: true };
}

function isInstallationId(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length === 36 && uuid.test(value);
}

function calendarAddress(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch { /* A missing or malformed source cannot identify a linked event. */ }
}

function calendarOf(url: string, account: CalendarAccount) {
  const address = calendarAddress(url);
  if (!address) return;
  const canonical = calendarCollectionKey(address.href);
  const matches = account.calendars.filter(({ url }) => {
    const candidate = calendarAddress(url);
    return candidate && calendarCollectionKey(candidate.href) === canonical;
  });
  if (matches.length === 1) return { address, canonical, calendar: matches[0] };
}

function utc(value: Date): string | undefined {
  if (!Number.isFinite(value.getTime())) return;
  const time = value.toISOString();
  return time.length === 24 ? time.slice(0, 19) + 'Z' : undefined;
}

function calendarTime(time: CalendarTime): Exclude<LinkOccurrence, null> | undefined {
  if (time.isDate) return { kind: 'date', value: time.toString() };
  if (time.zone === ICAL.Timezone.localTimezone) return { kind: 'floating', value: time.toString() };
  const value = utc(time.toJSDate());
  if (value) return { kind: 'utc', value };
}

function sameOccurrence(left: LinkOccurrence, right: LinkOccurrence | undefined): boolean {
  if (!left || !right) return left === right;
  return left.kind === right.kind && left.value === right.value;
}

/** A provider-authored cancellation or EXDATE for this original occurrence is evidence outside any display window. */
export function calendarLinkOccurrenceAbsent(
  data: string, uid: string, occurrence: LinkOccurrence,
): boolean {
  try {
    const entries = parseCalendar(data).getAllSubcomponents('vevent')
      .filter((entry) => entry.getFirstPropertyValue('uid') === uid);
    const masters = entries.filter((entry) => !entry.hasProperty('recurrence-id'));
    if (masters.length !== 1) return false;
    const [master] = masters;
    if (master.getFirstPropertyValue('status') === 'CANCELLED') return true;
    if (!occurrence) return false;
    const matches = (time: unknown) => time instanceof ICAL.Time && sameOccurrence(occurrence, calendarTime(time));
    const exceptions = entries.filter((entry) => matches(entry.getFirstPropertyValue('recurrence-id')));
    if (exceptions.length) return exceptions.length === 1 && exceptions[0].getFirstPropertyValue('status') === 'CANCELLED';
    return master.getAllProperties('exdate').some((property) => property.getValues().some(matches));
  } catch { return false; }
}

export const calendarLinkOccurrence = calendarTime;

function label(value: string, limit: number): string {
  return value.replace(controls, ' ').trim().slice(0, limit).replace(/\p{Cs}/gu, '');
}

function validUid(uid: string): boolean {
  if (!uid || label(uid, 512) !== uid || encoder.encode(uid).length > 512) return false;
  try {
    const url = new URL(uid);
    return !url.username && !url.password;
  } catch { return true; }
}

export async function projectCalendarSourceIdentity(
  calendar: string, account: CalendarAccount, options: LinkIdentityOptions = {},
): Promise<LinkSource | undefined> {
  const owner = calendarOf(calendar, account);
  if (!owner) return;
  const kind = account.provider ?? 'caldav';
  let installation = '';
  if (kind === 'local') {
    if (!isInstallationId(options.installationId) || owner.address.hostname !== 'local-calendar.invalid') return;
    installation = options.installationId;
  } else if (kind === 'android') {
    const endpoint = calendarAddress(account.endpoint);
    const match = /^android-(.+)\.android-calendar\.invalid$/u.exec(owner.address.hostname);
    // The actual Android source embeds the installation and the provider's stable per-calendar identity.
    if (endpoint?.origin !== owner.address.origin || !isInstallationId(match?.[1]) ||
      !/^\/\d+\/[^/]+\/?$/u.test(owner.address.pathname)) return;
  } else if (owner.address.hostname === 'local-calendar.invalid' || owner.address.hostname.endsWith('.android-calendar.invalid')) return;

  const input = JSON.stringify(['plaindo/calendar-source/v1', kind, installation, owner.canonical]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(input)));
  const key = 'v1:' + Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { kind, key };
}

/** Identifies the selected occurrence even when last-seen data has yet to be verified. */
export async function projectCalendarOccurrenceIdentity(
  event: CalendarOccurrence, account: CalendarAccount, options: LinkIdentityOptions = {},
): Promise<OccurrenceIdentity | undefined> {
  if (!validUid(event.uid) || event.editRestriction === 'zone') return;
  const occurrence = event.recurrence ? calendarTime(event.recurrence) : event.recurring ? undefined : null;
  if (occurrence === undefined) return;
  const source = await projectCalendarSourceIdentity(event.source.calendar, account, options);
  if (source) return { source, uid: event.uid, occurrence };
}

/** Provider-native Android times can carry the exact instant for a repeated wall-clock value. */
function snapshotTime(item: CalendarItem, property: 'dtstart' | 'dtend', time: CalendarTime) {
  const entry = item.component.getFirstProperty(property);
  const exact = entry?.getParameter('x-plaindo-instant');
  const ownTime = entry?.getFirstValue();
  if (!time.isDate && typeof exact === 'string' && ownTime instanceof ICAL.Time && ownTime.toString() === time.toString()) {
    const value = utc(new Date(exact));
    if (value) return { kind: 'utc', value } as const;
  }
  return calendarTime(time);
}

function snapshotRange(event: CalendarOccurrence, identity: OccurrenceIdentity): Pick<LinkSnapshot, 'start' | 'end'> | undefined {
  // Use the original provider times via Core's parser rather than the minute-rounded, device-local UI strings.
  const items = parseCalendar(event.source.data).getAllSubcomponents('vevent')
    .map((component) => new ICAL.Event(component, { exceptions: [] })).filter(({ uid }) => uid === identity.uid);
  const masters = items.filter(({ recurrenceId }) => !recurrenceId);
  if (masters.length > 1 || masters[0]?.component.getFirstPropertyValue('status') === 'CANCELLED') return;
  const exceptions = identity.occurrence ? items.filter(({ recurrenceId }) => recurrenceId &&
    sameOccurrence(identity.occurrence, calendarTime(recurrenceId))) : [];
  if (exceptions.length > 1) return;
  const item = exceptions[0] ?? masters[0];
  if (!item || item.component.getFirstPropertyValue('status') === 'CANCELLED') return;
  const details = !exceptions.length && event.recurrence ? item.getOccurrenceDetails(event.recurrence) : undefined;
  const start = snapshotTime(item, 'dtstart', details?.startDate ?? item.startDate);
  const end = snapshotTime(item, 'dtend', details?.endDate ?? item.endDate);
  if (!start || !end || start.kind !== end.kind || end.value < start.value) return;
  return { start: start.value, end: start.kind === 'date' && end.value === start.value ? offsetDays(end.value, 1) : end.value };
}

/** Requires evidence of a source check. A cached or pending selection cannot become a confirmed snapshot here. */
export async function projectCalendarLinkAddition(
  event: CalendarOccurrence, account: CalendarAccount, options: LinkAdditionOptions = {},
): Promise<LinkAddition | undefined> {
  const checkedAt = options.checkedAt && utc(options.checkedAt);
  const { pending, conflicted, transferring } = event.source;
  if (!checkedAt || pending || conflicted || transferring) return;
  const identity = await projectCalendarOccurrenceIdentity(event, account, options);
  const owner = calendarOf(event.source.calendar, account);
  if (!identity || !owner?.calendar.visible) return;
  try {
    const range = snapshotRange(event, identity);
    if (!range) return;
    return { ...identity, snapshot: {
      title: label(event.title, 256), calendar: label(owner.calendar.name, 128),
      ...range, checkedAt, state: 'confirmed',
    } };
  } catch { /* An unparseable event cannot supply a confirmed snapshot. */ }
}

/** A missing, filtered, stale or ambiguous candidate leaves the persisted snapshot intact. */
export async function matchProjectCalendarLink(
  link: LinkAddition, candidates: readonly ObservedProjectCalendarEvent[], options: LinkIdentityOptions = {},
): Promise<MatchedProjectCalendarLink> {
  let match: { event: CalendarOccurrence; snapshot: LinkSnapshot } | undefined;
  for (const { event, account, checkedAt } of candidates) {
    if (event.uid !== link.uid || (account.provider ?? 'caldav') !== link.source.kind) continue;
    const addition = await projectCalendarLinkAddition(event, account, { ...options, checkedAt });
    if (!addition || addition.source.key !== link.source.key || !sameOccurrence(link.occurrence, addition.occurrence) ||
      (link.snapshot.state === 'confirmed' ? addition.snapshot.checkedAt < link.snapshot.checkedAt
        : addition.snapshot.checkedAt <= link.snapshot.checkedAt)) continue;
    if (match && (match.event.source.url !== event.source.url || match.event.source.data !== event.source.data)) {
      return { kind: 'snapshot', snapshot: link.snapshot };
    }
    if (!match || match.snapshot.checkedAt < addition.snapshot.checkedAt) match = { event, snapshot: addition.snapshot };
  }
  return match ? { kind: 'live', ...match } : { kind: 'snapshot', snapshot: link.snapshot };
}
