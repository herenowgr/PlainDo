import assert from 'node:assert/strict';
import test from 'node:test';
import { attachmentLinkCounts, taskAttachments } from '../src/application/attachmentDeletion.ts';
import { inspectFile, prepareFileDelete } from '../src/application/fileLinkActions.ts';
import { checkCaptureFile, reviewRecordFiles } from '../src/application/recordDeletion.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { syncAttachmentDeletions } from '../src/sync/webdav/attachmentDeletions.ts';

test('only files under files/ qualify, and an archived link makes a file shared', () => {
  const collection = emptyCollection();
  collection['todo.txt'] = 'Review file:files/work/note%20A.txt file:files/shared.txt file:file-outside.txt';
  collection['done.txt'] = 'x 2026-12-20 Previous file:files/Shared.txt';
  assert.deepEqual(taskAttachments(collection, readRecords(collection).find(({ file }) => file === 'todo.txt')), [
    { path: 'files/work/note A.txt', shared: false },
    { path: 'files/shared.txt', shared: true },
  ]);
});

test('a Windows path with a final sigma protects the same shared attachment inside the collection', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Review file:files/Σ.txt' };
  const [item] = readRecords(collection);
  for (const [folder, shared] of [['Work', true], ['Workshop', false]]) {
    collection['done.txt'] = `x Archived path:C:/${folder}/files/ς.txt`;
    assert.deepEqual(taskAttachments(collection, item, 'C:/Work'), [{ path: 'files/Σ.txt', shared }]);
  }
});

test('deleting a Linux link checks filename identity again on the current collection', async () => {
  const root = '/docs';
  const path = 'files/readme.txt';
  const collection = { ...emptyCollection(), 'todo.txt': 'Review file:files/readme.txt\nOther file:files/README.txt' };
  const [item] = readRecords(collection);
  let shared = false;
  const service = { attachmentVersion: async () => '"own"', sameFile: async (from, other) => {
    assert.deepEqual([from, other], [path, 'files/README.txt']);
    return shared;
  } };
  const review = await inspectFile({ snapshot: { collection } }, item, path, root, service);
  assert.equal(review.shared, false);
  const prepare = () => prepareFileDelete(collection, item, path, review.version, root, false, service.sameFile);
  const change = await prepare();
  assert.equal(change.collection['todo.txt'], 'Review\nOther file:files/README.txt');
  assert.deepEqual(change.jobs, [{ path, version: '"own"', ready: false }]);
  shared = true;
  await assert.rejects(prepare(), /Another item links/);
  shared = false;
  collection['done.txt'] = 'Archived path:/docs/files/readme.txt';
  await assert.rejects(prepare(), /Another item links/);
});

test('Reference counts records once per physical file, including absolute aliases', async () => {
  const records = readRecords({ ...emptyCollection(),
    'todo.txt': 'One file:files/readme.txt path:/docs/files/readme.txt\nTwo file:files/README.txt\nThree path:/docs/files/Readme.txt' });
  const paths = ['files/readme.txt', 'files/README.txt'];
  const distinct = await attachmentLinkCounts(records, paths, '/docs', async () => false);
  assert.deepEqual([...distinct.values()], [1, 1]);
  const alias = await attachmentLinkCounts(records, [paths[0]], '/docs', async () => true);
  assert.equal(alias.get(paths[0]), 3);
});

test('Reference counts repeated links without comparing separate directory entries or losing exact matches on lookup errors', async () => {
  const paths = ['files/readme.txt', 'files/README.txt'];
  const rows = Array.from({ length: 1000 }, (_, i) => `Task ${i} file:${paths[i % 2]} file:files/Readme.txt`);
  const records = readRecords({ ...emptyCollection(), 'todo.txt': rows.join('\n') });
  const checks = [];
  const counts = await attachmentLinkCounts(records, paths, '/docs', async (path, other) => {
    checks.push([path, other]);
    throw new Error('Missing file');
  });
  assert.deepEqual([...counts.values()], [500, 500]);
  assert.deepEqual(checks, paths.map(path => [path, 'files/Readme.txt']));
});

