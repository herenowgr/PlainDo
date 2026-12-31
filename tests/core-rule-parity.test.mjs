// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { checkItem, memoryChecklistFiles, readChecklist, uncheckEverything } from '../src/application/checklists.ts';
import { identityLocations, identityProblems } from '../src/application/identityDiagnostics.ts';
import { closeRecordAction, reopenClosedChange } from '../src/application/recordLifecycle.ts';
import { applyChecklistChecks } from '../src/core/models/checklistChecks.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { syncChecklistChecks } from '../src/sync/webdav/checklists.ts';
import { saveConflictResolution } from '../src/sync/webdav/resolution.ts';

const checklistPath = 'checklists/packing.txt';
const account = { endpoint: 'https://dav.test/gtd/', username: 'test' };
const date = () => '2026-12-11';

function remoteFiles(collection) {
  return Object.fromEntries(Object.entries(collection).map(([file, text]) => [file, { text, etag: '"list"' }]));
}

test('checklist batches keep BOM, blank lines and mixed endings with the last change per row', () => {
  const before = '\uFEFFPassport\r\n \t\r\nx x coordinate\nBottle';
  const changes = [
    { line: 0, checked: false },
    { line: 1, checked: true },
    { line: 2, checked: false },
    { line: 0, checked: true },
  ];
  assert.equal(applyChecklistChecks(before, changes), '\uFEFFx Passport\r\n \t\r\nx coordinate\nBottle');
});

test('online checklist preflight rejects an ambiguous uncheck and a stale batch follows its items', async () => {
  const files = memoryChecklistFiles({ [checklistPath]: '\uFEFFx x coordinate\r\nx Bottle' });
  const ambiguous = await readChecklist(files, checklistPath);
  await assert.rejects(checkItem(files, ambiguous, 0, false), {
    message: 'Line 1 (“x coordinate”) cannot be unchecked as it is. An unchecked item cannot start with “x ” because the line would still be read as checked. Change the text or cancel.',
  });
  assert.equal((await readChecklist(files, checklistPath)).text, '\uFEFFx x coordinate\r\nx Bottle');

  await files.writeText(checklistPath, '\uFEFFx Compass\r\nx Bottle', { etag: ambiguous.etag });
  const viewed = await readChecklist(files, checklistPath);
  await files.writeText(checklistPath, '\uFEFFx Snacks\r\nx Bottle\nx Compass', { etag: viewed.etag });
  const result = await uncheckEverything(files, viewed);
  assert.equal(result.outcome, 'saved');
  assert.equal((await readChecklist(files, checklistPath)).text, '\uFEFFx Snacks\r\nBottle\nCompass');
});

test('an older queued checklist edit rebases on the remote version and clears after saving', async () => {
  const collection = emptyCollection();
  let head = decodeJournal({
    format: 1, revision: 0, token: 'test', pending: [],
    snapshot: { collection, undo: null },
    webdav: { account, files: remoteFiles(collection), lastSync: '2026-12-11T00:00:00.000Z' },
    checklistChecks: [{
      id: 'legacy-check', path: checklistPath, base: { text: '\uFEFFx x coordinate\r\nBottle', etag: '"old"' },
      changes: [{ line: 0, checked: false }, { line: 1, checked: true }],
    }],
  });
  assert.ok(head);
  const store = {
    read: async () => head,
    async compareAndWrite(revision, next) {
      assert.equal(revision, head.revision);
      head = next;
      return { saved: true, current: head };
    },
  };
  const files = memoryChecklistFiles({ [checklistPath]: '\uFEFFSnacks\r\nBottle\nx x coordinate' });
  await syncChecklistChecks(store, account, files, () => {});
  assert.equal((await readChecklist(files, checklistPath)).text, '\uFEFFSnacks\r\nx Bottle\nx coordinate');
  assert.deepEqual(head.checklistChecks, []);
});

