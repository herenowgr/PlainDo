// SPDX-License-Identifier: MIT
// Two simulated devices, separate journals and caches, loopback WebDAV/CalDAV server. Synthetic data only.
// Each W/C name is a two-device problem that an earlier version had.
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, day, pair } from './twoDevices/harness.mjs';
import { capture, complete, move, replace, tick } from './twoDevices/operations.mjs';
import { edit, event, occurrences, once, start, summary } from './twoDevices/calendar.mjs';
import { fuzz } from './twoDevices/fuzz.mjs';
import { beginMoveToCalendar, beginMoveToList } from '../src/application/calendarTransfers.ts';
import { calendarSearchEntries, emptyEventDraft } from '../src/calendar/events.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { restoreDeletedList, withoutDeletedLists } from '../src/application/deletedLists.ts';
import { advanceJournal } from '../src/repository/localJournal.ts';
import { calendarEventUrl } from '../src/sync/caldav/events.ts';
import { syncCalendarMove } from '../src/sync/caldav/moves.ts';
import { recordRemovedElsewhere } from '../src/sync/calendarTransfers.ts';
import { conflictCopies, reportConflictCopies } from '../src/sync/conflictCopies.ts';
import { collectionSwitchBlocker } from '../src/sync/webdav/openCollection.ts';
import { syncCustomViews } from '../src/sync/webdav/customViews.ts';

const seed = { 'inbox.txt': 'Alpha id:x\nBeta id:y\n', 'todo.txt': 'One id:1\nTwo id:2\nThree id:3\n' };
const putBy = (device, name) => (entry) => entry.device === device && entry.method === 'PUT' && entry.name === name;
const clean = (...devices) => devices.forEach((device) => assert.deepEqual(device.status(), { pending: 0, conflict: undefined, uncertain: undefined }));
function run(name, options, setup, body) {
  test(name, options, async (t) => { const env = await setup(); t.after(() => env.server.close()); await body(env); });
}
const lists = (value = seed, options) => () => pair(value, options);

// Rule 1: conditional writes
run('every list write carries If-Match or If-None-Match, and a 412 is re-read and merged', {}, lists(), async ({ server, a, b }) => {
  await a.edit(capture('From A')); await b.edit(capture('From B'));
  once({ server }, putBy('A', 'inbox.txt'), async () => { await b.sync(); });
  await a.sync(); await b.sync();
  const puts = server.log.filter(({ method, name }) => method === 'PUT' && name === 'inbox.txt');
  assert.ok(puts.every(({ ifMatch, ifNoneMatch }) => ifMatch || ifNoneMatch));
  assert.deepEqual(puts.map(({ device, status }) => `${device} ${status}`), ['B 204', 'A 412', 'A 204']);
  assert.match(server.text('inbox.txt'), /From B[\s\S]*From A/u); clean(a, b);
});
run('W1 server that ignores If-Match: the other device\'s capture must not disappear', {}, lists(seed, { ignoreConditions: true }), async ({ server, a, b }) => {
  await a.edit(capture('From A')); await b.edit(capture('From B'));
  once({ server }, putBy('A', 'inbox.txt'), async () => { await b.sync(); });
  await a.trySync(); await b.trySync();
  assert.match(server.text('inbox.txt') + b.read().snapshot.collection['inbox.txt'], /From B/u);
});

