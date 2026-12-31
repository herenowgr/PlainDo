// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { isCustomViews, selectViewRows, viewColors, viewIcons } from '@plaindo/gtdtxt-core/rules/views';
import { advanceJournal, decodeJournal } from '../src/repository/localJournal.ts';
import { syncCustomViews, viewsPending } from '../src/sync/webdav/customViews.ts';

const jsx = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true },
    }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { savedDesktopViewIcons, writeDesktopViewIcon } = await import('../src/features/desktop/DesktopViewEditor.tsx');
jsx.deregister();

test('saving a desktop view icon preserves unfamiliar entries and hides them from display', async () => {
  const files = [{ first: 'List', future: 'Sparkle' }, { first: 'List', future: 'Sparkle', metadata: { labels: ['a,b', '}'] } }];
  let attempts = 0;
  const service = {
    readText: async () => ({ status: 200, text: JSON.stringify(files[attempts]), etag: `"${attempts + 1}"` }),
    writeText: async (_path, body, condition) => {
      assert.deepEqual(condition, { etag: `"${attempts + 1}"` });
      assert.deepEqual(JSON.parse(body), { ...files[attempts], third: 'Inbox' });
      return { status: attempts++ ? 204 : 412 };
    },
  };
  assert.deepEqual(await savedDesktopViewIcons(service), { first: 'List' });
  assert.deepEqual(await writeDesktopViewIcon(service, 'third', 'Inbox'), { first: 'List', third: 'Inbox' });
  assert.equal(attempts, 2);
});

test('deleting a desktop view icon preserves the other entries', async () => {
  const service = {
    readText: async () => ({ status: 200, text: '{"keep":"Inbox","remove":"List","future":"Sparkle"}', etag: '"1"' }),
    writeText: async (_path, body) => {
      assert.deepEqual(JSON.parse(body), { keep: 'Inbox', future: 'Sparkle' });
      return { status: 204 };
    },
  };
  assert.deepEqual(await writeDesktopViewIcon(service, 'remove'), { keep: 'Inbox' });
});

test('a missing desktop view icon file is created only when saving an icon', async () => {
  let writes = 0;
  const service = {
    readText: async () => ({ status: 404 }),
    writeText: async (_path, body, condition) => {
      writes++;
      assert.deepEqual(condition, { create: true });
      assert.deepEqual(JSON.parse(body), { first: 'List' });
      return { status: 201 };
    },
  };
  assert.deepEqual(await savedDesktopViewIcons(service), {});
  assert.deepEqual(await writeDesktopViewIcon(service, 'first'), {});
  assert.equal(writes, 0);
  assert.deepEqual(await writeDesktopViewIcon(service, 'first', 'List'), { first: 'List' });
  assert.equal(writes, 1);
});

test('combines offline search, sources, exact tags, dates and estimates without reordering records', () => {
  const records = readRecords({ ...emptyCollection(),
    'todo.txt': '(B) Βήμα @computer @lowenergy +work due:2026-12-13 est:30m custom:match\n' +
      '(A) Άλλο @computer @lowenergy +work due:2026-12-12 est:10m custom:match\n' +
      '(A) No estimate @computer @lowenergy +work due:2026-12-12 custom:match\n' +
      '(A) Case variant @Computer @lowenergy +work due:2026-12-12 est:5m custom:match\n' +
      '(A) Later @computer @lowenergy +work t:2026-12-14 due:2026-12-12 est:5m custom:match',
    'reference.txt': 'Reference material custom:match' });
  const queries = { sources: ['todo.txt'], context: 'computer', energy: 'lowenergy', project: 'work',
    maxEstimate: 30, query: 'CUSTOM:match', due: 'week', availableOnly: true, sort: 'due' };
  assert.deepEqual(selectViewRows(records, queries, '2026-12-11').map(({ line }) => line), [1, 0]);
  assert.deepEqual(selectViewRows(records, { ...queries, query: 'βημα' }, '2026-12-11').map(({ line }) => line), [0]);
  assert.deepEqual(selectViewRows(records, { ...queries, due: 'tomorrow' }, '2026-12-11').map(({ line }) => line), [1]);
  assert.deepEqual(records.map(({ line }) => line), [0, 1, 2, 3, 4, 0]);
});

test('filters already computed action views by exact energy and keeps each blocking reason', () => {
  const today = '2026-12-11';
  const records = readRecords({ ...emptyCollection(), 'todo.txt': [
    'Imported @computer @lowenergy @highenergy',
    'No energy @computer',
    'Different case @computer @LowEnergy',
    'Different context @phone @lowenergy',
    'Scheduled @computer @lowenergy t:2026-12-12',
    'Blocked @computer @lowenergy after:t7',
    'Open prerequisite id:t7',
  ].join('\n') });
  const { next, all } = actionViews(records, today);
  const low = { context: 'computer', energy: 'lowenergy' };
  assert.deepEqual(selectViewRows(next, low, today).map(({ record }) => record.description), ['Imported']);
  assert.deepEqual(selectViewRows(all, low, today).map(({ record, reason }) => [record.description, reason]), [
    ['Imported', undefined], ['Scheduled', 'Starts 2026-12-12'], ['Blocked', 'Blocked by “Open prerequisite”'],
  ]);
  assert.deepEqual(selectViewRows(next, { ...low, energy: 'highenergy' }, today).map(({ record }) => record.description), ['Imported']);
  assert.deepEqual(selectViewRows(next, { ...low, energy: undefined }, today).map(({ record }) => record.description),
    ['Imported', 'No energy', 'Different case']);
});

