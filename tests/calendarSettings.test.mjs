// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarAccountLabel, calendarColorsInUse, calendarDisplayColor, canWriteCalendar, combineCalendarAccounts, mergeDiscoveredCalendars, updateCalendarSettings } from '../src/calendar/calendars.ts';

const calendar = (name, access, visible = true) => ({ url: `https://test.invalid/calendars/${name}/`, name, access, visible });

test('only visible calendars with confirmed write access are eligible as the default', () => {
  const readonly = calendar('team', 'read-only');
  const unconfirmed = calendar('legacy', 'unknown');
  const limited = calendar('share', 'limited');
  const hidden = calendar('home', 'writable', false);
  const writable = calendar('work', 'writable');
  assert.equal(updateCalendarSettings([readonly, unconfirmed, limited, hidden, writable], readonly.url).defaultCalendar, writable.url);
  assert.equal(updateCalendarSettings([readonly, unconfirmed, limited, hidden], hidden.url).defaultCalendar, null);
});

test('refresh keeps visibility and a valid default while applying new access rights', () => {
  const home = calendar('home', 'writable', false);
  const work = calendar('work', 'writable');
  const previous = { calendars: [home, work], defaultCalendar: work.url };
  const shared = calendar('shared', 'writable');
  const updated = mergeDiscoveredCalendars([{ ...home, visible: true }, { ...work, access: 'read-only' }, shared], previous);
  assert.deepEqual(updated.calendars.map(({ name, access, visible }) => ({ name, access, visible })), [
    { name: 'home', access: 'writable', visible: false },
    { name: 'work', access: 'read-only', visible: true },
    { name: 'shared', access: 'writable', visible: true },
  ]);
  assert.equal(updated.defaultCalendar, shared.url);
  assert.equal(mergeDiscoveredCalendars([shared, work], previous).defaultCalendar, work.url);
});

test('local read-only keeps calendars visible and excludes them from defaults and writing', () => {
  const personal = calendar('personal', 'writable');
  const work = { ...calendar('work', 'writable'), mode: 'read-only' };
  const shared = { ...calendar('team', 'read-only'), mode: 'read-write' };
  const previous = updateCalendarSettings([personal, work, shared], work.url);
  assert.equal(previous.defaultCalendar, personal.url);
  assert.ok(previous.calendars.every(({ visible }) => visible));
  assert.equal(canWriteCalendar(shared), false);
  const refreshed = mergeDiscoveredCalendars([work, shared], previous);
  assert.equal(refreshed.defaultCalendar, null);
  assert.equal(refreshed.calendars[0].mode, 'read-only');
  const enabled = { ...work, mode: 'read-write' };
  assert.equal(updateCalendarSettings([enabled, shared], null).defaultCalendar, work.url);
});

test('local colors are distinct initially and survive refresh and changes to server colors', () => {
  const personal = { ...calendar('personal', 'writable'), color: '#17666Dff' };
  const work = { ...calendar('work', 'writable'), localColor: '#a23b76' };
  const other = Array.from({ length: 10 }, (_, index) => calendar(`other-${index}`, 'read-only'));
  const previous = updateCalendarSettings([personal, work, ...other], null);
  const colors = previous.calendars.map(calendarDisplayColor);
  assert.equal(colors[0], personal.color);
  assert.equal(colors[1], work.localColor);
  assert.equal(new Set(colors.map((color) => color.toLowerCase().replace(/^#([0-9a-f]{6})ff$/, '#$1'))).size, colors.length);
  const refreshed = mergeDiscoveredCalendars([{ ...work, color: '#990011' }, ...other], previous);
  assert.equal(calendarDisplayColor(refreshed.calendars[0]), '#990011');
  assert.deepEqual(refreshed.calendars.slice(1).map(calendarDisplayColor), colors.slice(2));
  assert.equal(calendarDisplayColor(mergeDiscoveredCalendars([calendar('work', 'writable')], refreshed).calendars[0]), work.localColor);
});

test('several CalDAV accounts appear together, each calendar once, named by account when names repeat', () => {
  const account = (id, host, username, calendars, defaultSelectedAt) => ({
    id, endpoint: `https://${host}/dav/`, username, revision: id, calendars, defaultSelectedAt,
    defaultCalendar: calendars.find((entry) => entry.access === 'writable')?.url ?? null,
  });
  const entry = (host, name, access = 'writable') => ({ url: `https://${host}/dav/${name}/`, name, access, visible: true });
  const home = account('a', 'cloud.example.test', 'tom', [entry('cloud.example.test', 'Personal'), entry('cloud.example.test', 'Family')]);
  const work = account('b', 'mail.example.test', 'tom@work.example.test', [entry('mail.example.test', 'Personal')], 5);
  const club = account('c', 'club.example.test', '', [entry('club.example.test', 'Matches', 'read-only'), home.calendars[1]]);
  const combined = combineCalendarAccounts([home, work, club]);
  assert.equal(combined.id, undefined);
  assert.deepEqual(combined.calendars.map(({ name }) => name), [
    'Personal (tom · cloud.example.test)', 'Family', 'Personal (tom@work.example.test)', 'Matches',
  ]);
  // The default chosen most recently wins, whichever account holds it.
  assert.equal(combined.defaultCalendar, work.calendars[0].url);
  assert.equal(calendarAccountLabel(club), 'club.example.test');
});

test('a new account avoids the colors other accounts already show', () => {
  const taken = updateCalendarSettings([calendar('one', 'writable'), calendar('two', 'writable')], null);
  const used = calendarColorsInUse([{ calendars: taken.calendars }]);
  const added = mergeDiscoveredCalendars([calendar('three', 'writable'), calendar('four', 'writable')], undefined, used);
  for (const entry of added.calendars) assert.ok(!used.includes(calendarDisplayColor(entry)));
});
