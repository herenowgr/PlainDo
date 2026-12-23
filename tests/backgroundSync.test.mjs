import assert from 'node:assert/strict';
import test from 'node:test';
import { addBackgroundSync, backgroundSync } from '../src/platform/backgroundSync.ts';

test('a background sync starts each part once and reports when all have finished', () => {
  const started = [];
  let lists = false;
  let calendar = false;
  const leaveLists = addBackgroundSync({ start: () => { started.push('lists'); lists = true; }, running: () => lists });
  const leaveCalendar = addBackgroundSync({ start: () => { started.push('calendar'); calendar = true; }, running: () => calendar });
  assert.equal(backgroundSync(true), true);
  lists = false;
  assert.equal(backgroundSync(false), true);
  calendar = false;
  assert.equal(backgroundSync(false), false);
  assert.deepEqual(started, ['lists', 'calendar']);
  leaveLists();
  leaveCalendar();
  assert.equal(backgroundSync(true), false);
  assert.equal(started.length, 2);
});
