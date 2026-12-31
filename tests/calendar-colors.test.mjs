// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarDisplayColor, calendarColorsInUse, mergeDiscoveredCalendars } from '../src/calendar/calendars.ts';
import { discoverAndroidCalendars, saveAndroidCalendar } from '../src/platform/androidCalendar.ts';
import { savedCalDavAccounts, saveCalendarSelection } from '../src/platform/caldav.ts';
import { readHolidayCountry, saveHolidayColor, saveHolidayCountry } from '../src/platform/calendarDays.ts';

const endpoint = 'https://calendars.invalid/';
const calendar = { url: `${endpoint}personal/`, name: 'Personal', color: '#3859b7', localColor: '#17666d', visible: true, access: 'writable' };

function fixtureGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
}

test('calendar override is explicit and survives a provider refresh without changing permissions', () => {
  assert.equal(calendarDisplayColor(calendar), '#3859b7');
  assert.equal(calendarDisplayColor({ ...calendar, color: undefined }), '#17666d');
  assert.equal(calendarDisplayColor({ ...calendar, colorOverride: '#notHex' }), '#3859b7');
  const updated = { ...calendar, color: '#a23b76', access: 'read-only' };
  const previous = { calendars: [{ ...calendar, colorOverride: '#B5DF9B' }], defaultCalendar: calendar.url };
  const merged = mergeDiscoveredCalendars([updated], previous);
  assert.deepEqual(merged.calendars, [{ ...updated, mode: undefined, colorOverride: '#b5df9b' }]);
  assert.equal(merged.defaultCalendar, null);
  assert.deepEqual(calendarColorsInUse([merged]), ['#b5df9b']);
  assert.equal(calendarDisplayColor({ ...merged.calendars[0], colorOverride: undefined }), updated.color);
});

test('Android rediscovery retains the same-calendar override and current provider color', async (t) => {
  const id = 'android-1ce70982-e75a-46a0-953d-e53acd2b8a18';
  const endpoint = `https://${id}.android-calendar.invalid/`;
  const identity = '09bf421faba3a6ef8911bee73ffa2c22';
  const url = `${endpoint}1/${identity}/`;
  const storage = new Map([['plaindo-android-calendar-installation', id]]);
  fixtureGlobal(t, 'localStorage', { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) });
  fixtureGlobal(t, 'window', { __TAURI_INTERNALS__: { invoke: async (_, { payload }) => {
    assert.equal(payload.action, 'calendars');
    return { calendars: [{ id: 1, identity, name: 'Personal', type: 'LOCAL', account: 'PlainDo', color: '#a23b76', writable: false, visible: true }] };
  } } });
  const previous = { id, endpoint, username: '', provider: 'android', revision: 'previous',
    calendars: [{ ...calendar, url, colorOverride: '#b5df9b' }], defaultCalendar: url };
  saveAndroidCalendar(previous);
  const fresh = await discoverAndroidCalendars();
  assert.equal(fresh.calendars[0].access, 'read-only');
  assert.equal(fresh.calendars[0].color, '#a23b76');
  assert.equal(calendarDisplayColor(fresh.calendars[0]), '#b5df9b');
  saveAndroidCalendar(fresh, { ...fresh, calendars: [{ ...fresh.calendars[0], colorOverride: undefined }] });
  assert.equal(calendarDisplayColor((await discoverAndroidCalendars()).calendars[0]), '#a23b76');
});

test('CalDAV forwards a color as a preference and reads it back through its account boundary', async (t) => {
  let stored = { endpoint, id: 'account', username: 'test', revision: 'original', settings: { calendars: [calendar], defaultCalendar: calendar.url } };
  fixtureGlobal(t, 'window', { __TAURI_INTERNALS__: { invoke: async (_, { payload }) => {
    if (payload.action === 'list') return { accounts: [stored] };
    assert.equal(payload.action, 'save');
    assert.equal(payload.revision, stored.revision);
    stored = { ...stored, revision: 'saved', settings: JSON.parse(payload.settings) };
    return stored;
  } } });
  const [before] = (await savedCalDavAccounts()).accounts;
  await saveCalendarSelection(before, { calendars: [{ ...calendar, colorOverride: '#edc276' }], defaultCalendar: calendar.url });
  const [after] = (await savedCalDavAccounts()).accounts;
  assert.equal(calendarDisplayColor(after.calendars[0]), '#edc276');
  assert.equal(after.calendars[0].color, calendar.color);
});

test('holiday country and color preferences are independent', (t) => {
  const storage = new Map([['plaindo.holidays', 'GR']]);
  fixtureGlobal(t, 'localStorage', { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) });
  assert.equal(readHolidayCountry(), 'GR');
  saveHolidayColor('#EDC276');
  saveHolidayCountry('DE');
  assert.deepEqual([readHolidayCountry(), storage.get('plaindo.holidayColor')], ['DE', '#edc276']);
  assert.throws(() => saveHolidayColor('invalid'), /valid holiday color/u);
  saveHolidayColor();
  assert.deepEqual([readHolidayCountry(), storage.has('plaindo.holidayColor')], ['DE', false]);
});

test('a rejected CalDAV default selection leaves the saved calendar intact', async (t) => {
  const work = { ...calendar, url: `${endpoint}work/`, name: 'Work' };
  const settings = { calendars: [calendar, work], defaultCalendar: calendar.url };
  const stored = { endpoint, id: 'account', username: 'test', revision: 'original', settings };
  fixtureGlobal(t, 'window', { __TAURI_INTERNALS__: { invoke: async (_, { payload }) => {
    if (payload.action === 'list') return { accounts: [stored] };
    assert.equal(payload.action, 'save');
    assert.equal(JSON.parse(payload.settings).defaultCalendar, work.url);
    throw new Error('Calendar preference could not be saved.');
  } } });
  const [before] = (await savedCalDavAccounts()).accounts;
  await assert.rejects(saveCalendarSelection(before, { ...settings, defaultCalendar: work.url }), /could not be saved/u);
  const [after] = (await savedCalDavAccounts()).accounts;
  assert.equal(after.defaultCalendar, calendar.url);
});
