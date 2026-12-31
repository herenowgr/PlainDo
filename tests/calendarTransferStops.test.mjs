// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./fixtures/calendarTransferStopWorker.mjs', import.meta.url));

function run(direction, mode, cutoff = '', stores) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['--conditions=plaindo-source', worker, direction, mode, String(cutoff)],
      { timeout: 10000 }, (error, stdout) => {
        if (error) reject(error);
        else {
          try { resolve(JSON.parse(stdout)); }
          catch (parseError) { reject(parseError); }
        }
      });
    child.stdin.end(stores && JSON.stringify(stores));
  });
}

for (const direction of ['task to event', 'task to event (local)', 'event to task', 'occurrence to task']) {
  test(`${direction}: a new process resumes at every transfer await`, async (t) => {
    const { checkpoints } = await run(direction, 'trace');
    assert.ok(checkpoints.length > 10);
    for (const [index, line] of checkpoints.entries()) {
      await t.test(`await ${index + 1} at calendarTransfers.ts:${line}`, async () => {
        const stopped = await run(direction, 'stop', index + 1);
        assert.equal(stopped.line, line);
        await run(direction, 'resume', '', stopped.stores);
      });
    }
  });
}
