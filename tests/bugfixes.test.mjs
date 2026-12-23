// SPDX-License-Identifier: MIT
// Regression tests for the BUG_FIX_BACKLOG findings (BF-xx).
import assert from 'node:assert/strict';
import test from 'node:test';
import { draftActionContexts, draftRecordLine, FieldError, fieldValue, saveRecord } from '../src/application/recordEditor.ts';
import { archiveClosedRecord, closeRecord, closureImpact } from '../src/application/recordLifecycle.ts';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';
import { parseRecord } from '../src/core/parser/parseDocument.ts';
import { actionViews } from '../src/core/rules/nextActions.ts';
import { newRecordId } from '../src/core/rules/relationships.ts';
import { usesPublishedCoreV010 } from './coreRelease.mjs';

const today = '2026-12-12';
const find = (collection, description) => readRecords(collection).find(({ record }) => record.description === description);

test('BF-01: times and bare links stay in the description and explicit metadata survives edits', () => {
  for (const [raw, description] of [
    ['2026-12-12 Ραντεβού γιατρός 10:30 @phone', 'Ραντεβού γιατρός 10:30'],
    ['Pay 4:00 at 16:45', 'Pay 4:00 at 16:45'],
    ['Read https://example.org/a:b HTTP://x', 'Read https://example.org/a:b HTTP://x'],
    ['Weird :x x: 1a:b', 'Weird :x x: 1a:b'],
  ]) {
    const record = parseRecord(raw);
    assert.equal(record.description, description, raw);
    assert.deepEqual(record.metadata, [], raw);
  }
  const record = parseRecord('Task due:2026-12-20 t:2026-12-19 url:https://a:8080/x note:x my_key-2:v');
  assert.deepEqual(record.metadata.map(({ key }) => key), ['due', 't', 'url', 'note', 'my_key-2']);
  assert.equal(record.metadata[2].value, 'https://a:8080/x');
  assert.equal(record.description, 'Task');
  // Under the agreed key rule, a word such as Re:x is metadata; the lists show unknown fields.
  assert.deepEqual(parseRecord('Answer Re:λογαριασμός').metadata, [{ key: 'Re', value: 'λογαριασμός' }]);
  const imported = 'Task due:2026-12-20 προθεσμία:αύριο my_key-2:v';
  assert.equal(draftRecordLine(imported, parseRecord(imported).description, { due: '2026-12-21' }),
    'Task due:2026-12-21 προθεσμία:αύριο my_key-2:v');
});

test('BF-01: the structured editor saves a description with a time', () => {
  const base = { ...emptyCollection() };
  const raw = draftRecordLine('', 'Ραντεβού γιατρός 10:30', {}, today);
  assert.equal(raw, '2026-12-12 Ραντεβού γιατρός 10:30');
  const saved = saveRecord(base, { destination: 'todo.txt', raw });
  assert.equal(saved['todo.txt'], '2026-12-12 Ραντεβού γιατρός 10:30');
});

test('BF-02: editing keeps the position of every tag and field', () => {
  const original = '2026-12-10 Call @phone about +kitchen tiles due:2026-12-20 note:x';
  assert.equal(draftRecordLine(original, 'Call about tiles today', {}),
    '2026-12-10 Call @phone about +kitchen tiles due:2026-12-20 note:x today');
  assert.equal(draftRecordLine(original, 'Call about tiles', { due: '2026-12-21' }),
    '2026-12-10 Call @phone about +kitchen tiles due:2026-12-21 note:x');
  assert.equal(draftRecordLine(original, 'Call Maria about tiles', { projects: 'kitchen home' }),
    '2026-12-10 Call @phone Maria about +kitchen +home tiles due:2026-12-20 note:x');
  assert.equal(draftRecordLine(original, 'Call about tiles', { contexts: '' }),
    '2026-12-10 Call about +kitchen tiles due:2026-12-20 note:x');
  // Duplicate single-value fields: the first one changes, the second stays. Start and due dates are the exception
  // (tests/unclearDates.test.mjs).
  assert.equal(draftRecordLine('Task est:10m x:1 est:20m', 'Task', { est: '15m' }),
    'Task est:15m x:1 est:20m');
  assert.throws(() => draftRecordLine('', 'Call +kitchen', {}, today), (error) => error instanceof FieldError && error.field === 'description');
});

