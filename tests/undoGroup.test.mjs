// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { groupedMessage, groupedUndo } from '../src/application/undoGroup.ts';
import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';

const at = (inbox) => ({ collection: { ...emptyCollection(), 'inbox.txt': inbox } });

test('the same action joins a visible Undo notice and keeps the first snapshot', () => {
  const first = groupedUndo(null, false, at('a\nb\nc'), 'Item deleted');
  assert.equal(first.message, 'Item deleted');
  const second = groupedUndo(first, true, at('b\nc'), 'Item deleted');
  const third = groupedUndo(second, true, at('c'), 'Item deleted');
  assert.equal(third.message, '3 items deleted');
  assert.equal(third.count, 3);
  assert.equal(third.collection['inbox.txt'], 'a\nb\nc');
});

test('another kind of action or a closed notice starts a new Undo', () => {
  const deleted = groupedUndo(null, false, at('a\nb'), 'Item deleted');
  const moved = groupedUndo(deleted, true, at('b'), 'Moved to Actions');
  assert.equal(moved.message, 'Moved to Actions');
  assert.equal(moved.collection['inbox.txt'], 'b');
  const later = groupedUndo(moved, false, at(''), 'Moved to Actions');
  assert.equal(later.count, 1);
  assert.equal(later.collection['inbox.txt'], '');
});

test('a tickler notice never absorbs a user action', () => {
  const tickler = { ...at('r'), message: 'Reminder moved to Inbox', activated: ['r'] };
  const next = groupedUndo(tickler, true, at('x'), 'Reminder moved to Inbox');
  assert.equal(next.count, 1);
  assert.equal(next.activated, undefined);
});

test('grouped messages name the count and the list', () => {
  assert.equal(groupedMessage('Moved to Someday/Maybe', 2), '2 items moved to Someday/Maybe');
  assert.equal(groupedMessage('Restored to Waiting For', 2), '2 items restored to Waiting For');
  assert.equal(groupedMessage('Added as a new action to All Actions', 2), '2 items added as new actions to All Actions');
  assert.equal(groupedMessage('Completed and archived', 4), '4 items completed and archived');
  assert.equal(groupedMessage('Weekly Review rescheduled', 2), 'Weekly Review rescheduled (2)');
});
