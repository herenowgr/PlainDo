// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { externalPathName, externalPathText, removeExternalPath } from '../src/application/externalPaths.ts';
import { addStagedUploads, cancelWaitingUpload, removeFileLinks, waitingUpload, editExternalLocations, externalLocation, externalLocationLink, redirectUpload, replaceFileLink, unusedQueuedUploads } from '../src/application/attachments.ts';
import { attachmentPath, availableAttachmentPath, fileLinkForPath, importName, isAttachmentUpload, linkablePath } from '@plaindo/gtdtxt-core/models/attachments';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { deleteRecord } from '../src/application/recordLifecycle.ts';
import { advanceJournal, decodeJournal, journalChange } from '../src/repository/localJournal.ts';
import { syncAttachmentUploads } from '../src/sync/webdav/attachments.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';

const jsx = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true },
    }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { isAudioPath } = await import('../src/features/inbox/AudioPlayer.tsx');
jsx.deregister();

test('audio attachments require a supported extension', () => {
  for (const path of ['x.constructor', 'x.toString', 'x.__proto__']) {
    assert.equal(isAudioPath(path), false, path);
  }
  for (const path of ['x.MP3', 'x.ogg']) {
    assert.equal(isAudioPath(path), true, path);
  }
});

const id = '41f531f4-c41a-400a-834f-7c3d69559a6a';

test('external locations require an absolute path and decode their original value once', () => {
  assert.equal(externalLocation('d:/Folder%20One/ιδέες%2520.txt'), 'd:/Folder One/ιδέες%20.txt');
  assert.equal(externalLocation('/mnt/shared/50%25off'), '/mnt/shared/50%off');
  assert.equal(externalLocation('/mnt/shared/50%off'), '/mnt/shared/50%off');
  for (const path of ['relative/file', 'D:relative', 'D:%5cFolder', 'content://sample/Document', '/mnt/%00']) {
    assert.equal(externalLocation(path), undefined);
  }
});

test('an external file shows its name, its full path and loses only its own link', () => {
  assert.equal(externalPathName('D:/Έργα/Σπίτι/σχέδια.dwg'), 'σχέδια.dwg');
  assert.equal(externalPathName('/mnt/shared/plans/'), 'plans');
  assert.equal(externalPathName('D:/'), 'D:\\');
  assert.equal(externalPathText('D:/Έργα/σχέδια.dwg'), 'D:\\Έργα\\σχέδια.dwg');
  assert.equal(externalPathText('/mnt/shared/a.txt'), '/mnt/shared/a.txt');
  const collection = { ...emptyCollection(), 'todo.txt': 'Keep\nReview path:D:/One.pdf file:files/a.pdf path:D:/Two.pdf\n' };
  const row = readRecords(collection).find(({ raw }) => raw.startsWith('Review'));
  assert.equal(removeExternalPath(collection, row, 0)['todo.txt'], 'Keep\nReview file:files/a.pdf path:D:/Two.pdf\n');
  assert.throws(() => removeExternalPath({ ...collection, 'todo.txt': 'Keep\nReview\n' }, row, 0), /This link changed/);
});

test('editing external links preserves the remaining occurrences and their original text', () => {
  const raw = 'Review  path:D:/One note:a:b path:D:/Existing%2520.pdf file:notes/a.txt  ';
  assert.equal(editExternalLocations(raw, [], []), raw);
  const link = externalLocationLink('D:\\Γραφείο\\50% report.pdf');
  assert.equal(link, 'D:/Γραφείο/50%25%20report.pdf');
  assert.equal(editExternalLocations(raw, [0], [link]),
    'Review note:a:b path:D:/Existing%2520.pdf file:notes/a.txt path:D:/Γραφείο/50%25%20report.pdf  ');
});

test('resolves literal collection paths and suggests a fresh portable import name', () => {
  // BF-09: spaces are written as %20 in file: values and decoded for access.
  assert.equal(attachmentPath('docs/../notes/ιδέες%20.txt'), 'notes/ιδέες .txt');
  assert.equal(attachmentPath('notes/Project brief.pdf'), 'notes/Project brief.pdf');
  assert.equal(linkablePath('notes/Project brief.pdf'), 'notes/Project%20brief.pdf');
  assert.equal(linkablePath('notes/Project%20brief.pdf'), 'notes/Project%20brief.pdf');
  assert.equal(attachmentPath('contexts.txt'), undefined);
  assert.equal(attachmentPath('notes/contexts.txt'), 'notes/contexts.txt');
  for (const path of ['../secret', 'a/../../secret', '/absolute', 'C:\\work', 'https://test.invalid/file', '.gtd/views.json', 'todo.txt']) {
    assert.equal(attachmentPath(path), undefined);
  }
  const path = `attachments/${importName('Project brief.pdf')}`;
  assert.equal(availableAttachmentPath(path, new Set([path, 'attachments/Project-brief-2.pdf'])), 'attachments/Project-brief-3.pdf');
});