// Rule 2: merge per record
run('W3 edits to different records merge when the other device changed records on both sides', {}, lists(), async ({ a, b }) => {
  await b.edit(replace('todo.txt', 'One', 'One B')); await b.edit(replace('todo.txt', 'Three', 'Three B')); await a.edit(replace('todo.txt', 'Two', 'Two A'));
  await b.sync(); await a.sync(); clean(a, b);
});
run('W4 the same tickler activated by both devices does not need review', {}, lists({ 'ticklers.txt': `Renew t:${day}\n` }), async ({ a, b }) => {
  await a.edit(tick, 'activateTicklers'); await b.edit(tick, 'activateTicklers'); await b.sync(); await a.sync(); clean(a, b);
});
run('a protected ticklers.txt keeps the activation on the device and out of the Inbox file until it can be written', {}, lists({ 'ticklers.txt': `Renew t:${day}\n` }), async ({ server, a }) => {
  const puts = () => server.log.filter(({ method, name }) => method === 'PUT' && ['inbox.txt', 'ticklers.txt'].includes(name)).length;
  const reason = 'Could not write ticklers.txt. Windows denied access.';
  a.transport.checkWritable = async (files) => { if (files.includes('ticklers.txt')) throw new Error(reason); };
  await a.edit(tick, 'activateTicklers');
  assert.equal(await a.trySync(), reason); assert.equal(await a.trySync(), reason);
  assert.equal(puts(), 0); assert.equal(a.status().pending, 1); assert.equal(a.status().conflict, undefined);
  a.transport.checkWritable = undefined; await a.sync(); await a.sync();
  assert.equal(server.text('inbox.txt').split('Renew').length - 1, 1); assert.equal(server.text('ticklers.txt'), ''); clean(a);
});
run('W4 the same recurring action completed on both devices does not need review', {}, lists({ 'todo.txt': `Water due:${day} rec:1d id:w\n` }), async ({ a, b }) => {
  await a.edit(complete('Water')); await b.edit(complete('Water')); await b.sync(); await a.sync(); clean(a, b);
});
run('W5 deleting a record that the other device moved asks or deletes it, and never drops the deletion silently', {}, lists(), async ({ server, a, b }) => {
  await b.edit(move('Alpha')); await a.edit(replace('inbox.txt', 'Alpha id:x\n', '')); await b.sync(); await a.sync();
  assert.ok(a.status().conflict || !server.text('todo.txt').includes('Alpha'));
});

// Rule 3: moves
for (const fault of [423, 'drop-before', 'drop-after']) run(`an interrupted move (${fault}) is replayed once`, {}, lists(), async ({ server, a }) => {
  await a.edit(move('Alpha')); once({ server }, putBy('A', 'inbox.txt'), () => fault);
  assert.ok(await a.trySync()); await a.sync(); clean(a);
  assert.equal([...server.files.values()].map(({ text }) => text).join('').split('id:x').length, 2);
});
for (const fault of [423, 'drop-before', 'drop-after']) run(`W2 an interrupted move (${fault}) finishes after an unrelated edit in the destination`, {}, lists(), async ({ server, a, b }) => {
  await a.edit(move('Alpha')); once({ server }, putBy('A', 'inbox.txt'), () => fault);
  await a.trySync(); await b.sync(); await b.edit(replace('todo.txt', 'One', 'One B')); await b.sync();
  await a.trySync(); await a.trySync(); clean(a);
});
run('W2 a move whose first write got 412 is planned again', {}, lists(), async ({ server, a, b }) => {
  await a.edit(move('Alpha')); await b.edit(replace('todo.txt', 'One', 'One B'));
  once({ server }, putBy('A', 'todo.txt'), async () => { await b.sync(); });
  await a.trySync(); await a.trySync(); clean(a);
});

for (const id of [' id:x', '']) run(`a record that two devices moved to different lists after another change stays in one list (${id ? 'with' : 'without'} id)`, {},
  lists({ 'inbox.txt': `Alpha${id}\nBeta\n`, 'todo.txt': 'One\n' }), async ({ server, a, b }) => {
    await a.edit((c) => ({ ...c, 'inbox.txt': 'Beta\n', 'somedaymaybe.txt': `Alpha${id}\n` })); await b.edit(capture('From B')); await b.edit(move('Alpha'));
    await a.sync(); await b.sync(); await b.trySync(); await a.trySync();
    assert.equal([...server.files.values()].map(({ text }) => text).join('').split('Alpha').length - 1, 1);
    assert.equal(b.status().uncertain, true);
  });
for (const id of [' id:x', '']) run(`the same move made on both devices after another change needs no review (${id ? 'with' : 'without'} id)`, {},
  lists({ 'inbox.txt': `Alpha${id}\nBeta\n`, 'todo.txt': 'One\n' }), async ({ server, a, b }) => {
    await a.edit(move('Alpha')); await b.edit(capture('From B')); await b.edit(move('Alpha'));
    await a.sync(); await b.sync(); await a.sync(); clean(a, b);
    assert.equal(server.text('todo.txt').split('Alpha').length - 1, 1);
  });

