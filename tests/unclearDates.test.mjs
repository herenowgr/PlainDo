// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// GTD.txt rule (2026-12-13): a duplicate or invalid t: keeps an action unavailable; a duplicate or invalid due: only warns.
import assert from 'node:assert/strict';
import test from 'node:test';
import { draftRecordLine } from '../src/application/recordEditor.ts';
import { closeRecord, closureImpact, keepDateValue } from '../src/application/recordLifecycle.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { actionViews } from '../src/core/rules/nextActions.ts';

const today = '2026-12-13';
const collection = (text) => ({ ...emptyCollection(), 'todo.txt': text });
const reasons = (text) => Object.fromEntries(actionViews(readRecords(collection(text)), today).all
  .map((row) => [row.record.description, row.reason]));

test('an unclear start date keeps the action unavailable and names the values', () => {
  const found = reasons('Two t:2026-12-01 t:2026-12-20\nBad t:2027-02-30\nFine t:2026-12-01\nChild parent:p\nParent id:p t:2026-12-01 t:2026-12-02\n');
  assert.equal(found.Two, 'More than one start date: 2026-12-01, 2026-12-20');
  assert.equal(found.Bad, 'Start date does not exist: 2027-02-30');
  assert.equal(found.Fine, undefined);
  assert.equal(found.Child, 'More than one start date: 2026-12-01, 2026-12-02', 'a subtask waits for its parent');
});

test('a duplicate or invalid due date never blocks the action', () => {
  const found = reasons('Two due:2026-12-01 due:2026-12-20\nBad due:2027-02-30\n');
  assert.equal(found.Two, undefined);
  assert.equal(found.Bad, undefined);
});

test('keeping one date removes only the other copies of that field', () => {
  const base = collection('Plan t:2026-12-01 note:x t:2026-12-20 due:2026-12-30\n');
  const row = readRecords(base)[0];
  assert.equal(keepDateValue(base, row, 't', 1)['todo.txt'], 'Plan note:x t:2026-12-20 due:2026-12-30\n');
  assert.equal(keepDateValue(base, row, 't', 0)['todo.txt'], 'Plan t:2026-12-01 note:x due:2026-12-30\n');
  assert.throws(() => keepDateValue(base, row, 'due', 0), /only one date/u);
});

test('setting a start or due date in the editor replaces every copy', () => {
  assert.equal(draftRecordLine('Plan t:2026-12-01 note:x t:2026-12-20', 'Plan', { t: '2026-12-25' }),
    'Plan t:2026-12-25 note:x');
  assert.equal(draftRecordLine('Plan due:2026-12-01 due:2026-12-20', 'Plan', { due: '' }), 'Plan');
});

test('a repeat with more than one start or due date creates no next occurrence', () => {
  const base = collection('Pay rent due:2027-01-01 due:2027-01-05 rec:+1m\n');
  const row = readRecords(base)[0];
  assert.match(closureImpact(base, row).recurrenceWarning, /more than one start or due date/u);
  const closed = closeRecord(base, row, { outcome: 'completed', date: today });
  assert.equal(closed['todo.txt'], '');
});
