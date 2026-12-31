// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';

const calls = [];
let response = { status: 200 };
const queued = [];
globalThis.window ??= globalThis;
globalThis.__TAURI_INTERNALS__ = { invoke: async (command, args) => { calls.push({ command, ...args.payload }); return queued.shift() ?? response; },
  transformCallback: () => 0 };
const { browseDavFolders, createDavFolder, davAttachments, davTransport } = await import('../src/platform/webdav.ts');
const { folderTransport } = await import('../src/platform/localFolder.ts');
const account = { endpoint: 'https://dav.example.test/lists/', username: 'tom' };

test('list requests name the collection of the saved lists, so the native layer can refuse another connection', async () => {
  await davTransport(false, account)({ method: 'GET', file: 'todo.txt' });
  await folderTransport(undefined, { endpoint: 'content://tree/lists', username: '' })({ method: 'GET', file: 'todo.txt' });
  assert.deepEqual(await davTransport(true, account)({ method: 'PROPFIND' }), { status: 200 });
  assert.deepEqual(calls.map(({ action, expected, expectedUser }) => [action, expected, expectedUser]), [
    ['request', account.endpoint, 'tom'],
    ['folder_request', 'content://tree/lists', undefined],
    ['request', account.endpoint, 'tom'],
  ]);
  assert.equal(calls.at(-1).candidate, true);
});

test('the native depth-zero probe sends tsdav XML and validates the selected collection', async () => {
  const listing = (href) => `<d:multistatus xmlns:d="DAV:"><d:response><d:href>${href}</d:href>` +
    '<d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>' +
    '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
  const transport = davTransport(false, account);
  response = { status: 207, text: listing('/lists/') };
  assert.deepEqual(await transport({ method: 'PROPFIND' }), { status: 207, collection: true, etag: undefined });
  assert.match(calls.at(-1).body, /<d:resourcetype\s*\/>/u);
  assert.equal(calls.at(-1).expected, account.endpoint);
  response = { status: 401 };
  assert.deepEqual(await transport({ method: 'PROPFIND' }), { status: 401 });
  response = { status: 207, text: listing('/different/') };
  await assert.rejects(transport({ method: 'PROPFIND' }), /invalid WebDAV listing/u);
});

test('conditional list writes carry tsdav preconditions and preserve the native result', async () => {
  const transport = davTransport(false, account);
  response = { status: 201, etag: '"new"' };
  assert.deepEqual(await transport({ method: 'PUT', file: 'todo.txt', body: '', create: true }),
    { status: 201, etag: '"new"' });
  assert.deepEqual([calls.at(-1).method, calls.at(-1).body, calls.at(-1).create, calls.at(-1).etag],
    ['PUT', '', true, undefined]);
  response = { status: 412 };
  assert.deepEqual(await transport({ method: 'PUT', file: 'todo.txt', body: 'Edit\n', etag: '"old"' }),
    { status: 412, etag: undefined });
  assert.deepEqual([calls.at(-1).file, calls.at(-1).body, calls.at(-1).create, calls.at(-1).etag],
    ['todo.txt', 'Edit\n', false, '"old"']);
  const sent = calls.length;
  await assert.rejects(transport({ method: 'PUT', file: 'todo.txt', body: 'Edit', etag: 'W/"old"' }),
    /strong ETag/u);
  assert.equal(calls.length, sent);
});

test('conditional reads preserve cached ETags, parallel reads and invalid UTF-8 reporting', async () => {
  const transport = davTransport(false, account);
  response = { status: 304, etag: '"cached"' };
  assert.deepEqual(await transport({ method: 'GET', file: 'todo.txt', etag: '"cached"', parallelRead: true }), response);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).file, calls.at(-1).etag, calls.at(-1).parallelRead],
    ['GET', 'todo.txt', '"cached"', true]);
  response = { status: 200, etag: '"new"', malformed: true };
  assert.deepEqual(await transport({ method: 'GET', file: 'todo.txt' }), response);
  assert.equal(calls.at(-1).etag, undefined);
  response = { status: 200, etag: '"empty"', text: '' };
  assert.deepEqual(await transport({ method: 'GET', file: 'inbox.txt' }), response);
});

test('folder creation through the DAV client is conditional and bound to the native parent', async () => {
  const parent = { ...account, endpoint: account.endpoint + 'archive/' };
  const start = calls.length;
  queued.push(parent, { status: 201, path: 'archive/Δοκιμή 100%' });
  assert.deepEqual(await createDavFolder('archive', 'Δοκιμή 100%'), { status: 201, path: 'archive/Δοκιμή 100%' });
  assert.deepEqual(calls.slice(start).map(({ action }) => action), ['browse_endpoint', 'create_folder']);
  const { method, create, expected, expectedUser, folder } = calls.at(-1);
  assert.deepEqual([method, create, expected, expectedUser, folder],
    ['MKCOL', true, parent.endpoint, parent.username, 'Δοκιμή 100%']);

  queued.push(parent, { status: 412, path: 'archive/Δοκιμή 100%' });
  assert.equal((await createDavFolder('archive', 'Δοκιμή 100%')).status, 412);
  response = { status: 201 };
  assert.deepEqual(await davTransport(false, account)({ method: 'MKCOL', file: '.gtd' }), response);
  assert.equal(calls.at(-1).file, '.gtd');
});