// Rule 4: nothing is lost
run('the same field edited on both devices keeps both versions and asks', {}, lists(), async ({ server, a, b }) => {
  await a.edit(replace('todo.txt', 'One', 'Uno')); await b.edit(replace('todo.txt', 'One', 'Ena')); await b.sync(); await a.sync();
  const { conflict } = a.read().webdav;
  assert.match(conflict.local, /Uno/u); assert.match(conflict.server, /Ena/u); assert.match(server.text('todo.txt'), /Ena/u);
});
run('W6 a list missing for a moment keeps its last copy on some device', {}, lists(), async ({ server, a, b }) => {
  server.files.delete('todo.txt'); await a.trySync(); await b.trySync();
  assert.match([server.text('todo.txt'), JSON.stringify(a.read()), JSON.stringify(b.read())].join(''), /Three id:3/u);
});
run('W7 a saved view renamed on both devices keeps both names or asks', {}, lists(), async ({ server, a, b }) => {
  const view = (name) => ({ id: 'v1', name, icon: 'star', color: 'blue', pinned: false, filters: {} });
  const { emptyFilters } = await import('@plaindo/gtdtxt-core/rules/views').then((m) => ({ emptyFilters: m.emptyViewFilters ?? m.emptyFilters ?? {} }));
  const make = (name) => ({ ...view(name), filters: emptyFilters });
  const set = (device, base, name) => device.begin((journal) => advanceJournal(journal, { views: { base, items: [make(name)] } }));
  await set(a, [make('Base')], 'Name A'); await set(b, [make('Base')], 'Name B');
  server.write('.gtd/views.json', JSON.stringify({ version: 1, views: [make('Base')] }));
  await syncCustomViews(b.store, b.transport); await syncCustomViews(a.store, a.transport); await syncCustomViews(b.store, b.transport);
  const all = server.text('.gtd/views.json') + JSON.stringify([a.read().views, b.read().views]);
  assert.match(all, /Name A/u); assert.match(all, /Name B/u);
});
for (const ids of [true, false]) test(`random concurrent sessions with faults lose nothing (${ids ? 'with' : 'without'} IDs)`, async (t) => {
  const result = await fuzz({ rounds: 40, seed: 7, faults: true, ids });
  assert.deepEqual([result.lost, result.duplicates, result.diverged], [[], [], []]);
  t.diagnostic(`${result.conflicts} of ${result.rounds} rounds ended in a conflict, ${result.spurious} without a common record`);
});

