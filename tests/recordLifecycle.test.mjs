// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveClosedList, archiveClosedRecord, canReopenAsDuplicate, canRestoreAsDuplicate, closeRecord,
  closeRecordChange, closureImpact, deleteRecord, deletionImpact, reopenClosedRecord, restoreRecord, retainOccurrenceProof,
  sortArchiveText,
} from '../src/application/recordLifecycle.ts';
import { replaceFileLink } from '../src/application/attachments.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';

const today = '2026-12-11';

function item(collection, description) {
  return readRecords(collection).find(({ record }) => record.description === description);
}

function finish(collection, description, outcome = 'completed', options = {}) {
  return closeRecord(collection, item(collection, description), { outcome, date: today, ...options });
}

function available(collection) {
  return actionViews(readRecords(collection), today).next.map(({ record }) => record.description);
}

test('sorting done.txt moves raw lines by closure date and keeps undated slots and line endings', () => {
  const later = 'x (A) 2026-12-12 2022-01-01  Έλεγχος +trip @desk id:t8  ';
  const earlier = 'x 2026-02-11 2026-02-10 Quote status:cancelled from:waitingfor extra:value';
  const sameDay = 'x 2026-02-11\tReceipt file:files/receipt.pdf';
  const fixed = '# Notes\n\rx 2026-02-30 Bad date\r\n2026-01-01 Open line\nx Undated\r';
  const before = '\uFEFF' + later + '\r\n' + fixed + earlier + '\n' + sameDay + '\r' + sameDay;
  const sorted = '\uFEFF' + earlier + '\r\n' + fixed + sameDay + '\n' + sameDay + '\r' + later;
  assert.equal(sortArchiveText(before), sorted);
  for (const text of ['', '\uFEFF', 'x no date\n', '# archive\r\n', sorted, sorted + '\r\n']) {
    assert.equal(sortArchiveText(text), text);
  }
});

test('sorting the entire archive updates line references and rejects stale attachment targets', () => {
  const middle = 'x 2026-12-10 Middle\n'.repeat(60);
  const first = 'x 2026-12-20 Later file:files/a.txt';
  const last = 'x 2026-11-29 Earlier file:files/b.txt';
  const before = { ...emptyCollection(), 'done.txt': first + '\n' + middle + last };
  const old = item(before, 'Later');
  const sorted = { ...before, 'done.txt': sortArchiveText(before['done.txt']) };
  assert.equal(sorted['done.txt'], last + '\n' + middle + first);
  assert.throws(() => replaceFileLink(sorted, old, 0, null), /link changed/u);
  assert.equal(item(sorted, 'Later').line, 61);
  assert.equal(replaceFileLink(sorted, item(sorted, 'Later'), 0, null)['done.txt'],
    last + '\n' + middle + 'x 2026-12-20 Later');
});

test('ordinary archiving appends and a later explicit sort preserves recurring restore proof', () => {
  const archive = 'x 2026-12-20 Existing item\n';
  const base = { ...emptyCollection(), 'todo.txt': '2026-12-09 Inspect room id:t1 rec:1d\n', 'done.txt': archive };
  const closed = closeRecordChange(base, item(base, 'Inspect room'), {
    outcome: 'completed', date: today, archiveCompleted: true,
  });
  const appended = closed.collection['done.txt'];
  assert.ok(appended.startsWith(archive));
  const sorted = sortArchiveText(appended);
  assert.ok(sorted.endsWith(archive));
  for (const text of [sorted, appended]) {
    const collection = { ...closed.collection, 'done.txt': text };
    const records = readRecords(collection);
    assert.ok(retainOccurrenceProof(records, closed.proof));
    const restored = restoreRecord(collection, records.find(row => row.raw === closed.proof.archived), { proof: closed.proof });
    assert.equal(restored['done.txt'], archive);
    assert.equal(readRecords(restored).filter(row => row.record.description === 'Inspect room').length, 1);
  }
  const ambiguous = { ...closed.collection, 'done.txt': sorted + closed.proof.archived + '\n' };
  assert.equal(retainOccurrenceProof(readRecords(ambiguous), closed.proof), false);
});

