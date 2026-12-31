// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addChecklistItem, checkItem, checklistVersion, createFromTemplate, createMissingChecklist, createNamedChecklist, createWeeklyReviewChecklist, deleteChecklist, listChecklists, memoryChecklistFiles,
  ensureWeeklyReviewTemplate, readChecklist, samplePath, sampleTemplatePath, uncheckEverything,
} from '../src/application/checklists.ts';
import { prepareSharedRecord } from '../src/application/sharedCapture.ts';
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import {
  availableChecklistPath, checklistEntries, checklistItems, isChecklistPath, reapplyCheck, setChecked, templateCopy, uncheckAll,
  UnrepresentableChecklistItemError, weeklyReviewTemplate,
} from '@plaindo/gtdtxt-core/models/checklists';

const packing = 'x Passport\r\nx Phone charger\r\nToothbrush\r\n\r\n  \t\r\nRain jacket +trip @home due:2027-01-01\r\n';

test('checklist items: one per line, x marks checked, blank and whitespace-only lines are gaps', () => {
  assert.deepEqual(checklistItems(packing), [
    { line: 0, text: 'Passport', checked: true },
    { line: 1, text: 'Phone charger', checked: true },
    { line: 2, text: 'Toothbrush', checked: false },
    // Tags and metadata in an item are plain text.
    { line: 5, text: 'Rain jacket +trip @home due:2027-01-01', checked: false },
  ]);
  assert.deepEqual(checklistEntries(packing).map((entry) => entry.kind), ['item', 'item', 'item', 'gap', 'item']);
  assert.deepEqual(checklistItems('X Upper case is not a check\nx-ray\n').map(({ checked }) => checked), [false, false]);
});

test('checking changes only the x prefix and keeps line endings, blank lines and the final newline', () => {
  const checked = setChecked(packing, 2, true);
  assert.equal(checked, packing.replace('Toothbrush', 'x Toothbrush'));
  assert.equal(setChecked(checked, 2, false), packing);
  assert.equal(setChecked(packing, 3, true), packing, 'a blank line is not an item');
  assert.equal(setChecked(packing, 0, true), packing, 'checking a checked item changes nothing');
  assert.equal(uncheckAll(packing), packing.replace('x Passport', 'Passport').replace('x Phone', 'Phone'));
  assert.equal(uncheckAll('\uFEFFx a\r\n'), '\uFEFFa\r\n');
  assert.equal(templateCopy('x a\n\nb'), 'a\n\nb');
});

test('a check made on an old version is reapplied to the new one only where the item can be found', () => {
  const before = 'a\nb\nc\n';
  assert.equal(reapplyCheck(before, 1, true, 'a\nb\nc\nd\n'), 'a\nx b\nc\nd\n');
  assert.equal(reapplyCheck(before, 1, true, 'new\na\nb\nc\n'), 'new\na\nx b\nc\n');
  assert.equal(reapplyCheck(before, 1, true, 'a\nc\n'), undefined, 'the item was removed');
  assert.equal(reapplyCheck(before, 1, true, 'b\na\nb\n'), undefined, 'two candidates: do not guess');
});

test('checklist paths: files directly in checklists/ or in checklists/templates/ only', () => {
  assert.ok(isChecklistPath('checklists/packing.txt'));
  assert.ok(isChecklistPath('checklists/templates/packing.txt'));
  assert.ok(isChecklistPath('checklists/a b.txt'));
  assert.ok(isChecklistPath('checklists/templates/a b.txt'));
  for (const path of ['checklists/travel/packing.txt', 'checklists/packing.md', 'files/packing.txt', 'checklists/../todo.txt', 'checklists/a\tb.txt']) {
    assert.equal(isChecklistPath(path), false, path);
  }
  assert.equal(availableChecklistPath('Athens packing', new Set()), 'checklists/Athens-packing.txt');
  assert.equal(availableChecklistPath('packing', new Set(['checklists/packing.txt'])), 'checklists/packing-2.txt');
  assert.equal(availableChecklistPath('  ', new Set()), undefined);
});

test('linked files: percent-encoding is decoded before the path is checked', () => {
  assert.equal(attachmentPath('%2E%2E/secret.txt'), undefined);
  assert.equal(attachmentPath('files/%2E%2E/%2E%2E/secret.txt'), undefined);
  assert.equal(attachmentPath('files/a%2Fb.pdf'), 'files/a/b.pdf');
  // A hand-written % that starts no escape is used as written; apps write a literal % as %25.
  assert.equal(attachmentPath('files/100%.pdf'), 'files/100%.pdf');
  assert.equal(attachmentPath('files/100%25.pdf'), 'files/100%.pdf');
  assert.equal(attachmentPath('/etc/passwd'), undefined);
});

