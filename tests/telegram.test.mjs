import assert from 'node:assert/strict';
import test from 'node:test';
import { runTelegramImport } from '../src/application/telegramImport.ts';
import { telegramDay, telegramFilePath, telegramItem, telegramRecord } from '../src/application/telegramMessages.ts';
import { emptyCollection } from '../src/core/models/collection.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';

const sent = Math.floor(new Date(2026, 11, 21, 22, 59, 4).getTime() / 1000);
const from = (fields, message_id = 1) => ({ message_id, date: sent, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...fields });
const line = (fields, file) => telegramRecord([telegramItem(from(fields), 5, 7)], file ? [file] : []);

test('Telegram messages become Inbox records', () => {
  assert.equal(line({ text: 'Πάρε τον\nυδραυλικό' }), '2026-12-21 Πάρε τον υδραυλικό');
  assert.equal(line({ text: '(A) Call Maria @phone' }), '(A) 2026-12-21 Call Maria @phone');
  assert.equal(line({ text: 'Hi @name +tag note:x', forward_origin: {} }), '2026-12-21 Hi @ name + tag note: x');
  assert.equal(line({ text: 'Read this', entities: [{ type: 'text_link', offset: 5, length: 4, url: 'https://example.org/a' }] }),
    '2026-12-21 Read this url:https://example.org/a');
  assert.equal(line({ voice: { file_id: 'v', duration: 14 } }, 'files/audio/2026-12-21-225904.ogg'),
    '2026-12-21 Voice note 22:59 (0:14) file:files/audio/2026-12-21-225904.ogg');
  assert.match(line({ photo: [{}], caption: 'Boiler' }), /^2026-12-21 Boiler \(Telegram photo, not imported\)$/u);
  assert.match(line({ document: { file_id: 'd', mime_type: 'image/svg+xml' } }), /Telegram file, not imported/u);
  assert.equal(telegramItem(from({ text: '/start x', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }), 5, 7), undefined);
  assert.equal(telegramItem({ ...from({ text: 'spam' }), from: { id: 8 } }, 5, 7), undefined);
});

test('a photo or an image sent as a file becomes one record with its file', () => {
  const photo = [{ file_id: 's', width: 90, height: 60 }, { file_id: 'l', width: 1280, height: 853, file_size: 9 }, { file_id: 'm', width: 320, height: 213 }];
  assert.equal(telegramItem(from({ photo }), 5, 7).image.file, 'l');
  assert.equal(line({ photo }, 'files/images/2026-12-21-225904.jpg'), '2026-12-21 Photo 22:59 file:files/images/2026-12-21-225904.jpg');
  assert.equal(line({ photo, caption: 'Boiler +tag' }), '2026-12-21 Boiler + tag (not downloaded, open it in Telegram)');
  const png = telegramItem(from({ document: { file_id: 'd', mime_type: 'image/png', file_name: 'Wiring plan.png' } }), 5, 7);
  assert.equal(telegramFilePath(png), 'files/images/2026-12-21-225904.png');
  assert.equal(telegramRecord([png], ['files/images/a.png']), '2026-12-21 Wiring plan file:files/images/a.png');
});