test('keeps literal escape-looking names distinct and uses the native upload path', async () => {
  assert.equal(fileLinkForPath('checklists/Plan%41.txt'), 'checklists/Plan%2541.txt');
  assert.equal(attachmentPath('checklists/Plan%2541.txt'), 'checklists/Plan%41.txt');
  const nativePath = 'files/%2E%2E/Travel\u00A0plan.pdf';
  const link = fileLinkForPath(nativePath);
  assert.equal(link, 'files/%252E%252E/Travel%C2%A0plan.pdf');
  assert.equal(linkablePath(link), link);
  assert.equal(attachmentPath(link), nativePath);
  const { store, sync, save, remote } = await setup();
  await save({ 'todo.txt': `Review file:${link}` }, [{ id, path: link, state: 'queued' }]);
  await sync();
  assert.equal(remote['todo.txt'].text, '');
  await syncAttachmentUploads(store, {
    destinationExists: async (target) => { assert.equal(target, nativePath); return false; },
    upload: async (_id, target) => { assert.equal(target, nativePath); return 'saved'; },
  }, () => {});
  await sync();
  assert.equal(remote['todo.txt'].text, `Review file:${link}`);
});

test('relinks or removes only the selected attachment occurrence and keeps other lines byte-for-byte', () => {
  const collection = { ...emptyCollection(), 'reference.txt': '\uFEFFKeep  me\r\nRecord file:notes/a.txt  file:notes/a.txt extra:a:b\nOther file:notes/a.txt' };
  const row = readRecords(collection)[1];
  const relinked = replaceFileLink(collection, row, 1, 'documents/νέο.txt');
  assert.equal(relinked['reference.txt'], '\uFEFFKeep  me\r\nRecord file:notes/a.txt  file:documents/νέο.txt extra:a:b\nOther file:notes/a.txt');
  const revised = readRecords(relinked)[1];
  assert.equal(replaceFileLink(relinked, revised, 0, null)['reference.txt'],
    '\uFEFFKeep  me\r\nRecord  file:documents/νέο.txt extra:a:b\nOther file:notes/a.txt');
  assert.throws(() => replaceFileLink(relinked, row, 1, 'documents/another.txt'), /link changed/i);
});

async function setup() {
  const remote = Object.fromEntries(Object.keys(emptyCollection()).map((file) => [file, { text: '', etag: '"0"' }]));
  const log = [];
  let head = null;
  let version = 0;
  const store = {
    async read() { return decodeJournal(structuredClone(head)); },
    async compareAndWrite(expected, next) {
      if ((head?.revision ?? null) !== expected) return { saved: head?.token === next.token, current: await this.read() };
      head = structuredClone(next);
      return { saved: true, current: await this.read() };
    },
  };
  const transport = async ({ method, file, etag, body }) => {
    const saved = remote[file];
    if (method === 'GET') return saved.etag === etag ? { status: 304 } : { status: 200, ...saved };
    if (method === 'PUT' && etag === saved?.etag) {
      remote[file] = { text: body, etag: `"${++version}"` };
      log.push(`write:${file}`);
      return { status: 204 };
    }
    return { status: 412 };
  };
  await openDavJournal(store, { endpoint: 'https://test.invalid/', username: 'test' }, remote);
  const sync = () => syncCollection(store, transport);
  const save = async (changes, uploads = []) => {
    const current = await store.read();
    const collection = { ...current.snapshot.collection, ...changes };
    const next = journalChange(current, { ...current.snapshot, collection, undo: { collection: current.snapshot.collection, message: 'Edited' } }, 'edit');
    next.uploads = addStagedUploads(current, collection, uploads);
    await store.compareAndWrite(current.revision, next);
  };
  return { log, store, sync, save, remote };
}