test('BF-04: saving finds the record after a sync moved it to another line', () => {
  const base = { ...emptyCollection(), 'todo.txt': 'First\nEdit me @home\n' };
  const source = find(base, 'Edit me');
  const synced = { ...base, 'todo.txt': 'Added elsewhere\nFirst\nEdit me @home\n' };
  const saved = saveRecord(synced, { source, destination: 'todo.txt', raw: draftRecordLine(source.raw, 'Edited', {}) });
  assert.equal(saved['todo.txt'], 'Added elsewhere\nFirst\nEdited @home\n');
  const changed = { ...base, 'todo.txt': 'First\nEdit me @office\n' };
  assert.throws(() => saveRecord(changed, { source, destination: 'todo.txt', raw: 'Edited @home' }), /changed on another device/u);
  const twice = { ...base, 'todo.txt': 'First\nOther\nEdit me @home\nEdit me @home\n' };
  assert.throws(() => saveRecord(twice, { source, destination: 'todo.txt', raw: 'Edited @home' }), /changed on another device/u);
});

test('BF-04: completing works after the line moved', () => {
  const base = { ...emptyCollection(), 'todo.txt': 'Done soon\n' };
  const source = find(base, 'Done soon');
  const synced = { ...base, 'todo.txt': 'New line\nDone soon\n' };
  const closed = closeRecord(synced, source, { outcome: 'completed', date: today });
  assert.equal(closed['todo.txt'], 'New line\n');
});

test('BF-05: a parent that waits for its own subtask does not block the subtask', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Release id:t10 after:t11\nQA check parent:t10 id:t11\n' };
  const views = actionViews(readRecords(collection), today);
  const reasons = Object.fromEntries(views.all.map((row) => [row.record.description, row.reason]));
  assert.equal(reasons['QA check'], undefined);
  assert.match(reasons.Release, /QA check|Open subtasks/u);
  assert.deepEqual(views.next.map((row) => row.record.description), ['QA check']);
});

test('BF-05: a closed or missing parent leaves the subtask available with a warning', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'x 2026-12-11 Parent id:t1\nChild parent:t1\nOrphan parent:t2\n',
  };
  const views = actionViews(readRecords(collection), today);
  assert.deepEqual(views.next.map((row) => row.record.description), ['Child', 'Orphan']);
  assert.ok(views.all.every((row) => row.warning?.startsWith('Parent action not open')));
});

test('BF-05: a parent prerequisite outside the family still blocks the subtask', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Buy id:t1\nBuild id:t2 after:t1\nPaint parent:t2\n' };
  const views = actionViews(readRecords(collection), today);
  assert.deepEqual(views.next.map((row) => row.record.description), ['Buy']);
});

test('BF-09: who: stores spaces as underscores and links as %20', () => {
  const raw = draftRecordLine('', 'Receive quote', { who: 'Maria Papadopoulou' }, today);
  assert.equal(raw, '2026-12-12 Receive quote who:Maria_Papadopoulou');
  assert.equal(fieldValue(parseRecord(raw), 'who'), 'Maria Papadopoulou');
  const ref = draftRecordLine('Manual', 'Manual', { file: 'C:/My Docs/a.pdf\nb.txt', url: 'https://example.org/a b' });
  assert.equal(ref, 'Manual file:C:/My%20Docs/a.pdf file:b.txt url:https://example.org/a%20b');
  assert.equal(fieldValue(parseRecord(ref), 'file'), 'C:/My Docs/a.pdf\nb.txt');
});

