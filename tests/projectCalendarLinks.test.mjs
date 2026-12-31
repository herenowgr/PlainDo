// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLinkAddition, createLinkRefresh, createLinkRemoval, decodeLinkOperation, encodeLinkOperation,
  linkOperationIdFromFilename, linkOperationPath, maxLinkOperationBytes, mergeLinkHistory, projectCalendarLinks,
  projectLinksFor, sameLinkOperation,
} from '../src/application/projectCalendarLinks.ts';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const snap = (over = {}) => ({
  title: 'Review drawings', calendar: 'Studio', start: '2027-01-19T10:00:00Z', end: '2027-01-19T10:30:00Z',
  checkedAt: '2027-01-12T12:00:00Z', state: 'confirmed', ...over,
});
const event = (over = {}) => ({
  source: { kind: 'caldav', key: 'v1:studio' }, uid: 'event-1@example.invalid', occurrence: null, snapshot: snap(), ...over,
});
const listing = (...operations) => operations.map(({ id: uuid, text }) => ({ name: `${uuid}.json`, content: text }));
const project = (...operations) => projectCalendarLinks(mergeLinkHistory([], listing(...operations)).operations);
const additions = (projection) => projection.links.map((link) => link.additions);
const kinds = (projection, kind) => projection.issues.filter((issue) => issue.kind === kind);

test('an operation round-trips through its canonical file and lost-create read-back', () => {
  const added = createLinkAddition('p123', event(), [id(9), id(3)], id(1));
  assert.equal(added.path, `.gtd/project-calendar-links/${id(1)}.json`);
  assert.equal(linkOperationPath(id(1)), added.path);
  assert.equal(linkOperationIdFromFilename(`${id(1)}.json`), id(1));
  assert.deepEqual(added.operation.remove, [id(3), id(9)]);
  const decoded = decodeLinkOperation(`${id(1)}.json`, new TextEncoder().encode(added.text));
  assert.equal(decoded.ok, true);
  assert.deepEqual(decoded.operation, added.operation);
  assert.equal(encodeLinkOperation(decoded.operation), added.text);
  // A read-back with different whitespace or key order is the same operation; another payload is not.
  const reordered = JSON.stringify({ project: 'p123', remove: [id(9), id(3)], add: JSON.parse(added.text).add, version: 1 }, null, 2);
  assert.equal(sameLinkOperation(decodeLinkOperation(`${id(1)}.json`, reordered).operation, added.operation), true);
  const other = createLinkAddition('p123', event({ uid: 'other@example.invalid' }), [], id(1));
  assert.equal(sameLinkOperation(other.operation, added.operation), false);
  assert.throws(() => createLinkAddition('Project', event(), [], id(2)), /Invalid calendar link \(project\)/u);
  assert.throws(() => createLinkRemoval({ project: 'p1', additions: [] }, id(2)), /remove/u);
});

test('two offline devices converge on independent additions in either merge order', () => {
  const a = createLinkAddition('p1', event(), [], id(1));
  const b = createLinkAddition('p1', event({ uid: 'event-2@example.invalid', snapshot: snap({ title: 'Site visit' }) }), [], id(2));
  const deviceA = mergeLinkHistory([a], listing(b));
  const deviceB = mergeLinkHistory([b], listing(a));
  assert.deepEqual(deviceA.operations, deviceB.operations);
  const left = projectCalendarLinks(deviceA.operations);
  assert.deepEqual(left, projectCalendarLinks([...deviceB.operations].reverse()));
  assert.deepEqual(additions(left), [[id(1)], [id(2)]]);
  assert.deepEqual(left.issues, []);
  // The same link chosen on both devices projects as one row with both additions.
  const twin = createLinkAddition('p1', event({ snapshot: snap({ checkedAt: '2027-01-13T08:00:00Z', title: 'Review drawings v2' }) }), [], id(3));
  const both = project(a, twin);
  assert.deepEqual(additions(both), [[id(1), id(3)]]);
  assert.equal(both.links[0].snapshot.title, 'Review drawings v2');
  assert.deepEqual(both.links[0].snapshotFrom, { addition: id(3), revision: 0, operation: id(3) });
  assert.deepEqual(project(createLinkRemoval(both.links[0], id(4)), twin, a).links, []);
});

