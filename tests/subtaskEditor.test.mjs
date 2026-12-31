// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { saveRecord, parentAfterSubtask, plainTextAfterSubtask } from '../src/application/recordEditor.ts';

const base = { ...emptyCollection(), 'todo.txt': 'Pack bags @home  \n' };
const [parent] = readRecords(base);

test('saving the draft preserves the ID assigned by the first subtask', () => {
  const saved = saveRecord(base, { destination: 'todo.txt', raw: 'Pack boots', links: { parent } });
  const source = parentAfterSubtask(parent, readRecords(base), saved);
  assert.match(source.raw, /id:t\d+/);
  const updated = saveRecord(saved, { destination: 'todo.txt', source, raw: source.raw.replace('bags', 'cases') });
  assert.match(updated['todo.txt'], /Pack cases @home id:(t\d+) .*\nPack boots parent:\1/);
});

test('a concurrent parent change still fails the editor stale item check', () => {
  const changed = { ...base, 'todo.txt': 'Pack parcels id:t1\n' };
  const saved = saveRecord(changed, { destination: 'todo.txt', raw: 'Pack boots' });
  const source = parentAfterSubtask(parent, readRecords(changed), saved);
  assert.throws(() => saveRecord(saved, { destination: 'todo.txt', source, raw: 'Pack cases' }), /changed/i);
});

test('a plain-text parent draft keeps the ID its first subtask created', () => {
  const saved = saveRecord(base, { destination: 'todo.txt', raw: 'Pack boots', links: { parent } });
  const source = parentAfterSubtask(parent, readRecords(base), saved);
  const [id] = source.raw.match(/id:t\d+/);
  assert.equal(plainTextAfterSubtask(parent.raw, parent, source), source.raw);
  assert.equal(plainTextAfterSubtask('Pack cases id:mine', parent, source), `Pack cases ${id}`);
  assert.equal(plainTextAfterSubtask('Pack cases ', parent, parent), 'Pack cases ');
  const raw = plainTextAfterSubtask('Pack cases @home ', parent, source);
  assert.equal(raw, `Pack cases @home ${id}`);
  const updated = saveRecord(saved, { destination: 'todo.txt', source, raw });
  assert.match(updated['todo.txt'], /Pack cases @home id:(t\d+).*\nPack boots parent:\1/);
});
