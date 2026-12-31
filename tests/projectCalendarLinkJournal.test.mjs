// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinkAddition, createLinkRemoval } from '../src/application/projectCalendarLinks.ts';
import { queueProjectCalendarAddition, queueProjectCalendarLink, savedProjectCalendarLinks, syncProjectCalendarLinks } from '../src/platform/projectCalendarLinkJournal.ts';

const id = '60000000-0000-4000-8000-000000000001';
const entry = createLinkAddition('p1', {
  source: { kind: 'caldav', key: 'calendar-key' }, uid: 'meeting@example.invalid', occurrence: null,
  snapshot: { title: 'Review', calendar: 'Work', start: '2027-01-19T10:00:00Z', end: '2027-01-19T11:00:00Z',
    checkedAt: '2027-01-10T09:00:00Z', state: 'confirmed' },
}, [], id);

function localJournal() {
  let head = null;
  return {
    read: async () => head,
    async compareAndWrite(revision, next) {
      if ((head?.revision ?? null) !== revision) return false;
      head = next;
      return true;
    },
  };
}

test('calendar link operations wait for the durable project ID and do not cross collection switches', async () => {
  const journal = localJournal();
  const writes = [];
  const transport = {
    list: async () => ({ status: 200, ids: [], complete: true }),
    read: async () => ({ status: 404 }),
    async create(id, text) { writes.push({ id, text }); return { status: 201 }; },
  };
  await queueProjectCalendarLink('collection a', entry, journal);
  const other = await syncProjectCalendarLinks('collection b', transport, async () => true, journal);
  assert.equal(other.links.length, 0);
  const waiting = await syncProjectCalendarLinks('collection a', transport, async () => false, journal);
  assert.equal(waiting.pending, 1);
  assert.deepEqual(writes, []);

  const saved = await syncProjectCalendarLinks('collection a', transport, async (project) => project === 'p1', journal);
  assert.equal(saved.pending, 0);
  assert.deepEqual(writes, [{ id, text: entry.text }]);
  assert.equal((await savedProjectCalendarLinks('collection a', journal)).links[0].snapshot.title, 'Review');
});

test('an exact read acknowledges a pending create and later an empty listing keeps the known link', async () => {
  const journal = localJournal();
  await queueProjectCalendarLink('collection a', entry, journal);
  const received = await syncProjectCalendarLinks('collection a', {
    list: async () => ({ status: 200, ids: [id], complete: true }),
    read: async () => ({ status: 200, text: entry.text }),
    create: async () => { throw new Error('Already committed'); },
  }, async () => true, journal);
  assert.equal(received.pending, 0);
  assert.equal(received.links.length, 1);

  const unavailable = await syncProjectCalendarLinks('collection a', {
    list: async () => ({ status: 200, ids: [], complete: true }),
    read: async () => ({ status: 404 }),
    create: async () => { throw new Error('History is unavailable'); },
  }, async () => true, journal);
  assert.equal(unavailable.incomplete, true);
  assert.equal(unavailable.links.length, 1);
});

test('simultaneous project drops add one link and its Undo leaves a separately added link', async () => {
  const journal = localJournal();
  const add = () => queueProjectCalendarAddition('collection a', 'p1', entry.operation.add, journal);
  const results = await Promise.all([add(), add()]);
  const added = results.flatMap(({ additionId }) => additionId ?? []);
  assert.equal(added.length, 1);
  const state = await savedProjectCalendarLinks('collection a', journal);
  assert.equal(state.pending, 1);
  assert.deepEqual(state.links[0].additions, added);

  await queueProjectCalendarLink('collection a', entry, journal);
  const removal = createLinkRemoval({ project: 'p1', additions: added });
  const result = await queueProjectCalendarLink('collection a', removal, journal);
  assert.deepEqual(result.links[0].additions, [id]);
});

test('a project link stays in its original collection while that collection changes during sync', { timeout: 5000 }, async () => {
  const journal = localJournal();
  const listingStarted = Promise.withResolvers();
  const releaseListing = Promise.withResolvers();
  const firstWrites = [];
  const secondWrites = [];
  const listing = { status: 200, ids: [], complete: true };
  const transport = (writes, list) => ({
    list,
    read: async () => ({ status: 404 }),
    async create(id, text) { writes.push({ id, text }); return { status: 201 }; },
  });
  await queueProjectCalendarLink('collection a', entry, journal);
  const first = syncProjectCalendarLinks('collection a', transport(firstWrites, async () => {
    listingStarted.resolve();
    return releaseListing.promise;
  }), async () => true, journal);
  try {
    await listingStarted.promise;
    const second = await syncProjectCalendarLinks('collection b', transport(secondWrites, async () => listing),
      async () => true, journal);
    assert.deepEqual(second.links, []);
    assert.deepEqual(secondWrites, []);
    assert.equal((await savedProjectCalendarLinks('collection a', journal)).pending, 1);
  } finally { releaseListing.resolve(listing); }
  assert.equal((await first).pending, 0);
  assert.deepEqual(firstWrites, [{ id: entry.id, text: entry.text }]);
  assert.deepEqual((await savedProjectCalendarLinks('collection b', journal)).links, []);
});
