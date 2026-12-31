// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from './twoDevices/calendar.mjs';
import { pair } from './twoDevices/harness.mjs';
import { capture } from './twoDevices/operations.mjs';

for (const concurrent of [false, true]) {
  test(`retains a resumed capture (identical competing capture: ${concurrent})`, async (t) => {
    const { server, a, b } = await pair();
    t.after(() => server.close());
    await a.edit(capture('Call'));
    const target = a.read().snapshot.collection['inbox.txt'];
    assert.doesNotMatch(target, /\bid:/u);
    once({ server }, ({ device, method, name }) => device === 'A' && method === 'PUT' && name === 'inbox.txt',
      () => 'drop-before');
    assert.ok(await a.trySync());
    assert.equal(a.read().webdav.plan.writes[0].target, target);
    assert.equal(server.text('inbox.txt'), '');
    if (concurrent) {
      await b.edit(capture('Call'));
      await b.sync();
      assert.equal(server.text('inbox.txt'), target);
    }
    const result = await a.sync();
    const outstanding = result.pending.some(({ files }) => files.some(({ after }) => after.includes('Call'))) ? 1 : 0;
    assert.equal((server.text('inbox.txt').match(/Call/gu) ?? []).length + outstanding, concurrent ? 2 : 1);
  });
}
