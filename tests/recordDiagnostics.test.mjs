// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { dueBeforeStart, invalidLeadingDateLabels, mergePrerequisiteFields, recordDiagnostics } from '../src/application/recordDiagnostics.ts';
import { saveRecord } from '../src/application/recordEditor.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { checkCollection } from '../src/sync/webdav/importCheck.ts';

test('record diagnostics use the original rows while keeping import validation and action availability independent', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Repeated id:t1 t:2026-12-10 t:2026-12-11 due:2026-12-11 due:2026-12-12 parent:bad after:t5,,t6\n' +
      'Duplicate id:t1\n' +
      'Valid date order due:2026-12-10 t:2026-12-11\n' +
      'Two completed prerequisites after:t5 after:t6\n' +
      'x\tStarts with a tab\n',
    'done.txt': 'x First prerequisite id:t5\nx Second prerequisite id:t6\n',
    'projects.txt': 'Review areas +example area:h1 area:h2\n',
    'horizons.txt': 'Missing level\nAmbiguous level h:2 h:3\n',
    'reference.txt': 'An h:2 example\n',
  };
  const original = { ...collection };
  const records = readRecords(collection);
  const imported = checkCollection(collection);
  const diagnostics = recordDiagnostics(records, imported);
  assert.match(diagnostics.get('todo.txt:0').join('\n'), /more than one t:.*more than one due:.*Invalid parent ID.*empty or invalid prerequisite/is);
  assert.match(diagnostics.get('todo.txt:1').join('\n'), /used by more than one record/u);
  assert.equal(diagnostics.has('todo.txt:2'), false);
  assert.match(diagnostics.get('todo.txt:3').join('\n'), /Each listed prerequisite applies/u);
  assert.match(diagnostics.get('todo.txt:4').join('\n'), /reads this record as open/u);
  assert.match(diagnostics.get('projects.txt:0').join('\n'), /More than one area:/u);
  assert.match(diagnostics.get('horizons.txt:0').join('\n'), /one h: level/u);
  assert.match(diagnostics.get('horizons.txt:1').join('\n'), /one h: level/u);
  assert.equal(diagnostics.has('reference.txt:0'), false);
  assert.ok(actionViews(records, '2026-12-20').next.some(({ line }) => line === 3));
  assert.deepEqual(collection, original);
});

test('a due date before the start is informational and requires two unambiguous dates', () => {
  const line = 'Pay t:2026-12-11 due:2026-12-10';
  const record = parseRecord(line);
  assert.equal(dueBeforeStart(record), true);
  assert.equal(dueBeforeStart(record, { t: '2026-12-10' }), false);
  assert.equal(dueBeforeStart(record, { due: '' }), false);
  assert.equal(dueBeforeStart(parseRecord(`${line} t:2026-12-12`)), false);
  assert.equal(dueBeforeStart(parseRecord(`${line} due:2026-12-09`)), false);
  assert.equal(dueBeforeStart(parseRecord('Pay t:2026-12-11 due:2026-02-31')), false);
  assert.equal(dueBeforeStart(parseRecord(`x ${line}`)), false);
  assert.equal(dueBeforeStart(null, { t: '2026-12-11', due: '2026-12-10' }), true);
  const records = readRecords({ ...emptyCollection(), 'todo.txt': `${line}\n` });
  assert.equal(actionViews(records, '2026-12-10').next.length, 0);
  assert.equal(actionViews(records, '2026-12-11').next.length, 1);
});

test('invalid leading dates retain their original values and date roles in row labels', () => {
  const raw = 'x 2026-04-31 2026-02-30 Archive example from:todo';
  const record = parseRecord(raw, 'done.txt');
  assert.equal(record.closureDate, undefined);
  assert.equal(record.creationDate, undefined);
  assert.deepEqual(invalidLeadingDateLabels(record), [
    'Invalid closure date: 2026-04-31', 'Invalid creation date: 2026-02-30',
  ]);
  assert.deepEqual(invalidLeadingDateLabels(parseRecord('2026-02-30 Active example')), ['Invalid creation date: 2026-02-30']);
  assert.deepEqual(invalidLeadingDateLabels(parseRecord('x 2026-04-30 2026-02-28 Valid dates')), []);
});

