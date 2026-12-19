// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkItem, memoryChecklistFiles, readChecklist, samplePath } from '../src/application/checklists.ts';
import { acknowledgeScheduledReset, checkReviewItem, openReviewSession, prepareReviewSession, readReviewSession, weeklyOccurrenceKey, weeklyReviewDestination, writeReviewSession } from '../src/application/weeklyReviewSession.ts';
import { checklistItems, weeklyReviewTemplate } from '../src/core/models/checklists.ts';

const wednesday = '2026-12-16';
const friday = '2026-12-18';
const occurrence = 'abc123:' + friday;

test('the active review accepts both legacy and protocol occurrence IDs', async () => {
  for (const id of ['abc123', 't123456789']) {
    const key = weeklyOccurrenceKey({ id, date: friday });
    const files = memoryChecklistFiles();
    const session = await openReviewSession(files, await readReviewSession(files), friday, key, true);
    assert.equal((await readReviewSession(files)).session.occurrence, key);
    assert.equal(session.occurrence, key);
  }
});

test('continuing the scheduled review preserves progress, starting fresh clears it only once', async () => {
  const files = memoryChecklistFiles();
  const manual = await openReviewSession(files, await readReviewSession(files), wednesday);
  await prepareReviewSession(files, manual);
  await checkItem(files, await readChecklist(files, samplePath), 0, true);

  const scheduled = await openReviewSession(files, await readReviewSession(files), friday, occurrence);
  assert.equal(scheduled.run, manual.run);
  assert.equal(scheduled.occurrence, occurrence);
  assert.equal(scheduled.started, wednesday);
  await prepareReviewSession(files, scheduled);
  assert.equal(checklistItems((await readChecklist(files, samplePath)).text)[0].checked, true);

  const fresh = await openReviewSession(files, await readReviewSession(files), friday, occurrence, true);
  await prepareReviewSession(files, fresh);
  assert.equal(fresh.started, friday);
  assert.equal(checklistItems((await readChecklist(files, samplePath)).text)[0].checked, false);
  await checkItem(files, await readChecklist(files, samplePath), 0, true);
  const reads = [];
  const reopened = await prepareReviewSession({
    ...files,
    readText(path) { reads.push(path); return files.readText(path); },
  }, fresh);
  assert.equal(reads.filter((path) => path === samplePath).length, 1);
  assert.equal(checklistItems(reopened.checklist.text)[0].checked, true);
  await assert.rejects(prepareReviewSession(files, manual), /changed/u);
});

test('an existing checklist keeps its checks on upgrade and a deleted built-in checklist returns unchecked', async () => {
  const first = checklistItems(weeklyReviewTemplate)[0].text;
  const files = memoryChecklistFiles({ [samplePath]: `x ${first}\nMy own step\n` });
  const session = await openReviewSession(files, await readReviewSession(files), wednesday);
  await prepareReviewSession(files, session);
  assert.equal((await readChecklist(files, samplePath)).text, `x ${first}\nMy own step\n`);

  await files.deleteText(samplePath, (await readChecklist(files, samplePath)).etag);
  await prepareReviewSession(files, session);
  assert.equal((await readChecklist(files, samplePath)).text, weeklyReviewTemplate);
});

test('a concurrent update invalidates an old choice and a pending finish preserves the session', async () => {
  const files = memoryChecklistFiles();
  await openReviewSession(files, await readReviewSession(files), wednesday);
  const choice = await readReviewSession(files);
  await writeReviewSession(files, choice, { ...choice.session, finishing: true });
  await assert.rejects(openReviewSession(files, choice, friday, occurrence, true), /changed/u);
  const locked = await readReviewSession(files);
  assert.deepEqual(await openReviewSession(files, locked, friday, occurrence, true), locked.session);
});

test('step destinations follow the built-in text, including when a step is checked or reordered', () => {
  const steps = checklistItems(weeklyReviewTemplate);
  assert.equal(steps.length, 11);
  assert.ok(steps.every(({ text }) => weeklyReviewDestination(text)));
  assert.equal(weeklyReviewDestination(steps[7].text), 'projects');
  assert.equal(weeklyReviewDestination('Review my other projects'), undefined);
});

test('a legacy scheduled occurrence shares its reset receipt with other clients', async () => {
  const files = memoryChecklistFiles({ [samplePath]: 'x Process your Inbox to zero\n' });
  const legacy = { id: 'abc123', run: 'abc123', date: friday, path: samplePath, reset: true, day: 5 };
  assert.equal(await acknowledgeScheduledReset(files, legacy), false);
  assert.equal(await acknowledgeScheduledReset(files, legacy), true);
  assert.equal((await readChecklist(files, samplePath)).text, 'x Process your Inbox to zero\n');
});

test('a late checkbox write is not rebased onto a new review after it was reset', async () => {
  const files = memoryChecklistFiles();
  const manual = await openReviewSession(files, await readReviewSession(files), wednesday);
  await prepareReviewSession(files, manual);
  await checkItem(files, await readChecklist(files, samplePath), 0, true);
  const checklist = await readChecklist(files, samplePath);
  const interleaved = {
    ...files,
    async writeText(path, text, condition) {
      const next = await openReviewSession(files, await readReviewSession(files), friday, occurrence, true);
      await prepareReviewSession(files, next);
      return files.writeText(path, text, condition);
    },
  };
  await assert.rejects(checkReviewItem(interleaved, manual, checklist, 1, true), /changed/u);
  assert.ok(checklistItems((await readChecklist(files, samplePath)).text).every(({ checked }) => !checked));
});
