// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeRecordChange, restoreRecord } from '../src/application/recordLifecycle.ts';
import { unchangedSuccessor } from '../src/application/recurringActions.ts';
import { activateTicklers, holdRestoredTicklers, retainedTicklerHold } from '../src/application/ticklers.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { nextOccurrenceDates, parseRecurrence, shiftCalendarDays } from '../src/core/rules/recurrence.ts';
import { metadataValues } from '../src/core/rules/relationships.ts';
import { readPreview, writePreview } from '../src/repository/previewCollection.ts';
import { usesPublishedCoreV010 } from './coreRelease.mjs';

const today = '2026-03-15';
const item = (collection, name, file) =>
  readRecords(collection).find((row) => row.record.description === name && (!file || row.file === file));
const next = (dates, rec, date = today) => nextOccurrenceDates(dates, date, parseRecurrence(rec)).dates;

test('calendar recurrence clamps dates and moves one interval without skipping overdue periods', () => {
  assert.deepEqual(next({ due: '2024-01-31', t: '2024-01-29' }, '+1m'), { due: '2024-02-29', t: '2024-02-27' });
  assert.deepEqual(next({ due: '2024-02-29' }, '+1m'), { due: '2024-03-29', t: undefined });
  assert.deepEqual(next({ t: '2024-02-29' }, '+1y'), { t: '2025-02-28' });
  assert.deepEqual(next({ due: '2024-12-31', t: '2025-01-02' }, '+1m'), { due: '2025-01-31', t: '2025-02-02' });
  assert.deepEqual(next({}, '3d', '2026-12-30'), { t: '2027-01-02' });
  assert.deepEqual(next({ due: '2026-01-01' }, '2w'), { due: '2026-03-29', t: undefined });
  assert.equal(shiftCalendarDays('2026-03-29', 1), '2026-03-30');
  assert.throws(() => next({}, '+1d'), /start or due date/u);
  assert.throws(() => next({ due: '9999-12-31' }, '+1d'), /supported date range/u);
  assert.equal(parseRecurrence('9999999999999999999999d'), undefined);
});

test('completing a recurring parent keeps unrelated references and archives the prior occurrence', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': [
      '(A) 2024-01-01 Inspect room +home @desk id:t1 due:2024-01-31 t:2024-01-29 rec:+1m custom:a:b',
      'Collect checklist id:t2 parent:t1 after:t4 t:2024-01-30',
      'Send report parent:t2 after:t3 due:2024-01-31',
      'Outside action after:t1,t2',
    ].join('\r\n') + '\r\n',
    'done.txt': 'x 2024-01-25 2024-01-01 Clean room id:t3 parent:t1 pri:B\nx 2024-01-26 Receive permission id:t4\n',
  };
  const { collection: after, proof } = closeRecordChange(collection, item(collection, 'Inspect room'), {
    outcome: 'completed', descendants: 'cancel', date: today, archiveCompleted: true,
  });
  assert.ok(proof);
  const root = item(after, 'Inspect room', 'todo.txt');
  assert.match(root.raw, /^\(A\) 2026-03-15 Inspect room \+home @desk/u);
  assert.match(root.raw, /due:2024-02-29 t:2024-02-27 rec:\+1m custom:a:b/u);
  assert.equal(item(after, 'Collect checklist', 'done.txt').record.status, 'cancelled');
  assert.equal(item(after, 'Clean room', 'done.txt').raw, 'x 2024-01-25 2024-01-01 Clean room id:t3 parent:t1 pri:B');
  assert.equal(item(after, 'Outside action').raw, 'Outside action after:t1,t2');
  if (!usesPublishedCoreV010) {
    assert.deepEqual(proof.next, ['(A) 2026-03-15 Inspect room +home @desk due:2024-02-29 t:2024-02-27 rec:+1m custom:a:b']);
    assert.deepEqual(readRecords(after).filter(({ file }) => file === 'todo.txt').map(({ record }) => record.description),
      ['Outside action', 'Inspect room']);
    assert.equal(unchangedSuccessor(readRecords(after), proof).length, 1);
    return;
  }
  const child = item(after, 'Collect checklist', 'todo.txt');
  const closed = item(after, 'Clean room', 'todo.txt');
  const grandchild = item(after, 'Send report', 'todo.txt');
  const id = (row) => metadataValues(row, 'id')[0];
  assert.equal(new Set([id(root), id(child), id(closed)]).size, 3);
  assert.ok([id(root), id(child), id(closed)].every((id) => id && !['t1', 't2', 't3'].includes(id)));
  assert.match(child.raw, /after:t4 t:2024-02-28/u);
  assert.equal(metadataValues(child, 'parent')[0], id(root));
  assert.equal(metadataValues(grandchild, 'parent')[0], id(child));
  assert.equal(metadataValues(grandchild, 'after')[0], id(closed));
  assert.match(grandchild.raw, /due:2024-02-29/u);
  assert.match(closed.raw, /^\(B\) 2026-03-15 Clean room/u);
  assert.equal(unchangedSuccessor(readRecords(after), proof).length, 4);
});