const view = (id, name = id) => ({ id, name, icon: 'list', color: 'petrol', pinned: true, filters: {} });

test('sorts by energy with the highest imported level, stable ties and unspecified last', () => {
  const rows = readRecords({ ...emptyCollection(), 'todo.txt': [
    'No energy @computer',
    'Imported @highenergy @lowenergy',
    'Medium @mediumenergy',
    'Low first @lowenergy',
    'High @highenergy',
    'Low second @lowenergy',
    'Different case @LowEnergy',
  ].join('\n') });
  const saved = { ...view('energy'), filters: { sort: 'energy' } };
  assert.ok(isCustomViews([saved]));
  assert.deepEqual(selectViewRows(rows, saved.filters, '2026-12-11').map(({ line }) => line), [3, 5, 2, 1, 4, 0, 6]);
  assert.deepEqual(selectViewRows(rows, { ...saved.filters, energy: 'lowenergy' }, '2026-12-11').map(({ line }) => line), [3, 5, 1]);
  assert.deepEqual(rows.map(({ line }) => line), [0, 1, 2, 3, 4, 5, 6]);
});

test('resumes saved-view sync after restart, conditionally creates its file, and merges other edits', async () => {
  const collection = emptyCollection();
  let head = { format: 1, revision: 0, token: 'seed', pending: [], snapshot: { collection, undo: null },
    webdav: { account: { endpoint: 'https://test.invalid/', username: 'test' },
      files: Object.fromEntries(Object.keys(collection).map((file) => [file, { text: '', etag: '"0"' }])) } };
  let remote;
  let version = 0;
  let directory = false;
  let beforeWrite;
  const store = {
    read: async () => decodeJournal(JSON.parse(JSON.stringify(head))),
    async compareAndWrite(expected, next) {
      if (expected !== head.revision) return { saved: false, current: head };
      head = next;
      return { saved: true, current: await this.read() };
    },
  };
  function writeRemote(views) {
    remote = { text: JSON.stringify({ version: 1, views }), etag: `"${++version}"` };
  }
  async function transport(request) {
    if (request.method === 'MKCOL') {
      assert.equal(request.file, '.gtd');
      const existed = directory;
      directory = true;
      return { status: existed ? 405 : 201 };
    }
    if (request.etag === '"plaindo-outdated-version"') return { status: 412 };
    assert.equal(request.file, '.gtd/views.json');
    if (request.method === 'GET') return remote ? { status: 200, ...remote } : { status: 404 };
    assert.ok(directory);
    beforeWrite?.();
    if (remote ? remote.etag !== request.etag : !request.create) return { status: 412 };
    writeRemote(JSON.parse(request.body).views);
    return { status: 204 };
  }
  const setLocal = (items) => { head = advanceJournal(head, { views: { base: head.views?.base ?? [], items } }); };
  await syncCustomViews(store, transport);
  assert.equal(directory, false);
  setLocal([{ ...view('first'), filters: { sort: 'energy' } }]);
  assert.equal(viewsPending(await store.read()), true);
  await assert.rejects(() => syncCustomViews(store, async () => { throw new Error('offline'); }), /offline/);
  assert.equal(viewsPending(await store.read()), true);
  await syncCustomViews(store, transport);
  assert.equal(viewsPending(await store.read()), false);
  assert.equal((await store.read()).views.items[0].filters.sort, 'energy');
  assert.equal(JSON.parse(remote.text).views[0].filters.sort, 'energy');

  setLocal([{ ...view('first'), filters: { project: 'work' } }, view('local')]);
  writeRemote([{ ...view('first', 'Renamed on server'), filters: { context: 'computer' } }, view('remote')]);
  beforeWrite = () => {
    writeRemote([...JSON.parse(remote.text).views, view('raced')]);
    beforeWrite = undefined;
  };
  const synced = await syncCustomViews(store, transport);
  assert.deepEqual(synced.views.items.map(({ id }) => id), ['first', 'remote', 'raced', 'local']);
  assert.equal(synced.views.items[0].name, 'Renamed on server');
  assert.deepEqual(synced.views.items[0].filters, { project: 'work', context: 'computer' });
  assert.equal(viewsPending(synced), false);

  const local = [...synced.views.items, view('safe')];
  setLocal(local);
  remote = { ...remote, text: '{bad json' };
  await assert.rejects(() => syncCustomViews(store, transport), /could not be read/);
  assert.deepEqual((await store.read()).views.items, local);
  assert.equal(remote.text, '{bad json');
});

test('accepts every picker color and icon, keeps the original keys and rejects unknown ones', () => {
  const base = { id: 'v', name: 'V', pinned: true, filters: {} };
  for (const icon of Object.keys(viewIcons)) assert.ok(isCustomViews([{ ...base, icon, color: 'petrol' }]), icon);
  for (const color of Object.keys(viewColors)) assert.ok(isCustomViews([{ ...base, icon: 'list', color }]), color);
  for (const key of ['layers', 'list', 'star', 'bolt']) assert.ok(Object.hasOwn(viewIcons, key));
  for (const key of ['petrol', 'blue', 'violet', 'green']) assert.ok(Object.hasOwn(viewColors, key));
  assert.equal(Object.keys(viewColors).length, 10);
  assert.equal(Object.keys(viewIcons).length, 20);
  assert.ok(!isCustomViews([{ ...base, icon: 'unknown', color: 'petrol' }]));
  assert.ok(!isCustomViews([{ ...base, icon: 'list', color: 'teal' }]));
});
