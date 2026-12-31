// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';
import * as desktop from '../src/application/captureFiles.ts';
import * as shared from '../src/application/sharedCapture.ts';
import * as voice from '../src/application/voiceNote.ts';
import * as intake from '../src/features/inbox/page.ts';

test('retry a partially staged share without importing the first file twice', async () => {
  const draft = { id: 'share-2', files: [{ id: 'a', name: 'A.txt' }, { id: 'b', name: 'B.txt' }] };
  const journal = { snapshot: { collection: emptyCollection() }, pending: [] };
  const calls = [];
  const status = new Map();
  const progress = { staged: new Map(), report: (id, value) => status.set(id, value) };
  const attachments = { async stageSharedFile(share, id) {
    calls.push(id);
    if (calls.length === 2) throw new Error('Try again');
    return { file: draft.files.find(file => file.id === id) };
  } };
  const stage = () => shared.stageSharedCapture(draft, 'Files', [], journal, attachments, () => '2026-12-26', progress);
  await assert.rejects(stage(), /Try again/);
  assert.deepEqual([...status.values()], ['Ready', 'Import failed']);
  const result = await stage();
  assert.deepEqual(calls, ['a', 'b', 'b']);
  assert.deepEqual(result.uploads.map(file => file.id), ['a', 'b']);
  assert.deepEqual([...status.values()], ['Ready', 'Ready']);
});

test('a failed share copy leaves the draft available for retry', async () => {
  const draft = { id: 'share-1', files: [{ id: 'file-1', name: 'Ferry.txt' }] };
  const journal = { snapshot: { collection: {} }, pending: [] };
  const attachments = { async stageSharedFile() { throw new Error('Copy failed'); } };
  await assert.rejects(shared.stageSharedCapture(draft, 'Ferry', [], journal, attachments, () => '2026-12-26'), /Copy failed/u);
  assert.deepEqual(draft.files, [{ id: 'file-1', name: 'Ferry.txt' }]);
});

test('a share copied across midnight uses the date after the copy', async () => {
  const draft = { id: 'share-1', files: [{ id: 'ticket', name: 'Ferry.txt' }] };
  const journal = { snapshot: { collection: emptyCollection() }, pending: [] };
  let day = '2026-12-26';
  const attachments = { async stageSharedFile() {
    day = '2026-12-27';
    return { file: draft.files[0] };
  } };
  const result = await shared.saveSharedCapture(draft, 'Ferry', [], 'todo.txt', {
    read: async () => journal, journal, attachments, today: () => day, commit: assert.fail, onAccepted: assert.fail, finish: assert.fail,
  });
  assert.equal(result.kind, 'editor');
  assert.match(result.raw, /^2026-12-27 Ferry /u);
});

test('share discard stops before staged cleanup when removing the draft fails', async () => {
  const draft = { id: 'share-1', files: [{ id: 'file-1' }] };
  const remove = async () => { throw new Error('Cleanup failed'); };
  await assert.rejects(shared.discardSharedCapture(draft, remove, assert.fail), /Cleanup failed/u);
});

test('a shared draft survives a failed save and an accepted share only retries removal', async () => {
  const draft = { id: 'share-1', files: [] };
  const journal = { snapshot: { collection: emptyCollection() }, pending: [] };
  const events = [];
  let canSave = false;
  const options = {
    read: async () => journal,
    journal,
    today: () => '2026-12-26',
    async commit(collection, uploads, id) {
      events.push('save');
      assert.equal(id, draft.id);
      assert.deepEqual(uploads, []);
      if (!canSave) return false;
      journal.snapshot.collection = collection;
      journal.acceptedShares = [id];
      return true;
    },
    onAccepted(saved) {
      assert.equal(saved, journal);
      events.push('open');
    },
    async finish(id) {
      assert.deepEqual(journal.acceptedShares, [id]);
      events.push('remove');
      if (events.length === 3) throw new Error('Cleanup failed');
    },
  };
  const save = () => shared.saveSharedCapture(draft, 'Ferry', [], 'inbox.txt', options);
  await assert.rejects(save(), /still on this device/u);
  assert.deepEqual(events, ['save']);
  assert.equal(journal.snapshot.collection['inbox.txt'], '');

  canSave = true;
  assert.equal((await save()).kind, 'saved');
  assert.deepEqual(events, ['save', 'save', 'remove']);
  assert.equal((await save()).kind, 'accepted');
  assert.deepEqual(events, ['save', 'save', 'remove', 'open', 'remove']);
  assert.equal(journal.snapshot.collection['inbox.txt'], '2026-12-26 Ferry');
});

