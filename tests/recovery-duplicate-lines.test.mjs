// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from './twoDevices/calendar.mjs';
import { pair } from './twoDevices/harness.mjs';

for (const partialRestore of [false, true]) {
  test(`sync-7 retains the recovery copy (one duplicate restored: ${partialRestore})`, async (t) => {
    const file = 'todo.txt';
    const original = 'Call\nCall\n';
    const { server, a } = await pair({ [file]: original });
    t.after(() => server.close());
    server.files.delete(file);
    once({ server }, ({ method, name }) => method === 'PUT' && name === file, () => 'drop-after');
    assert.ok(await a.trySync());
    assert.deepEqual(a.read().webdav.deletedLists, [{ file, text: original, creating: true }]);
    assert.equal(server.text(file), '');
    if (partialRestore) server.write(file, 'Call\n');
    const result = await a.sync();
    assert.deepEqual([result.webdav.deletedLists, result.webdav.notices?.length], [[{ file, text: original }], 1]);
  });
}