test('completes in the original list, archives the closed list once and retains the recurring proof', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': '\uFEFF(A) 2026-12-09 Inspect room id:t1 rec:1d\r\nMove chair parent:t1\r\nWork follows after:t1\r\n',
    'waitingfor.txt': 'x 2026-12-08 Unrelated waiting item\n',
    'done.txt': 'x 2026-12-08 Unrelated archive\r\n',
  };
  const closed = closeRecordChange(base, item(base, 'Inspect room'), { outcome: 'completed', date: today, descendants: 'complete' });
  const records = readRecords(closed.collection);
  assert.equal(closed.collection['done.txt'], base['done.txt']);
  assert.equal(closed.collection['waitingfor.txt'], base['waitingfor.txt']);
  assert.equal(records.filter(({ file, record }) => file === 'todo.txt' && record.status === 'completed').length, 2);
  assert.equal(records.filter(({ record }) => record.description === 'Inspect room' && record.status === 'open').length, 1);
  assert.ok(retainOccurrenceProof(records, closed.proof));
  assert.ok(available(closed.collection).includes('Work follows'));

  const archived = archiveClosedList(closed.collection, 'todo.txt');
  assert.equal(archived.count, 2);
  assert.equal(archiveClosedList(archived.collection, 'todo.txt').count, 0);
  assert.match(archived.collection['todo.txt'], /^\uFEFFWork follows after:t1\r\n/u);
  assert.ok(retainOccurrenceProof(readRecords(archived.collection), closed.proof));
  assert.equal(archived.collection['waitingfor.txt'], base['waitingfor.txt']);
});

test('reopens in the source and only removes a verified unmodified successor', () => {
  const base = { ...emptyCollection(), 'todo.txt': '(A) 2026-12-09 Inspect room id:t1 rec:1d\n' };
  const closed = closeRecordChange(base, item(base, 'Inspect room'), { outcome: 'completed', date: today });
  const completed = readRecords(closed.collection).find(({ record }) => record.status === 'completed');
  assert.ok(canReopenAsDuplicate(completed));
  const reopened = reopenClosedRecord(closed.collection, completed, { proof: closed.proof });
  assert.equal(readRecords(reopened).length, 1);
  assert.equal(item(reopened, 'Inspect room').raw, '(A) 2026-12-09 Inspect room id:t1 rec:1d');
  assert.equal(reopened['done.txt'], base['done.txt']);

  const modified = { ...closed.collection, 'todo.txt': closed.collection['todo.txt'].replace(closed.proof.next[0], 'Inspect hall rec:1d') };
  assert.throws(() => reopenClosedRecord(modified, completed, { proof: closed.proof }), /second recurrence/u);
  const duplicate = reopenClosedRecord(modified, completed, { duplicateOn: today });
  assert.ok(duplicate['todo.txt'].startsWith(modified['todo.txt']));
  assert.match(duplicate['todo.txt'], /\(A\) 2026-12-11 Inspect room\n$/u);
  assert.equal(duplicate['done.txt'], base['done.txt']);
});

test('retains the source of a completed Waiting For item through a later list archive', () => {
  const base = { ...emptyCollection(), 'waitingfor.txt': '2026-12-04 Receive charger from:projects\r\n' };
  const { collection } = closeRecordChange(base, item(base, 'Receive charger'), { outcome: 'completed', date: today });
  assert.equal(collection['waitingfor.txt'], 'x 2026-12-11 2026-12-04 Receive charger\r\n');
  const archived = archiveClosedList(collection, 'waitingfor.txt');
  assert.equal(archived.count, 1);
  assert.match(archived.collection['done.txt'], /Receive charger from:waitingfor$/u);
  const reopened = restoreRecord(archived.collection, item(archived.collection, 'Receive charger'));
  assert.equal(reopened['waitingfor.txt'], '2026-12-04 Receive charger');
});

test('completes a repeat without a successor when a projected date is out of range', () => {
  const examples = [
    { source: 'Long interval rec:9007199254740991d\n', title: 'Long interval', name: 'rec:9007199254740991d' },
    { source: 'End of year due:9999-12-31 rec:+1d\n', title: 'End of year', name: 'rec:+1d' },
  ];
  for (const { source, title, name } of examples) {
    const collection = { ...emptyCollection(), 'todo.txt': source };
    const selected = item(collection, title);
    assert.match(closureImpact(collection, selected, today).recurrenceWarning, /No next occurrence/u);
    const closed = finish(collection, title);
    assert.equal(closed['todo.txt'], '');
    assert.ok(closed['done.txt'].includes(name));
    assert.equal(item(closed, title).record.status, 'completed');
  }
});