test('keeps new file links local until a verified upload, including a restart after an interrupted response', async () => {
  const { store, sync, save, remote, log } = await setup();
  const path = 'attachments/brief.pdf';
  await save({ 'todo.txt': `Review file:${path}` }, [{ id, path, state: 'queued' }]);
  await save({ 'inbox.txt': 'Independent capture' });
  await sync();
  assert.equal(remote['todo.txt'].text, '');
  assert.equal(remote['inbox.txt'].text, 'Independent capture');

  const storage = new Set();
  const attachments = {
    destinationExists: async (target) => storage.has(target),
    upload: async (staged, target, recovering) => {
      assert.equal(staged, id);
      assert.equal(target, path);
      if (recovering) { assert.ok(storage.has(path)); return 'saved'; }
      assert.equal((await store.read()).uploads[0].state, 'attempted');
      storage.add(target);
      log.push('upload');
      throw new Error('Connection interrupted after upload');
    },
  };
  await assert.rejects(() => syncAttachmentUploads(store, attachments, () => {}), /interrupted/);
  await sync();
  assert.equal(remote['todo.txt'].text, '');
  await syncAttachmentUploads(store, attachments, () => {});
  await sync();
  assert.deepEqual(log, ['write:inbox.txt', 'upload', 'write:todo.txt']);
  assert.equal(remote['todo.txt'].text, `Review file:${path}`);
  assert.deepEqual((await store.read()).uploads, []);
});

for (const [what, change] of [
  ['the file', (collection, row, path) => removeFileLinks(collection, row, path)],
  ['the item and its file', (collection, row) => deleteRecord(collection, row, true)],
]) test(`deleting ${what} before the upload sends nothing, and Undo brings the upload back`, async () => {
  const { store, sync, save, remote } = await setup();
  const path = 'files/audio/note.ogg', kept = 'files/audio/kept.ogg', other = '51f531f4-c41a-400a-834f-7c3d69559a6b';
  await save({ 'inbox.txt': `Voice note file:${path}\nKeep file:${kept}\n` }, [{ id, path, state: 'queued' }, { id: other, path: kept, state: 'queued' }]);
  await save({ 'inbox.txt': `Voice note @home file:${path}\nKeep file:${kept}\n` });
  const uploaded = [];
  const files = { destinationExists: async () => false, upload: async (_id, target) => { uploaded.push(target); return 'saved'; } };
  const remove = async () => {
    const current = await store.read();
    const collection = change(current.snapshot.collection, readRecords(current.snapshot.collection).find(({ raw }) => raw.includes(path)), path);
    const next = journalChange(current, { ...current.snapshot, collection, undo: { collection: current.snapshot.collection, message: 'Deleted' } }, 'edit');
    const cancelled = decodeJournal(cancelWaitingUpload(next, path));
    assert.equal(unusedQueuedUploads(cancelled).length, 0);
    await store.compareAndWrite(current.revision, cancelled);
  };
  await remove();
  let current = await store.read();
  await store.compareAndWrite(current.revision, journalChange(current, { collection: current.snapshot.undo.collection, undo: null }, 'undo'));
  assert.ok(waitingUpload(await store.read(), path));
  assert.match((await store.read()).snapshot.collection['inbox.txt'], /note\.ogg/u);

  await remove();
  await syncAttachmentUploads(store, files, () => {}); await sync();
  assert.deepEqual(uploaded, [kept]);
  current = await store.read();
  const closed = advanceJournal(current, { snapshot: { ...current.snapshot, undo: null } });
  assert.deepEqual(unusedQueuedUploads(closed).map((upload) => upload.path), [path]);
  assert.equal(current.pending.length, 0);
  assert.equal(remote['inbox.txt'].text, what === 'the file' ? `Voice note @home\nKeep file:${kept}\n` : `Keep file:${kept}\n`);
});

test('a file whose upload already started, or that another item links to, is not cancelled', async () => {
  const { store, save } = await setup();
  const path = 'files/note.ogg';
  await save({ 'inbox.txt': `One file:${path}` }, [{ id, path, state: 'queued' }]);
  await save({ 'inbox.txt': '', 'todo.txt': `Two file:${path}` });
  const current = await store.read();
  assert.throws(() => cancelWaitingUpload(current, path), /Another item links/u);
  assert.throws(() => cancelWaitingUpload({ ...current, uploads: [{ id, path, state: 'attempted' }] }, path), /saved in the meantime/u);
});

test('resolving a name collision updates the local link and pending move together', async () => {
  const { store, sync, save, remote } = await setup();
  const path = 'attachments/brief.pdf';
  const alternate = 'attachments/brief-2.pdf';
  await save({ 'inbox.txt': `Review file:${path}` }, [{ id, path, state: 'queued' }]);
  const initial = await store.read();
  const undone = journalChange(initial, { collection: emptyCollection(), undo: null }, 'undo');
  assert.equal(unusedQueuedUploads(undone).length, 1);
  await save({ 'inbox.txt': '', 'todo.txt': `Review file:${path}` });
  const attachments = {
    destinationExists: async (target) => target === path,
    upload: async (_id, target) => { assert.equal(target, alternate); return 'saved'; },
  };
  await syncAttachmentUploads(store, attachments, () => {});
  const current = await store.read();
  assert.equal(current.uploads[0].state, 'collision');
  await store.compareAndWrite(current.revision, redirectUpload(current, id, alternate));
  const redirected = await store.read();
  assert.ok(redirected.pending.every(({ files }) => files.every(({ before, after }) => ![before, after].some((text) => text.includes(path)))));
  assert.equal(redirected.snapshot.undo.collection['inbox.txt'], `Review file:${alternate}`);
  await syncAttachmentUploads(store, attachments, () => {});
  await sync();
  assert.equal(remote['inbox.txt'].text, '');
  assert.equal(remote['todo.txt'].text, `Review file:${alternate}`);
});

