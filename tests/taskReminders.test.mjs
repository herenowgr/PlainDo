// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '../src/core/models/collection.ts';

const saved = new Map();
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => { saved.set(key, value); } };
const { canRemind, checkTaskReminders, findTask, followChange, followTaskReminders, setTaskReminder } = await import('../src/application/taskReminders.ts');

const lists = (files) => ({ ...emptyCollection(), ...Object.fromEntries(Object.entries(files).map(([file, lines]) => [file, lines.join('\n') + '\n'])) });
const rows = (files) => readRecords(lists(files));
const later = `${new Date().getFullYear() + 1}-05-04T17:00`;
const reminder = (line, title, id) => ({ key: 'k', collection: 'c', at: later, line, title, ...(id && { id }) });
const items = () => JSON.parse(saved.get('plaindo.taskReminders') ?? '{"items":[]}').items;
const task = (files, text) => rows(files).find(({ raw }) => raw === text);

test('only open tasks can have a reminder', () => {
  assert.equal(canRemind(rows({ 'todo.txt': ['Call Ada'] })[0]), true);
  assert.equal(canRemind(rows({ 'inbox.txt': ['Call Ada'] })[0]), true);
  assert.equal(canRemind(rows({ 'todo.txt': ['x 2026-12-01 Call Ada'] })[0]), false);
  assert.equal(canRemind(rows({ 'projects.txt': ['Trip +trip'] })[0]), false);
  assert.equal(canRemind(rows({ 'done.txt': ['x 2026-12-01 Call Ada'] })[0]), false);
});

test('a reminder follows an edit, a new text and a move made in PlainDo', () => {
  const before = rows({ 'todo.txt': ['Call Ada @phone', 'Other'] });
  const start = reminder('Call Ada @phone', 'Call Ada');
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Call Ada @home', 'Other'] })).line, 'Call Ada @home');
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Write to Ada @phone', 'Other'] })).title, 'Write to Ada');
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Other'], 'waitingfor.txt': ['Call Ada who:Ada'] })).line, 'Call Ada who:Ada');
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Other'], 'somedaymaybe.txt': ['Call Ada @phone'] })), start);
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Call Ada @phone', 'Changed'] })), start);
});

test('a reminder goes with a completed or deleted task, and a repeat starts without one', () => {
  const before = rows({ 'todo.txt': ['Pay rent rec:1m due:2026-12-01', 'Other'] });
  const start = reminder('Pay rent rec:1m due:2026-12-01', 'Pay rent');
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Other'] })), undefined);
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['x 2026-12-01 Pay rent rec:1m due:2026-12-01', 'Other'] })), undefined);
  assert.equal(followChange(start, before, rows({ 'todo.txt': ['Pay rent rec:1m due:2027-01-01', 'Other'],
    'done.txt': ['x 2026-12-01 Pay rent rec:1m due:2026-12-01'] })), undefined);
});

test('an outside change keeps only a task that is certainly the same', () => {
  const start = reminder('Call Ada id:a1', 'Call Ada', 'a1');
  assert.equal(findTask(start, rows({ 'todo.txt': ['Phone Ada id:a1'] })).title, 'Phone Ada');
  const plain = reminder('Call Ada', 'Call Ada');
  assert.equal(findTask(plain, rows({ 'todo.txt': ['Call Ada @phone'] })).line, 'Call Ada @phone');
  assert.equal(findTask(plain, rows({ 'todo.txt': ['Call Ada @phone', 'Call Ada @home'] })), 'lost');
  assert.equal(findTask(plain, rows({ 'todo.txt': ['Phone Ada'] })), 'lost');
  assert.equal(findTask(plain, rows({ 'done.txt': ['x 2026-12-01 Call Ada'] })), 'closed');
});

test('saved reminders follow a change, undo restores them, and other collections stay', () => {
  saved.clear();
  const open = { 'todo.txt': ['Call Ada', 'Other'] };
  setTaskReminder('c', task(open, 'Call Ada'), later);
  setTaskReminder('elsewhere', task(open, 'Call Ada'), later);
  const [{ key }] = items();
  setTaskReminder('c', task(open, 'Call Ada'), later.replace('17', '18'));
  assert.notEqual(items().find(({ collection }) => collection === 'c').key, key, 'a new time is a new reminder');
  const done = { 'todo.txt': ['x 2026-12-01 Call Ada', 'Other'] };
  followTaskReminders('c', lists(open), lists(done));
  assert.deepEqual(items().map(({ collection }) => collection), ['elsewhere']);
  followTaskReminders('c', lists(done), lists(open), true);
  assert.deepEqual(items().map(({ collection }) => collection).sort(), ['c', 'elsewhere']);
  setTaskReminder('c', task(open, 'Call Ada'));
  assert.deepEqual(items().map(({ collection }) => collection), ['elsewhere']);
});

test('a lost task is named, but not one that moved to a calendar', () => {
  saved.clear();
  const open = { 'todo.txt': ['Call Ada', 'Dentist'] };
  setTaskReminder('c', task(open, 'Call Ada'), later);
  setTaskReminder('c', task(open, 'Dentist'), later);
  assert.deepEqual(checkTaskReminders('c', rows(open), ({ raw }) => raw === 'Dentist'), []);
  assert.deepEqual(checkTaskReminders('c', rows({ 'todo.txt': ['Something else'] }), () => false), ['Call Ada']);
  assert.deepEqual(items().filter(({ collection }) => collection === 'c'), []);
});
