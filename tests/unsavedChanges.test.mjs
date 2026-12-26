// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { discardAndLeave, holdUnsavedForm, keepEditing, leaveForm, pendingLeave } from '../src/application/unsavedChanges.ts';

test('a form without changes closes without a question', () => {
  let left = 0;
  leaveForm(() => { left += 1; });
  assert.equal(left, 1);
  assert.equal(pendingLeave(), undefined);
});

test('unsaved text stays until the person discards it', () => {
  let left = 0;
  let cleaned = 0;
  const release = holdUnsavedForm({ discard: () => { cleaned += 1; } });
  leaveForm(() => { left += 1; });
  assert.deepEqual([left, cleaned], [0, 0]);
  keepEditing();
  assert.equal(pendingLeave(), undefined);
  assert.deepEqual([left, cleaned], [0, 0]);

  leaveForm(() => { left += 1; });
  discardAndLeave();
  assert.deepEqual([left, cleaned], [1, 1]);
  assert.equal(pendingLeave(), undefined);
  release();
  leaveForm(() => { left += 1; });
  assert.deepEqual([left, cleaned], [2, 1]);
});

test('a saved form no longer asks', () => {
  let left = 0;
  holdUnsavedForm({})();
  leaveForm(() => { left += 1; });
  assert.equal(left, 1);
});