test('shared files are saved in files/', () => {
  const { uploads } = prepareSharedRecord('Receipt', [], [{ id: 'a', name: 'receipt.pdf' }], new Set(), '2026-12-12');
  assert.equal(uploads[0].path, 'files/receipt.pdf');
});

test('listing shows checklists and templates and ignores other subfolders and files', async () => {
  const files = memoryChecklistFiles({
    'checklists/b.txt': '', 'checklists/A.txt': '', 'checklists/Trip plan.txt': 'Pack bags\n', 'checklists/notes.md': '', 'checklists/travel/x.txt': '',
    'checklists/templates/packing.txt': '', 'files/other.txt': '',
  });
  assert.deepEqual(await listChecklists(files), {
    checklists: ['checklists/A.txt', 'checklists/b.txt', 'checklists/Trip plan.txt'], templates: ['checklists/templates/packing.txt'],
  });
  const linked = attachmentPath('checklists/Trip%20plan.txt');
  const checklist = await readChecklist(files, linked);
  assert.equal(checklist.text, 'Pack bags\n');
  assert.equal((await checkItem(files, checklist, 0, true)).checklist.text, 'x Pack bags\n');
});

test('checklist directory reads distinguish a cached listing, an offline cache miss and a confirmed empty folder', async () => {
  const path = 'checklists/packing.txt';
  const seen = [];
  const result = await listChecklists({
    list: async (folder) => folder === 'checklists'
      ? { entries: [{ path, directory: false }], cached: true }
      : { entries: [], unavailable: true },
  }, (paths, state) => seen.push({ paths, state }));
  assert.deepEqual(seen, [{ paths: [path], state: 'cached' }]);
  assert.deepEqual(result, {
    checklists: [path], templates: [], state: { checklists: 'cached', templates: 'unavailable' },
  });
  assert.deepEqual(await listChecklists(memoryChecklistFiles()), { checklists: [], templates: [] });
});

test('checking writes over the version read, and reapplies after another device changed the file', async () => {
  const files = memoryChecklistFiles({ 'checklists/packing.txt': 'Passport\nCharger\n' });
  const first = await readChecklist(files, 'checklists/packing.txt');
  const { checklist, outcome } = await checkItem(files, first, 1, true);
  assert.equal(outcome, 'saved');
  assert.equal(files.files.get('checklists/packing.txt'), 'Passport\nx Charger\n');

  // Another device checks Passport and adds an item; this device still has the old version.
  const other = await readChecklist(files, 'checklists/packing.txt');
  await checkItem(files, other, 0, true);
  await files.writeText('checklists/packing.txt', `${files.files.get('checklists/packing.txt')}Socks\n`,
    { etag: (await readChecklist(files, 'checklists/packing.txt')).etag });
  const result = await checkItem(files, checklist, 1, false);
  assert.equal(result.outcome, 'saved');
  assert.equal(files.files.get('checklists/packing.txt'), 'x Passport\nCharger\nSocks\n', 'both changes are kept');

  // The tapped item was removed elsewhere: show the latest version and write nothing.
  const stale = await readChecklist(files, 'checklists/packing.txt');
  await files.writeText('checklists/packing.txt', 'x Passport\nSocks\n', { etag: stale.etag });
  const lost = await checkItem(files, stale, 1, true);
  assert.equal(lost.outcome, 'reloaded');
  assert.equal(lost.checklist.text, 'x Passport\nSocks\n');
  assert.equal(files.files.get('checklists/packing.txt'), 'x Passport\nSocks\n');

  const cleared = await uncheckEverything(files, lost.checklist);
  assert.equal(cleared.checklist.text, 'Passport\nSocks\n');
});

test('Uncheck all after a 412 clears only the items seen checked', async () => {
  const path = 'checklists/packing.txt';
  const files = memoryChecklistFiles({ [path]: '\uFEFFx Passport\r\n\r\nJacket\r\nx Charger' });
  const seen = await readChecklist(files, path);
  const remote = '\uFEFFx New item\r\nx Passport\r\n\r\nx Jacket\r\nx Charger';
  await files.writeText(path, remote, { etag: seen.etag });

  const cleared = await uncheckEverything(files, seen);
  assert.equal(cleared.outcome, 'saved');
  assert.equal((await readChecklist(files, path)).text, '\uFEFFx New item\r\nPassport\r\n\r\nx Jacket\r\nCharger');
});

