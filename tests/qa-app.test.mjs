// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { selectOpenProject } from '../src/application/recordScreenData.ts';
import { saveRecord } from '../src/application/recordEditor.ts';
import { relocateParentDraft } from '../src/features/inbox/page.ts';

import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { deleteRecord } from '@plaindo/gtdtxt-core/writing/recordLifecycle';

const lists = { ...emptyCollection(), 'todo.txt': 'Grandchild id:t3 parent:t2\nChild id:t2 parent:t1\nSibling id:t4 parent:t1\nParent id:t1 after:t2\n' };
const original = readRecords(lists);
const [grandchild, child, , parent] = original;
const edit = (item, resume, parentEditor) => ({ kind: 'editor', from: 'todo.txt', item, destination: 'todo.txt', resume, parentEditor });
const withoutChild = deleteRecord(lists, child, true);
const deleted = readRecords(withoutChild);
const save = (collection, editor) => saveRecord(collection, { destination: 'todo.txt', source: editor.item, raw: editor.resume.raw });

test('deleting a prerequisite preserves the parent description draft', () => {
  const draft = edit(parent, { raw: 'Renamed id:t1 after:t2', plainTextStart: parent.raw });
  const returned = relocateParentDraft(draft, original, deleted);
  assert.match(save(withoutChild, returned)['todo.txt'], /Renamed id:t1\n/);
});

test('undoing a deletion preserves the restored prerequisite in the parent draft', () => {
  const current = deleted.at(-1);
  const draft = edit(current, { raw: 'Renamed id:t1', plainTextStart: current.raw });
  const returned = relocateParentDraft(draft, deleted, original);
  assert.match(save(lists, returned)['todo.txt'], /Renamed id:t1 after:t2\n/);
});

test('returning to the grandparent tracks the child shifted by the deletion', () => {
  const after = readRecords(deleteRecord(lists, grandchild, true));
  const returned = relocateParentDraft(edit(child, undefined, edit(parent, { childLine: child.line })), original, after);
  const focused = after.find(row => row.line === returned.parentEditor.resume.childLine);
  assert.equal(focused?.raw, child.raw);
});

test('the open Desktop editor project can follow a title-only rename', () => {
  const records = readRecords({ ...emptyCollection(), 'projects.txt': 'Changed title +trip id:p1\n' });
  assert.equal(selectOpenProject(records, 'First title +trip id:p1', true)?.raw, records[0].raw);
});