test('Quick Capture can verify the redirected path after Home finishes the upload', async () => {
  const { store, sync, save, remote } = await setup();
  const path = 'files/audio/note.ogg';
  const alternate = 'files/audio/renamed.ogg';
  await save({ 'inbox.txt': `Voice note file:${path}` }, [{ id, path, state: 'queued' }]);
  const transport = {
    destinationExists: async target => target === path,
    upload: async () => 'saved',
  };
  await syncAttachmentUploads(store, transport, () => {});
  const current = await store.read();
  const next = redirectUpload({ ...current, quickVoice: { id, path } }, id, alternate);
  await store.compareAndWrite(current.revision, next);
  await syncAttachmentUploads(store, transport, () => {});
  await sync();
  const saved = await store.read();
  assert.equal(saved.uploads?.length ?? 0, 0);
  assert.deepEqual(saved.quickVoice, { id, path: alternate });
  assert.equal(remote['inbox.txt'].text, `Voice note file:${alternate}`);
});

test('redirecting a pending upload preserves an independent server link', async () => {
  const { store, sync, save, remote } = await setup();
  const path = 'attachments/brief.pdf';
  const alternate = 'attachments/brief-2.pdf';
  const external = `Published file:${path}`;
  await save({ 'inbox.txt': `Review file:${path}` }, [{ id, path, state: 'queued' }]);
  remote['reference.txt'] = { text: external, etag: '"external"' };
  const attachments = {
    destinationExists: async (target) => target === path,
    upload: async (_id, target) => { assert.equal(target, alternate); return 'saved'; },
  };
  await syncAttachmentUploads(store, attachments, () => {});
  await sync();
  const current = await store.read();
  await store.compareAndWrite(current.revision, redirectUpload(current, id, alternate));
  assert.equal((await store.read()).snapshot.collection['reference.txt'], external);
  await syncAttachmentUploads(store, attachments, () => {});
  await sync();
  assert.equal(remote['reference.txt'].text, external);
  assert.equal(remote['inbox.txt'].text, `Review file:${alternate}`);
});

test('a pending upload cannot be redirected when the same list also links to the server file', async () => {
  const { store, save, sync } = await setup();
  const path = 'files/brief.pdf';
  await save({ 'inbox.txt': `Published file:${path}\n` });
  await sync();
  await save({ 'inbox.txt': `Published file:${path}\nDraft file:${path}\n` });
  const pending = await store.read();
  const { current } = await store.compareAndWrite(pending.revision,
    advanceJournal(pending, { uploads: [{ id, path, state: 'collision' }] }));
  assert.throws(() => redirectUpload(current, id, 'files/brief-2.pdf'), /both the server and pending edits/u);
  assert.deepEqual(await store.read(), current);
});

test('BF-48: a stray % never hides an encoded path outside the collection', () => {
  for (const value of ['%2E%2E/%ZZ', 'files/%2E%2E/%2E%2E/x%ZZ', 'files/%2e%2E/../x%', '%2Fetc/passwd%']) {
    assert.equal(attachmentPath(value), undefined, value);
    assert.equal(linkablePath(value), undefined, value);
  }
  assert.equal(attachmentPath('%252E%252E/x'), '%2E%2E/x');
  assert.equal(attachmentPath('files/100%25.pdf'), 'files/100%.pdf');
  // A hand-written % that starts no valid escape is used as written; valid escapes around it are still decoded.
  assert.equal(attachmentPath('files/50%off.pdf'), 'files/50%off.pdf');
  assert.equal(attachmentPath('files/x%2'), 'files/x%2');
  assert.equal(attachmentPath('files/Tax%20return%.pdf'), 'files/Tax return%.pdf');
  assert.equal(linkablePath('files/50%off.pdf'), 'files/50%25off.pdf');
  // A queued upload saved by an older version with a literal % still opens with the journal.
  assert.equal(isAttachmentUpload({ id: '0123abcd-0123-4abc-8def-0123456789ab', path: 'files/100%.pdf', state: 'queued' }), true);
});