test('a remove received before its addition still wins for that addition only', () => {
  const remove = createLinkRemoval({ project: 'p1', additions: [id(1)] }, id(9));
  const early = project(remove);
  assert.deepEqual(early, { links: [], issues: [] });
  const a = createLinkAddition('p1', event(), [], id(1));
  const later = mergeLinkHistory(mergeLinkHistory([], listing(remove)).operations, listing(a));
  assert.deepEqual(projectCalendarLinks(later.operations).links, []);
  assert.deepEqual(project(a, remove), projectCalendarLinks(later.operations));
  // A concurrent addition for the same event that the remover never saw survives.
  const unseen = createLinkAddition('p1', event(), [], id(2));
  assert.deepEqual(additions(project(remove, unseen, a)), [[id(2)]]);
});

test('an unseen concurrent re-add stays linked and a replacement removes only what was observed', () => {
  const a = createLinkAddition('p1', event(), [], id(1));
  const observedByB = project(a).links[0];
  const unlink = createLinkRemoval(observedByB, id(5));
  const reAdd = createLinkAddition('p1', event({ snapshot: snap({ checkedAt: '2027-01-14T09:00:00Z' }) }), [], id(6));
  const merged = project(a, unlink, reAdd);
  assert.deepEqual(additions(merged), [[id(6)]]);
  assert.equal(merged.links[0].snapshot.checkedAt, '2027-01-14T09:00:00Z');
  const replacement = createLinkAddition('p1', event({ uid: 'event-3@example.invalid' }), merged.links[0].additions, id(8));
  const replaced = project(reAdd, a, replacement, unlink);
  assert.deepEqual(replaced.links.map(({ uid, additions: ids }) => [uid, ids]), [['event-3@example.invalid', [id(8)]]]);
});

test('duplicate display details stay separate when the event identity differs', () => {
  const sameDisplay = [
    createLinkAddition('p1', event({ uid: 'a@example.invalid' }), [], id(1)),
    createLinkAddition('p1', event({ uid: 'b@example.invalid' }), [], id(2)),
    createLinkAddition('p1', event({ occurrence: { kind: 'utc', value: '2027-01-19T10:00:00Z' } }), [], id(3)),
    createLinkAddition('p1', event({ occurrence: { kind: 'floating', value: '2027-01-19T10:00:00' } }), [], id(4)),
    createLinkAddition('p1', event({ occurrence: { kind: 'date', value: '2027-01-19' } }), [], id(5)),
    createLinkAddition('p1', event({ uid: 'event-1@example.invalid' }), [], id(6)),
    createLinkAddition('p2', event(), [], id(7)),
  ];
  const result = project(...sameDisplay);
  assert.equal(result.links.length, 7);
  assert.deepEqual(projectLinksFor(result, 'p1').flatMap((link) => link.additions).sort(), [1, 2, 3, 4, 5, 6].map(id));
  assert.deepEqual(projectLinksFor(result, 'p1').find((link) => link.occurrence === null && link.uid === 'event-1@example.invalid').additions, [id(6)]);
  assert.deepEqual(projectLinksFor(result, 'p2').map((link) => link.additions), [[id(7)]]);
});

test('identical UIDs in different calendars and installation-scoped sources stay independent', () => {
  const uid = 'shared-uid@example.invalid';
  const sources = [
    { kind: 'caldav', key: 'v1:aaa' }, { kind: 'caldav', key: 'v1:bbb' },
    { kind: 'android', key: 'inst-1:cal-7' }, { kind: 'local', key: 'inst-1:cal-7' }, { kind: 'android', key: 'inst-2:cal-7' },
  ];
  const result = project(...sources.map((source, index) => createLinkAddition('p1', event({ source, uid }), [], id(index + 1))));
  assert.equal(result.links.length, 5);
  assert.deepEqual(result.links.map((link) => [link.source.kind, link.source.key, link.deviceScoped]).sort(), [
    ['android', 'inst-1:cal-7', true], ['android', 'inst-2:cal-7', true], ['caldav', 'v1:aaa', false],
    ['caldav', 'v1:bbb', false], ['local', 'inst-1:cal-7', true],
  ]);
  const removeOne = createLinkRemoval({ project: 'p1', additions: [id(3)] }, id(10));
  assert.equal(project(removeOne, ...sources.map((source, index) => createLinkAddition('p1', event({ source, uid }), [], id(index + 1)))).links.length, 4);
});