test('a cached checklist retains its last confirmed text and cannot supply a write version', async () => {
  const path = 'checklists/packing.txt';
  const response = { status: 200, text: packing, etag: '"confirmed"', cached: true };
  const files = {
    readText: async () => response,
    writeText: async () => assert.fail('cached version must not be written'),
  };
  const cached = await readChecklist(files, path);
  assert.deepEqual(cached, { path, text: packing, etag: '"confirmed"', cached: true });
  await assert.rejects(checkItem(files, cached, 0, false), /Reconnect to WebDAV/u);
  await assert.rejects(checklistVersion(files, path), /Reconnect to WebDAV/u);
  assert.equal(await readChecklist({ readText: async () => ({ status: 404 }) }, path), null);
});

test('a copy of a template has no checks, never replaces a file and leaves the template unchanged', async () => {
  const template = 'x Passport\nCharger\n';
  const files = memoryChecklistFiles({ 'checklists/templates/packing.txt': template, 'checklists/athens-packing.txt': 'mine' });
  const path = await createFromTemplate(files, 'checklists/templates/packing.txt', 'athens-packing', new Set());
  assert.equal(path, 'checklists/athens-packing-2.txt');
  assert.equal(files.files.get(path), 'Passport\nCharger\n');
  assert.equal(files.files.get('checklists/athens-packing.txt'), 'mine');
  assert.equal(files.files.get('checklists/templates/packing.txt'), template);
});

test('a missing linked checklist is created at its own path, from a template or empty', async () => {
  const files = memoryChecklistFiles({ 'checklists/templates/packing.txt': 'x Passport\n' });
  assert.equal(await createMissingChecklist(files, 'checklists/trip.txt', 'checklists/templates/packing.txt'), true);
  assert.equal(files.files.get('checklists/trip.txt'), 'Passport\n');
  assert.equal(await createMissingChecklist(files, 'checklists/trip.txt'), false, 'an existing file is kept');
  assert.equal(files.files.get('checklists/trip.txt'), 'Passport\n');
  await assert.rejects(createMissingChecklist(files, 'checklists/templates/new.txt'));
});

test('new checklists and templates are created independently, without overwriting a concurrent file', async () => {
  const files = memoryChecklistFiles({ 'checklists/templates/travel.txt': 'Existing' });
  const known = new Set();
  const [checklist, template] = await Promise.all([
    createNamedChecklist(files, 'travel', 'Passport\n\nCharger', known),
    createNamedChecklist(files, 'travel', 'x Passport\n\nx Charger', known, true),
  ]);
  assert.equal(checklist, 'checklists/travel.txt');
  assert.equal(template, 'checklists/templates/travel-2.txt');
  assert.equal(files.files.get(checklist), 'Passport\n\nCharger');
  assert.equal(files.files.get(template), 'Passport\n\nCharger');
  assert.equal(files.files.get('checklists/templates/travel.txt'), 'Existing');
});

test('an authored template rejects an ambiguous checked item before creating a file', async () => {
  const files = memoryChecklistFiles();
  const original = '\uFEFFx Passport\r\n\r\nx x Charger';
  await assert.rejects(() => createNamedChecklist(files, 'travel', original, new Set(), true), (error) => {
    assert.ok(error instanceof UnrepresentableChecklistItemError);
    assert.deepEqual(error.item, { line: 2, text: 'x Charger', checked: true });
    return true;
  });
  assert.equal(files.files.size, 0);
});

test('adding from an open checklist appends an unchecked item over the latest file version', async () => {
  const files = memoryChecklistFiles();
  const path = await createNamedChecklist(files, 'travel', '', new Set());
  const empty = await readChecklist(files, path);
  assert.equal(empty.text, '');
  const firstItem = await addChecklistItem(files, empty, ' Passport ');
  assert.equal(firstItem.text, 'Passport');
  await files.writeText(path, 'x Passport\r\n\r\nCharger\r\n', { etag: firstItem.etag });
  const latest = await addChecklistItem(files, firstItem, 'x ray paperwork');
  assert.equal(latest.text, 'x Passport\r\n\r\nCharger\r\n x ray paperwork\r\n');
  assert.deepEqual(checklistItems(latest.text).map(({ checked }) => checked), [true, false, false]);
  await assert.rejects(addChecklistItem(files, latest, 'One\nTwo'), /one checklist item/);
});

