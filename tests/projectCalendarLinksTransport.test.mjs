// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';

const calls = [];
const queued = [];
globalThis.window ??= globalThis;
globalThis.__TAURI_INTERNALS__ = { invoke: async (_, { payload }) => {
  calls.push(payload);
  assert.ok(queued.length, 'Unexpected native request');
  const result = queued.shift();
  if (result instanceof Error) throw result;
  return result;
} };
const { projectCalendarLinksTransport } = await import('../src/platform/projectCalendarLinks.ts');
const id = 'daabced0-2eb2-4729-82bf-45c1f1f507c3';
const text = '{"title":"Συνάντηση"}';
const folder = '.gtd/project-calendar-links';
const endpoint = 'https://dav.example.test/lists/';
const account = { endpoint, username: 'test' };

const row = (href, collection) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
  `<d:resourcetype>${collection ? '<d:collection/>' : ''}</d:resourcetype></d:prop>` +
  '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
const xml = (...rows) => '<d:multistatus xmlns:d="DAV:">' + rows.join('') + '</d:multistatus>';

test('local listing preserves explicit incompleteness and rejects invalid identities without native calls', async () => {
  const local = { endpoint: 'content://tree/lists', username: '' };
  const transport = projectCalendarLinksTransport(local, true);
  queued.push({ status: 200, ids: [], complete: true }, { status: 200, ids: [id, '../invalid'], complete: true },
    { status: 503, ids: [id], complete: false }, { status: 200 });
  assert.deepEqual(await transport.list(), { status: 200, ids: [], complete: true });
  assert.deepEqual(await transport.list(), { status: 503, ids: [id], complete: false });
  assert.deepEqual(await transport.list(), { status: 503, ids: [id], complete: false });
  assert.deepEqual(await transport.read(id), { status: 503 });
  const sent = calls.length;
  assert.deepEqual(await transport.read('../invalid'), { status: 400 });
  assert.deepEqual(await transport.read(`${id}\n`), { status: 400 });
  assert.deepEqual(await transport.create(id, 'é'.repeat(8193)), { status: 400 });
  assert.equal(calls.length, sent);
  assert.ok(calls.slice(-4).every(call => call.url === local.endpoint && call.local === true));
});

test('direct DAV listing parses Core XML and distinguishes a missing namespace from a failing account or member', async () => {
  const transport = projectCalendarLinksTransport(account, false);
  const root = row(`/lists/${folder}/`, true);
  const missingMember = `<d:response><d:href>/lists/${folder}/${id}.json</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
  queued.push({ status: 207, text: xml(root, row(`/lists/${folder}/${id}.json`, false)) },
    { status: 207, text: xml(root, missingMember) }, { status: 404 }, { status: 207, text: xml(row('/lists/', true)) },
    { status: 404 }, { status: 403 });
  const start = calls.length;
  assert.deepEqual(await transport.list(), { status: 200, ids: [id], complete: true });
  assert.deepEqual(await transport.list(), { status: 503, ids: [], complete: false });
  assert.deepEqual(await transport.list(), { status: 200, ids: [], complete: true });
  assert.deepEqual(await transport.list(), { status: 503, ids: [], complete: false });
  assert.deepEqual(calls.slice(start).map(({ action }) => action), [
    'projectCalendarLinkRequest', 'projectCalendarLinkRequest', 'projectCalendarLinkRequest',
    'request', 'projectCalendarLinkRequest', 'request',
  ]);
  assert.ok(calls.slice(start).every(call => call.expected === endpoint && call.expectedUser === account.username));
  assert.match(calls[start].body, /<d:resourcetype\s*\/>/u);
});

test('direct DAV creates only within the namespace and verifies lost responses or 412 by exact text', async () => {
  const transport = projectCalendarLinksTransport(account, false);
  queued.push({ status: 409 }, { status: 405 }, { status: 201 }, new Error('lost response'), { status: 200, text },
    { status: 412 }, { status: 200, text: text + '\n' }, { status: 412 }, { status: 403 });
  const start = calls.length;
  assert.deepEqual(await transport.create(id, text), { status: 201 });
  assert.deepEqual(await transport.create(id, text), { status: 412 });
  assert.deepEqual(await transport.create(id, text), { status: 503 });
  const file = `${folder}/${id}.json`;
  assert.deepEqual(calls.slice(start).map(({ method, file, create }) => [method, file, create]), [
    ['PUT', file, true], ['MKCOL', '.gtd', undefined], ['MKCOL', folder, undefined], ['PUT', file, true], ['GET', file, undefined],
    ['PUT', file, true], ['GET', file, undefined], ['PUT', file, true], ['GET', file, undefined],
  ]);
  assert.ok(calls.slice(start).every(call => !('url' in call) && !('path' in call) && !('password' in call)));
});