// CalDAV
run('event writes are conditional and a 412 keeps both versions', {}, () => start(), async (env) => {
  await edit(env.a, { title: 'A' }); await edit(env.b, { title: 'B' });
  once(env, (e) => e.device === 'A' && e.method === 'PUT', async () => { await env.b.syncEvents(); });
  await env.a.syncEvents();
  const [change] = (await env.a.cacheStore.read()).changes;
  assert.match(change.data, /SUMMARY:A/u); assert.match(change.conflict.server.data, /SUMMARY:B/u); assert.match(summary(env)[0], /SUMMARY:B/u);
  assert.ok(env.server.log.filter(({ method }) => method === 'PUT').every(({ ifMatch }) => ifMatch));
});
for (const fault of [423, 'drop-before', 'drop-after']) run(`an interrupted event write (${fault}) is recovered`, {}, () => start(), async (env) => {
  await edit(env.a, { title: 'A' }); once(env, (e) => e.method === 'PUT', () => fault);
  assert.equal((await env.a.syncEvents()).length, 1); assert.deepEqual(await env.a.syncEvents(), []);
  assert.deepEqual((await env.a.cacheStore.read()).changes, []); assert.match(summary(env)[0], /SUMMARY:A/u);
});
run('an event deleted on one device and edited on the other keeps the edit for review', {}, () => start(), async (env) => {
  await edit(env.a, { title: 'A' }); const source = await event(env.b);
  const { queueCalendarEvent } = await import('../src/sync/caldav/offline.ts');
  await queueCalendarEvent(env.b.cacheStore, env.b.account, { source, data: null });
  await env.b.syncEvents(); await env.a.syncEvents();
  const [change] = (await env.a.cacheStore.read()).changes; assert.equal(change.conflict.server, null); assert.match(change.data, /SUMMARY:A/u);
});
run('C2 different fields of one event merge', {}, () => start(), async (env) => {
  await edit(env.b, { title: 'B' }); await edit(env.a, { location: 'Room A' }); await env.b.syncEvents(); await env.a.syncEvents();
  assert.match(summary(env)[0], /SUMMARY:B/u); assert.match(summary(env)[0], /LOCATION:Room A/u);
});
run('C2 different occurrences of one series merge', {}, () => start({ repeat: 'FREQ=DAILY;COUNT=5' }), async (env) => {
  await edit(env.b, { title: 'B day 2' }, 1); await edit(env.a, { title: 'A day 4' }, 3); await env.b.syncEvents(); await env.a.syncEvents();
  assert.match(summary(env)[0], /B day 2/u); assert.match(summary(env)[0], /A day 4/u);
});
const begin = async (device, file, raw, id, index) => {
  const source = await event(device);
  const chosen = index === undefined ? calendarSearchEntries(source)[0] : occurrences(source)[index];
  await device.begin((journal) => beginMoveToList(journal, device.account, { ...chosen, writable: true }, id, file, raw, {}, [], true));
};
const settle = async (device) => { const errors = new Set(); for (let i = 0; i < 3; i++) { await device.syncLists().catch((e) => errors.add(e.message)); for (const e of await device.advanceTransfers()) errors.add(e); await device.syncEvents(); } return [...errors]; };
run('event to task: an event edited on the other device is not deleted', {}, () => start(), async (env) => {
  await begin(env.a, 'todo.txt', 'Dentist', 'ta'); await edit(env.b, { title: 'Friday' }); await env.b.syncEvents();
  assert.match((await settle(env.a)).join(), /preserved/u); assert.match(summary(env)[0], /Friday/u); assert.match(env.server.text('todo.txt'), /Dentist/u);
});
run('C1 the same event moved to a list on both devices leaves one task or asks', {}, () => start(), async (env) => {
  await begin(env.a, 'todo.txt', 'Dentist', 'ta'); await begin(env.b, 'inbox.txt', 'Dentist', 'tb');
  const errors = [...await settle(env.a), ...await settle(env.b)];
  assert.ok(errors.length || !(env.server.text('todo.txt') && env.server.text('inbox.txt')));
});
run('C1 the same task moved to Calendar on both devices leaves one event or asks', {}, () => start(null, { 'todo.txt': 'Call bank id:cb\n' }), async (env) => {
  for (const [device, id] of [[env.a, 'ea'], [env.b, 'eb']]) await device.begin((j) => beginMoveToCalendar(j, device.account, readRecords(j.snapshot.collection)[0], id, { ...emptyEventDraft(day, env.work), title: 'Call bank', zone: 'UTC' }));
  once(env, (e) => e.device === 'A' && e.method === 'PUT' && e.name.startsWith('/cal/'), async () => { await env.b.advanceTransfers(); });
  const errors = [...await settle(env.a), ...await settle(env.b)];
  assert.ok(errors.length || env.server.events.size === 1);
});
run('C1 the same event moved to another calendar on both devices leaves one event or asks', {}, () => start(), async (env) => {
  const source = await event(env.a);
  const mover = (device, id) => { const target = device.calendars[1].url; const job = { id, title: 'Dentist', source, origin: device.account, target: device.account, destination: { calendar: target, url: calendarEventUrl(target, id), data: source.data } };
    return () => syncCalendarMove(job, device.side, device.side, async (tag) => { job.targetTag = tag; }, async (removing) => { job.removing = removing; }).then(() => undefined, (error) => error.message); };
  let second; once(env, (e) => e.device === 'A' && e.method === 'DELETE', async () => { second = await mover(env.b, 'mb')(); });
  const first = await mover(env.a, 'ma')();
  assert.ok(first || second || env.server.events.size === 1);
});
run('W6 a deleted list comes back from the notice without repeating records that moved', {}, lists(), async ({ server, a, b }) => {
  server.files.delete('todo.txt'); await a.sync(); await b.sync();
  await b.edit((c) => ({ ...c, 'todo.txt': 'New id:n\n', 'reference.txt': 'Two id:2\n' })); await b.sync(); await a.sync();
  assert.deepEqual(a.read().webdav.deletedLists, [{ file: 'todo.txt', text: seed['todo.txt'] }]);
  assert.match(collectionSwitchBlocker(a.read()), /deleted list/u);
  await a.begin((journal) => restoreDeletedList(journal, 'todo.txt'));
  assert.equal(a.read().webdav.deletedLists, undefined); assert.equal(a.read().webdav.notices, undefined);
  await a.sync(); await b.sync(); clean(a, b);
  assert.equal(server.text('todo.txt'), 'One id:1\nThree id:3\nNew id:n\n'); assert.equal(b.read().snapshot.collection['todo.txt'], server.text('todo.txt'));
});
for (const [when, fault] of [['after', 'drop-after'], ['before', 'drop-before']]) {
  run(`W6 a sync interrupted right ${when} the new empty list is created still offers Restore`, {}, lists(), async ({ server, a }) => {
    server.files.delete('todo.txt'); server.hook = (entry) => entry.method === 'PUT' && entry.name === 'todo.txt' ? fault : undefined;
    assert.ok(await a.trySync()); server.hook = undefined;
    assert.deepEqual(a.read().webdav.deletedLists, [{ file: 'todo.txt', text: seed['todo.txt'], creating: true }]);
    assert.equal(a.read().webdav.notices, undefined); assert.equal(withoutDeletedLists(a.read()).webdav.deletedLists.length, 1);
    await a.sync(); await a.sync();
    assert.equal(a.read().webdav.notices.length, 1); assert.deepEqual(a.read().webdav.deletedLists, [{ file: 'todo.txt', text: seed['todo.txt'] }]);
    await a.begin((journal) => restoreDeletedList(journal, 'todo.txt')); await a.sync();
    assert.equal(server.text('todo.txt'), seed['todo.txt']); clean(a);
  });
}
run('W6 a list that came back while its replacement was interrupted needs no Restore', {}, lists(), async ({ server, a }) => {
  server.files.delete('todo.txt'); server.hook = (entry) => entry.method === 'PUT' && entry.name === 'todo.txt' ? 'drop-before' : undefined;
  assert.ok(await a.trySync()); server.hook = undefined; server.write('todo.txt', seed['todo.txt'] + 'Four id:4\n'); await a.sync();
  assert.equal(a.read().webdav.deletedLists, undefined); assert.equal(a.read().webdav.notices, undefined);
  assert.match(a.read().snapshot.collection['todo.txt'], /One id:1[\s\S]*Four/u); clean(a);
});
run('W6 a list deleted again before its notice is answered shows one notice and keeps its copy', {}, lists(), async ({ server, a }) => {
  for (let time = 0; time < 3; time++) { server.files.delete('todo.txt'); await a.sync(); }
  assert.equal(a.read().webdav.notices.length, 1); assert.deepEqual(a.read().webdav.deletedLists, [{ file: 'todo.txt', text: seed['todo.txt'] }]);
  await a.begin((journal) => restoreDeletedList(journal, 'todo.txt')); await a.sync();
  assert.equal(server.text('todo.txt'), seed['todo.txt']); assert.equal(a.read().webdav.notices, undefined);
});
run('W6 a list that is back at the second read is left alone', {}, lists(), async ({ server, a }) => {
  const saved = server.files.get('todo.txt'); server.files.delete('todo.txt');
  once({ server }, ({ method }) => method === 'PROPFIND', () => { server.files.set('todo.txt', saved); });
  await a.sync(); assert.equal(server.files.get('todo.txt'), saved); assert.equal(a.read().webdav.notices, undefined);
});
run('W1 an unsafe server gets no list change, and the change stays on the device', {}, lists(seed, { ignoreConditions: true }), async ({ server, a }) => {
  await a.edit(capture('From A')); assert.match(await a.trySync(), /does not check file versions/u);
  assert.equal(server.text('inbox.txt'), seed['inbox.txt']); assert.equal(a.status().pending, 1);
});
run('an identical capture on both devices still asks', {}, lists(), async ({ a, b }) => {
  await a.edit(capture('Same')); await b.edit(capture('Same')); await b.sync(); await a.sync(); assert.equal(a.status().conflict, 'inbox.txt');
});
for (const line of ['Call bank\n', 'Call bank id:cb\n']) run(`C1 a transfer whose item left the list elsewhere can be stopped (${line.trim()})`, {}, () => start(null, { 'todo.txt': line }), async (env) => {
  await env.a.begin((j) => beginMoveToCalendar(j, env.a.account, readRecords(j.snapshot.collection)[0], 'ea', { ...emptyEventDraft(day, env.work), title: 'Call bank', zone: 'UTC' }));
  await env.a.advanceTransfers(); await env.b.edit(replace('todo.txt', line, '')); await env.b.sync();
  assert.match((await settle(env.a)).join(), /already moved or deleted on another device/u);
  const journal = env.a.read(); assert.equal(recordRemovedElsewhere(journal, journal.calendarTransfers[0]), true);
  await env.a.begin((j) => advanceJournal(j, { calendarTransfers: [] })); await env.a.syncLists(); clean(env.a);
});
for (const fault of ['drop-before', 'drop-after', 503]) run(`C1 this device's own interrupted deletion (${fault}) finishes the move to a list`, {}, () => start(), async (env) => {
  await begin(env.a, 'todo.txt', 'Dentist', 'ta');
  once(env, (e) => e.method === 'DELETE', () => {
    assert.equal(env.server.events.size, 1);
    assert.equal(env.server.text('todo.txt').trim(), 'Dentist');
    return fault;
  });
  await settle(env.a);
  assert.equal(env.server.events.size, 0);
  assert.equal(env.a.read().calendarTransfers.length, 0);
  assert.equal(env.server.text('todo.txt').trim(), 'Dentist');
  const writes = env.server.log.filter(({ method, name, status }) =>
    status >= 200 && status < 300 && (method === 'DELETE' || method === 'PUT' && name === 'todo.txt'));
  assert.deepEqual(writes.map(({ method }) => method), ['PUT', 'DELETE']);
});
run('C1 the same occurrence moved to a list on both devices asks', {}, () => start({ repeat: 'FREQ=DAILY;COUNT=5' }), async (env) => {
  await begin(env.a, 'todo.txt', 'Dentist', 'ta', 1); await begin(env.b, 'inbox.txt', 'Dentist', 'tb', 1);
  assert.deepEqual(await settle(env.a), []); assert.match((await settle(env.b)).join(), /occurrence|series/u);
});
test('W8 second versions from folder sync programs are found, and other files are not', async (t) => {
  const copies = ['todo (conflicted copy 2026-12-21 101010).txt', "inbox (Ann's conflicted copy 2026-12-21).txt", 'todo (1).txt',
    'done.sync-conflict-20261221-101010-ABCDEFG.txt', 'todo-DESKTOP-1A2B3C.txt', 'projects_conflict-20261221-101010.txt'];
  const others = ['todo.txt', 'todo-ideas.txt', 'inbox', 'notes (1).txt', 'files/todo (1).txt', 'plaindo-import-errors.txt', 'reference-books.txt'];
  assert.deepEqual(conflictCopies([...others, ...copies]), [...copies].sort());
  const { server, a } = await pair(seed); t.after(() => server.close());
  await reportConflictCopies(a.store, copies.slice(0, 1)); await reportConflictCopies(a.store, copies.slice(0, 1));
  assert.equal(a.read().webdav.notices.length, 1); await reportConflictCopies(a.store, []); assert.equal(a.read().webdav.conflictCopies, undefined);
});
