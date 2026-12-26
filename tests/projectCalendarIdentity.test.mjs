// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarOccurrences } from '../src/calendar/events.ts';
import { encodeLinkOperation } from '../src/application/projectCalendarLinks.ts';
import { matchProjectCalendarLink, projectCalendarLinkAddition, projectCalendarOccurrenceIdentity, settleProjectCalendarInstallation }
  from '../src/application/projectCalendarIdentity.ts';

const firstCheck = new Date('2027-01-10T12:00:00Z');
const secondCheck = new Date('2027-01-11T12:00:00Z');
const calendar = 'https://calendar.example.test/dav/Studio/';
const installA = 'daabced0-2eb2-4729-82bf-45c1f1f507c3';
const installB = 'daabced0-2eb2-4729-82bf-45c1f1f507c4';
const entry = (...lines) => ['BEGIN:VEVENT', 'UID:same-id@example.test', 'SUMMARY:Review drawings', ...lines, 'END:VEVENT'];
const resource = (calendar, ...entries) => ({
  calendar, url: new URL('event.ics', calendar).href, etag: '"v1"',
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PlainDo//Test//EN', ...entries.flat(), 'END:VCALENDAR', ''].join('\r\n'),
});
const account = (calendar, settings = {}) => ({
  endpoint: new URL('/', calendar).href, username: 'account-private', revision: '1', defaultCalendar: calendar,
  calendars: [{ url: calendar, name: 'Studio', sourceLabel: 'private-email@example.test', access: 'read-only', visible: true }],
  ...settings,
});
const event = (source, from = '2027-01-01', to = '2027-02-01') => calendarOccurrences(source, from, to)[0];
const standard = entry('DTSTART:20270119T100001Z', 'DTEND:20270119T103059Z',
  'DESCRIPTION:Keep these notes private', 'LOCATION:Keep this location private', 'URL:https://private.example.test/meeting');

test('CalDAV uses the calendar identity and preserves exact UTC times without serializing source or event details', async () => {
  const first = event(resource(calendar, standard));
  const equivalent = 'https://CALENDAR.example.test:443/dav/Studio';
  const firstLink = await projectCalendarLinkAddition(first, account(equivalent), { checkedAt: firstCheck });
  const otherAccount = account(calendar, { endpoint: 'https://calendar.example.test/other-account/', username: 'other-login' });
  const sameLink = await projectCalendarLinkAddition(first, otherAccount, { checkedAt: firstCheck });
  assert.deepEqual(firstLink, sameLink);
  assert.match(firstLink.source.key, /^v1:[0-9a-f]{64}$/u);
  assert.deepEqual(firstLink.snapshot, { title: 'Review drawings', calendar: 'Studio', start: '2027-01-19T10:00:01Z',
    end: '2027-01-19T10:30:59Z', checkedAt: '2027-01-10T12:00:00Z', state: 'confirmed' });
  const json = encodeLinkOperation({ version: 1, project: 'p123', add: firstLink });
  assert.doesNotMatch(json, /account-private|private-email|private\.example|notes private|location private|event\.ics|calendar\.example/u);
  const different = 'https://calendar.example.test/dav/studio/';
  const otherLink = await projectCalendarLinkAddition(event(resource(different, standard)), account(different), { checkedAt: firstCheck });
  assert.notEqual(firstLink.source.key, otherLink.source.key);
  assert.equal(await projectCalendarLinkAddition(first, account(calendar)), undefined);
});

test('the Local calendar journal identity travels with a restore and adopts the earlier per-profile identity', async () => {
  const profile = (value) => ({ getItem: (key) => key === 'plaindo-project-calendar-installation' ? value ?? null : null });
  const local = 'https://local-calendar.invalid/personal/';
  const localEvent = event(resource(local, standard));
  const localAccount = account(local, { provider: 'local' });
  const key = async (installationId) => (await projectCalendarLinkAddition(localEvent, localAccount, { checkedAt: firstCheck, installationId })).source.key;

  // Same installation: an older journal without an identity adopts the earlier one, so existing links keep their key.
  const migrated = settleProjectCalendarInstallation(undefined, profile(installA));
  assert.deepEqual(migrated, { id: installA, persist: true });
  assert.deepEqual(settleProjectCalendarInstallation('not-an-id', profile(installA)), { id: installA, persist: true });

  // New profile after restore: the journal identity wins over a different or missing per-profile value.
  assert.deepEqual(settleProjectCalendarInstallation(installA, profile(installB)), { id: installA, persist: false });
  assert.deepEqual(settleProjectCalendarInstallation(installA, profile()), { id: installA, persist: false });
  assert.equal(await key(settleProjectCalendarInstallation(installA, profile()).id), await key(installA));

  // A backup without an identity cannot recover the original one; the new identity does not match old links.
  const fresh = settleProjectCalendarInstallation(undefined, profile());
  assert.equal(fresh.persist, true);
  assert.notEqual(fresh.id, installA);
  assert.notEqual(await key(fresh.id), await key(installA));
  const unreadable = { getItem: () => { throw new Error('blocked'); } };
  assert.match(settleProjectCalendarInstallation(undefined, unreadable).id, /^[0-9a-f-]{36}$/u);
});

