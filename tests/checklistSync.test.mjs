// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { addChecklistItem, checkItem, checklistVersion, createFromTemplate, createNamedChecklist, createWeeklyReviewChecklist, deleteChecklist, ensureWeeklyReviewTemplate, memoryChecklistFiles, readChecklist, samplePath, sampleTemplatePath, uncheckEverything } from '../src/application/checklists.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal, journalChange } from '../src/repository/localJournal.ts';
import { syncChecklistChecks, withChecklistChecks } from '../src/sync/webdav/checklists.ts';
import { collectionSwitchBlocker, openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';

const account = { endpoint: 'https://dav.test/gtd/', username: 'test' };
const path = 'checklists/packing.txt';
const files = Object.fromEntries(collectionFiles.map((name) => [name, { text: '', etag: '"list"' }]));
const receive = () => {};

function memoryJournal(serialized = 'null') {
  let head = serialized;
  return {
    read: async () => decodeJournal(JSON.parse(head)),
    serialized: () => head,
    async compareAndWrite(revision, next) {
      const current = decodeJournal(JSON.parse(head));
      if ((current?.revision ?? null) !== revision) return { saved: false, current };
      head = JSON.stringify(next);
      return { saved: true, current: decodeJournal(JSON.parse(head)) };
    },
  };
}

async function opened(filesAdapter) {
  const store = memoryJournal();
  await openDavJournal(store, account, files);
  const view = async (targetStore = store) => withChecklistChecks(
    filesAdapter, targetStore, account, (await targetStore.read()).checklistChecks ?? [], receive,
  );
  return { store, view };
}

test('offline drafts retain their exact text through restart and a lost create-only response', async () => {
  const template = 'checklists/templates/travel.txt';
  const server = memoryChecklistFiles({ [template]: 'x Passport\r\n\r\nBottle\r\n' });
  let sends = 0;
  const adapter = {
    ...server,
    async writeText(name, body, condition) {
      assert.deepEqual(condition, { create: true });
      sends++;
      const saved = await server.writeText(name, body, condition);
      if (sends === 1) throw new Error('Creation response lost');
      return saved;
    },
  };
  const { store, view } = await opened(adapter);
  const pending = await view();
  const copy = await createFromTemplate(pending, template, 'Packing', new Set(), true);
  const newTemplate = await createNamedChecklist(pending, 'Hotel', 'x Key\n', new Set([template]), true, true);
  assert.equal(sends, 0);

  const restarted = memoryJournal(store.serialized());
  const draft = await readChecklist(await view(restarted), copy);
  assert.equal(draft.creating, true);
  assert.equal(draft.text, 'Passport\r\n\r\nBottle\r\n');
  await assert.rejects(syncChecklistChecks(restarted, account, adapter, receive), /Creation response lost/u);
  const recovered = memoryJournal(restarted.serialized());
  await syncChecklistChecks(recovered, account, adapter, receive);
  assert.equal(sends, 2);
  assert.deepEqual((await recovered.read()).checklistChecks, []);
  assert.equal((await server.readText(copy)).text, draft.text);
  assert.equal((await server.readText(newTemplate)).text, 'Key\n');
});

test('offline provisioning recovers a lost template response and retains a competing customized template', async () => {
  for (const competing of [false, true]) {
    const customized = 'My own review';
    const server = memoryChecklistFiles();
    let writes = 0;
    const adapter = {
      ...server,
      async writeText(name, body, condition) {
        assert.deepEqual(condition, { create: true });
        writes++;
        if (competing) await server.writeText(name, customized, condition);
        const result = await server.writeText(name, body, condition);
        if (!competing) throw new Error('Response lost after create');
        return result;
      },
    };
    const { store, view } = await opened(adapter);
    await ensureWeeklyReviewTemplate(await view(), true);
    const restarted = memoryJournal(store.serialized());
    const pending = await view(restarted);
    await ensureWeeklyReviewTemplate(pending, true);
    assert.equal(pending.pendingWeeklyTemplate, true);
    assert.deepEqual(pending.pendingCreations, []);
    assert.equal((await restarted.read()).checklistChecks.length, 1);
    if (!competing) await assert.rejects(syncChecklistChecks(restarted, account, adapter, receive), /Response lost/u);
    const recovered = memoryJournal(restarted.serialized());
    await syncChecklistChecks(recovered, account, adapter, receive);
    assert.equal((await recovered.read()).checklistChecks.length, 0);
    assert.equal(writes, 1);
    const persisted = await server.readText(sampleTemplatePath);
    if (competing) assert.equal(persisted.text, customized);
    else assert.match(persisted.text, /Gather loose papers/u);
  }
});

test('a standalone Weekly Review can be queued offline without starting a shared review', async () => {
  const server = memoryChecklistFiles({ [samplePath]: 'Previous review', [sampleTemplatePath]: 'x Process Inbox\n' });
  const { store, view } = await opened(server);
  const draft = await createWeeklyReviewChecklist(await view(), { checklists: [samplePath], templates: [sampleTemplatePath] }, true);
  assert.equal(draft, 'checklists/weekly-review-2.txt');
  assert.equal((await readChecklist(await view(), draft)).text, 'Process Inbox\n');
  assert.equal((await server.readText(draft)).status, 404);
  await syncChecklistChecks(store, account, server, receive);
  assert.equal((await server.readText(draft)).text, 'Process Inbox\n');
  assert.equal((await server.readText(samplePath)).text, 'Previous review');
  assert.equal((await server.readText('.gtd/weekly-review-session.json')).status, 404);
});

test('identical external text and a create race both reserve the draft for explicit renaming', async () => {
  const raced = 'checklists/raced.txt';
  const renamed = 'checklists/other-name.txt';
  const server = memoryChecklistFiles({ [path]: '' });
  const sent = [];
  const adapter = {
    ...server,
    async writeText(name, body, condition) {
      sent.push(name);
      assert.deepEqual(condition, { create: true });
      if (name === raced) await server.writeText(name, 'Other device\n', condition);
      return server.writeText(name, body, condition);
    },
  };
  const { store, view } = await opened(adapter);
  const initial = await view();
  await createNamedChecklist(initial, 'packing', '', new Set(), false, true);
  await createNamedChecklist(initial, 'raced', 'Draft\n', new Set(), false, true);
  await syncChecklistChecks(store, account, adapter, receive);
  assert.deepEqual(sent, [raced]);
  assert.equal((await server.readText(raced)).text, 'Other device\n');
  const conflicted = await view();
  assert.equal((await readChecklist(conflicted, path)).conflict, true);
  assert.equal((await readChecklist(conflicted, raced)).text, 'Draft\n');
  await assert.rejects(conflicted.renameCreation(raced, 'checklists/templates/other.txt'), /different name/u);
  await conflicted.renameCreation(raced, renamed);
  await syncChecklistChecks(store, account, adapter, receive);
  assert.deepEqual(sent, [raced, renamed]);
  assert.equal((await server.readText(renamed)).text, 'Draft\n');
  assert.deepEqual((await store.read()).checklistChecks.map(({ path, conflict }) => ({ path, conflict })), [{ path, conflict: true }]);
});

test('a linked checklist stays local through restart, collision and interrupted upload', async () => {
  const draftPath = 'checklists/Travel%41.txt';
  const draftLink = 'checklists/Travel%2541.txt';
  const renamedPath = 'checklists/Trip%41.txt';
  const renamedLink = 'checklists/Trip%2541.txt';
  const server = memoryChecklistFiles();
  const remote = structuredClone(files);
  const writes = [];
  let version = 0;
  const transport = async ({ method, file, etag, body }) => {
    const saved = remote[file];
    if (method === 'GET') return etag === saved.etag ? { status: 304 } : { status: 200, ...saved };
    if (method !== 'PUT' || etag !== saved?.etag) return { status: 412 };
    writes.push(file);
    remote[file] = { etag: `"list-${++version}"`, text: body };
    return { status: 204 };
  };
  const adapter = {
    ...server,
    async writeText(name, body, condition) {
      assert.equal(name, renamedPath);
      assert.deepEqual(condition, { create: true });
      await server.writeText(name, body, condition);
      writes.push('create draft');
      throw new Error('Response lost after create');
    },
  };
  const { store, view } = await opened(adapter);
  await (await view()).queueCreate(draftPath, 'Pack passport');
  const original = `Pack  bags file:${draftLink}  file:checklists/TravelA.txt extra:keep\r\n`;
  const unrelated = 'Independent capture';
  const initial = await store.read();
  const first = journalChange(initial, { ...initial.snapshot, collection: { ...initial.snapshot.collection, 'todo.txt': original } }, 'edit');
  await store.compareAndWrite(initial.revision, first);
  const withInbox = journalChange(first, { ...first.snapshot, collection: { ...first.snapshot.collection, 'inbox.txt': unrelated },
    undo: { collection: first.snapshot.collection, message: 'Captured' } }, 'edit');
  await store.compareAndWrite(first.revision, withInbox);

  const restarted = memoryJournal(store.serialized());
  await syncCollection(restarted, transport);
  assert.equal(remote['todo.txt'].text, '');
  assert.equal(remote['inbox.txt'].text, unrelated);
  assert.equal((await restarted.read()).snapshot.collection['todo.txt'], original);

  await server.writeText(draftPath, 'Other device', { create: true });
  const externalReference = `Existing reference file:${draftLink}`;
  remote['reference.txt'] = { etag: '"other-device"', text: externalReference };
  await syncChecklistChecks(restarted, account, adapter, receive);
  await syncCollection(restarted, transport);
  const conflict = await view(restarted);
  await assert.rejects(conflict.discardChecks(draftPath), /preserve the link/u);
  await conflict.renameCreation(draftPath, renamedPath);
  const redirected = await restarted.read();
  const expected = original.replace(draftLink, renamedLink);
  assert.equal(redirected.snapshot.collection['todo.txt'], expected);
  assert.equal(redirected.snapshot.undo.collection['todo.txt'], expected);
  assert.equal(redirected.snapshot.collection['reference.txt'], externalReference);
  await syncCollection(restarted, transport);
  assert.equal(remote['todo.txt'].text, '');

  await assert.rejects(syncChecklistChecks(restarted, account, adapter, receive), /Response lost/u);
  const recovered = memoryJournal(restarted.serialized());
  await syncCollection(recovered, transport);
  assert.equal(remote['todo.txt'].text, '');
  await syncChecklistChecks(recovered, account, adapter, receive);
  await syncCollection(recovered, transport);
  assert.deepEqual(writes, ['inbox.txt', 'create draft', 'todo.txt']);
  assert.equal(remote['todo.txt'].text, expected);
  assert.equal(remote['reference.txt'].text, externalReference);
  assert.equal((await server.readText(draftPath)).text, 'Other device');
  assert.equal((await server.readText(renamedPath)).text, 'Pack passport');
});

test('a queued check survives restart, merges into a newer checklist and recovers a lost write response', async () => {
  const before = '\uFEFFPassport\r\n\r\nWater bottle\n';
  const server = memoryChecklistFiles({ [path]: before });
  let offline = true;
  let writes = 0;
  const adapter = {
    ...server,
    readText: async (name) => offline ? { ...await server.readText(name), cached: true } : server.readText(name),
    async writeText(name, body, condition) {
      assert.equal(offline, false);
      writes++;
      const saved = await server.writeText(name, body, condition);
      assert.equal(saved.status, 204);
      throw new Error('Response lost after save');
    },
  };
  const { store, view } = await opened(adapter);
  const firstView = await view();
  const initial = await readChecklist(firstView, path);
  const queued = await checkItem(firstView, initial, 0, true);
  assert.equal(queued.outcome, 'queued');
  assert.equal(queued.checklist.text, '\uFEFFx Passport\r\n\r\nWater bottle\n');
  assert.equal(writes, 0);

  const restarted = memoryJournal(store.serialized());
  const persisted = await readChecklist(await view(restarted), path);
  assert.deepEqual(persisted, queued.checklist);
  assert.match(collectionSwitchBlocker(await restarted.read()), /checklist changes/u);
  assert.equal((await restarted.read()).snapshot.collection['todo.txt'], '');

  offline = false;
  const remote = '\uFEFFPack snacks\r\nPassport\r\n\r\nx Water bottle\n';
  await server.writeText(path, remote, { etag: initial.etag });
  await assert.rejects(syncChecklistChecks(restarted, account, adapter, receive), /Response lost/u);
  assert.equal((await restarted.read()).checklistChecks.length, 1);
  await syncChecklistChecks(restarted, account, adapter, receive);
  assert.deepEqual((await restarted.read()).checklistChecks, []);
  assert.equal(writes, 1);
  assert.equal((await server.readText(path)).text, '\uFEFFPack snacks\r\nx Passport\r\n\r\nx Water bottle\n');
  assert.equal(collectionSwitchBlocker(await restarted.read()), undefined);
});

test('an ambiguous duplicate keeps the queued check for review without blocking another checklist', async () => {
  const second = 'checklists/other.txt';
  const server = memoryChecklistFiles({ [path]: 'Passport\nPassport\n', [second]: 'Bottle\n' });
  const adapter = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(adapter);
  for (const name of [path, second]) {
    const files = await view();
    await checkItem(files, await readChecklist(files, name), 0, true);
  }
  const initial = await server.readText(path);
  await server.writeText(path, 'Passport\nPassport\nx Hat\n', { etag: initial.etag });
  await syncChecklistChecks(store, account, server, receive);
  const pending = (await store.read()).checklistChecks;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].conflict, true);
  assert.equal((await server.readText(path)).text, 'Passport\nPassport\nx Hat\n');
  assert.equal((await server.readText(second)).text, 'x Bottle\n');
  await (await view()).discardChecks(path);
  assert.deepEqual((await store.read()).checklistChecks, []);
  assert.equal((await server.readText(path)).text, 'Passport\nPassport\nx Hat\n');
});

