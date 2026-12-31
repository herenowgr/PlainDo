import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { runTelegramImport } from '../src/application/telegramImport.ts';
import { telegramItem } from '../src/application/telegramMessages.ts';
import { collectionSwitchBlocker } from '../src/sync/webdav/openCollection.ts';

async function telegramFixture(t, { notes, shared, pairingIndex, cancel }) {
  const bot = { id: 501, username: 'invented_example_bot' };
  const owner = 42;
  const account = { endpoint: 'https://collection.example.test/', username: 'fixture' };
  const lists = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal({ format: 1, revision: 1, token: 'fixture',
    snapshot: { collection: emptyCollection(), undo: null }, pending: [], webdav: { account, files: lists } });
  let version = 1;
  const files = {
    readText: async () => shared ? { status: 200, text: shared, etag: '"' + version + '"' } : { status: 404 },
    writeText: async (_path, text) => { shared = text; version++; return { status: 204 }; },
    destinationExists: async () => false,
  };
  let conflict = true;
  const store = {
    read: async () => journal,
    compareAndWrite: async (revision, next) => {
      assert.equal(revision, journal.revision);
      if (conflict) { conflict = false; return { saved: false, current: journal }; }
      journal = decodeJournal(structuredClone(next));
      return { saved: true, current: journal };
    },
  };
  let queue = notes.map((note, i) => ({ id: i + 1, ...note }));
  if (pairingIndex !== undefined) queue.splice(pairingIndex, 0, { sender: owner, pairing: true });
  let timer;
  let pairing;
  let savedOwner;
  globalThis.isTauri = true;
  globalThis.window = {
    setTimeout: callback => { timer = callback; },
    clearTimeout: () => { timer = undefined; },
    __TAURI_INTERNALS__: { invoke: async (command, { payload }) => {
      assert.equal(command, 'telegram_native');
      const { action, method } = payload;
      if (action === 'account') return {};
      if (action === 'setup') return null;
      if (action === 'prepare') return;
      if (action === 'stage') return pairing = payload;
      if (action === 'begin') return { id: 'fixture' };
      if (action === 'cancel') return;
      if (action === 'save') { savedOwner = payload.owner; return; }
      assert.equal(action, 'call');
      let result;
      if (method === 'getMe') result = bot;
      else if (method === 'getWebhookInfo') result = { url: '' };
      else {
        assert.equal(method, 'getUpdates');
        const { offset, limit } = JSON.parse(payload.body);
        // A later offset acknowledges everything before it, even in candidate mode.
        if (offset !== undefined) {
          if (!savedOwner) assert.equal(journal.telegram.items.length, offset - 1);
          queue = queue.filter(note => note.updateId >= offset);
        }
        result = queue.slice(0, limit).map(({ updateId, id, sender, text, pairing: start }) => ({
          update_id: updateId,
          message: { message_id: id ?? notes.length + 1, date: 1797880000, from: { id: sender },
            chat: { id: sender, type: 'private' }, text: start ? '/start ' + pairing.code : text },
        }));
      }
      return { status: 200, text: JSON.stringify({ ok: true, result }) };
    } },
  };
  queue.forEach((note, index) => { note.updateId = index + 1; });
  const { setTelegramHost, checkTelegram, stopTelegramSetup } = await import('../src/features/telegram/telegramStore.ts');
  const { checkTelegramToken, pollTelegramOwner } = await import('../src/features/telegram/telegramPairing.ts');
  const clearHost = setTelegramHost({ files, store, active: () => true, receive: () => {} });
  let stop;
  t.after(() => { stop?.(); clearHost(); delete globalThis.window; delete globalThis.isTauri; });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await checkTelegramToken('fixture', 'invented-token', () => true);
  if (savedOwner === undefined) {
    stop = pollTelegramOwner(pairing, problem => assert.equal(problem, ''));
    await settle();
    if (cancel) {
      timer();
      await settle();
      const waiting = journal.telegram.items.length;
      stop();
      await stopTelegramSetup('fixture');
      return { waiting, journal };
    }
    for (let attempt = 0; timer && savedOwner === undefined && attempt < 4; attempt++) {
      await checkTelegram({ manual: true });
      assert.equal(journal.snapshot.collection['inbox.txt'], '', 'nothing is imported before private pairing');
      timer();
      await settle();
    }
  }
  assert.notEqual(savedOwner, undefined, 'fixture connected a bot');
  await checkTelegram({ manual: true });
  return { savedOwner, queue, inbox: journal.snapshot.collection['inbox.txt'] };
}

test('pairing preserves the 100 pending owner notes', async t => {
  const notes = Array.from({ length: 100 }, (_, i) => ({ sender: 42, text: 'Invented note ' + (i + 1) }));
  notes.push(...Array.from({ length: 100 }, () => ({ sender: 99, text: 'Unrelated note' })));
  const { inbox, savedOwner } = await telegramFixture(t, { notes, pairingIndex: notes.length });
  assert.doesNotMatch(inbox, /Unrelated note/u);
  assert.equal(savedOwner, 42);
  assert.equal(inbox.split('\n').filter(line => line.includes('Invented note')).length, 100,
    'all pending owner notes reach Inbox');
});

test('a cancelled pairing leaves nothing that keeps the collection from closing', async t => {
  const notes = Array.from({ length: 100 }, (_, i) => ({ sender: 42, text: 'Invented note ' + (i + 1) }));
  const { waiting, journal } = await telegramFixture(t, { notes, cancel: true });
  assert.equal(waiting, 100);
  assert.equal(collectionSwitchBlocker(journal), undefined);
});

test('notes of a removed bot still go to Inbox', async () => {
  const item = { ...telegramItem({ message_id: 7, date: 1797880000, from: { id: 42 }, chat: { id: 42, type: 'private' },
    text: 'Invented late note' }, 501, 42) };
  const lists = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal({ format: 1, revision: 1, token: 'fixture', snapshot: { collection: emptyCollection(), undo: null },
    pending: [], webdav: { account: { endpoint: 'https://collection.example.test/', username: 'fixture' }, files: lists }, telegram: { items: [item] } });
  await runTelegramImport({
    store: { read: async () => journal, compareAndWrite: async (_revision, next) => ({ saved: true, current: journal = next }) },
    files: { readText: async () => ({ status: 404 }), writeText: async () => ({ status: 204 }), destinationExists: async () => false },
    api: { call: async () => ({ status: 0 }), download: async () => ({ status: 0 }) }, connection: null, receive: () => {},
  });
  assert.match(journal.snapshot.collection['inbox.txt'], /Invented late note/u);
});

test('a stale shared owner must not replace the intended Telegram owner', async t => {
  const shared = JSON.stringify({ version: 1, bots: { 501: { owner: 99, claimed: [] } } });
  const notes = [{ sender: 42, text: 'Intended note' }, { sender: 99, text: 'Unrelated note' }];
  const { queue, inbox, savedOwner } = await telegramFixture(t, { notes, shared, pairingIndex: 2 });
  const titles = inbox.trim().split('\n').map(line => line.slice(11)).filter(title => !title.startsWith('/start '));
  assert.deepEqual({ savedOwner, titles, pending: queue.length }, { savedOwner: 42, titles: ['Intended note'], pending: 0 });
});
