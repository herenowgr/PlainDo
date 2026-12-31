import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { runTelegramImport } from '../src/application/telegramImport.ts';
import { telegramDay, telegramDownloadLimit, telegramFilePath, telegramItem, telegramRecord } from '../src/application/telegramMessages.ts';
import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../src/core/models/document.ts';
import { decodeJournal } from '../src/repository/localJournal.ts';
import { syncAttachmentUploads } from '../src/sync/webdav/attachments.ts';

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

test('forwarded Telegram text preserves phone numbers and keeps project-like words literal', () => {
  const text = 'Call +30 210 1234567 or +44 try +302101234567 about +2027Plan';
  assert.equal(line({ text, forward_origin: {} }),
    '2026-12-21 Call +30 210 1234567 or +44 try +302101234567 about + 2027Plan');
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

test('Telegram PDFs and MP4s use captions or safe names and stay ordinary attachments', () => {
  const pdf = { file_id: 'p', file_size: 12, mime_type: 'application/pdf', file_name: '../../Brief.PDF' };
  const item = telegramItem(from({ document: pdf }), 5, 7);
  assert.deepEqual(item.attachment, { file: 'p', extension: 'pdf', name: 'Brief', size: 12 });
  const pdfPath = 'files/documents/2026-12-21-225904.pdf';
  assert.equal(telegramFilePath(item), pdfPath);
  assert.equal(line({ document: pdf }, pdfPath), `2026-12-21 Brief file:${pdfPath}`);
  assert.equal(line({ document: pdf, caption: 'Read +project https://example.test/guide' }, pdfPath),
    `2026-12-21 Read + project url:https://example.test/guide file:${pdfPath}`);
  assert.equal(line({ document: { file_id: 'p', mime_type: 'application/pdf' } }, pdfPath),
    `2026-12-21 PDF 22:59 file:${pdfPath}`);
  assert.equal(line({ document: { file_id: 'p', file_name: 'Brief.PDF' } }, pdfPath), `2026-12-21 Brief file:${pdfPath}`);

  const videoPath = 'files/videos/2026-12-21-225904.mp4';
  const video = { file_id: 'v', mime_type: 'video/mp4', file_name: 'Walkthrough.mp4' };
  assert.equal(line({ video, caption: 'Demo' }, videoPath), `2026-12-21 Demo file:${videoPath}`);
  assert.equal(line({ document: video }, videoPath), `2026-12-21 Walkthrough file:${videoPath}`);
  assert.equal(telegramFilePath(telegramItem(from({ video }), 5, 7)), videoPath);
  assert.equal(line({ video: { file_id: 'v', file_name: 'Walkthrough.MP4' } }, videoPath), `2026-12-21 Walkthrough file:${videoPath}`);
  assert.equal(line({ video: { ...video, mime_type: 'video/webm' }, caption: 'Demo' }),
    '2026-12-21 Demo (Telegram video, not imported)');
  assert.equal(line({ document: { ...pdf, mime_type: 'application/zip' }, caption: 'Archive' }),
    '2026-12-21 Archive (Telegram file, not imported)');
});

test('Telegram video messages use the regular MP4 attachment without a MIME type or filename', () => {
  const video_note = { file_id: 'n', file_size: 12, length: 240, duration: 4 };
  const item = telegramItem(from({ video_note }), 5, 7);
  assert.deepEqual(item.attachment, { file: 'n', extension: 'mp4', size: 12 });
  const path = 'files/videos/2026-12-21-225904.mp4';
  assert.equal(telegramFilePath(item), path);
  assert.equal(line({ video_note }, path), `2026-12-21 Video 22:59 file:${path}`);
  assert.equal(line({ video_note: {} }), '2026-12-21 (Telegram video message, not imported)');
});

test('Telegram still routes GIFs, audio and animations as before', () => {
  const gif = telegramItem(from({ animation: {}, document: { file_id: 'g', mime_type: 'image/gif', file_name: 'Loop.gif' } }), 5, 7);
  assert.equal(telegramFilePath(gif), 'files/images/2026-12-21-225904.gif');
  const audio = telegramItem(from({ document: { file_id: 'a', mime_type: 'audio/mpeg', file_name: 'Voice.mp3' } }), 5, 7);
  assert.equal(telegramFilePath(audio), 'files/audio/2026-12-21-225904.mp3');
  assert.equal(line({ animation: {}, document: { file_id: 'v', mime_type: 'video/mp4' } }),
    '2026-12-21 (Telegram animation, not imported)');
});

function device(shared, queue, restored) {
  const collection = emptyCollection();
  const files = Object.fromEntries(collectionFiles.map((file) => [file, { text: '', etag: '"list"' }]));
  let journal = decodeJournal(restored ? structuredClone(restored) : { format: 1, revision: 1, token: 't', snapshot: { collection, undo: null }, pending: [],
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
    destinationExists: async (path) => /225904\.(?:ogg|jpg|pdf|mp4)$/u.test(path),
  };
  const api = {
    call: async (_method, { offset = 0 } = {}) => {
      if (offset) queue.updates = queue.updates.filter(({ update_id }) => update_id >= offset);
      return { status: 200, result: [...queue.updates] };
    },
    download: async () => ({ status: 200 }),
  };
  return { api, store, files: fileAccess, journal: () => journal, run: (extra = {}) => runTelegramImport({ store, files: fileAccess, api,
    connection: { bot: 5, username: 'b', owner: 7 }, receive: () => {}, now: () => sent * 1000 + 5000, ...extra }) };
}
const inbox = (d) => d.journal().snapshot.collection['inbox.txt'].trim().split('\n').filter(Boolean);
const updates = () => [{ update_id: 1, message: from({ text: 'One' }) }, { update_id: 2, message: from({ voice: { file_id: 'v', duration: 14 } }, 2) }];

test('a forwarded label with a handle and the next message import once across restart', async () => {
  const shared = {};
  const queue = { updates: [
    { update_id: 1, message: from({ text: 'Contact:@jane', forward_origin: {} }) },
    { update_id: 2, message: from({ text: 'Second' }, 2) },
  ] };
  const d = device(shared, queue);
  await d.run();
  const restarted = device(shared, queue, d.journal());
  await restarted.run();
  assert.deepEqual(inbox(restarted), ['2026-12-21 Contact: @ jane', '2026-12-21 Second']);
  assert.deepEqual(restarted.journal().telegram.items, []);
  assert.deepEqual(queue.updates, []);
});

test('a record that fails conversion stays in the journal and later messages still arrive', async () => {
  const shared = {};
  const queue = { updates: [{ update_id: 2, message: from({ text: 'Second' }, 2) }] };
  const journal = device(shared, queue).journal();
  const pending = text => ({ ...telegramItem(from({ text }), 5, 7), claimed: true });
  const broken = { ...pending('First'), text: '' };
  journal.telegram = { items: [broken, { ...pending('Already waiting'), message: 3 }] };
  const d = device(shared, queue, journal);
  assert.match((await d.run()).problem, /still on this device/u);
  assert.deepEqual(inbox(d), ['2026-12-21 Already waiting', '2026-12-21 Second']);
  assert.deepEqual(d.journal().telegram.items, [broken]);
  const restored = structuredClone(d.journal());
  restored.telegram.items[0].text = 'First';
  const restarted = device(shared, queue, restored);
  await restarted.run();
  assert.deepEqual(inbox(restarted), [...inbox(d), '2026-12-21 First']);
  assert.deepEqual(restarted.journal().telegram.items, []);
});

test('an unreadable Telegram setup or account postpones a pending download until a successful check', async t => {
  const d = device({}, { updates: [
    { update_id: 1, message: from({ document: { file_id: 'p', mime_type: 'application/pdf', file_name: 'Report.pdf' } }) },
  ] });
  d.api.download = async () => ({ status: 503 });
  await d.run();
  const pending = d.journal().telegram.items[0];
  const downloads = [];
  let unavailable;
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_command, { payload }) => {
    if (payload.action === unavailable) throw new Error('Try again');
    if (payload.action === 'account') return { bot: 5, owner: 7, username: 'b' };
    if (payload.action === 'setup') return null;
    if (payload.action === 'call') return { status: 200, text: JSON.stringify({ ok: true, result: [] }) };
    if (payload.action === 'download') { downloads.push(payload.id); return { status: 200 }; }
    assert.fail(payload.action);
  } } };
  t.after(() => { delete globalThis.window; delete globalThis.isTauri; });
  const { setTelegramHost, checkTelegram } = await import('../src/features/telegram/telegramStore.ts');
  t.after(setTelegramHost({ files: d.files, store: d.store, receive: () => {}, active: () => true }));
  for (unavailable of ['setup', 'account']) {
    await checkTelegram({ manual: true });
    assert.deepEqual(d.journal().telegram.items, [pending]);
    assert.deepEqual(inbox(d), []);
  }
  unavailable = undefined;
  await checkTelegram({ manual: true });
  await checkTelegram({ manual: true });
  assert.deepEqual(downloads, [pending.upload]);
  assert.deepEqual(inbox(d), ['2026-12-21 Report file:files/documents/2026-12-21-225904-2.pdf']);
  assert.deepEqual(d.journal().telegram.items, []);
  assert.equal(d.journal().uploads.length, 1);
});