test('refresh revisions apply only to an active device-scoped addition', () => {
  const device = { kind: 'android', key: 'inst-1:cal-7' };
  const a = createLinkAddition('p1', event({ source: device }), [], id(1));
  const r1 = createLinkRefresh('p1', id(1), 1, snap({ title: 'Moved', start: '2027-01-20T10:00:00Z', end: '2027-01-20T11:00:00Z' }), id(11));
  const r2 = createLinkRefresh('p1', id(1), 2, snap({ title: 'Moved again', checkedAt: '2027-01-15T00:00:00Z' }), id(12));
  const forward = project(a, r1, r2);
  assert.deepEqual(forward, projectCalendarLinks([...mergeLinkHistory([], listing(r2, a, r1)).operations].reverse()));
  assert.equal(forward.links[0].snapshot.title, 'Moved again');
  assert.deepEqual(forward.links[0].snapshotFrom, { addition: id(1), revision: 2, operation: id(12) });

  const sameRevision = createLinkRefresh('p1', id(1), 2, snap({ title: 'Other copy' }), id(13));
  const tie = project(sameRevision, r2, a, r1);
  assert.equal(tie.links[0].snapshot.title, 'Other copy');
  assert.deepEqual(kinds(tie, 'refresh-revision-conflict'), [
    { kind: 'refresh-revision-conflict', addition: id(1), revision: 2, operations: [id(12), id(13)] },
  ]);
  assert.deepEqual(kinds(project(a, r1, r2, createLinkRefresh('p1', id(1), 3, snap(), id(14)), sameRevision), 'refresh-revision-conflict'), []);

  // A stale refresh with a higher revision cannot resurrect an unlinked addition.
  const unlink = createLinkRemoval({ project: 'p1', additions: [id(1)] }, id(20));
  const stale = createLinkRefresh('p1', id(1), 9, snap({ state: 'cancelled' }), id(21));
  const unlinked = project(stale, a, r1, unlink, r2);
  assert.deepEqual(unlinked.links, []);
  assert.deepEqual(kinds(unlinked, 'refresh-inactive').map(({ operation }) => operation), [id(11), id(12), id(21)]);

  const shared = createLinkAddition('p1', event(), [], id(30));
  const caldavRefresh = createLinkRefresh('p1', id(30), 1, snap({ title: 'Changed' }), id(31));
  const live = project(shared, caldavRefresh);
  assert.equal(live.links[0].snapshot.title, 'Review drawings');
  assert.deepEqual(kinds(live, 'refresh-not-device-scoped'), [{ kind: 'refresh-not-device-scoped', operation: id(31), addition: id(30) }]);

  const waiting = createLinkRefresh('p1', id(40), 1, snap(), id(41));
  assert.deepEqual(project(waiting), { links: [], issues: [{ kind: 'refresh-awaiting-addition', operation: id(41), addition: id(40) }] });

  const otherProject = project(a, createLinkRefresh('p2', id(1), 5, snap({ title: 'Wrong' }), id(51)),
    createLinkRemoval({ project: 'p2', additions: [id(1)] }, id(52)));
  assert.deepEqual(additions(otherProject), [[id(1)]]);
  assert.equal(otherProject.links[0].snapshot.title, 'Review drawings');
  assert.deepEqual(otherProject.issues.map(({ kind }) => kind).sort(), ['refresh-project-mismatch', 'remove-project-mismatch']);
});

