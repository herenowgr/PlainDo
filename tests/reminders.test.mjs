// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { dueReminderCounts } from '../src/application/reminders.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';

test('reminders count only open actions and waiting items with one valid current or future due date', () => {
  const rows = readRecords({
    ...emptyCollection(),
    'todo.txt': [
      'Today due:2026-12-11',
      'Future due:2026-12-12',
      'Overdue due:2026-12-10',
      'No due date t:2026-12-11',
      'Conflicting due dates due:2026-12-11 due:2026-12-12',
      'Invalid due date due:2026-02-31',
      'x Closed action due:2026-12-11',
      'due:2026-12-11',
    ].join('\n'),
    'waitingfor.txt': 'Waiting due:2026-12-11\nx Cancelled due:2026-12-11 status:cancelled',
    'ticklers.txt': 'Tickler t:2026-12-11',
    'reference.txt': 'Reference due:2026-12-11',
  });
  assert.deepEqual(dueReminderCounts(rows, '2026-12-11'), { '2026-12-11': 2, '2026-12-12': 1 });
  assert.deepEqual(dueReminderCounts(rows, '2026-12-12'), { '2026-12-12': 1 });
});