test('ambiguous uncheck writes a revised item only after validation on the observed version', async () => {
  const path = 'checklists/travel.txt';
  const original = '\uFEFFx x coordinate\r\n\r\nx Passport\r\n';
  const files = memoryChecklistFiles({ [path]: original });
  const viewed = await readChecklist(files, path);
  const warning = /would still be read as checked/;
  await assert.rejects(checkItem(files, viewed, 0, false), warning);
  await assert.rejects(checkItem(files, viewed, 0, false, 'x coordinate'), warning);
  await assert.rejects(uncheckEverything(files, viewed), /individually/);
  assert.equal((await readChecklist(files, path)).text, original);

  const editedElsewhere = original.replace('Passport', 'Charger');
  await files.writeText(path, editedElsewhere, { etag: viewed.etag });
  const conflict = await checkItem(files, viewed, 0, false, 'Coordinate x');
  assert.equal(conflict.outcome, 'reloaded');
  assert.equal(conflict.checklist.text, editedElsewhere);
  assert.equal((await readChecklist(files, path)).text, editedElsewhere);

  const changed = await checkItem(files, conflict.checklist, 0, false, 'Coordinate x');
  assert.equal(changed.outcome, 'saved');
  assert.equal(changed.checklist.text, '\uFEFFCoordinate x\r\n\r\nx Charger\r\n');
  assert.equal(checklistItems(changed.checklist.text.slice(1))[0].checked, false);
});

test('a cached read after a rejected append cannot confirm it and a fresh retry keeps the other edit', async () => {
  const path = 'checklists/travel.txt';
  const files = memoryChecklistFiles({ [path]: 'Bag\r\n' });
  const initial = await readChecklist(files, path);
  await files.writeText(path, 'Bag\r\nKeys\r\n', { etag: initial.etag });
  const stale = { ...files, readText: async () => ({ ...initial, status: 200, cached: true }) };
  await assert.rejects(addChecklistItem(stale, initial, 'Hat'), /Reconnect/u);
  const saved = await addChecklistItem(files, initial, 'Hat');
  assert.equal(saved.text, 'Bag\r\nKeys\r\nHat\r\n');
});

test('a direct append retry waits for a fresh read and allows a deliberate identical addition', async () => {
  const path = 'checklists/travel.txt';
  const files = memoryChecklistFiles({ [path]: 'Bag' });
  const initial = await readChecklist(files, path);
  await assert.rejects(addChecklistItem({
    ...files,
    async writeText(...args) {
      await files.writeText(...args);
      throw new Error('Reply lost');
    },
  }, initial, 'Hat'), /Reply lost/u);
  const cached = { ...files, readText: async () => ({ ...initial, status: 200, cached: true }), writeText: assert.fail };
  await assert.rejects(addChecklistItem(cached, initial, 'Hat'), /Reconnect/u);
  const saved = await addChecklistItem({ ...files, writeText: assert.fail }, initial, 'Hat');
  assert.deepEqual(saved, await readChecklist(files, path));
  assert.equal(saved.text, 'Bag\nHat');
  assert.equal((await addChecklistItem(files, saved, 'Hat')).text, 'Bag\nHat\nHat');
});

test('an uncertain direct append followed by another edit requires review before saving again', async () => {
  const path = 'checklists/travel.txt';
  const files = memoryChecklistFiles({ [path]: 'Bag' });
  const initial = await readChecklist(files, path);
  await assert.rejects(addChecklistItem({
    ...files,
    async writeText(name, body, condition) {
      const saved = await files.writeText(name, body, condition);
      await files.writeText(name, body + '\nKeys', { etag: saved.etag });
      return { status: 503 };
    },
  }, initial, 'Hat'), /could not be saved/u);
  await assert.rejects(addChecklistItem({ ...files, writeText: assert.fail }, initial, 'Hat'), /Reopen/u);
  assert.equal((await readChecklist(files, path)).text, 'Bag\nHat\nKeys');
});