test('malformed operations are reported and ignored', () => {
  const valid = createLinkAddition('p1', event(), [], id(1));
  const name = `${id(1)}.json`;
  const reason = (fileName, content) => {
    const result = decodeLinkOperation(fileName, content);
    assert.equal(result.ok, false);
    return result.field ? `${result.reason}:${result.field}` : result.reason;
  };
  assert.equal(reason('notes.txt', valid.text), 'filename');
  assert.equal(reason('00000000-0000-4000-8000-00000000000A.json', valid.text), 'filename');
  assert.equal(reason(`${id(1)}.json.tmp`, valid.text), 'filename');
  assert.equal(reason('00000000-0000-0000-0000-000000000000.json', valid.text), 'filename');
  assert.equal(reason(name, `{"version":1,"project":"${'a'.repeat(maxLinkOperationBytes)}"}`), 'too-large');
  assert.equal(reason(name, new Uint8Array(maxLinkOperationBytes + 1)), 'too-large');
  assert.equal(reason(name, new Uint8Array([0x7b, 0xff, 0x7d])), 'encoding');
  assert.equal(reason(name, new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(valid.text)])), 'encoding');
  assert.equal(reason(name, '{'), 'json');
  assert.equal(reason(name, JSON.stringify({ ...JSON.parse(valid.text), version: 2 })), 'unsupported-version');
  assert.equal(reason(name, '[]'), 'invalid:operation');
  assert.equal(reason(name, '{"project":"p1","remove":["00000000-0000-4000-8000-000000000002"]}'), 'invalid:version');
  assert.equal(reason(name, '{"version":1,"project":"p1"}'), 'invalid:operation');

  const mutated = (change) => {
    const value = JSON.parse(valid.text);
    change(value);
    return reason(name, JSON.stringify(value));
  };
  const cases = [
    [(v) => { v.project = 'p'; }, 'project'], [(v) => { v.project = 'x12'; }, 'project'], [(v) => { v.project = 'p1 '; }, 'project'],
    [(v) => { v.description = 'private'; }, 'operation.description'],
    [(v) => { v.add.snapshot.attendees = []; }, 'add.snapshot.attendees'],
    [(v) => { v.add.source.key = 'https://user:secret@dav.example/cal/'; }, 'add.source.key'],
    [(v) => { v.add.source.kind = 'google'; }, 'add.source.kind'],
    [(v) => { v.add.uid = ''; }, 'add.uid'], [(v) => { v.add.uid = ' padded'; }, 'add.uid'],
    [(v) => { v.add.uid = 'line\nbreak'; }, 'add.uid'], [(v) => { v.add.uid = 'u'.repeat(513); }, 'add.uid'],
    [(v) => { delete v.add.occurrence; }, 'add.occurrence'],
    [(v) => { v.add.occurrence = { kind: 'utc', value: '2027-01-19T10:00:00' }; }, 'add.occurrence.value'],
    [(v) => { v.add.occurrence = { kind: 'tzid', value: '2027-01-19T10:00:00' }; }, 'add.occurrence.kind'],
    [(v) => { v.add.snapshot.start = '2027-02-30T10:00:00Z'; }, 'add.snapshot.start'],
    [(v) => { v.add.snapshot.end = '2027-01-19T09:00:00Z'; }, 'add.snapshot.end'],
    [(v) => { v.add.snapshot.end = '2027-01-19T10:30:00'; }, 'add.snapshot.end'],
    [(v) => { Object.assign(v.add.snapshot, { start: '2027-01-19', end: '2027-01-19' }); }, 'add.snapshot.end'],
    [(v) => { v.add.snapshot.checkedAt = '2027-01-12T12:00:00'; }, 'add.snapshot.checkedAt'],
    [(v) => { v.add.snapshot.state = 'unverified'; }, 'add.snapshot.state'],
    [(v) => { v.add.snapshot.title = 'broken \uD800'; }, 'add.snapshot.title'],
    [(v) => { v.add.snapshot.title = 't'.repeat(257); }, 'add.snapshot.title'],
    [(v) => { v.remove = []; }, 'remove'], [(v) => { v.remove = [id(1)]; }, 'remove'],
    [(v) => { v.remove = [id(2), id(2)]; }, 'remove'], [(v) => { v.remove = ['00000000-0000-4000-8000-00000000000A']; }, 'remove'],
    [(v) => { v.refresh = { addition: id(2), revision: 0, snapshot: snap() }; }, 'refresh.revision'],
    [(v) => { v.refresh = { addition: id(2), revision: 1.5, snapshot: snap() }; }, 'refresh.revision'],
    [(v) => { v.refresh = { addition: id(2), revision: '2', snapshot: snap() }; }, 'refresh.revision'],
    [(v) => { v.refresh = { addition: id(1), revision: 1, snapshot: snap() }; }, 'refresh.addition'],
  ];
  for (const [change, field] of cases) assert.equal(mutated(change), `invalid:${field}`, field);
  // An all-day snapshot with an exclusive end and an empty untitled event are valid.
  assert.equal(decodeLinkOperation(name, JSON.stringify({ ...JSON.parse(valid.text),
    add: { ...JSON.parse(valid.text).add, snapshot: snap({ title: '', start: '2027-01-19', end: '2027-01-20' }) } })).ok, true);

  const merged = mergeLinkHistory([], [
    ...listing(valid), { name: `${id(2)}.json`, content: '{' }, { name: 'desktop.ini', content: '' },
    { name: `${id(3)}.json`, content: JSON.stringify({ version: 2, project: 'p1' }) },
  ]);
  assert.deepEqual(merged.operations.map(({ id: uuid }) => uuid), [id(1)]);
  assert.deepEqual(merged.issues.map(({ kind, name: file, reason: why }) => [kind, file, why]), [
    ['ignored-file', `${id(2)}.json`, 'json'], ['ignored-file', `${id(3)}.json`, 'unsupported-version'],
    ['ignored-file', 'desktop.ini', 'filename'],
  ]);
});