test('attachment lookups preserve HEAD, safe GET fallback and the native folder mode', async () => {
  const files = davAttachments(account, true);
  const start = calls.length;
  queued.push({ status: 405 }, { status: 308 });
  assert.equal(await files.destinationExists('files/Δοκιμή 100%.pdf'), true);
  assert.deepEqual(calls.slice(start).map(({ action, method, path, url, username }) => [action, method, path, url, username]), [
    ['attachment_exists', 'HEAD', 'files/Δοκιμή 100%.pdf', account.endpoint, account.username],
    ['attachment_exists', 'GET', 'files/Δοκιμή 100%.pdf', account.endpoint, account.username],
  ]);
  queued.push({ status: 501 }, { status: 404 });
  assert.equal(await files.destinationExists('files/other.pdf'), false);
  queued.push({ status: 403 });
  await assert.rejects(files.destinationExists('files/other.pdf'), /permission/u);
  assert.equal(calls.at(-1).method, 'HEAD');
  queued.push({ exists: true });
  const local = davAttachments({ endpoint: 'content://tree/lists', username: '' }, true, true);
  assert.equal(await local.destinationExists('files/local.pdf'), true);
  assert.equal(calls.at(-1).method, undefined);
  assert.equal(calls.at(-1).local, true);
});

test('checklist deletes use the shared client with the observed ETag and preserve conflicts', async () => {
  const files = davAttachments(account, true);
  queued.push({ status: 412 });
  assert.deepEqual(await files.deleteText('checklists/Trip.txt', '"previous"'), { status: 412 });
  assert.deepEqual([calls.at(-1).action, calls.at(-1).path, calls.at(-1).etag, calls.at(-1).url],
    ['text_delete', 'checklists/Trip.txt', '"previous"', account.endpoint]);
  const sent = calls.length;
  await assert.rejects(files.deleteText('checklists/Trip.txt', 'W/"previous"'), /strong ETag/u);
  assert.equal(calls.length, sent);
});

const row = (href, type = '<d:collection/>', status = '200 OK') => `<d:response><d:href>${href}</d:href>` +
  `<d:propstat><d:prop><d:resourcetype>${type}</d:resourcetype></d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat></d:response>`;
const multistatus = (...rows) => '<d:multistatus xmlns:d="DAV:">' + rows.join('') + '</d:multistatus>';

test('Depth-1 browsing decodes names once and excludes resources the picker cannot select', async () => {
  const start = calls.length;
  queued.push(account, {
    status: 207,
    text: multistatus(row('/lists/'), row('/lists/Z%20Plan/'), row('/lists/alpha%2520/'), row('/lists/%CE%94%CE%BF%CE%BA%CE%B9%CE%BC%CE%AE/'),
      row('/lists/notes.txt', ''), row('/lists/.gtd/'), row('/lists/TODO.txt/'), row('/lists/split%2Fname/')),
  });
  assert.deepEqual(await browseDavFolders(''), { status: 207, folders: ['alpha%20', 'Z Plan', 'Δοκιμή'] });
  const probe = calls.slice(start);
  assert.deepEqual(probe.map(({ action }) => action), ['browse_endpoint', 'browse_folders']);
  assert.equal(probe[1].expected, account.endpoint);
  assert.equal(probe[1].expectedUser, account.username);
  assert.match(probe[1].body, /<d:getetag\s*\/>/u);
});

test('folder browsing retains native handling for large listings and incomplete provider responses', async () => {
  const nested = { ...account, endpoint: account.endpoint + 'archive/' };
  const start = calls.length;
  queued.push(nested, { status: 207, folders: ['archive/Saved'] });
  assert.deepEqual(await browseDavFolders('archive'), { status: 207, folders: ['archive/Saved'] });
  assert.equal(calls.length, start + 2);

  queued.push(nested, { status: 207, text: multistatus(row('/lists/archive/Document/')) },
    { status: 207, folders: ['archive/Document'] });
  assert.deepEqual(await browseDavFolders('archive'), { status: 207, folders: ['archive/Document'] });
  assert.equal(calls.at(-1).body, undefined);
  assert.equal(calls.at(-1).expected, nested.endpoint);

  queued.push(account, { status: 403 });
  assert.deepEqual(await browseDavFolders(''), { status: 403 });
  queued.push(account, { status: 207, text: '<!DOCTYPE xml>' + multistatus(row('/lists/')) });
  await assert.rejects(browseDavFolders(''), /invalid WebDAV listing/u);
  assert.match(calls.at(-1).body, /propfind/u);
});