test('distinguishes repeated ID fields from shared identities and locates ambiguous targets', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': '\uFEFFRepeated id:t7 id:t7\r\nShared id:t9\r\nDepends after:t9\nChild parent:t7\n',
    'waitingfor.txt': 'Different prefix id:w7\n',
    'done.txt': 'x Archived id:t9 from:todo\n',
  };
  const records = readRecords(collection);
  const importProblems = checkCollection(collection);
  const diagnostics = recordDiagnostics(records, []);
  const webDavDiagnostics = recordDiagnostics(records, importProblems);
  for (const issues of [diagnostics, webDavDiagnostics]) {
    assert.deepEqual(issues.get('todo.txt:0'), ['More than one id: field (t7, t7). Keep one.']);
    assert.deepEqual(issues.get('todo.txt:1'), ['The ID t9 is used by more than one record. Other locations: done.txt line 1.']);
    assert.deepEqual(issues.get('done.txt:0'), ['The ID t9 is used by more than one record. Other locations: todo.txt line 2.']);
    assert.deepEqual(issues.get('todo.txt:2'), ['Ambiguous after: ID t9. Possible targets: todo.txt line 2, done.txt line 1.']);
    assert.deepEqual(issues.get('todo.txt:3'), ['Ambiguous parent ID: t7. Possible targets: todo.txt line 1.']);
    assert.equal(issues.has('waitingfor.txt:0'), false);
  }
  assert.equal(importProblems.find(({ file, line }) => file === 'todo.txt' && line === 2).text, 'Shared id:t9');
  const source = records.find(({ file, line }) => file === 'todo.txt' && line === 1);
  const saved = saveRecord(collection, { destination: 'todo.txt', source, raw: 'Shared id:t10' });
  assert.equal(saved['todo.txt'], collection['todo.txt'].replace('Shared id:t9', 'Shared id:t10'));
  assert.equal(saved['done.txt'], collection['done.txt']);
  const refreshed = readRecords(saved);
  assert.ok(actionViews(refreshed, '2026-12-20').next.some(({ line }) => line === 2));
  assert.equal(recordDiagnostics(refreshed, []).has('todo.txt:2'), false);
});

test('merging prerequisite fields preserves their IDs, unrelated text, and action availability on save', () => {
  const raw = '2026-12-10 Pay  after:t5,t6 note:a:b\tafter:p7 after:t5  ';
  const merged = '2026-12-10 Pay  after:t5,t6,p7,t5 note:a:b  ';
  const collection = {
    ...emptyCollection(),
    'todo.txt': `\uFEFF${raw}\r\nLeave this alone\n`,
    'done.txt': 'x First prerequisite id:t5\nx Second prerequisite id:t6\n',
    'projects.txt': 'Unfinished project +project id:p7\n',
  };
  const records = readRecords(collection);
  const source = records.find(({ file, line }) => file === 'todo.txt' && line === 0);
  assert.equal(mergePrerequisiteFields(source.raw), merged);
  assert.equal(collection['todo.txt'], `\uFEFF${raw}\r\nLeave this alone\n`);
  const saved = saveRecord(collection, { destination: 'todo.txt', source, raw: merged });
  assert.equal(saved['todo.txt'], `\uFEFF${merged}\r\nLeave this alone\n`);
  assert.equal(saved['projects.txt'], collection['projects.txt']);
  const views = (rows) => actionViews(rows, '2026-12-20');
  const savedRecords = readRecords(saved);
  assert.deepEqual(views(savedRecords).next.map(({ line }) => line), views(records).next.map(({ line }) => line));
  assert.equal(views(savedRecords).all[0].reason, views(records).all[0].reason);
  assert.equal(recordDiagnostics(savedRecords, []).has('todo.txt:0'), false);

  for (const invalid of ['Pay after:t5', 'Pay after:t5 after:', 'Pay after:t5 after:t6,,t7',
    'Pay after:t5 after:unknown', 'x Pay after:t5 after:t6', 'Pay after:t5\nOther after:t6']) {
    assert.equal(mergePrerequisiteFields(invalid), undefined, invalid);
  }
});

test('a scheduled Weekly Review keeps its six-character ID without a review notice', () => {
  const review = (id, extra) => ({ ...emptyCollection(), 'todo.txt': `Weekly Review id:${id} t:2026-12-10 rec:+1w file:checklists/weekly.txt ${extra}\n` });
  const diagnose = (collection) => recordDiagnostics(readRecords(collection), checkCollection(collection));
  assert.equal(diagnose(review('a1b2c3', 'plaindo-weekly:reset')).size, 0);
  assert.match(diagnose(review('a1b2c3', '')).get('todo.txt:0').join('\n'), /Invalid record ID: a1b2c3/u);
});