test('partial, empty or conflicting listings never erase known operations', () => {
  const a = createLinkAddition('p1', event(), [], id(1));
  const b = createLinkAddition('p1', event({ uid: 'event-2@example.invalid' }), [], id(2));
  const known = mergeLinkHistory([], listing(a, b)).operations;
  const before = projectCalendarLinks(known);

  const partial = mergeLinkHistory(known, listing(a));
  assert.deepEqual(partial.operations, known);
  assert.deepEqual(partial.unlisted, [id(2)]);
  assert.deepEqual(projectCalendarLinks(partial.operations), before);

  const vanished = mergeLinkHistory(known, []);
  assert.deepEqual(vanished.operations, known);
  assert.deepEqual(vanished.unlisted, [id(1), id(2)]);

  const tampered = createLinkAddition('p1', event({ uid: 'event-2@example.invalid', snapshot: snap({ title: 'Changed' }) }), [], id(2));
  const conflict = mergeLinkHistory(known, listing(a, tampered));
  assert.deepEqual(conflict.operations, known);
  assert.deepEqual(conflict.issues, [{ kind: 'conflicting-copy', id: id(2) }]);

  const doubled = mergeLinkHistory([], [...listing(a), ...listing(a), ...listing(b), ...listing(tampered)]);
  assert.deepEqual(doubled.operations.map(({ id: uuid }) => uuid), [id(1)]);
  assert.deepEqual(doubled.issues, [
    { kind: 'duplicate-listing', id: id(1) }, { kind: 'duplicate-listing', id: id(2) }, { kind: 'conflicting-copy', id: id(2) },
  ]);

  assert.deepEqual(mergeLinkHistory([], []), { operations: [], issues: [], unlisted: [] });
  const corruptKnown = mergeLinkHistory([{ id: id(5), operation: { version: 1, project: 'p1', add: { uid: 'x' } } }, ...known], []);
  assert.deepEqual(corruptKnown.operations, known);
  assert.equal(corruptKnown.issues[0].kind, 'ignored-file');
});