function device(shared, queue) {
  const collection = emptyCollection();
  const files = Object.fromEntries(collectionFiles.map((file) => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal({ format: 1, revision: 1, token: 't', snapshot: { collection, undo: null }, pending: [],
    webdav: { account: { endpoint: 'https://files.example.test/', username: 'test' }, files } });
  const store = { read: async () => journal, compareAndWrite: async (expected, next) => {
    if (expected !== journal.revision) return { saved: false, current: journal };
    journal = decodeJournal(structuredClone(next));
    return { saved: true, current: journal };
  } };
  const fileAccess = {
    readText: async () => shared.offline ? { status: 503, offline: true } : shared.text ? { status: 200, text: shared.text, etag: `"${shared.version}"` } : { status: 404 },
    writeText: async (_path, text, condition) => {
      if ('create' in condition ? shared.text : condition.etag !== `"${shared.version}"`) return { status: 412 };
      Object.assign(shared, { text, version: (shared.version ?? 0) + 1 });
      if (shared.loseResponse) { shared.loseResponse = false; throw new Error('lost'); }
      return { status: 204 };
    },
    destinationExists: async (path) => /225904\.(?:ogg|jpg)$/u.test(path),
  };
  const api = {
    call: async (_method, { offset = 0 } = {}) => {
      if (offset) queue.updates = queue.updates.filter(({ update_id }) => update_id >= offset);
      return { status: 200, result: [...queue.updates] };
    },
    download: async () => ({ status: 200 }),
  };
  return { api, journal: () => journal, run: (extra = {}) => runTelegramImport({ store, files: fileAccess, api,
    connection: { bot: 5, username: 'b', owner: 7 }, receive: () => {}, now: () => sent * 1000 + 5000, ...extra }) };
}
const inbox = (d) => d.journal().snapshot.collection['inbox.txt'].trim().split('\n').filter(Boolean);
const updates = () => [{ update_id: 1, message: from({ text: 'One' }) }, { update_id: 2, message: from({ voice: { file_id: 'v', duration: 14 } }, 2) }];

test('a message is saved once, with its audio queued under a free name', async () => {
  const queue = { updates: updates() };
  const d = device({ loseResponse: true }, queue);
  await d.run();
  await d.run();
  assert.equal(inbox(d).length, 2);
  assert.equal(d.journal().uploads[0].path, 'files/audio/2026-12-21-225904-2.ogg');
  assert.deepEqual(queue.updates, []);
  assert.deepEqual(d.journal().telegram.items, []);
});

test('two devices that fetch the same messages save them once', async () => {
  const shared = {};
  const first = device(shared, { updates: updates() });
  const second = device(shared, { updates: updates() });
  await Promise.all([first.run(), second.run()]);
  assert.equal(inbox(first).length + inbox(second).length, 2);
});

test('messages stay in Telegram until the collection confirms the claim', async () => {
  const shared = { offline: true };
  const queue = { updates: updates() };
  const d = device(shared, queue);
  await assert.rejects(d.run());
  assert.equal(queue.updates.length, 2);
  assert.equal(d.journal().telegram.items.length, 2);
  shared.offline = false;
  await d.run();
  assert.equal(inbox(d).length, 2);
});

test('a rejected token pauses, and a long gap is reported', async () => {
  const d = device({}, { updates: [] });
  await d.run();
  await d.run({ now: () => (sent + 2 * 86400) * 1000 });
  assert.equal(telegramDay({ sent: d.journal().telegram.gap / 1000 }), '2026-12-22');
  d.api.call = async () => ({ status: 401 });
  assert.equal((await d.run()).pause, 'token');
});

const album = () => [1, 2, 3].map((n) => ({ update_id: n, message: from({ photo: [{ file_id: `p${n}`, width: 9, height: 9 }],
  media_group_id: 'g', ...(n === 1 && { caption: 'Boiler' }) }, n) }));

test('photos sent together become one record, and an interrupted album continues where it stopped', async () => {
  const d = device({}, { updates: album() });
  const asked = [];
  let offline = true;
  d.api.download = async (file) => { asked.push(file); return { status: offline && file === 'p2' ? 0 : 200 }; };
  assert.equal((await d.run()).offline, true);
  assert.equal(inbox(d).length, 0);
  offline = false;
  await d.run();
  assert.deepEqual(asked, ['p1', 'p2', 'p2', 'p3']);
  const path = 'files/images/2026-12-21-225904';
  assert.deepEqual(inbox(d), [`2026-12-21 Boiler file:${path}-2.jpg file:${path}-3.jpg file:${path}-4.jpg`]);
  assert.equal(new Set(d.journal().uploads.map(({ id }) => id)).size, 3);
  assert.deepEqual(d.journal().telegram.items, []);
});

test('a photo that Telegram cannot supply is mentioned, and the rest are saved', async () => {
  const d = device({}, { updates: album() });
  d.api.download = async (file) => ({ status: file === 'p2' ? 400 : 200 });
  await d.run();
  assert.match(inbox(d)[0], /^2026-12-21 Boiler \(1 of 3 photos not downloaded, open them in Telegram\) file:\S+ file:\S+$/u);
  assert.equal(d.journal().uploads.length, 2);
});
