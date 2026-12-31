// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { watchCalendarRefresh } from '../src/features/calendar/calendarRefresh.ts';

test('calendar refresh shares browser listeners and keeps each subscription independent', t => {
  const window = new EventTarget();
  const document = new EventTarget();
  t.mock.method(window, 'addEventListener');
  t.mock.method(window, 'removeEventListener');
  t.mock.method(document, 'addEventListener');
  t.mock.method(document, 'removeEventListener');
  globalThis.window = window;
  globalThis.document = document;
  t.after(() => { delete globalThis.window; delete globalThis.document; });

  const calls = [];
  const stopAndroid = watchCalendarRefresh(() => { calls.push('android'); }, false);
  const stopAccount = watchCalendarRefresh(() => { calls.push('account'); });
  assert.equal(window.addEventListener.mock.callCount(), 2);
  assert.equal(document.addEventListener.mock.callCount(), 1);
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('focus'));
  stopAndroid();
  document.dispatchEvent(new Event('visibilitychange'));
  stopAccount();
  window.dispatchEvent(new Event('focus'));
  assert.deepEqual(calls, ['account', 'android', 'account', 'account']);
  assert.equal(window.removeEventListener.mock.callCount(), 2);
  assert.equal(document.removeEventListener.mock.callCount(), 1);
});