test('a later offline check supersedes an earlier operation whose server read is still pending', async () => {
  const server = memoryChecklistFiles({ [path]: 'Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const files = await view();
  await checkItem(files, await readChecklist(files, path), 0, true);
  let reading;
  const started = new Promise((resolve) => { reading = resolve; });
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  const slow = { ...server, async readText(name) { reading(); await waiting; return server.readText(name); } };
  const sync = syncChecklistChecks(store, account, slow, receive);
  await started;
  try {
    const pending = await view();
    await checkItem(pending, await readChecklist(pending, path), 0, false);
  } finally { finish(); }
  await sync;
  assert.equal((await server.readText(path)).text, 'Passport');
  await syncChecklistChecks(store, account, server, receive);
  assert.deepEqual((await store.read()).checklistChecks, []);
});

test('offline Uncheck all persists as a batch and preserves the server checks the user had not seen', async () => {
  const before = '\uFEFFx Passport\r\nJacket\r\n\r\nx Charger\r\nBottle';
  const server = memoryChecklistFiles({ [path]: before });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const firstView = await view();
  const initial = await readChecklist(firstView, path);
  await checkItem(firstView, initial, 1, true);

  const updatedView = await view();
  const cleared = await uncheckEverything(updatedView, await readChecklist(updatedView, path));
  assert.equal(cleared.outcome, 'queued');
  assert.equal(cleared.checklist.text, '\uFEFFPassport\r\nJacket\r\n\r\nCharger\r\nBottle');
  assert.equal((await server.readText(path)).text, before);

  const restarted = memoryJournal(store.serialized());
  assert.deepEqual(await readChecklist(await view(restarted), path), cleared.checklist);
  const remote = '\uFEFFx New item\r\nx Passport\r\nJacket\r\n\r\nx Charger\r\nx Bottle';
  await server.writeText(path, remote, { etag: initial.etag });
  await syncChecklistChecks(restarted, account, server, receive);
  assert.equal((await server.readText(path)).text, '\uFEFFx New item\r\nPassport\r\nJacket\r\n\r\nCharger\r\nx Bottle');
  assert.deepEqual((await restarted.read()).checklistChecks, []);
});

test('offline appends and checks on the new items survive restart and an acknowledged-by-read write', async () => {
  const server = memoryChecklistFiles({ [path]: '\uFEFFPassport\r\n' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const initial = await readChecklist(await view(), path);
  const first = await addChecklistItem(await view(), initial, 'Map');
  const second = await addChecklistItem(await view(), first, 'x marked on the map');
  const checked = await checkItem(await view(), second, 2, true);
  assert.equal(checked.checklist.text, '\uFEFFPassport\r\nMap\r\nx  x marked on the map\r\n');

  const restarted = memoryJournal(store.serialized());
  assert.deepEqual(await readChecklist(await view(restarted), path), checked.checklist);
  await server.writeText(path, '\uFEFFPassport\r\nServer note\r\n', { etag: initial.etag });

  let writes = 0;
  const unreliable = {
    ...server,
    async writeText(name, body, condition) {
      writes++;
      assert.equal((await server.writeText(name, body, condition)).status, 204);
      throw new Error('Response lost after save');
    },
  };
  await assert.rejects(syncChecklistChecks(restarted, account, unreliable, receive), /Response lost/u);
  const afterLoss = memoryJournal(restarted.serialized());
  assert.equal((await readChecklist(await view(afterLoss), path)).confirming, true);
  await syncChecklistChecks(afterLoss, account, unreliable, receive);
  assert.equal(writes, 1);
  assert.equal((await server.readText(path)).text, '\uFEFFPassport\r\nServer note\r\nMap\r\nx  x marked on the map\r\n');
  assert.deepEqual((await afterLoss.read()).checklistChecks, []);
});

test('an uncertain append with later server edits is kept for review without sending a second write', async () => {
  const server = memoryChecklistFiles({ [path]: 'Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const local = await view();
  await addChecklistItem(local, await readChecklist(local, path), 'Map');
  await assert.rejects(syncChecklistChecks(store, account, {
    ...server,
    async writeText(name, body, condition) {
      const saved = await server.writeText(name, body, condition);
      await server.writeText(name, body + '\nServer note', { etag: saved.etag });
      throw new Error('Response lost after save');
    },
  }, receive), /Response lost/u);

  const restarted = memoryJournal(store.serialized());
  await syncChecklistChecks(restarted, account, {
    ...server, async writeText() { assert.fail('an uncertain append must not be repeated'); },
  }, receive);
  assert.equal((await restarted.read()).checklistChecks[0].conflict, true);
  assert.equal((await server.readText(path)).text, 'Passport\nMap\nServer note');
});

test('online append survives a rejected write, cached reads and an uncertain retry across restart', async () => {
  const server = memoryChecklistFiles({ [path]: 'Bag\r\n' });
  const { store, view } = await opened(server);
  const local = await view();
  const pending = await addChecklistItem(local, await readChecklist(local, path), 'Hat');
  assert.equal(pending.pending, true);
  assert.equal(pending.text, 'Bag\r\nHat\r\n');
  await syncChecklistChecks(store, account, {
    ...server,
    async writeText(name, body, condition) {
      await server.writeText(name, 'Bag\r\nKeys\r\n', condition);
      return server.writeText(name, body, condition);
    },
  }, receive);
  await syncChecklistChecks(store, account, {
    ...server, readText: async () => ({ status: 200, text: 'Bag\r\n', etag: pending.etag, cached: true }),
    writeText: assert.fail,
  }, receive);
  assert.deepEqual(await readChecklist(await view(), path), pending);
  await assert.rejects(syncChecklistChecks(store, account, {
    ...server,
    async writeText(name, body, condition) {
      const saved = await server.writeText(name, body, condition);
      await server.writeText(name, body + 'Coat\r\n', { etag: saved.etag });
      throw new Error('Reply lost');
    },
  }, receive), /Reply lost/u);
  const restarted = memoryJournal(store.serialized());
  await syncChecklistChecks(restarted, account, { ...server, writeText: assert.fail }, receive);
  assert.equal((await readChecklist(await view(restarted), path)).conflict, true);
  assert.equal((await server.readText(path)).text, 'Bag\r\nKeys\r\nHat\r\nCoat\r\n');
});

test('a definite 412 lets a queued append rebase over a competing write', async () => {
  const server = memoryChecklistFiles({ [path]: 'Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const local = await view();
  await addChecklistItem(local, await readChecklist(local, path), 'Map');
  await syncChecklistChecks(store, account, {
    ...server,
    async writeText(name, body, condition) {
      await server.writeText(name, 'Passport\nServer note', condition);
      return server.writeText(name, body, condition);
    },
  }, receive);
  assert.equal((await store.read()).checklistChecks[0].attempt, undefined);
  await syncChecklistChecks(store, account, server, receive);
  assert.equal((await server.readText(path)).text, 'Passport\nServer note\nMap');
  assert.deepEqual((await store.read()).checklistChecks, []);
});

test('offline template deletion survives restart and accepts a missing file after a lost response', async () => {
  const template = 'checklists/templates/packing.txt';
  const server = memoryChecklistFiles({ [template]: 'Passport', [path]: 'x Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const local = await view();
  const version = await checklistVersion(local, template);
  assert.equal(await deleteChecklist(local, template, version), 'queued');
  assert.equal((await server.readText(template)).status, 200);

  const restarted = memoryJournal(store.serialized());
  const pending = await view(restarted);
  assert.deepEqual(pending.pendingDeletions, [template]);
  assert.equal((await readChecklist(pending, template)).removing, true);
  let deletes = 0;
  const unreliable = {
    ...server,
    async deleteText(name, etag) {
      deletes++;
      assert.equal(etag, version.etag);
      assert.equal((await server.deleteText(name, etag)).status, 204);
      throw new Error('Response lost after deleting');
    },
  };
  await assert.rejects(syncChecklistChecks(restarted, account, unreliable, receive), /Response lost/u);
  await syncChecklistChecks(restarted, account, unreliable, receive);
  assert.equal(deletes, 1);
  assert.equal((await server.readText(template)).status, 404);
  assert.equal((await server.readText(path)).text, 'x Passport');
  assert.deepEqual((await restarted.read()).checklistChecks, []);
});

test('a changed server version blocks queued deletion until the user confirms a new version', async () => {
  const server = memoryChecklistFiles({ [path]: 'Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const local = await view();
  const version = await checklistVersion(local, path);
  await deleteChecklist(local, path, version);
  await server.writeText(path, 'Passport\nServer note', { etag: version.etag });

  const guarded = { ...server, async deleteText() { assert.fail('a changed version must not be deleted'); } };
  await syncChecklistChecks(store, account, guarded, receive);
  assert.equal((await store.read()).checklistChecks[0].conflict, true);
  await syncChecklistChecks(store, account, guarded, receive);
  assert.equal((await server.readText(path)).text, 'Passport\nServer note');

  await (await view()).discardChecks(path);
  const replacement = await checklistVersion(server, path);
  assert.notEqual(replacement.etag, version.etag);
  assert.equal(replacement.text, 'Passport\nServer note');
  assert.equal(await deleteChecklist(server, path, replacement), 'deleted');
  assert.deepEqual((await store.read()).checklistChecks, []);
});

test('a concurrent write between the version check and DELETE leaves the server file for review', async () => {
  const server = memoryChecklistFiles({ [path]: 'Passport' });
  const offline = { ...server, readText: async (name) => ({ ...await server.readText(name), cached: true }) };
  const { store, view } = await opened(offline);
  const local = await view();
  const version = await checklistVersion(local, path);
  await deleteChecklist(local, path, version);
  await syncChecklistChecks(store, account, {
    ...server,
    async deleteText(name, etag) {
      await server.writeText(name, 'Passport\nExternal edit', { etag });
      return server.deleteText(name, etag);
    },
  }, receive);
  assert.equal((await store.read()).checklistChecks[0].conflict, true);
  assert.equal((await server.readText(path)).text, 'Passport\nExternal edit');
});
