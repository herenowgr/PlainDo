// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { releasedPeriod } from '../src/features/calendar/useCalendarPeriodSwipe.ts';

test('a released swipe changes at most one period', () => {
  assert.equal(releasedPeriod(-60, -0.8, 390), 1, 'a short flick to the left opens the next period');
  assert.equal(releasedPeriod(60, 0.8, 390), -1, 'a short flick to the right opens the previous period');
  assert.equal(releasedPeriod(-220, 0, 390), 1, 'a slow drag past the middle opens the next period');
  assert.equal(releasedPeriod(-120, -0.1, 390), 0, 'a slow short drag returns');
  assert.equal(releasedPeriod(-300, 0.8, 390), 0, 'a flick back returns, also from far away');
  assert.equal(releasedPeriod(0, 0.8, 390), 0);
});