test('BF-10: unsupported repeats complete without a next occurrence', () => {
  for (const raw of ['Pay rent rec:+1m', 'Odd rec:3x', 'Business rec:1b']) {
    const base = { ...emptyCollection(), 'todo.txt': `${raw}\n` };
    const row = readRecords(base)[0];
    assert.match(closureImpact(base, row).recurrenceWarning, /No next occurrence/u);
    const closed = closeRecord(base, row, { outcome: 'completed', date: today });
    assert.equal(closed['todo.txt'], '');
    assert.match(closed['done.txt'], new RegExp(`^x ${today} ${raw.replace('+', '\\+')}$`, 'u'));
  }
  const family = { ...emptyCollection(), 'todo.txt': 'Parent id:t1\nChild parent:t1 rec:1w\n' };
  const closed = closeRecord(family, find(family, 'Child'), { outcome: 'completed', date: today });
  assert.equal(closed['todo.txt'], usesPublishedCoreV010 ? 'Parent id:t1\n'
    : 'Parent id:t1\n2026-12-12 Child parent:t1 rec:1w t:2026-12-19\n');
  // A supported repeat still creates the next occurrence.
  const weekly = { ...emptyCollection(), 'todo.txt': 'Water plants rec:1w\n' };
  assert.equal(closeRecord(weekly, readRecords(weekly)[0], { outcome: 'completed', date: today })['todo.txt'],
    '2026-12-12 Water plants rec:1w t:2026-12-19');
});

test('BF-12: a closed line in any list is archived with from:', () => {
  const base = { ...emptyCollection(), 'waitingfor.txt': 'x 2026-12-11 Receive charger\nOpen item\n' };
  const row = readRecords(base)[0];
  const archived = archiveClosedRecord(base, row);
  assert.equal(archived['waitingfor.txt'], 'Open item\n');
  assert.equal(archived['done.txt'], 'x 2026-12-11 Receive charger from:waitingfor');
});

test('BF-29: generated IDs remain unique and survive a record round trip', () => {
  const taken = new Set();
  for (let index = 0; index < 2000; index += 1) {
    const id = newRecordId((candidate) => taken.has(candidate));
    assert.deepEqual(parseRecord(`Task id:${id}`).metadata, [{ key: 'id', value: id }]);
    assert.ok(!taken.has(id));
    taken.add(id);
  }
});

test('BF-08: contexts.txt keeps energy tags, notes and CRLF, and adds one line', async () => {
  const { updateContextsText } = await import('../src/sync/webdav/contexts.ts');
  const text = '@home\r\n@lowenergy\r\nnotes for me\r\n\r\n@phone';
  assert.equal(updateContextsText(text, ['office'], new Set()), '@home\r\n@lowenergy\r\nnotes for me\r\n\r\n@phone\r\n@office\r\n');
  assert.equal(updateContextsText(text, [], new Set(['home'])), '@lowenergy\r\nnotes for me\r\n\r\n@phone');
  assert.equal(updateContextsText('', ['a'], new Set()), '@a\n');
});

test('BF-24: a leading priority in Quick Capture is stored as priority', async () => {
  const { captureInInbox } = await import('../src/application/inboxFlow.ts');
  const captured = captureInInbox(emptyCollection(), '(A) Call the bank', today);
  assert.equal(captured['inbox.txt'], '(A) 2026-12-12 Call the bank');
  assert.equal(readRecords(captured)[0].record.priority, 'A');
});

test('DS-FORM-02: energy and relationship problems name their field', () => {
  assert.throws(() => draftActionContexts([], '@lowenergy', undefined),
    (error) => error instanceof FieldError && error.field === 'contexts');
  const base = { ...emptyCollection(), 'todo.txt': 'First id:1\nSecond after:1 id:2' };
  const action = readRecords(base).find(({ raw }) => raw.startsWith('First'));
  assert.throws(() => saveRecord(base, { source: action, destination: 'todo.txt', raw: `${action.raw} after:2` }),
    (error) => error instanceof FieldError && error.field === 'after');
});

test('BF-39: CalDAV discovery follows another host of the same domain only over HTTPS', async () => {
  const { sameCalDavSite } = await import('../src/sync/caldav/discovery.ts');
  const site = (a, b) => sameCalDavSite(new URL(a), new URL(b));
  assert.equal(site('https://p12-caldav.icloud.com:443/1/', 'https://caldav.icloud.com/'), true);
  assert.equal(site('https://evil.example.com/', 'https://caldav.icloud.com/'), false);
  assert.equal(site('http://p12-caldav.icloud.com/', 'https://caldav.icloud.com/'), false);
  assert.equal(site('https://p12-caldav.icloud.com:8443/', 'https://caldav.icloud.com/'), false);
  assert.equal(site('https://10.0.0.2/', 'https://10.0.0.1/'), false);
});