test('voice saves run in order after copy and save failures, and retry cleanup without staging again', async () => {
  const names = ['1000_copy', '2000_save', '3000_cleanup'];
  const journal = { snapshot: { collection: {} }, pending: [], webdav: { account: {} }, acceptedShares: [] };
  const events = [];
  const save = voice.queueVoiceNotes();
  const deps = {
    read: async () => journal,
    async stage(name) {
      events.push('stage ' + name);
      if (name === names[0]) throw new Error('Copy failed');
      const tail = new Uint8Array(27);
      tail.set([0x4f, 0x67, 0x67, 0x53]);
      new DataView(tail.buffer).setBigInt64(6, 48_000n, true);
      return tail;
    },
    discardStaged: assert.fail,
    async discardRecording(name) {
      events.push('discard ' + name);
      throw new Error('Cleanup failed');
    },
    async save(_raw, upload) {
      events.push('save ' + upload.id);
      if (upload.id === 'save') return false;
      journal.acceptedShares.push(upload.id);
      return true;
    },
  };
  const results = await Promise.allSettled(names.map((name) => save(() => voice.addVoiceNote(name, deps))));
  assert.deepEqual(results.map(({ status }) => status), ['rejected', 'rejected', 'fulfilled']);
  assert.deepEqual(events, ['stage 1000_copy', 'stage 2000_save', 'save save', 'stage 3000_cleanup', 'save cleanup', 'discard 3000_cleanup']);
  assert.equal(await save(() => voice.addVoiceNote(names[2], deps)), true);
  assert.deepEqual(events.slice(-2), ['discard 3000_cleanup', 'discard 3000_cleanup']);
});

test('an Android share cannot replace an open editor', () => {
  assert.equal(intake.canOpenCaptureEntry({ kind: 'editor', from: 'Home', destination: 'inbox.txt', draft: 'Unsaved ferry notes' }, false, false), false);
  assert.equal(intake.canOpenCaptureEntry({ kind: 'list', name: 'Home' }, false, false), true);
});

test('desktop import cleans its staging copy after a copy error and keeps the failed save outcome after cleanup errors', async () => {
  const account = { endpoint: 'fixture-folder' };
  const journal = { webdav: { account }, pending: [], snapshot: { collection: emptyCollection() } };
  const events = [];
  const attachments = {
    async pick() { return { file: { id: 'ticket', name: 'Ferry.txt' } }; },
    async upload(id, path) { events.push(['copy', id, path]); throw new Error('Copy failed'); },
    async discard(id) { events.push(['discard', id]); throw new Error('Cleanup failed'); },
  };
  const preflight = async () => {};
  const run = (save) => desktop.importDesktopFiles(undefined, journal, account.endpoint, attachments, '2026-12-26', () => {}, save, preflight);
  const copyFailure = await run(assert.fail);
  assert.deepEqual(copyFailure.failures, ['Copy failed']);
  assert.deepEqual(events, [['copy', 'ticket', 'files/Ferry.txt'], ['discard', 'ticket']]);

  attachments.upload = async () => 'saved';
  const saveFailure = await run(async (change) => {
    const collection = change(journal);
    assert.match(collection['inbox.txt'], /file:files\/Ferry.txt/u);
    assert.equal(change({ ...journal, snapshot: { collection } }), collection);
    events.push(['save']);
    return false;
  });
  assert.equal(saveFailure.saved, false);
  assert.deepEqual(saveFailure.failures, []);
  assert.deepEqual(events.slice(-2), [['discard', 'ticket'], ['save']]);
});

test('the picker and drop keep a double-plus filename without creating a project', async t => {
  const account = { endpoint: 'fixture-folder' };
  const journal = { webdav: { account }, pending: [], snapshot: { collection: emptyCollection() } };
  const file = { id: 'plan', name: '++Plan.txt' };
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => ({ file }) } };
  t.after(() => { delete globalThis.window; });
  for (const paths of [undefined, [file.name]]) {
    const copied = [];
    const result = await desktop.importDesktopFiles(paths, journal, account.endpoint, {
      pick: async () => ({ file }),
      async upload(id, path) { copied.push([id, path]); return 'saved'; },
      discard: async () => {},
    }, '2026-12-26', () => {}, async change => {
      assert.equal(change(journal)['inbox.txt'].trim(), '2026-12-26 + + Plan.txt file:files/++Plan.txt');
      return true;
    }, async () => {});
    assert.deepEqual(result.failures, []);
    assert.equal(result.saved, true);
    assert.deepEqual(copied, [['plan', 'files/++Plan.txt']]);
  }
});

test('dropped files use staging, skip missing paths and never save to a newly selected folder', async t => {
  const account = { endpoint: 'fixture-folder' };
  const journal = { webdav: { account }, pending: [], snapshot: { collection: emptyCollection() } };
  const attempts = [];
  t.after(() => { delete globalThis.window; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke(_command, { payload }) {
    attempts.push(payload);
    if (payload.source === 'missing') throw new Error('Missing file');
    return { file: { id: 'ticket', name: 'Ferry.txt' } };
  } } };
  const copied = [];
  const result = await desktop.importDesktopFiles(['missing', 'Ferry.txt'], journal, account.endpoint, {
    async upload(id, path) { copied.push([id, path]); return 'saved'; },
    async discard(id) { assert.equal(id, 'ticket'); },
  }, '2026-12-26', () => {}, async change => {
    assert.throws(() => change({ ...journal, webdav: { account: { endpoint: 'other' } } }), /folder changed/);
    const saved = change(journal);
    assert.match(saved['inbox.txt'], /file:files\/Ferry.txt/);
    return true;
  }, async () => {});
  assert.deepEqual(result.failures, ['Missing file']);
  assert.equal(result.saved, true);
  assert.deepEqual(copied, [['ticket', 'files/Ferry.txt']]);
  assert.deepEqual(attempts, ['missing', 'Ferry.txt'].map(source => ({ action: 'attachment_stage_path', source })));
});