test('Windows checks ambiguous filenames on disk during review and again before deletion', async () => {
  const root = 'C:/Work';
  const own = 'files/Straße.txt';
  const alias = 'files/τέλος.txt';
  const collection = { ...emptyCollection(), 'todo.txt': `Review file:${own} file:${alias}`,
    'done.txt': 'x Archived file:files/Strasse.txt file:files/ΤΈΛΟΣ.txt file:files/unrelated.txt' };
  const item = readRecords(collection).find(({ file }) => file === 'todo.txt');
  const calls = [];
  const deleted = [];
  const service = {
    sameFile: async (from, path) => {
      calls.push([from, path]);
      return from === alias;
    },
    attachmentVersion: async () => '"own"',
    deleteAttachment: async path => { deleted.push(path); return true; },
  };
  const journal = { snapshot: { collection }, webdav: { account: { endpoint: root, username: '' } } };
  const checked = [{ path: own, shared: false, version: '"own"' }, { path: alias, shared: true }];
  const pairs = [[own, 'files/Strasse.txt'], [alias, 'files/ΤΈΛΟΣ.txt']];
  assert.deepEqual(taskAttachments(collection, item, root), checked.map(({ path, shared }) => ({ path, shared })));
  assert.deepEqual(await reviewRecordFiles(journal, item, root, service), checked);
  assert.deepEqual(calls, pairs);
  assert.deepEqual(await inspectFile(journal, item, own, root, service), { shared: false, version: '"own"' });
  assert.equal((await checkCaptureFile(journal, item, alias, root, service)).shared, true);
  const unavailable = { ...service, sameFile: async () => { throw new Error('inaccessible'); } };
  assert.ok((await reviewRecordFiles(journal, item, root, unavailable)).every(file => file.unchecked && !file.version));
  await assert.rejects(checkCaptureFile(journal, item, alias, root, unavailable), /inaccessible/u);
  const files = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let head = decodeJournal({
    format: 1, revision: 1, token: 'test', snapshot: { collection: emptyCollection(), undo: null }, pending: [],
    webdav: { account: journal.webdav.account, files },
    attachmentDeletions: [own, alias].map(path => ({ path, version: '"own"', ready: true })),
  });
  const store = {
    read: async () => head,
    compareAndWrite: async (_, next) => {
      head = decodeJournal(next);
      return { saved: true, current: head };
    },
  };
  const transport = async ({ file }) => file === 'done.txt'
    ? { status: 200, text: collection[file], etag: '"new"' } : { status: 304 };
  await syncAttachmentDeletions(store, transport, { ...service, sameFile: async () => {
    head = { ...head, token: 'changed', revision: head.revision + 1 };
    return false;
  } }, true, () => {});
  assert.deepEqual(deleted, []);
  assert.equal(head.attachmentDeletions.length, 2);
  const pending = head;
  const uncertain = await syncAttachmentDeletions(store, transport, unavailable, true, () => {});
  assert.ok(uncertain.includes(own) && uncertain.includes(alias));
  assert.deepEqual(deleted, []);
  head = pending;
  calls.length = 0;
  const warning = await syncAttachmentDeletions(store, transport, service, true, () => {});
  assert.deepEqual(calls, pairs);
  assert.deepEqual(deleted, [own]);
  assert.ok(warning.includes(alias));
});

test('attachment deletion waits for Undo and fresh lists and keeps replaced or newly linked files', async () => {
  const collection = emptyCollection();
  const files = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal({
    format: 1, revision: 1, token: 'test', snapshot: { collection, undo: null }, pending: [],
    webdav: { account: { endpoint: 'https://files.example.test/', username: 'test' }, files },
    attachmentDeletions: [
      { path: 'files/during-undo.txt', version: '"one"', ready: false },
      { path: 'files/relinked.txt', version: '"two"', ready: true },
      { path: 'files/replaced.txt', version: '"three"', ready: true },
      { path: 'files/τέλος.txt', version: '"sigma"', ready: true },
      { path: 'files/untouched.txt', version: '"four"', ready: true },
    ],
  });
  const transport = async ({ file }) => file === 'done.txt'
    ? { status: 200, text: 'x 2026-12-20 Linked elsewhere file:files/relinked.txt\nx Also linked file:files/ΤΈΛΟΣ.txt', etag: '"new"' }
    : { status: 304 };
  const store = {
    read: async () => journal,
    compareAndWrite: async (expected, next) => {
      assert.equal(journal.revision, expected);
      journal = decodeJournal(next);
      return { saved: true, current: journal };
    },
  };
  const calls = [];
  const warning = await syncAttachmentDeletions(store, transport, {
    deleteAttachment: async (path, version) => {
      calls.push([path, version]);
      return path.endsWith('untouched.txt');
    },
  }, false, () => {});

  assert.deepEqual(calls, [['files/replaced.txt', '"three"'], ['files/untouched.txt', '"four"']]);
  assert.match(warning, /relinked\.txt, files\/replaced\.txt/u);
  assert.ok(warning.includes('files/τέλος.txt'));
  assert.deepEqual(journal.attachmentDeletions.map(({ path }) => path), ['files/during-undo.txt']);
});

test('a recovered local attachment is restored before a new external link cancels deletion', async () => {
  const files = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let head = decodeJournal({
    format: 1, revision: 1, token: 'test', snapshot: { collection: emptyCollection(), undo: null }, pending: [],
    webdav: { account: { endpoint: '/collection', username: '' }, files },
    attachmentDeletions: [{ path: 'files/a.txt', version: '"one"', ready: true }],
  });
  const store = {
    read: async () => head,
    compareAndWrite: async (_, next) => {
      head = decodeJournal(next);
      return { saved: true, current: head };
    },
  };
  const transport = async ({ file }) => file === 'done.txt'
    ? { status: 200, text: 'Restored link file:files/a.txt', etag: '"new"' } : { status: 304 };
  let restored = false;
  const sync = () => syncAttachmentDeletions(store, transport, {
    recoverDeletion: async path => {
      assert.equal(path, 'files/a.txt');
      if (!restored) throw new Error('conflicting file');
    },
    deleteAttachment: () => assert.fail('must not delete a linked file'),
  }, true, () => {});
  await assert.rejects(sync(), /conflicting file/);
  assert.equal(head.attachmentDeletions.length, 1);
  restored = true;
  assert.match(await sync(), /Kept files\/a.txt/);
  assert.equal(head.attachmentDeletions.length, 0);
});
