// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { draftActionContexts, draftRecordLine, FieldError, saveRecord } from '../src/application/recordEditor.ts';

const collection = {
  ...emptyCollection(),
  'projects.txt': 'Travel +travel',
  'todo.txt': 'Action id:a1',
  'horizons.txt': 'Area h:2 id:h1\nGoal h:3 id:h2',
};

const draftErrors = [
  ['description', 'Two\nlines', {}, 'Enter a description on one line.'],
  ['description', 'Check @home', {}, '“@home” would be read as a tag or field. Use the separate fields, or edit the plain-text line.'],
  ['description', '(A)', {}, 'Use the separate fields for tags and metadata, or edit the plain-text line.'],
  ['projects', 'Check', { projects: '123' }, 'Include a non-digit character in each project tag.'],
  ['est', 'Check', { est: '1 h' }, 'The est: value must be a single token.'],
];

for (const [field, description, fields, message] of draftErrors) {
  test('fields draft rejects ' + message, () => {
    assert.throws(() => draftRecordLine('', description, fields, undefined, 'todo.txt'), { name: 'FieldError', field, message });
  });
}

test('energy tags entered as contexts are reported on the context field', () => {
  assert.throws(() => draftActionContexts([], '@home @lowenergy', undefined), {
    field: 'contexts', message: 'Choose an energy level in Energy required and remove its tag from Contexts.',
  });
});

const saveErrors = [
  ['todo.txt', 'x Closed', 'description', 'Enter an open record with a description on one line.'],
  ['todo.txt', 'Two\nlines', 'description', 'Enter an open record with a description on one line.'],
  ['todo.txt', '2026-02-31 Read', undefined, 'The creation date 2026-02-31 does not exist.'],
  ['todo.txt', 'Read due:2026-02-31', 'due', 'Enter a valid due date.'],
  ['todo.txt', 'Read t:2026-02-31', 't', 'Enter a valid start date.'],
  ['todo.txt', 'Read est:0m', 'est', 'Enter an estimate such as 30m or 2h.'],
  ['todo.txt', 'Read rec:1q', 'rec', 'Enter a repeat interval such as 1w or +1m.'],
  ['todo.txt', 'Read rec:+1w', 'rec', 'Scheduled repetition requires a start or due date.'],
  ['todo.txt', 'Read +travel +other', 'projects', 'Choose at most one project for this action.'],
  ['projects.txt', 'Read', 'projects', 'Enter a project tag.'],
  ['projects.txt', 'Read +travel +other', 'projects', 'Enter exactly one project tag.'],
  ['projects.txt', 'Read +travel', 'projects', 'Choose a project tag that is not already in use.'],
  ['ticklers.txt', 'Read', 't', 'Enter a reminder date.'],
  ['horizons.txt', 'Read', 'h', 'Select a horizon.'],
  ['horizons.txt', 'Read h:6', 'h', 'Select a horizon from 2 to 5.'],
  ['todo.txt', 'Read id:a1', undefined, 'Use one unique record ID.'],
  ['todo.txt', 'Read id:p7', undefined, 'Use a valid ID prefix for this list followed by digits.'],
  ['todo.txt', 'Read id:t7 parent:t7', undefined, 'Choose an ID that no record still refers to.'],
  ['todo.txt', 'Read parent:a1 parent:a2', 'parent', 'The parent: field accepts one entry.'],
  ['todo.txt', 'Read parent:a9', 'parent', 'Choose a valid record ID for parent:.'],
  ['todo.txt', 'Read parent:t9', 'parent', 'Choose an existing, unique parent ID.'],
  ['todo.txt', 'Read parent:h1', 'parent', 'Choose an open action as the parent.'],
  ['todo.txt', 'Read after:t9', 'after', 'Choose an existing, unique prerequisite ID.'],
  ['todo.txt', 'Read after:h1', 'after', 'Choose an action, project or waiting item as the prerequisite.'],
  ['todo.txt', 'Read after:a1,!', 'after', 'Choose prerequisites with valid record IDs.'],
  ['projects.txt', 'Read +other area:h2', 'area', 'Choose an area of focus at horizon 2.'],
  ['horizons.txt', 'Read h:3 parent:h1', 'parent', 'Choose a higher horizon as the parent.'],
];

for (const [destination, raw, field, message] of saveErrors) {
  test('saving ' + JSON.stringify(raw) + ' to ' + destination + ' reports ' + message, () => {
    assert.throws(() => saveRecord(collection, { destination, raw }), error => {
      assert.equal(error.message, message);
      assert.equal(error.field, field);
      assert.equal(error instanceof FieldError, field !== undefined);
      return true;
    });
  });
}

test('moving an item rejects a changed creation date after field-loss confirmation', () => {
  const base = { ...collection, 'waitingfor.txt': '2026-12-01 Wait who:Alex' };
  const source = readRecords(base).find(({ file }) => file === 'waitingfor.txt');
  assert.throws(() => saveRecord(base, {
    source, destination: 'ticklers.txt', raw: '2026-12-02 Wait who:Alex t:2026-12-20', removeIncompatible: true,
  }), { message: 'Keep the original creation date when moving an item.' });
});
