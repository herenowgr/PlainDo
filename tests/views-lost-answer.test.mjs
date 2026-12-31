// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceJournal } from '../src/repository/localJournal.ts';
import { syncCustomViews } from '../src/sync/webdav/customViews.ts';
import { once } from './twoDevices/calendar.mjs';
import { pair } from './twoDevices/harness.mjs';

const file = '.gtd/views.json';
const view = (name) => ({ id: 'v1', name, icon: 'star', color: 'blue', pinned: false, filters: {} });

for (const lostResponse of [false, true]) {
  test(`sync-4 saves exactly two conflicting views (lost PUT response: ${lostResponse})`, async (t) => {
    const { server, a } = await pair();
    t.after(() => server.close());
    server.write(file, JSON.stringify({ version: 1, views: [view('B')] }));
    await a.begin((journal) => advanceJournal(journal, { views: { base: [view('Base')], items: [view('A')] } }));
    const sync = () => syncCustomViews(a.store, a.transport);
    if (lostResponse) {
      once({ server }, ({ method, name }) => method === 'PUT' && name === file, () => 'drop-after');
      await assert.rejects(sync);
      assert.equal(JSON.parse(server.text(file)).views.length, 2);
      assert.equal(a.read().views.base[0].name, 'Base');
    }
    await sync();
    assert.deepEqual(JSON.parse(server.text(file)).views.map(({ name }) => name).sort(), ['A', 'B']);
  });
}
