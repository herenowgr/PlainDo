// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canMoveRecordTo, draftActionContexts, draftRecordLine, editableFields, fieldValue, incompatibleFields, projectSuggestion, saveRecord,
} from '../src/application/recordEditor.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { horizonLinks, metadataValues } from '../src/core/rules/relationships.ts';
import { closeRecord, restoreRecord } from '../src/application/recordLifecycle.ts';

const today = '2026-12-11';

test('the Inbox editor writes an explicit URL separately and preserves the description and file links', () => {
  const description = 'Read https://example.com/note';
  const original = `${today} ${description}  file:files/old%20note.pdf custom:keep`;
  const base = { ...emptyCollection(), 'inbox.txt': original };
  const [source] = readRecords(base);
  const url = 'https://example.com/source?day=1#notes';
  const file = 'files/old note.pdf\nfiles/second note.pdf';
  const raw = draftRecordLine(original, description, { contexts: '@home', url, file }, undefined, 'inbox.txt');
  const saved = saveRecord(base, { source, destination: 'inbox.txt', raw });
  assert.equal(saved['inbox.txt'], `${today} ${description}  file:files/old%20note.pdf file:files/second%20note.pdf custom:keep @home url:${url}`);
  const [updated] = readRecords(saved);
  assert.equal(updated.record.description, description);
  assert.deepEqual(updated.record.contexts, ['home']);
  assert.deepEqual(metadataValues(updated, 'url'), [url]);
  assert.equal(fieldValue(updated.record, 'file'), file);
});

test('moving an Inbox record to Projects and editing the project retain files, URL and path', () => {
  const description = 'Prepare the workshop';
  const original = `${today} ${description} file:files/brief.pdf path:documents/brief custom:keep`;
  const base = { ...emptyCollection(), 'inbox.txt': original };
  const [source] = readRecords(base);
  const url = 'https://example.test/workshop';
  const file = 'files/brief.pdf\nfiles/agenda.pdf';
  const raw = draftRecordLine(original, description, { projects: '+workshop', url, file }, undefined, 'projects.txt');
  const moved = saveRecord(base, { source, destination: 'projects.txt', raw });
  assert.equal(moved['inbox.txt'], '');
  const [project] = readRecords(moved);
  const edited = draftRecordLine(project.raw, project.record.description, { file: file + '\nfiles/notes.pdf' }, undefined, 'projects.txt');
  const [saved] = readRecords(saveRecord(moved, { source: project, destination: 'projects.txt', raw: edited }));
  assert.deepEqual(metadataValues(saved, 'url'), [url]);
  assert.deepEqual(metadataValues(saved, 'path'), ['documents/brief']);
  assert.equal(fieldValue(saved.record, 'file'), file + '\nfiles/notes.pdf');
  assert.match(saved.raw, /custom:keep/u);
});

test('links a new project to an Area and preserves or clears its link through explicit lifecycle choices', () => {
  const base = {
    ...emptyCollection(),
    'horizons.txt': 'Area of focus h:2\r\nSeparate purpose h:5 id:h5\n',
    'todo.txt': 'Related action +project\n',
  };
  const area = readRecords(base).find(({ file }) => file === 'horizons.txt');
  const linked = saveRecord(base, { destination: 'projects.txt', raw: 'Outcome +project', links: { area } });
  const find = (collection, name) => readRecords(collection).find(({ record }) => record.description === name);
  const project = find(linked, 'Outcome');
  const areaId = metadataValues(find(linked, 'Area of focus'), 'id')[0];
  assert.match(areaId, /^h\d+$/u);
  assert.equal(horizonLinks(readRecords(linked), project).area.record.description, 'Area of focus');

  const changedLevel = saveRecord(linked, {
    source: find(linked, 'Area of focus'), destination: 'horizons.txt', raw: `Area of focus h:3 id:${areaId}`,
  });
  assert.equal(changedLevel['projects.txt'], linked['projects.txt']);
  assert.equal(horizonLinks(readRecords(changedLevel), find(changedLevel, 'Outcome')).area, undefined);
  const restoredLevel = saveRecord(changedLevel, {
    source: find(changedLevel, 'Area of focus'), destination: 'horizons.txt', raw: `Area of focus h:2 id:${areaId}`,
  });
  assert.equal(horizonLinks(readRecords(restoredLevel), find(restoredLevel, 'Outcome')).area.record.description, 'Area of focus');

  assert.throws(() => saveRecord(linked, {
    source: project, destination: 'somedaymaybe.txt', raw: project.raw,
  }), /Confirm removal/u);
  const deferred = saveRecord(linked, {
    source: project, destination: 'somedaymaybe.txt', raw: project.raw, removeIncompatible: true,
  });
  assert.deepEqual(metadataValues(find(deferred, 'Outcome'), 'area'), []);
  assert.equal(deferred['todo.txt'], linked['todo.txt']);
  assert.equal(deferred['horizons.txt'], linked['horizons.txt']);

  const archived = closeRecord(linked, project, { date: today, outcome: 'completed' });
  assert.deepEqual(metadataValues(find(archived, 'Outcome'), 'area'), [areaId]);
  const restored = restoreRecord(archived, find(archived, 'Outcome'));
  assert.equal(horizonLinks(readRecords(restored), find(restored, 'Outcome')).area.record.description, 'Area of focus');
  assert.equal(restored['horizons.txt'], linked['horizons.txt']);
});

