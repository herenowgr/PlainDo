// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { runCollectionSync } from '../src/application/collectionSync.ts';
import { advanceJournal } from '../src/repository/localJournal.ts';
import { inspectCollection } from '../src/sync/webdav/client.ts';
import { contextsPath, customViewsPath } from '../src/sync/webdav/types.ts';
import { capture } from './twoDevices/operations.mjs';
import { once } from './twoDevices/calendar.mjs';
import { pair } from './twoDevices/harness.mjs';

const view = (name) => ({ id: name, name, icon: 'star', color: 'blue', pinned: false, filters: {} });
const views = (names) => names.map(view);
const noop = () => {};
const sync = (device) => runCollectionSync({
  journal: device.read(), store: device.store, transportFor: async () => device.transport,
  folder: false, isDesktop: false, calendarSide: noop, receive: noop, listRefreshed: noop,
  startTelegram: noop, message: (error) => error.message, setChecklistProblem: noop,
  setFilesProblem: noop, setTransferFailures: noop, setViewsProblem: noop, setContextsProblem: noop,
});

for (const ignoreConditions of [false, true]) {
  test(`the version probe preserves a concurrent horizon save (ignore If-Match: ${ignoreConditions})`, async (t) => {
    const { server, a } = await pair({ 'horizons.txt': 'Earlier horizon\n' }, { ignoreConditions });
    t.after(() => server.close());
    await a.edit(capture('Call'));
    server.hook = ({ method, ifMatch }) => {
      if (method === 'PUT' && ifMatch === '"plaindo-outdated-version"') {
        server.write('horizons.txt', 'New horizon\n');
      }
    };
    const error = await a.trySync();
    if (ignoreConditions) assert.match(error, /PlainDo sent none of your changes/u);
    else assert.equal(error, undefined);
    assert.equal(server.text('horizons.txt'), 'New horizon\n');
    const probe = server.log.find(({ ifMatch }) => ifMatch === '"plaindo-outdated-version"');
    assert.match(probe.name, /^\.plaindo-probe-/u);
    assert.equal(probe.body, '');
    if (ignoreConditions) {
      assert.equal(server.text(probe.name), '');
      const { files, warnings } = await inspectCollection(a.transport);
      assert.equal(probe.name in files, false);
      assert.deepEqual(warnings, []);
    }
  });
}

for (const file of [customViewsPath, contextsPath]) {
  for (const ignoreConditions of [false, true]) {
    test(`settings sync preserves both edits to ${file} (ignore If-Match: ${ignoreConditions})`, async (t) => {
      const { server, a, b } = await pair({}, { ignoreConditions });
      t.after(() => server.close());
      const savedViews = file === customViewsPath;
      server.write(file, savedViews ? JSON.stringify({ version: 1, views: views(['Base']) }) : '@base\n');
      for (const device of [a, b]) {
        await device.begin((journal) => advanceJournal(journal, savedViews
          ? { views: { base: views(['Base']), items: views(['Base', device.name]) } }
          : { contexts: { saved: ['base'], pending: [device.name.toLowerCase()] } }));
        assert.equal(device.read().pending.length, 0);
        assert.equal(device.read().webdav.conditionalWrites, undefined);
      }
      let raced = false;
      once({ server }, ({ device, method, name }) => device === 'B' && method === 'PUT' && name === file,
        async () => { raced = true; await sync(a); });
      await sync(b);
      if (!raced) await sync(a);
      const puts = server.log.filter(({ method, name }) => method === 'PUT' && name === file);
      if (ignoreConditions) {
        assert.deepEqual(puts, []);
        for (const device of [a, b]) {
          if (savedViews) assert.deepEqual(device.read().views.items, views(['Base', device.name]));
          else assert.deepEqual(device.read().contexts.pending, [device.name.toLowerCase()]);
        }
        return;
      }
      for (const device of [a, b]) assert.equal(device.read().webdav.conditionalWrites, true);
      await a.edit(capture('Call'));
      await a.sync();
      assert.equal(server.log.filter(({ ifMatch }) => ifMatch === '"plaindo-outdated-version"').length, 2);
      assert.deepEqual(puts.map(({ device, status }) => [device, status]), [['A', 204], ['B', 412], ['B', 204]]);
      assert.equal(puts[0].ifMatch, puts[1].ifMatch);
      const text = server.text(file);
      if (savedViews) assert.deepEqual(JSON.parse(text).views.map(({ name }) => name).sort(), ['A', 'B', 'Base']);
      else assert.deepEqual(text.trim().split(/\r?\n/u).sort(), ['@a', '@b', '@base']);
    });
  }
}

test('a missing or forbidden probe allows all writes and retries only on the next sync', async (t) => {
  const { server, a } = await pair();
  t.after(() => server.close());
  server.write(customViewsPath, JSON.stringify({ version: 1, views: [] }));
  const probes = [];
  for (const [status, name] of [[404, 'home'], [403, 'work']]) {
    server.hook = ({ ifMatch, name }) => {
      if (ifMatch !== '"plaindo-outdated-version"') return;
      probes.push(name);
      return status;
    };
    await a.edit(capture(name));
    await a.begin((journal) => advanceJournal(journal, {
      views: { base: journal.views?.base ?? [], items: views([name]) },
      contexts: { saved: journal.contexts?.saved ?? [], pending: [name] },
    }));
    await sync(a);
    assert.equal(a.read().webdav.conditionalWrites, undefined);
    assert.equal(a.read().pending.length, 0);
    assert.deepEqual(JSON.parse(server.text(customViewsPath)).views, views([name]));
    assert.ok(server.text(contextsPath).includes('@' + name));
  }
  assert.equal(probes.length, 2);
  assert.notEqual(probes[0], probes[1]);
});

for (const status of [423, 503]) {
  test(`a probe returning ${status} prevents the first PUT until verification succeeds`, async (t) => {
    const { server, a } = await pair();
    t.after(() => server.close());
    await a.edit(capture('Call'));
    server.hook = ({ ifMatch }) => ifMatch === '"plaindo-outdated-version"' ? status : undefined;
    await assert.rejects(a.sync(), new RegExp(String(status)));
    assert.ok(!server.log.some(({ method, name }) => method === 'PUT' && name === 'inbox.txt'));
    assert.equal(a.read().pending.length, 1);
    assert.equal(a.read().webdav.conditionalWrites, undefined);
    server.hook = () => {};
    server.write('inbox.txt', 'Other device\n');
    await a.sync();
    assert.match(server.text('inbox.txt'), /Other device/u);
    assert.match(server.text('inbox.txt'), /Call/u);
    assert.equal(a.read().pending.length, 0);
  });
}

test('a failed probe leaves list changes pending', async (t) => {
  const { server, a } = await pair();
  t.after(() => server.close());
  await a.edit(capture('Call'));
  server.hook = ({ ifMatch }) => ifMatch === '"plaindo-outdated-version"' ? 'drop-before' : undefined;
  await assert.rejects(a.sync(), /fetch failed/u);
  assert.equal(a.read().pending.length, 1);
  assert.equal(a.read().webdav.conditionalWrites, undefined);
});