test('a successful checklist save without a new ETag does not invite a duplicate append', async () => {
  const path = 'checklists/travel.txt';
  const files = memoryChecklistFiles({ [path]: '' });
  const read = files.readText;
  const write = files.writeText;
  const initial = await readChecklist(files, path);
  let unavailable = false;
  let writes = 0;
  files.readText = async (target) => {
    if (unavailable) throw new Error('Offline after save');
    return read(target);
  };
  files.writeText = async (...args) => {
    writes++;
    const result = await write(...args);
    return { status: result.status };
  };
  unavailable = true;
  const added = await addChecklistItem(files, initial, 'Passport');
  assert.equal(added.etag, undefined);
  assert.equal(added.text, 'Passport');
  unavailable = false;
  const second = await addChecklistItem(files, added, 'Charger');
  assert.ok(second.etag);
  assert.equal(second.text, 'Passport\nCharger');
  assert.equal(writes, 2);
});

test('deletion protects a changed file and leaves checklist copies and other files available', async () => {
  const template = 'checklists/templates/packing.txt';
  const checklist = 'checklists/packing.txt';
  const files = memoryChecklistFiles({ [template]: 'Passport', [checklist]: 'x Passport' });
  const previous = await checklistVersion(files, template);
  await files.writeText(template, 'Passport\nSocks', { etag: previous.etag });
  assert.equal(await deleteChecklist(files, template, previous), 'changed');
  assert.equal(files.files.get(template), 'Passport\nSocks');
  assert.equal(await deleteChecklist(files, template, await checklistVersion(files, template)), 'deleted');
  assert.equal(await checklistVersion(files, template), null);
  assert.equal(files.files.get(checklist), 'x Passport');
  const version = await checklistVersion(files, checklist);
  assert.equal(await deleteChecklist(files, checklist, version), 'deleted');
  assert.equal(await deleteChecklist(files, checklist, version), 'deleted');
});

test('the built-in Weekly Review creates an unchecked copy without saving a template file', async () => {
  const files = memoryChecklistFiles({ [samplePath]: 'x mine\n' });
  const index = await listChecklists(files);
  const copy = await createWeeklyReviewChecklist(files, index);
  assert.equal(copy, 'checklists/weekly-review-2.txt');
  assert.equal(files.files.has(sampleTemplatePath), false);
  assert.equal(files.files.get(samplePath), 'x mine\n');
  assert.equal(files.files.get(copy), weeklyReviewTemplate);
  assert.ok(checklistItems(files.files.get(copy)).every(({ checked }) => !checked));
});

test('Weekly Review uses the saved template and handles competing checklist creation', async () => {
  const saved = 'x My custom review\n';
  const files = memoryChecklistFiles({ [sampleTemplatePath]: saved });
  const index = await listChecklists(files);
  const copies = await Promise.all([
    createWeeklyReviewChecklist(files, index),
    createWeeklyReviewChecklist(files, index),
  ]);
  assert.deepEqual(copies.sort(), ['checklists/weekly-review-2.txt', samplePath]);
  assert.equal(files.files.get(sampleTemplatePath), saved);
  for (const copy of copies) assert.equal(files.files.get(copy), 'My custom review\n');
});

test('provisioning Weekly Review keeps a saved template and restores a deleted one', async () => {
  const files = memoryChecklistFiles();
  await ensureWeeklyReviewTemplate(files);
  assert.equal(files.files.get(sampleTemplatePath), weeklyReviewTemplate);
  assert.equal(files.files.has(samplePath), false);
  await files.writeText(sampleTemplatePath, 'My custom review\n', { etag: (await readChecklist(files, sampleTemplatePath)).etag });
  await ensureWeeklyReviewTemplate(files);
  assert.equal(files.files.get(sampleTemplatePath), 'My custom review\n');
  await deleteChecklist(files, sampleTemplatePath, await checklistVersion(files, sampleTemplatePath));
  await ensureWeeklyReviewTemplate(files);
  assert.equal(files.files.get(sampleTemplatePath), weeklyReviewTemplate);
});
test('checklists can open while the templates directory is still loading', async () => {
  const files = memoryChecklistFiles({ 'checklists/packing.txt': 'Pack bag' });
  let releaseTemplates;
  const templates = new Promise((resolve) => { releaseTemplates = resolve; });
  let showChecklists;
  const visible = new Promise((resolve) => { showChecklists = resolve; });
  const loading = listChecklists({
    ...files,
    list: (folder) => folder === 'checklists/templates' ? templates : files.list(folder),
  }, showChecklists);
  assert.deepEqual(await visible, ['checklists/packing.txt']);
  releaseTemplates({ entries: [{ path: 'checklists/templates/travel.txt', directory: false }] });
  assert.deepEqual(await loading, { checklists: ['checklists/packing.txt'], templates: ['checklists/templates/travel.txt'] });
});