test('deferring a project keeps its identity and linked records without closing it', () => {
  const project = '2026-12-11 Renovate kitchen +kitchen id:k1 after:upstream custom:keep';
  const action = '2026-12-11 Choose tiles +kitchen id:a1';
  const waiting = '2026-12-11 Receive samples +kitchen who:Nikos';
  const base = { ...emptyCollection(), 'projects.txt': project, 'todo.txt': action, 'waitingfor.txt': waiting };
  const source = readRecords(base).find(({file}) => file === 'projects.txt');
  assert.equal(canMoveRecordTo('projects.txt', 'somedaymaybe.txt'), true);
  assert.equal(canMoveRecordTo('projects.txt', 'inbox.txt'), false);
  assert.throws(() => saveRecord(base, { source, destination: 'somedaymaybe.txt', raw: project }), /Confirm removal/u);

  const deferred = saveRecord(base, { source, destination: 'somedaymaybe.txt', raw: project, removeIncompatible: true });
  const raw = '2026-12-11 Renovate kitchen +kitchen id:k1 custom:keep';
  assert.deepEqual(deferred, { ...base, 'projects.txt': '', 'somedaymaybe.txt': raw });
  const saved = readRecords(deferred).find(({file}) => file === 'somedaymaybe.txt');
  assert.deepEqual(saveRecord(deferred, { source: saved, destination: 'projects.txt', raw }), { ...base, 'projects.txt': raw });
});

test('project editor round-trips multiple file links, including checklists', () => {
  const original = '2026-12-11 Plan Athens +athens file:files/brief.pdf';
  const base = { ...emptyCollection(), 'projects.txt': original };
  const [source] = readRecords(base);
  assert.ok(editableFields['projects.txt'].includes('file'));
  const links = 'files/brief.pdf\nchecklists/packing.txt\nfiles/Travel plan.pdf';
  const raw = draftRecordLine(original, source.record.description, { file: links });
  const collection = saveRecord(base, { source, destination: 'projects.txt', raw });
  assert.match(collection['projects.txt'], /file:checklists\/packing\.txt file:files\/Travel%20plan\.pdf/u);
  const [saved] = readRecords(collection);
  assert.equal(fieldValue(saved.record, 'file'), links);
  assert.deepEqual(saved.record.projects, ['athens']);
});

test('file fields round-trip literal percent sequences while retaining existing link tokens', () => {
  const original = '2026-12-11 Plan Athens +athens file:files/Travel%2dnotes.pdf';
  const [source] = readRecords({ ...emptyCollection(), 'projects.txt': original });
  const links = 'files/Travel-notes.pdf\nfiles/Plan%41 notes.pdf';
  const raw = draftRecordLine(original, source.record.description, { file: links });
  assert.match(raw, /file:files\/Travel%2dnotes\.pdf file:files\/Plan%2541%20notes\.pdf/u);
  const [updated] = readRecords({ ...emptyCollection(), 'projects.txt': raw });
  assert.equal(fieldValue(updated.record, 'file'), links);
  assert.deepEqual(updated.record.metadata.filter(({ key }) => key === 'file').map(({ value }) => attachmentPath(value)),
    links.split('\n'));
});

test('links actions to projects while keeping Inbox clarification available', () => {
  const raw = 'Prepare the kitchen +kitchen';
  const base = { ...emptyCollection(), 'inbox.txt': raw, 'todo.txt': raw, 'waitingfor.txt': raw };
  const [inbox, action, waiting] = readRecords(base);
  for (const source of [action, waiting]) {
    assert.equal(canMoveRecordTo(source.file, 'projects.txt'), false);
    assert.throws(() => saveRecord(base, { source, destination: 'projects.txt', raw }), /link this item to a project/);
    const linked = saveRecord(base, { source, destination: source.file, raw: raw.replace('+kitchen', '+renovation') });
    assert.equal(linked[source.file], 'Prepare the kitchen +renovation');
  }
  assert.equal(canMoveRecordTo(inbox.file, 'projects.txt'), true);
  const clarified = saveRecord(base, { source: inbox, destination: 'projects.txt', raw });
  assert.equal(clarified['inbox.txt'], '');
  assert.equal(clarified['projects.txt'], raw);
});