test('identity diagnostics distinguish repeated fields from multiple owner rows in order', () => {
  const rows = readRecords({
    ...emptyCollection(),
    'todo.txt': 'Pack id:t1 id:t1\nLabel id:t2 id:t2',
    'waitingfor.txt': 'Receive id:t1',
  });
  const locations = identityLocations(rows);
  assert.deepEqual(identityProblems(rows[0], locations), [
    'More than one id: field (t1, t1). Keep one.',
    'The ID t1 is used by more than one record. Other locations: waitingfor.txt line 1.',
  ]);
  assert.deepEqual(identityProblems(rows[1], locations), ['More than one id: field (t2, t2). Keep one.']);
  assert.deepEqual(identityProblems(rows[2], locations), [
    'The ID t1 is used by more than one record. Other locations: todo.txt line 1.',
  ]);
});

test('WebDAV conflict resolution rejects a newly repeated ID within or across rows', async () => {
  const remote = remoteFiles({ ...emptyCollection(), 'todo.txt': 'Pack id:t1\r\n' });
  const current = { token: 'review', webdav: { conflict: { file: 'todo.txt' } } };
  const review = { token: current.token, operations: [], remote, versions: [{ file: 'todo.txt' }] };
  const store = { read: async () => current, compareAndWrite: () => assert.fail('Unexpected journal write') };
  const transport = async ({ method }) => {
    assert.equal(method, 'GET');
    return { status: 304 };
  };
  for (const text of ['Pack id:t1 id:t1\n', 'Pack id:t1\nLabel id:t1\n']) {
    await assert.rejects(saveConflictResolution(store, transport, review, {
      kind: 'edit', contents: { 'todo.txt': text },
    }), { message: 'The result would duplicate the ID t1. Edit the affected files before saving.' });
  }
});

test('mixed closure keeps or archives the completed last row and always archives cancelled project items', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Unrelated +other\r\nOrganize +trip id:p1\r\n',
    'todo.txt': 'Book tickets +trip\nCheck bag +trip +other',
    'done.txt': 'x 2026-12-01 Old\r\n',
  };
  const project = readRecords(collection).find(({ raw }) => raw === 'Organize +trip id:p1');
  const close = (archive) => closeRecordAction(collection, project,
    { outcome: 'completed', cancelExclusive: true }, undefined, date, () => archive);
  const kept = close(false);
  assert.equal(kept.message, 'Completed');
  assert.deepEqual(kept.collection, {
    ...collection,
    'projects.txt': 'Unrelated +other\r\nx 2026-12-11 Organize +trip id:p1\r\n',
    'todo.txt': 'Check bag +trip +other',
    'done.txt': 'x 2026-12-01 Old\r\nx 2026-12-11 Book tickets +trip status:cancelled\r\n',
  });
  const archived = close(true);
  assert.equal(archived.message, 'Completed and archived');
  assert.deepEqual(archived.collection, {
    ...collection,
    'projects.txt': 'Unrelated +other\r\n',
    'todo.txt': 'Check bag +trip +other',
    'done.txt': 'x 2026-12-01 Old\r\nx 2026-12-11 Organize +trip id:p1 from:projects\r\n' +
      'x 2026-12-11 Book tickets +trip status:cancelled\r\n',
  });
});

test('repeat completion returns the exact proof and reopens only with the verified successor', () => {
  const collection = {
    ...emptyCollection(), 'todo.txt': 'Inspect room id:t1 rec:1d\r\nMove chair parent:t1\r\n',
  };
  const [row] = readRecords(collection);
  const closed = closeRecordAction(collection, row,
    { outcome: 'completed', descendants: 'cancel' }, undefined, date, () => false);
  assert.equal(closed.message, 'Completed · next occurrence created');
  assert.deepEqual(closed.proof, {
    archived: 'x 2026-12-11 Inspect room id:t1 rec:1d',
    next: ['2026-12-11 Inspect room rec:1d t:2026-12-12'],
  });
  assert.equal(closed.collection['todo.txt'],
    '2026-12-11 Inspect room rec:1d t:2026-12-12\r\nx 2026-12-11 Inspect room id:t1 rec:1d\r\n');
  assert.equal(closed.collection['done.txt'], 'x 2026-12-11 Move chair parent:t1 status:cancelled');
  const completed = readRecords(closed.collection).find(({ record }) => record.status === 'completed');
  assert.throws(() => reopenClosedChange(closed.collection, completed, undefined, false, date), /second recurrence/u);
  assert.equal(reopenClosedChange(closed.collection, completed, closed.proof, false, date).collection['todo.txt'],
    'Inspect room id:t1 rec:1d');
});
