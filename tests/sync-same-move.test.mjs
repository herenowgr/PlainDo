// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { moveInboxAction } from './inboxMove.mjs';
import { once } from './twoDevices/calendar.mjs';
import { pair } from './twoDevices/harness.mjs';

const move = (threshold) => (collection) => {
  const source = readRecords(collection).find(({ file }) => file === 'inbox.txt');
  return moveInboxAction(collection, source, { description: 'Call', threshold, removeIncompatible: false });
};

for (const race of [false, true]) {
  test(`sync-2 preserves A's threshold (concurrent move: ${race})`, async (t) => {
    const { server, a, b } = await pair({ 'inbox.txt': 'Call id:a\n' });
    t.after(() => server.close());
    await a.edit(move('2027-01-01'));
    if (race) {
      await b.edit(move('2027-02-01'));
      once({ server }, ({ device, method, name }) => device === 'A' && method === 'PUT' && name === 'todo.txt',
        async () => { await b.sync(); });
    }
    const result = await a.sync();
    if (race) {
      assert.ok(server.log.some(({ device, name, status }) => device === 'A' && name === 'todo.txt' && status === 412));
      assert.match(server.text('todo.txt'), /2027-02-01/u);
    }
    const retained = [server.text('todo.txt'), ...result.pending.flatMap(({ files }) => files.map(({ after }) => after)),
      result.webdav.conflict?.local].join('\n');
    assert.match(retained, /2027-01-01/u);
  });
}
