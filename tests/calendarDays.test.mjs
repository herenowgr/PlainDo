// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { birthdayEvents, birthdayMonthDay, holidayEvents, isPlainDoDay } from '../src/calendar/days.ts';

const data = JSON.parse(readFileSync(new URL('../src/calendar/holidays.json', import.meta.url), 'utf8'));
const shown = (events) => events.map(({ date, title }) => `${date} ${title}`).sort();

/** Orthodox Easter in the Gregorian calendar, valid from 1900 to 2099 (Meeus). */
function orthodoxEaster(year) {
  const d = (19 * (year % 19) + 15) % 30;
  const e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7;
  const n = d + e + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, n % 31 + 1 + 13);
}

test('the holiday data names its source and license and covers the coming years', () => {
  assert.match(data.source, /date-holidays \d/u);
  assert.match(data.license, /CC BY-SA/u);
  assert.ok(data.years[1] >= new Date().getUTCFullYear() + 2, 'Run npm run build:holidays.');
  assert.ok(Object.keys(data.countries).length > 150);
});

test('Greek holidays follow Orthodox Easter in every year', () => {
  for (let year = data.years[0]; year <= data.years[1]; year++) {
    for (const [name, days] of [['Καθαρά Δευτέρα', -48], ['Μεγάλη Παρασκευή', -2], ['Πάσχα', 0], ['Δευτέρα του Πάσχα', 1], ['Αγίου Πνεύματος', 50]]) {
      const date = new Date(orthodoxEaster(year) + days * 86_400_000).toISOString().slice(0, 10);
      assert.ok(data.countries.GR.holidays[name].includes(date), `${name} ${date}`);
    }
  }
});

test('holidays appear as read-only all-day events inside the requested days only', () => {
  const events = holidayEvents(data.countries.GR, '2027-04-30', '2027-05-03');
  assert.deepEqual(shown(events), ['2027-04-30 Μεγάλη Παρασκευή', '2027-05-01 Εργατική Πρωτομαγιά', '2027-05-02 Πάσχα']);
  assert.ok(events.every((event) => event.allDay && !event.writable && isPlainDoDay(event) && !event.reminders.length));
});

test('a holiday of several days is shown on each of them', () => {
  const country = { name: 'Test', holidays: { Feast: ['2026-03-20/4'] } };
  assert.equal(holidayEvents(country, '2026-03-23', '2026-03-24')[0].lastDate, '2026-03-23');
  assert.equal(holidayEvents(country, '2026-03-24', '2026-03-25').length, 0);
});

test('birthdays accept the date forms that Android contacts use', () => {
  assert.deepEqual(birthdayMonthDay('1990-05-12'), { year: 1990, monthDay: '05-12' });
  assert.deepEqual(birthdayMonthDay('19900512'), { year: 1990, monthDay: '05-12' });
  assert.deepEqual(birthdayMonthDay('--05-12'), { year: undefined, monthDay: '05-12' });
  assert.deepEqual(birthdayMonthDay('1990-05-12T00:00:00.000Z'), { year: 1990, monthDay: '05-12' });
  for (const value of ['', 'May 12', '1990-13-01', '1990-02-30', '--5-1']) assert.equal(birthdayMonthDay(value), undefined, value);
});

test('birthdays repeat each year, from the year of birth, once per person', () => {
  const contacts = [{ id: '1', name: 'Maria', date: '2026-01-05' }, { id: '1', name: 'Maria', date: '--01-05' }, { id: '3', name: 'Nikos', date: '2000-02-29' }];
  assert.deepEqual(shown(birthdayEvents(contacts, '2027-12-27', '2028-03-06')), ['2028-01-05 Maria’s birthday', '2028-02-29 Nikos’s birthday']);
  assert.deepEqual(shown(birthdayEvents([contacts[2]], '2027-02-01', '2027-03-07')), ['2027-02-28 Nikos’s birthday']);
  assert.deepEqual(birthdayEvents([{ ...contacts[0], date: '2028-01-05' }], '2027-01-01', '2027-02-01'), []);
});

test('contacts with the same name and birthday keep separate, stable event keys', () => {
  const first = { id: '1', name: 'Alex', date: '2000-05-12' };
  const second = { ...first, id: '2' };
  const events = (contacts) => birthdayEvents(contacts, '2027-05-12', '2027-05-13');
  const together = events([first, second, { ...first }]);
  assert.deepEqual(together.map(({ uid }) => uid), ['1', '2']);
  const keys = together.map(({ key }) => key);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(events([second, first]).map(({ key }) => key), keys.toReversed());
  assert.equal(events([{ ...first, name: 'Alex Lee' }])[0].key, keys[0]);
});