test('completes and restores a prerequisite with its original ID, priority and dates', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': '(A) 2026-12-09 Buy groceries  @shop id:t1 custom:a:b\r\nCook dinner after:t1\n',
    'done.txt': 'x 2026-12-08 Unrelated  archive\r\n',
  };
  assert.deepEqual(available(collection), ['Buy groceries']);
  const closed = finish(collection, 'Buy groceries');
  assert.equal(closed['todo.txt'], 'Cook dinner after:t1\n');
  const archived = 'x (A) 2026-12-11 2026-12-09 Buy groceries  @shop id:t1 custom:a:b';
  assert.equal(closed['done.txt'], `x 2026-12-08 Unrelated  archive\r\n${archived}\r\n`);
  assert.deepEqual(available(closed), ['Cook dinner']);
  const restored = restoreRecord(closed, item(closed, 'Buy groceries'));
  assert.equal(restored['todo.txt'], 'Cook dinner after:t1\n(A) 2026-12-09 Buy groceries  @shop id:t1 custom:a:b\n');
  assert.deepEqual(available(restored), ['Buy groceries']);
  assert.equal(restored['done.txt'], collection['done.txt']);
});

test('cancelling a prerequisite leaves its dependent blocked and resolving Waiting For preserves its source', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Buy groceries id:t1\nCook dinner after:t1',
    'waitingfor.txt': '2026-12-10 Receive quote who:Anna +home',
  };
  const cancelled = finish(collection, 'Buy groceries', 'cancelled');
  assert.match(cancelled['done.txt'], /id:t1 status:cancelled/u);
  assert.deepEqual(available(cancelled), []);
  assert.throws(() => finish(cancelled, 'Cook dinner'), /Cancelled prerequisite/u);
  const resolved = finish(cancelled, 'Receive quote');
  assert.equal(resolved['waitingfor.txt'], '');
  assert.match(resolved['done.txt'], /x 2026-12-11 2026-12-10 Receive quote who:Anna \+home from:waitingfor/u);
  const restored = restoreRecord(resolved, item(resolved, 'Receive quote'));
  assert.equal(restored['waitingfor.txt'], collection['waitingfor.txt']);
});

test('requires a project prerequisite before completing its dependent action and inherited subtasks', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Permit approved +permit id:p1',
    'todo.txt': 'Build shed id:t1 after:p1\nCut timber parent:t1',
  };
  assert.throws(() => finish(collection, 'Build shed', 'completed', { descendants: 'complete' }), /Blocked by “Permit approved” \(in Projects\)/u);
  assert.throws(() => finish(collection, 'Cut timber'), /Blocked by “Permit approved” \(in Projects\)/u);
  assert.match(finish(collection, 'Cut timber', 'cancelled')['done.txt'], /Cut timber.*status:cancelled/u);
  const permitted = finish(collection, 'Permit approved');
  const completed = finish(permitted, 'Build shed', 'completed', { descendants: 'complete' });
  assert.match(completed['done.txt'], /Cut timber/u);
  assert.equal(completed['todo.txt'], '');
});

test('bulk completion cannot close a subtask while its sibling prerequisite is still open', () => {
  const collection = {
    ...emptyCollection(), 'todo.txt': 'Root id:t1\nStep 2 parent:t1 after:t3\nStep 3 parent:t1 id:t3',
  };
  const parent = item(collection, 'Root');
  assert.equal(closureImpact(collection, parent).blockedDescendant, 'Step 2 · Blocked by “Step 3”');
  assert.throws(() => finish(collection, 'Root', 'completed', { descendants: 'complete' }), /Step 2: Blocked by “Step 3”/u);
  assert.equal(collection['done.txt'], '');
  const prerequisiteDone = finish(collection, 'Step 3');
  assert.equal(closureImpact(prerequisiteDone, item(prerequisiteDone, 'Root')).blockedDescendant, undefined);
  assert.match(finish(prerequisiteDone, 'Root', 'completed', { descendants: 'complete' })['done.txt'], /Step 2/u);
});

test('cancelling a prerequisite says how many open records still wait for it', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Buy paint id:paint\nPaint wall after:paint\nHang shelf after:wall,paint\nOther task\n',
    'done.txt': 'x 2026-12-01 Old step after:paint\n',
  };
  assert.equal(closureImpact(collection, item(collection, 'Buy paint')).dependents, 2);
  assert.equal(closureImpact(collection, item(collection, 'Other task')).dependents, 0);
  const tree = { ...emptyCollection(), 'todo.txt': 'Root id:t1\nStep id:t2 parent:t1\nCheck after:t2\nInside parent:t1 after:t2\n' };
  assert.equal(closureImpact(tree, item(tree, 'Root')).dependents, 1, 'subtasks cancelled together are not counted');
});