test('local and Android sources use their own installation scope', async () => {
  const local = 'https://local-calendar.invalid/personal/';
  const localEvent = event(resource(local, standard));
  const localAccount = account(local, { provider: 'local' });
  const localA = await projectCalendarOccurrenceIdentity(localEvent, localAccount, { installationId: installA });
  const localB = await projectCalendarOccurrenceIdentity(localEvent, localAccount, { installationId: installB });
  assert.equal(localA.source.kind, 'local');
  assert.notEqual(localA.source.key, localB.source.key);
  assert.equal(await projectCalendarOccurrenceIdentity(localEvent, localAccount), undefined);
  assert.equal(await projectCalendarOccurrenceIdentity(localEvent, account(local)), undefined);

  const android = (installation, identity = 'provider-id') => `https://android-${installation}.android-calendar.invalid/4/${identity}/`;
  const androidLink = async (endpoint) => projectCalendarOccurrenceIdentity(event(resource(endpoint, standard)), account(endpoint, { provider: 'android' }));
  const androidA = await androidLink(android(installA));
  const androidB = await androidLink(android(installB));
  assert.equal(androidA.source.kind, 'android');
  assert.notEqual(androidA.source.key, androidB.source.key);
  assert.notEqual((await androidLink(android(installA, 'replaced-provider-id'))).source.key, androidA.source.key);
  assert.equal(await androidLink(`https://android-${installA}.android-calendar.invalid/4/`), undefined);
});

test('an original recurrence survives an href rename and a moved exception while unknown results preserve the link', async () => {
  const master = entry('DTSTART:20270119T100000Z', 'DTEND:20270119T103000Z', 'RRULE:FREQ=DAILY;COUNT=3');
  const moved = entry('DTSTART:20270122T150000Z', 'DTEND:20270122T160000Z', 'RECURRENCE-ID:20270119T100000Z');
  const original = event(resource(calendar, master));
  const renamed = { ...resource(calendar, master, moved), url: new URL('renamed.ics', calendar).href };
  const override = calendarOccurrences(renamed, '2027-01-01', '2027-02-01').find((occurrence) => occurrence.date === '2027-01-22');
  const owner = account(calendar);
  const link = await projectCalendarLinkAddition(original, owner, { checkedAt: firstCheck });
  assert.deepEqual(link.occurrence, { kind: 'utc', value: '2027-01-19T10:00:00Z' });
  const observed = { event: override, account: owner, checkedAt: secondCheck };
  const found = await matchProjectCalendarLink(link, [observed]);
  assert.equal(found.kind, 'live');
  assert.equal(found.snapshot.start, '2027-01-22T15:00:00Z');
  assert.equal(found.snapshot.end, '2027-01-22T16:00:00Z');

  const fallback = { kind: 'snapshot', snapshot: link.snapshot };
  assert.deepEqual(await matchProjectCalendarLink(link, []), fallback);
  const otherOccurrence = event(renamed, '2027-01-20', '2027-01-21');
  assert.deepEqual(await matchProjectCalendarLink(link, [{ ...observed, event: otherOccurrence }]), fallback);
  assert.deepEqual(await matchProjectCalendarLink(link, [{ ...observed, checkedAt: new Date('2027-01-09') }]), fallback);
  const pending = { ...override, source: { ...override.source, pending: true } };
  assert.deepEqual(await matchProjectCalendarLink(link, [{ ...observed, event: pending }]), fallback);
  const duplicate = { ...override, source: { ...override.source, url: new URL('duplicate.ics', calendar).href } };
  assert.deepEqual(await matchProjectCalendarLink(link, [observed, { ...observed, event: duplicate }]), fallback);
  const hidden = { ...owner, calendars: owner.calendars.map((entry) => ({ ...entry, visible: false })) };
  assert.deepEqual(await matchProjectCalendarLink(link, [{ ...observed, account: hidden }]), fallback);
});

test('all-day and floating recurrences retain their original time forms', async () => {
  const allDay = entry('DTSTART;VALUE=DATE:20270119', 'DTEND;VALUE=DATE:20270121', 'RRULE:FREQ=YEARLY;COUNT=2');
  const floating = entry('DTSTART:20270119T101513', 'DTEND:20270119T110001', 'RRULE:FREQ=YEARLY;COUNT=2');
  const create = (item) => projectCalendarLinkAddition(event(resource(calendar, item)), account(calendar), { checkedAt: firstCheck });
  const day = await create(allDay);
  const wall = await create(floating);
  assert.deepEqual(day.occurrence, { kind: 'date', value: '2027-01-19' });
  assert.deepEqual([day.snapshot.start, day.snapshot.end], ['2027-01-19', '2027-01-21']);
  assert.deepEqual(wall.occurrence, { kind: 'floating', value: '2027-01-19T10:15:13' });
  assert.deepEqual([wall.snapshot.start, wall.snapshot.end], ['2027-01-19T10:15:13', '2027-01-19T11:00:01']);
});