test('restores a recurring occurrence only with a verified successor, otherwise duplicates safely', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Sweep floor id:t1 rec:1w\nMove chair parent:t1',
  };
  const original = item(collection, 'Sweep floor');
  const closed = closeRecordChange(collection, original, { outcome: 'completed', descendants: 'complete', date: today, archiveCompleted: true });
  const archived = item(closed.collection, 'Sweep floor', 'done.txt');
  assert.throws(() => restoreRecord(closed.collection, archived), /second recurrence/u);
  const restored = restoreRecord(closed.collection, archived, { proof: closed.proof });
  assert.equal(restored['todo.txt'], original.raw);
  assert.match(restored['done.txt'], /Move chair/u);

  const modified = { ...closed.collection, 'todo.txt': closed.collection['todo.txt'].replace('Sweep floor', 'Sweep hall') };
  assert.equal(unchangedSuccessor(readRecords(modified), closed.proof), undefined);
  assert.throws(() => restoreRecord(modified, archived, { proof: closed.proof }), /second recurrence/u);
  const duplicate = restoreRecord(modified, archived, { duplicateOn: today });
  assert.ok(duplicate['todo.txt'].endsWith('2026-03-15 Sweep floor'));
  assert.equal(duplicate['done.txt'], modified['done.txt']);

  const moved = { ...closed.collection, 'waitingfor.txt': closed.proof.next[0], 'todo.txt': closed.proof.next.slice(1).join('\n') };
  assert.equal(unchangedSuccessor(readRecords(moved), closed.proof), undefined);
  const [newId] = metadataValues(item(closed.collection, 'Sweep floor', 'todo.txt'), 'id');
  if (usesPublishedCoreV010) {
    assert.ok(newId);
    const referenced = { ...closed.collection, 'todo.txt': closed.collection['todo.txt'] + `\nNew dependency after:${newId}` };
    assert.equal(unchangedSuccessor(readRecords(referenced), closed.proof), undefined);
  } else {
    assert.equal(newId, undefined);
    const ambiguous = { ...closed.collection, 'todo.txt': `${closed.collection['todo.txt']}\n${closed.proof.next[0]}` };
    assert.equal(unchangedSuccessor(readRecords(ambiguous), closed.proof), undefined);
  }
});

test('cancelled occurrences do not spawn a successor', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Parent id:t1 rec:1w\nChild parent:t1 rec:1d' };
  const root = item(collection, 'Parent');
  if (usesPublishedCoreV010) {
    assert.throws(() => closeRecordChange(collection, root, { outcome: 'completed', descendants: 'complete', date: today }), /independent recurrence/u);
  }
  const cancelled = closeRecordChange(collection, root, { outcome: 'cancelled', descendants: 'cancel', date: today });
  assert.equal(cancelled.proof, undefined);
  assert.equal(cancelled.collection['todo.txt'], '');
  assert.match(collection['todo.txt'], /Child parent:t1 rec:1d/u);
});

test('activates only valid due ticklers once and preserves raw fields and line endings', () => {
  const due = '2026-02-20  Κάλεσε τον γιατρό id:visit t:2026-03-15 custom:a:b';
  const overdue = 'Renew passport t:2026-03-01';
  const original = {
    ...emptyCollection(),
    'inbox.txt': '\uFEFFkeep  original\r\n',
    'ticklers.txt': `${due}\r\n${overdue}\nFuture t:2026-03-16\r\nInvalid t:2026-02-31\nAmbiguous t:2026-02-01 t:2026-02-02`,
  };
  const activation = activateTicklers(original, today);
  assert.deepEqual(activation.activated, [due, overdue]);
  assert.equal(activation.collection['inbox.txt'], '\uFEFFkeep  original\r\n2026-02-20  Κάλεσε τον γιατρό id:visit custom:a:b\r\nRenew passport\r\n');
  assert.equal(activation.collection['ticklers.txt'], 'Future t:2026-03-16\r\nInvalid t:2026-02-31\nAmbiguous t:2026-02-01 t:2026-02-02');
  const storage = {
    data: new Map(),
    getItem(key) { return this.data.get(key) ?? null; },
    setItem(key, value) { this.data.set(key, value); },
  };
  writePreview(storage, { collection: activation.collection, undo: { collection: original, message: 'Activated', activated: activation.activated } });
  const saved = readPreview(storage);
  assert.deepEqual(activateTicklers(saved.collection, today).activated, []);
  const hold = holdRestoredTicklers(today, saved.undo.activated);
  writePreview(storage, { collection: saved.undo.collection, ticklerHold: hold, undo: null });
  const restored = readPreview(storage);
  assert.deepEqual(activateTicklers(restored.collection, today, restored.ticklerHold).activated, []);
  assert.equal(activateTicklers(restored.collection, '2026-03-16', restored.ticklerHold).activated.length, 3);
  assert.equal(retainedTicklerHold({ ...restored.collection, 'ticklers.txt': '' }, today, hold), undefined);
});