test('preserves imported energy contexts unless explicitly replaced or cleared', () => {
  const raw = 'Review notes  @lowenergy @computer @highenergy @LowEnergy @@lowenergy @lowenergy id:note custom:a:b';
  const base = { ...emptyCollection(), 'todo.txt': `Keep  me\r\n${raw}\nKeep  this too` };
  const source = readRecords(base)[1];
  const { contexts, description } = source.record;
  const edit = (title, editedContexts, energy) => draftRecordLine(raw, title, {
    contexts: draftActionContexts(contexts, editedContexts, energy),
  });
  assert.equal(edit(description), raw);
  const renamed = saveRecord(base, { source, destination: 'todo.txt', raw: edit('Read notes') });
  assert.equal(renamed['todo.txt'],
    'Keep  me\r\nRead notes  @lowenergy @computer @highenergy @LowEnergy @@lowenergy @lowenergy id:note custom:a:b\nKeep  this too');
  assert.equal(edit(description, '@phone @LowEnergy @@lowenergy'),
    'Review notes  @lowenergy @highenergy @LowEnergy @@lowenergy @lowenergy @phone id:note custom:a:b');
  assert.equal(edit(description, undefined, 'mediumenergy'),
    'Review notes @computer @LowEnergy @@lowenergy @mediumenergy id:note custom:a:b');
  assert.equal(edit(description, undefined, ''), 'Review notes @computer @LowEnergy @@lowenergy id:note custom:a:b');
  assert.throws(() => edit(description, '@phone @lowenergy'), /Choose an energy level/);
});

test('creates only selected project drafts with the action in one logical edit', () => {
  const base = { ...emptyCollection(), 'projects.txt': 'Existing outcome +existing', 'todo.txt': 'Original +legacy' };
  const source = readRecords(base).find(({ file }) => file === 'todo.txt');
  const options = {
    destination: 'todo.txt',
    source,
    raw: 'Updated +new',
    newProjects: ['Finish the new outcome +new', 'Discard this draft +unused'],
  };
  const result = saveRecord(base, options);
  assert.equal(result['todo.txt'], options.raw);
  assert.equal(result['projects.txt'], 'Existing outcome +existing\nFinish the new outcome +new');
  assert.throws(() => saveRecord(base, {
    ...options, raw: 'Updated +existing', newProjects: ['Finish the new outcome +new', 'Duplicate +existing'],
  }), /already in use/);
  assert.equal(base['todo.txt'], 'Original +legacy');
  assert.equal(base['projects.txt'], 'Existing outcome +existing');
});

test('moves to Waiting For with optional fields and keeps identity and repeated links', () => {
  const raw = '2026-12-09 Request a quote +kitchen id:8 extra:a:b url:https://a.example url:https://b.example';
  const base = { ...emptyCollection(), 'inbox.txt': `Keep me\r\n${raw}\n` };
  const source = readRecords(base)[1];
  const candidate = draftRecordLine(raw, source.record.description, {
    projects: 'kitchen', who: 'Anna', due: '2026-12-12',
  });
  const result = saveRecord(base, { source, destination: 'waitingfor.txt', raw: candidate });
  assert.equal(base['waitingfor.txt'], '');
  assert.equal(result['inbox.txt'], 'Keep me\r\n');
  assert.equal(result['waitingfor.txt'], `${raw} who:Anna due:2026-12-12`);
  assert.throws(() => saveRecord(base, {
    source, destination: 'waitingfor.txt', raw: candidate.replace('id:8', 'id:9'),
  }), /existing record ID/);
});

test('requires a valid Ticklers date and confirms removing incompatible fields', () => {
  const base = { ...emptyCollection(), 'waitingfor.txt': '2026-12-09 Request a quote id:8 who:Anna' };
  const [source] = readRecords(base);
  assert.deepEqual(incompatibleFields(source.record, 'ticklers.txt'), [{ key: 'who', value: 'Anna' }]);
  const move = (raw, removeIncompatible) => saveRecord(base, {
    source, destination: 'ticklers.txt', raw, removeIncompatible,
  });
  assert.throws(() => move(source.raw, true), /reminder date/);
  assert.throws(() => move(`${source.raw} t:2026-02-31`, true), /valid start date/);
  assert.throws(() => move(`${source.raw} t:2026-12-20`, false), /Confirm removal/);
  const result = move(`${source.raw} t:2026-12-20`, true);
  assert.equal(result['waitingfor.txt'], '');
  assert.equal(result['ticklers.txt'], '2026-12-09 Request a quote id:8 t:2026-12-20');
});