test('a confirmed Telegram disconnect still files the note for an unavailable download', async () => {
  const d = device({}, { updates: updates().slice(1) });
  d.api.download = async () => ({ status: 503 });
  await d.run();
  await d.run({ connection: null });
  assert.deepEqual(d.journal().telegram.items, []);
  assert.equal(inbox(d).length, 1);
  assert.match(inbox(d)[0], /not downloaded/u);
});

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

test('closing a collection during a download leaves the message pending only in its original journal', async t => {
  const d = device({}, { updates: updates().slice(1) });
  let active = true;
  const server = createServer((_request, response) => {
    active = false;
    response.end('OggS');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  d.api.download = async () => {
    const reply = await fetch('http://127.0.0.1:' + server.address().port);
    assert.equal(await reply.text(), 'OggS');
    return { status: reply.status };
  };
  await d.run({ active: () => active });
  assert.equal(active, false);
  assert.deepEqual(inbox(d), []);
  assert.equal(d.journal().telegram.items.length, 1);
  assert.equal(d.journal().uploads?.length ?? 0, 0);
  d.api.download = async () => ({ status: 200 });
  await d.run();
  await d.run();
  assert.equal(inbox(d).length, 1);
  assert.equal(d.journal().uploads.length, 1);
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

test('PDF and video capture retry, commit once and upload the exact staged bytes to free paths', async () => {
  const bodies = new Map([
    ['pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff])],
    ['video', Buffer.from([0, 0, 0, 0x10, 0x66, 0x74, 0x79, 0x70, 0xff])],
    ['round', Buffer.from([0, 0, 0, 0x10, 0x66, 0x74, 0x79, 0x70, 0x17])],
  ]);
  const messages = [
    { update_id: 1, message: from({ document: { file_id: 'pdf', mime_type: 'application/pdf', file_name: 'Report.pdf' } }) },
    { update_id: 2, message: from({ video: { file_id: 'video', mime_type: 'video/mp4' }, caption: 'Demo' }, 2) },
    { update_id: 3, message: from({ video_note: { file_id: 'round', file_size: 9 } }, 3) },
  ];
  const queue = { updates: [...messages] };
  const d = device({ loseResponse: true }, queue);
  const staged = new Map();
  const remote = new Map();
  const asked = [];
  d.api.download = async (file, id) => {
    asked.push([file, id]);
    if (asked.length === 1) return { status: 503 };
    staged.set(id, Buffer.from(bodies.get(file)));
    return { status: 200 };
  };
  assert.equal((await d.run()).offline, true);
  assert.deepEqual(inbox(d), []);
  assert.equal(d.journal().telegram.items.length, 3);
  assert.deepEqual(queue.updates, []);
  await d.run();
  const pdf = 'files/documents/2026-12-21-225904-2.pdf';
  const mp4 = 'files/videos/2026-12-21-225904-2.mp4';
  const round = 'files/videos/2026-12-21-225904-3.mp4';
  assert.deepEqual(asked.map(([file]) => file), ['pdf', 'pdf', 'video', 'round']);
  assert.equal(asked[0][1], asked[1][1]);
  assert.deepEqual(inbox(d), [`2026-12-21 Report file:${pdf}`, `2026-12-21 Demo file:${mp4}`, `2026-12-21 Video 22:59 file:${round}`]);
  assert.deepEqual(d.journal().telegram.items, []);
  await syncAttachmentUploads(d.store, {
    destinationExists: async (path) => remote.has(path),
    upload: async (id, path) => { remote.set(path, staged.get(id)); return 'saved'; },
    discard: async (id) => { staged.delete(id); },
  }, () => {});
  assert.deepEqual([...remote], [[pdf, bodies.get('pdf')], [mp4, bodies.get('video')], [round, bodies.get('round')]]);
  assert.equal(staged.size, 0);
  assert.deepEqual(d.journal().uploads, []);
  queue.updates = messages;
  await d.run();
  assert.equal(inbox(d).length, 3);
  assert.equal(asked.length, 4);
});

test('oversize and permanently unavailable Telegram attachments keep their captions without file links', async () => {
  const queue = { updates: [
    { update_id: 1, message: from({ document: { file_id: 'large', file_size: telegramDownloadLimit + 1,
      mime_type: 'application/pdf' }, caption: 'Large PDF' }) },
    { update_id: 2, message: from({ video: { file_id: 'gone', file_size: telegramDownloadLimit, mime_type: 'video/mp4' },
      caption: 'Unavailable video' }, 2) },
  ] };
  const d = device({}, queue);
  const asked = [];
  d.api.download = async (file) => { asked.push(file); return { status: 400 }; };
  await d.run();
  assert.deepEqual(asked, ['gone']);
  assert.deepEqual(inbox(d), [
    '2026-12-21 Large PDF (not downloaded, open it in Telegram)',
    '2026-12-21 Unavailable video (not downloaded, open it in Telegram)',
  ]);
  assert.equal(d.journal().uploads?.length ?? 0, 0);
  assert.deepEqual(d.journal().telegram.items, []);
});
