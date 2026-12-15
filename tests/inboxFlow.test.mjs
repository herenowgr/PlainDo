// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureInInbox, moveInboxAction } from '../src/application/inboxFlow.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { actionViews } from '../src/core/rules/nextActions.ts';
import { readPreview, writePreview } from '../src/repository/previewCollection.ts';

const today = '2026-12-11';

function firstInbox(collection) {
  return readRecords(collection).find(({ file }) => file === 'inbox.txt');
}

function draft(description, threshold = '') {
  return { description, threshold, removeIncompatible: false };
}

test('captures one dated Inbox record and moves it to both action views', () => {
  const collection = captureInInbox(emptyCollection(), 'Κλείσε ραντεβού', today);
  assert.equal(collection['inbox.txt'], '2026-12-11 Κλείσε ραντεβού');
  assert.equal(collection['todo.txt'], '');
  const moved = moveInboxAction(collection, firstInbox(collection), draft('Κλείσε ραντεβού'));
  assert.equal(moved['inbox.txt'], '');
  assert.equal(moved['todo.txt'], '2026-12-11 Κλείσε ραντεβού');
  assert.equal(actionViews(readRecords(moved), today).next.length, 1);
  assert.equal(actionViews(readRecords(moved), today).all.length, 1);
});

test('keeps metadata and preserves surrounding lines when the move edits the description', () => {
  const raw = '2026-12-10 Review notes id:12 custom:a:b url:https://a.example:8080/a url:https://b.example';
  const original = {
    ...emptyCollection(),
    'inbox.txt': `\uFEFFkeep 1\r\n${raw}\nkeep  2`,
    'todo.txt': 'keep  old\r\n',
    'reference.txt': '\uFEFF unrelated content ',
  };
  const selected = readRecords(original).find((row) => row.raw === raw);
  const moved = moveInboxAction(original, selected, draft('Review both notes', '2026-12-12'));
  assert.equal(moved['inbox.txt'], '\uFEFFkeep 1\r\nkeep  2');
  assert.equal(
    moved['todo.txt'],
    'keep  old\r\n2026-12-10 Review both notes id:12 custom:a:b url:https://a.example:8080/a url:https://b.example t:2026-12-12\r\n',
  );
  assert.equal(moved['reference.txt'], original['reference.txt']);
  const records = readRecords(moved);
  assert.equal(actionViews(records, today).all[1].reason, 'Starts 2026-12-12');
  assert.equal(actionViews(records, today).next.length, 1);
  assert.equal(actionViews(records, '2026-12-12').next.length, 2);
});

test('rejects stale items, invalid edits and removal without confirmation', () => {
  const collection = { ...emptyCollection(), 'inbox.txt': 'Call client who:Anna\n' };
  const item = firstInbox(collection);
  assert.throws(() => moveInboxAction(collection, item, draft('Call client')), /Confirm removal/);
  assert.throws(
    () => moveInboxAction(collection, { ...item, raw: 'An earlier version' }, draft('Call client')),
    /has changed/,
  );
  assert.throws(
    () => moveInboxAction(collection, item, { ...draft('Call client', '2026-02-31'), removeIncompatible: true }),
    /valid start date/,
  );
  const moved = moveInboxAction(collection, item, { ...draft('Call client'), removeIncompatible: true });
  assert.equal(moved['todo.txt'], 'Call client');
  assert.equal(collection['inbox.txt'], 'Call client who:Anna\n');
});

test('filters blocked actions and applies ancestor constraints without blocking children of an available parent', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': [
      'x Legacy completion id:1',
      'Parent id:2',
      'Child parent:2 after:1',
      'Deferred parent id:3 t:2026-12-12',
      'Deferred child parent:3',
      'Missing prerequisite after:unknown',
      'Cancelled prerequisite after:4',
      'Project action +blocked',
      'Overdue due:2026-12-10',
    ].join('\n'),
    'projects.txt': 'Blocked project +blocked after:4',
    'done.txt': 'x 2026-12-10 Cancelled id:4 status:cancelled',
  };
  const { all, next } = actionViews(readRecords(collection), today);
  assert.equal(all.length, 8);
  // A prerequisite that no longer exists does not block; the record carries a warning.
  assert.deepEqual(next.map(({ record }) => record.description), ['Child', 'Missing prerequisite', 'Overdue']);
  assert.equal(all.find(({ record }) => record.description === 'Missing prerequisite').warning, 'Prerequisite no longer exists: unknown');
});

test('a failed storage write preserves the source and retry and undo survive a reload', () => {
  let saved = null;
  let fail = false;
  const storage = {
    getItem: () => saved,
    setItem: (_key, value) => {
      if (fail) throw new Error('Storage write failed');
      saved = value;
    },
  };
  const before = readPreview(storage);
  writePreview(storage, before);
  const item = firstInbox(before.collection);
  const collection = moveInboxAction(before.collection, item, draft(item.record.description));
  const after = { collection, undo: { collection: before.collection, message: 'Moved to Actions' } };
  fail = true;
  assert.throws(() => writePreview(storage, after), /write failed/);
  assert.deepEqual(readPreview(storage), before);
  fail = false;
  writePreview(storage, after);
  const reloaded = readPreview(storage);
  assert.deepEqual(reloaded, after);
  writePreview(storage, { collection: reloaded.undo.collection, undo: null });
  assert.deepEqual(readPreview(storage), before);
});
