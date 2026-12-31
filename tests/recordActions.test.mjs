// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { archiveListChange, closeRecordAction, completionQuestion, reopenClosedChange } from '../src/application/recordLifecycle.ts';
import { inspectFile, prepareFileDelete } from '../src/application/fileLinkActions.ts';
import { checkCaptureFile, prepareCaptureDelete, prepareRecordDelete, reviewRecordFiles, verifyCaptureDelete } from '../src/application/recordDeletion.ts';

const path = 'files/sample.ogg';
const date = '2026-12-11';
const changed = /The capture or file changed/u;

function fixture(text = `Sample file:${path}`, extra = {}) {
  const collection = { ...emptyCollection(), 'todo.txt': text };
  const journal = { snapshot: { collection, undo: null }, webdav: { account: { endpoint: 'https://example.test', username: 'test' } }, ...extra };
  return { journal, collection, row: readRecords(collection)[0] };
}

test('only selected own files produce jobs, including a file waiting to upload', async () => {
  const { journal, collection, row } = fixture(
    `Sample file:${path} file:files/shared.ogg file:files/waiting.ogg\nOther file:files/shared.ogg`,
    { uploads: [{ id: 'upload', path: 'files/waiting.ogg' }] },
  );
  const versions = [];
  const files = await reviewRecordFiles(journal, row, undefined, { attachmentVersion: async (name) => {
    versions.push(name);
    return '"own"';
  } });
  const result = prepareRecordDelete(collection, row, files, [path, 'files/shared.ogg', 'files/waiting.ogg']);
  assert.deepEqual(versions, [path]);
  assert.deepEqual(result.jobs, [
    { path, version: '"own"', ready: false },
    { path: 'files/waiting.ogg', version: 'waiting', ready: false },
  ]);
  assert.equal(result.collection['todo.txt'], 'Other file:files/shared.ogg');
  assert.throws(() => prepareRecordDelete({ ...collection, 'todo.txt': 'Edited' }, row, files, [path]), /has changed/u);
});

test('capture confirmation checks the fresh row and version and verifies again during save', async () => {
  const { journal, row } = fixture();
  let version = '"one"';
  const files = { attachmentVersion: async () => version };
  const reviewed = await checkCaptureFile(journal, row, path, undefined, files);
  const confirm = async (latest) => {
    const { current, verify } = verifyCaptureDelete(journal, latest, row, reviewed);
    const file = await checkCaptureFile(current, row, path, undefined, files);
    return { ...prepareCaptureDelete(current, row, reviewed, file), verify };
  };
  version = '"two"';
  await assert.rejects(confirm(journal), changed);
  version = '"one"';
  const edited = fixture('Edited').journal;
  await assert.rejects(confirm(edited), changed);
  const result = await confirm(journal);
  assert.deepEqual(result.jobs, [{ path, version, ready: false }]);
  assert.equal(result.collection['todo.txt'], '');
  assert.throws(() => result.verify(edited), changed);
  assert.throws(() => result.verify({ ...journal, calendarTransfers: [{ record: row }] }), changed);
});

test('file deletion refuses a new shared link or a transfer after review', async () => {
  const { journal, collection, row } = fixture();
  const reviewed = await inspectFile(journal, row, path, undefined, { attachmentVersion: async () => '"own"' });
  const linked = { ...collection, 'done.txt': `x Other file:${path}` };
  await assert.rejects(prepareFileDelete(linked, row, path, reviewed.version, undefined, false), /Another item links/u);
  await assert.rejects(prepareFileDelete(collection, row, path, reviewed.version, undefined, true), /calendar transfer/u);
  assert.deepEqual((await prepareFileDelete(collection, row, path, reviewed.version, undefined, false)).jobs,
    [{ path, version: '"own"', ready: false }]);
});

test('bulk archive includes closed rows in transfer as it did before', () => {
  const { journal, row } = fixture('x 2026-12-10 Sample');
  journal.calendarTransfers = [{ record: row }];
  const result = archiveListChange(journal.snapshot.collection, 'todo.txt');
  assert.equal(result.collection['todo.txt'], '');
  assert.equal(result.collection['done.txt'], row.raw);
  assert.equal(result.message, 'Archived 1 item');
});

test('completion applies each descendant choice and returns the repeat proof for reopening', () => {
  const { collection, row } = fixture('Sample id:t1 rec:1d\nChild parent:t1');
  for (const [descendants, status] of [['complete', 'completed'], ['cancel', 'cancelled']]) {
    const closed = closeRecordAction(collection, row, { outcome: 'completed', descendants }, undefined, () => date, () => false);
    assert.ok(readRecords(closed.collection).some(({ record }) => record.description === 'Child' && record.status === status));
    assert.ok(closed.proof);
    assert.equal(closed.message, 'Completed · next occurrence created');
  }
  const repeat = fixture('Sample id:t1 rec:1d');
  const closed = closeRecordAction(repeat.collection, repeat.row, { outcome: 'completed' }, undefined, () => date, () => false);
  const completed = readRecords(closed.collection).find(({ record }) => record.status === 'completed');
  assert.throws(() => reopenClosedChange(closed.collection, completed, undefined, false, () => date), /second recurrence/u);
  assert.equal(readRecords(reopenClosedChange(closed.collection, completed, closed.proof, false, () => date).collection).length, 1);
  assert.equal(readRecords(reopenClosedChange(closed.collection, completed, undefined, true, () => date).collection).length, 3);
  const plain = fixture('x 2026-12-10 Sample');
  assert.equal(readRecords(reopenClosedChange(plain.collection, plain.row, undefined, false, () => date).collection)[0].record.status, 'open');
});

test('completion binds a repeating child choice to the line and text shown', () => {
  const { collection, row } = fixture('Sample id:t1\nChild parent:t1 rec:1d rec:1w');
  const { descendantRecurrence: shown } = completionQuestion(collection, row, date, undefined);
  const [child] = shown;
  assert.equal(child.raw, 'Child parent:t1 rec:1d rec:1w');
  const options = { outcome: 'completed', descendants: 'complete', shown };
  const close = (current, picked) => closeRecordAction(current, row, { ...options, picked }, undefined, () => date, () => false);
  assert.throws(() => close(collection), /Choose how each repeating subtask/u);
  assert.throws(() => close({ ...collection, 'todo.txt': collection['todo.txt'].replace('Child', 'Changed') }), /The subtasks changed/u);
  const closed = close(collection, [{ line: child.line, raw: child.raw, recurrence: { rule: '1w' } }]);
  assert.match(closed.collection['todo.txt'], /rec:1w t:2026-12-18/u);
});
