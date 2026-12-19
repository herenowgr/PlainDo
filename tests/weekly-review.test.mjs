// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryChecklistFiles, readChecklist } from '../src/application/checklists.ts';
import { configureWeeklyReview, openWeeklyReviews, prepareWeeklyChecklist, resolveWeeklyChecklist, skipWeeklyReview } from '../src/application/weeklyReview.ts';
import { closeRecordChange } from '../src/application/recordLifecycle.ts';
import { addContext, contextCatalog } from '../src/application/contextCatalog.ts';
import { collectionFiles } from '../src/core/models/document.ts';
import { readRecords } from '../src/core/models/collection.ts';
import { weeklyReview } from '../src/core/models/weeklyReview.ts';

const empty = Object.fromEntries(collectionFiles.map((file) => [file, '']));
const settings = { enabled: true, day: 5, path: 'checklists/review.txt', reset: true };
const openReview = (collection) => openWeeklyReviews(readRecords(collection))[0];

test('a custom Weekly Review template produces an unchecked copy at a free path', async () => {
  const template = 'checklists/templates/monthly.txt';
  const existing = 'checklists/monthly.txt';
  const files = memoryChecklistFiles({ [template]: 'x Close out the month\n', [existing]: 'x Keep my progress\n' });
  const path = await resolveWeeklyChecklist(files, template);
  assert.equal(path, 'checklists/monthly-2.txt');
  assert.equal(files.files.get(path), 'Close out the month\n');
  assert.equal(files.files.get(template), 'x Close out the month\n');
  assert.equal(files.files.get(existing), 'x Keep my progress\n');
  assert.equal(await resolveWeeklyChecklist(files, path), path);
});

test('Weekly Review uses the selected weekday and skips missed dates while keeping a single open action', () => {
  const first = configureWeeklyReview(empty, settings, '2026-12-10');
  const unchanged = configureWeeklyReview(first, settings, '2026-12-28');
  assert.equal(unchanged['todo.txt'], first['todo.txt']);
  const initial = weeklyReview(openReview(first));
  assert.equal(initial.date, '2026-12-11');
  const closed = closeRecordChange(first, openReview(first), { outcome: 'completed', date: '2026-12-28' });
  const next = weeklyReview(openReview(closed.collection));
  assert.equal(next.date, '2027-01-01');
  assert.notEqual(next.id, initial.id);
  const skipped = skipWeeklyReview(closed.collection, openReview(closed.collection), '2027-01-10');
  assert.equal(weeklyReview(openReview(skipped)).date, '2027-01-15');
  assert.equal(weeklyReview(openReview(skipped)).id, next.id);
  assert.notEqual(weeklyReview(openReview(skipped)).run, next.run);
  const disabled = configureWeeklyReview(skipped, { ...settings, enabled: false }, '2027-01-10');
  assert.equal(openReview(disabled), undefined);
  assert.equal(readRecords(disabled).length, 2);
});

test('creating a Weekly Review skips an ID still referenced in the archive', (t) => {
  let draw = 0;
  t.mock.method(crypto, 'getRandomValues', (values) => values.fill(draw++));
  const collection = { ...empty, 'done.txt': 'x Historical action parent:aaaaaa parent:t0\n' };
  const configured = configureWeeklyReview(collection, settings, '2026-12-10');
  assert.match(weeklyReview(openReview(configured)).id, /^(bbbbbb|t1)$/u);
  assert.equal(draw, 2);
  assert.equal(configured['done.txt'], collection['done.txt']);
});

test('opening a Weekly Review clears the shared checklist once and keeps later checks', async () => {
  const list = memoryChecklistFiles({ [settings.path]: 'x Inbox\nProjects' });
  const first = configureWeeklyReview(empty, settings, '2026-12-11');
  const review = weeklyReview(openReview(first));
  await Promise.all([prepareWeeklyChecklist(list, review), prepareWeeklyChecklist(list, review)]);
  assert.equal(list.files.get(settings.path), 'Inbox\nProjects');
  const checked = await readChecklist(list, settings.path);
  await list.writeText(settings.path, 'x Inbox\nProjects', { etag: checked.etag });
  await prepareWeeklyChecklist(list, review);
  assert.equal(list.files.get(settings.path), 'x Inbox\nProjects');
});

test('a scheduled Weekly Review decodes a literal percent in the selected checklist only once', async () => {
  const path = 'checklists/Plan%41 notes.txt';
  const other = 'checklists/PlanA notes.txt';
  const files = memoryChecklistFiles({ [path]: 'x Intended checks\n', [other]: 'x Unrelated checks\n' });
  const first = configureWeeklyReview(empty, { ...settings, path }, '2026-12-11');
  assert.match(first['todo.txt'], /file:checklists\/Plan%2541%20notes\.txt/u);
  const review = weeklyReview(openReview(first));
  assert.equal(review.path, path);
  await prepareWeeklyChecklist(files, review);
  assert.equal(files.files.get(path), 'Intended checks\n');
  assert.equal(files.files.get(other), 'x Unrelated checks\n');
  const switched = configureWeeklyReview(first, { ...settings, path: other }, '2026-12-11');
  assert.equal(weeklyReview(openReview(switched)).path, other);
});

test('a Weekly Review reset recovers after the response to the checklist write is lost', async () => {
  const list = memoryChecklistFiles({ [settings.path]: 'x Inbox\n' });
  const review = weeklyReview(openReview(configureWeeklyReview(empty, settings, '2026-12-11')));
  const files = { ...list, async writeText(path, body, condition) {
    const result = await list.writeText(path, body, condition);
    if (path === settings.path) throw new Error('Connection lost');
    return result;
  } };
  await assert.rejects(() => prepareWeeklyChecklist(files, review), /Connection lost/);
  await prepareWeeklyChecklist(files, review);
  assert.equal(list.files.get(settings.path), 'Inbox\n');
});

test('contexts created in Settings enter the catalog even before any task uses them', () => {
  const journal = { format: 1, revision: 0, token: 'test', snapshot: { collection: empty }, pending: [] };
  const saved = addContext(journal, ' @calls ');
  assert.deepEqual(contextCatalog(saved.contexts, []), [{ name: 'calls', count: 0 }]);
  assert.throws(() => addContext(saved, 'calls'), /already exists/);
});