test('requires a choice for unfinished descendants and never re-closes archived children', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Parent id:t1\nChild id:t2 parent:t1\nGrandchild parent:t2\nCheck after:t2\n',
    'done.txt': 'x 2026-12-01 Finished child id:t3 parent:t1\n',
  };
  assert.equal(closureImpact(collection, item(collection, 'Parent')).descendants, 2);
  assert.throws(() => finish(collection, 'Parent'), /Choose how/u);
  assert.throws(() => finish(collection, 'Parent', 'cancelled', { descendants: 'complete' }), /Choose how/u);
  const all = finish(collection, 'Parent', 'completed', { descendants: 'complete' });
  assert.deepEqual(available(all), ['Check']);
  assert.equal(item(all, 'Child').record.status, 'completed');
  assert.equal(item(all, 'Finished child').raw, 'x 2026-12-01 Finished child id:t3 parent:t1');
  const mixed = finish(collection, 'Parent', 'completed', { descendants: 'cancel' });
  assert.equal(item(mixed, 'Parent').record.status, 'completed');
  assert.equal(item(mixed, 'Grandchild').record.status, 'cancelled');
  assert.deepEqual(available(mixed), []);
  const cancelled = finish(collection, 'Parent', 'cancelled', { descendants: 'cancel' });
  assert.equal(item(cancelled, 'Parent').record.status, 'cancelled');
  assert.equal(item(cancelled, 'Child').record.status, 'cancelled');
  assert.throws(() => restoreRecord(cancelled, item(cancelled, 'Child')), /parent action first/u);
  const parentRestored = restoreRecord(cancelled, item(cancelled, 'Parent'));
  const both = restoreRecord(parentRestored, item(parentRestored, 'Child'));
  assert.match(both['todo.txt'], /Child id:t2 parent:t1/u);
});

test('closes projects with exclusive-item cancellation and retains shared action memberships', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Kitchen updated +kitchen id:p1\r\nGarden +garden\r\n',
    'todo.txt': 'Kitchen task +kitchen\nShared  +garden +kitchen custom:v\nParty after:p1\n',
    'waitingfor.txt': 'Receive quote +kitchen who:Anna\n',
  };
  const closed = finish(collection, 'Kitchen updated', 'completed', { cancelExclusive: true });
  assert.equal(closed['projects.txt'], 'Garden +garden\r\n');
  // BF-11: open records keep the tag of a closed project.
  assert.equal(closed['todo.txt'], 'Shared  +garden +kitchen custom:v\nParty after:p1\n');
  assert.equal(item(closed, 'Kitchen task').record.status, 'cancelled');
  assert.match(item(closed, 'Receive quote').raw, /\+kitchen who:Anna status:cancelled from:waitingfor$/u);
  assert.match(item(closed, 'Kitchen updated').raw, /\+kitchen id:p1 from:projects$/u);
  assert.deepEqual(available(closed), ['Shared', 'Party']);
});

test('protects shared descendants when closing a project and avoids losing recurrence state', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Home done +home',
    'todo.txt': 'Parent +home id:t1\nChild +home +other parent:t1\nWater plants rec:1w',
    'done.txt': 'x 2026-11-30 2026-11-01 Old repeat id:old rec:1w pri:B',
  };
  assert.throws(() => finish(collection, 'Home done', 'completed', { cancelExclusive: true }), /outside this project/u);
  assert.match(finish(collection, 'Water plants')['todo.txt'], /Water plants rec:1w t:2026-12-18/u);
  assert.match(finish(collection, 'Water plants', 'cancelled')['done.txt'], /Water plants rec:1w status:cancelled/u);
  const old = item(collection, 'Old repeat');
  assert.equal(canRestoreAsDuplicate(old), true);
  assert.throws(() => restoreRecord(collection, old), /second recurrence/u);
  const duplicated = restoreRecord(collection, old, { duplicateOn: today });
  assert.equal(duplicated['done.txt'], collection['done.txt']);
  const copy = readRecords(duplicated).find(({ file, record }) => file === 'todo.txt' && record.description === 'Old repeat');
  assert.equal(copy.raw, '2026-12-11 Old repeat pri:B');
});

