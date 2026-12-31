import assert from 'node:assert/strict';
import test from 'node:test';
import { listSyncRequest, shouldRunQueuedPull } from '../src/features/webdav/listPullSync.ts';

test('a list pull during a sync queues one full follow-up', () => {
  assert.equal(listSyncRequest('idle', 'pull'), 'manual');
  const automatic = listSyncRequest('idle', 'automatic');
  assert.equal(automatic, 'automatic');
  assert.equal(listSyncRequest(automatic, 'automatic'), automatic);

  const queued = listSyncRequest(automatic, 'pull');
  assert.equal(queued, 'queued');
  assert.equal(listSyncRequest(queued, 'pull'), queued);
  assert.equal(listSyncRequest('manual', 'pull'), queued);
  assert.equal(shouldRunQueuedPull(queued, false), true);
  assert.equal(shouldRunQueuedPull('manual', false), false);
});

test('a sign-in failure drops the queued pull', () => {
  assert.equal(shouldRunQueuedPull('queued', true), false);
});
