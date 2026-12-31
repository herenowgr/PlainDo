// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatClock, formatHour, formatTime, parseTime } from '../src/design/timeFormat.ts';
import { readTimeFormat, saveTimeFormat } from '../src/platform/timeFormatPreference.ts';
import { eventTimeLabel } from '../src/calendar/timeLabel.ts';

const data = new Map();
let failing = false;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => data.get(key) ?? null,
  setItem: (key, value) => { if (failing) throw new Error('full'); data.set(key, value); },
} });
const event = (time, endTime, endDate = '2026-12-22') => eventTimeLabel({ date: '2026-12-22', time, endDate, endTime });

test('24-hour is the default and every label follows a saved choice', () => {
  assert.equal(readTimeFormat(), '24');
  assert.equal(event('13:35', '14:35'), '13:35–14:35');
  assert.equal(formatHour(9), '09:00');
  saveTimeFormat('12');
  assert.equal(data.get('plaindo.timeFormat'), '12');
  assert.equal(event('13:35', '14:35'), '1:35–2:35 PM');
  assert.equal(event('11:30', '12:30'), '11:30 AM–12:30 PM');
  assert.equal(event('22:00', '23:00', '2026-12-23'), '10:00 PM–11:00 PM');
  assert.equal(event('13:35', '13:35'), '1:35 PM');
  assert.equal(formatHour(0), '12 AM');
  assert.equal(formatClock(new Date(2026, 11, 22, 0, 5)), '12:05 AM');
  failing = true;
  assert.throws(() => saveTimeFormat('24'));
  assert.equal(readTimeFormat(), '12');
  failing = false;
  saveTimeFormat('24');
  assert.equal(formatTime('00:05:00'), '00:05');
});

test('typed times are read as HH:mm', () => {
  for (const [text, time] of [['13:35', '13:35'], ['1335', '13:35'], ['9', '09:00'], ['935', '09:35'], ['1:35 pm', '13:35'],
    ['1:35 PM', '13:35'], ['12 am', '00:00'], ['12:10 p.m.', '12:10'], [' 7.05 ', '07:05'], ['0:15', '00:15']]) {
    assert.equal(parseTime(text), time, text);
  }
  for (const text of ['', '25:00', '13:60', '13 pm', '0 am', 'noon', '1:3']) assert.equal(parseTime(text), undefined, text);
});

test('a 12-hour time without AM or PM stays in the same half of the day', () => {
  assert.equal(parseTime('2:00', '13:35'), '14:00');
  assert.equal(parseTime('12:15', '13:35'), '12:15');
  assert.equal(parseTime('2:00', '09:00'), '02:00');
  assert.equal(parseTime('2:00 am', '13:35'), '02:00');
  assert.equal(parseTime('15:00', '09:00'), '15:00');
});

test('every displayed time can be typed back', () => {
  for (const format of ['24', '12']) for (let minute = 0; minute < 1440; minute += 1) {
    const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    assert.equal(parseTime(formatTime(time, format), format === '12' ? '23:00' : undefined), time);
  }
});