test('creates a project and Horizon, and edits plain text without rewriting nearby lines', () => {
  const project = projectSuggestion('Κουζίνα έτοιμη');
  assert.equal(project, 'κουζίνα_έτοιμη');
  const base = saveRecord(emptyCollection(), {
    destination: 'projects.txt', raw: draftRecordLine('', 'Κουζίνα έτοιμη', { projects: project }, today),
  });
  assert.match(base['projects.txt'], /\+κουζίνα_έτοιμη$/u);
  assert.throws(() => saveRecord(base, { destination: 'horizons.txt', raw: 'A new perspective h:7' }), /2 to 5/);
  assert.throws(() => saveRecord(base, { destination: 'horizons.txt', raw: 'A new perspective' }), /Select a horizon/);
  const withHorizon = saveRecord(base, {
    destination: 'horizons.txt', raw: draftRecordLine('', 'A new perspective', { h: '5' }, today),
  });
  const fixture = { ...withHorizon, 'reference.txt': '\uFEFFkeep  one\r\n2026-12-01 Edit this custom:a:b\nkeep  two' };
  const source = readRecords(fixture).find(({ raw }) => raw.includes('Edit this'));
  const edited = saveRecord(fixture, {
    destination: 'reference.txt', source, raw: '2026-12-01 Edited custom:a:b file:notes/a.txt file:notes/b.txt',
  });
  assert.equal(edited['reference.txt'], '\uFEFFkeep  one\r\n2026-12-01 Edited custom:a:b file:notes/a.txt file:notes/b.txt\nkeep  two');
});

test('renames project memberships in active files and validates changed relationships', () => {
  const base = {
    ...emptyCollection(),
    'projects.txt': 'Outcome +old',
    'todo.txt': 'First  +old id:t1\r\nSecond after:t1 id:t2',
    'waitingfor.txt': 'Wait +old +another',
    'done.txt': 'x Closed +old',
  };
  const records = readRecords(base);
  const source = records.find(({ file }) => file === 'projects.txt');
  const renamed = saveRecord(base, { source, destination: 'projects.txt', raw: 'Outcome +new' });
  assert.equal(renamed['todo.txt'], 'First  +new id:t1\r\nSecond after:t1 id:t2');
  assert.equal(renamed['waitingfor.txt'], 'Wait +new +another');
  assert.equal(renamed['done.txt'], 'x Closed +old');
  const action = records.find(({ raw }) => raw.startsWith('First'));
  assert.throws(() => saveRecord(base, {
    source: action, destination: 'todo.txt', raw: `${action.raw} after:t2`,
  }), /cycle/);
});

test('preserves neighboring bytes when editing a record shifted by sync, and rejects changed content', () => {
  const raw = 'Walk the dog id:walk';
  const source = readRecords({ ...emptyCollection(), 'todo.txt': raw })[0];
  const destination = 'todo.txt';
  const shifted = { ...emptyCollection(), [destination]: `\uFEFFKeep  spaces\r\n${raw}\nKeep   last` };
  const edit = { source, destination, raw: 'Walk in the park id:walk' };
  assert.equal(saveRecord(shifted, edit)[destination], '\uFEFFKeep  spaces\r\nWalk in the park id:walk\nKeep   last');

  const synchronized = { ...shifted, [destination]: shifted[destination].replace(raw, 'Walk after lunch id:walk') };
  assert.throws(() => saveRecord(synchronized, edit), /changed on another device/u);
  assert.equal(synchronized[destination], '\uFEFFKeep  spaces\r\nWalk after lunch id:walk\nKeep   last');
});

test('requires open child relationships to be resolved before moving their parent out of Actions', () => {
  const base = { ...emptyCollection(), 'todo.txt': 'Parent id:t1\nChild id:t2 parent:t1' };
  const [parent, child] = readRecords(base);
  assert.throws(() => saveRecord(base, {
    source: parent, destination: 'todo.txt', raw: `${parent.raw} parent:t2`,
  }), /cycle/u);
  assert.throws(() => saveRecord(base, {
    source: parent, destination: 'waitingfor.txt', raw: parent.raw,
  }), /Resolve the open subtask/);
  const moved = saveRecord(base, {
    source: child, destination: 'waitingfor.txt', raw: child.raw, removeIncompatible: true,
  });
  assert.equal(moved['waitingfor.txt'], 'Child id:t2');
  assert.equal(moved['todo.txt'], 'Parent id:t1\n');
});

test('rejects project records with multiple project tags', () => {
  assert.throws(() => saveRecord(emptyCollection(), {
    destination: 'projects.txt', raw: 'Plan +one +two',
  }), /exactly one project tag/);
});