test('deletes only after confirming inbound links and preserves unaffected bytes', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Prep id:t1\r\nDependent  after:t1,other id:d\r\nChild parent:t1\nKeep  this  \n',
    'done.txt': 'x Legacy after:t1\n',
  };
  const target = item(collection, 'Prep');
  assert.deepEqual(deletionImpact(collection, target), { prerequisites: 2, children: 1, projectLinks: 0 });
  assert.throws(() => deleteRecord(collection, target), /Confirm deleting/u);
  const result = deleteRecord(collection, target, true);
  assert.equal(result['todo.txt'], 'Dependent  after:other id:d\r\nChild\nKeep  this  \n');
  assert.equal(result['done.txt'], 'x Legacy\n');
  assert.throws(() => deleteRecord(result, target, true), /has changed/u);
});

test('deletes one archived record with its inbound links and preserves other archive entries', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Next step after:t1,other\r\nChild parent:t1\r\nKeep  this  \r\n',
    'done.txt': 'x 2026-12-10 Archived prerequisite id:t1\r\nx 2026-12-11 An unrelated record status:cancelled\r\n',
  };
  const target = item(collection, 'Archived prerequisite');
  assert.deepEqual(deletionImpact(collection, target), { prerequisites: 1, children: 1, projectLinks: 0 });
  assert.throws(() => deleteRecord(collection, target), /Confirm deleting/u);
  const result = deleteRecord(collection, target, true);
  assert.equal(result['todo.txt'], 'Next step after:other\r\nChild\r\nKeep  this  \r\n');
  assert.equal(result['done.txt'], 'x 2026-12-11 An unrelated record status:cancelled\r\n');
});

test('deleting a project keeps its actions and waiting items without archiving it', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Mistaken project +mistake\nKeep this project +keep\n',
    'todo.txt': 'Shared task +mistake +keep\n',
    'waitingfor.txt': 'Reply from Anna +mistake who:Anna\n',
    'done.txt': 'x Archived task +mistake\n',
  };
  const project = item(collection, 'Mistaken project');
  assert.deepEqual(deletionImpact(collection, project), { prerequisites: 0, children: 0, projectLinks: 1 });
  assert.throws(() => deleteRecord(collection, project), /Confirm deleting/u);
  const result = deleteRecord(collection, project, true);
  assert.equal(result['projects.txt'], 'Keep this project +keep\n');
  assert.equal(result['todo.txt'], 'Shared task +mistake +keep\n');
  assert.equal(result['waitingfor.txt'], 'Reply from Anna who:Anna\n');
  assert.equal(result['done.txt'], collection['done.txt']);
});

test('explicitly archives a legacy closure without rewriting its line', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'x Legacy  id:t1\r\nDependent after:t1\r\n' };
  const result = archiveClosedRecord(collection, item(collection, 'Legacy'));
  assert.equal(result['done.txt'], 'x Legacy  id:t1');
  assert.equal(result['todo.txt'], 'Dependent after:t1\r\n');
  assert.deepEqual(available(result), ['Dependent']);
});

test('rejects restoration that would create a cycle or reuse an ambiguous ID', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Other id:other after:old\n',
    'done.txt': 'x 2026-12-10 Previous id:old after:other',
  };
  assert.throws(() => restoreRecord(collection, item(collection, 'Previous')), /circular relationship/u);
  const duplicate = { ...collection, 'todo.txt': 'Other id:old' };
  assert.throws(() => restoreRecord(duplicate, item(duplicate, 'Previous')), /ambiguous archive ID/u);
  assert.equal(duplicate['done.txt'], collection['done.txt']);
});

test('a missing prerequisite can be removed while existing prerequisites stay', async () => {
  const { removeMissingPrerequisites } = await import('../src/application/recordLifecycle.ts');
  const collection = { ...emptyCollection(), 'todo.txt': 'Step id:t1\nTask after:t2,t1 after:t3' };
  const row = readRecords(collection).find(({ record }) => record.description === 'Task');
  assert.equal(removeMissingPrerequisites(collection, row)['todo.txt'], 'Step id:t1\nTask after:t1');
  const clean = readRecords(collection).find(({ record }) => record.description === 'Step');
  assert.throws(() => removeMissingPrerequisites(collection, clean), /no missing prerequisite/);
});
