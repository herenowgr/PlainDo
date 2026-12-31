// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { horizonNodes, linkHorizonProject } from '../src/application/horizonsView.ts';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';

test('projects only active, uniquely resolved links and persist Area assignments without changing record keys', () => {
  const collection = {
    ...emptyCollection(),
    'horizons.txt': 'Purpose h:5 id:h5\r\nWorkshop h:2 parent:h5\r\nOld level h:7 id:h7\r\n',
    'projects.txt': 'Repair station +repair area:h7 custom:keep\nSetup +setup\n',
    'todo.txt': 'Measure bench +repair\nUnclear +repair +setup\n',
  };
  const diagnostics = new Map();
  const find = (records, title) => records.find(row => row.record.description === title);
  const before = readRecords(collection);
  const node = (nodes, title) => nodes.find((row) => row.title === title);
  const old = horizonNodes(before, diagnostics);
  const workshop = node(old, 'Workshop');
  const station = node(old, 'Repair station');
  assert.equal(workshop.parent, node(old, 'Purpose').key);
  assert.equal(station.parent, undefined);
  assert.equal(station.linkable, true);
  assert.equal(node(old, 'Old level').level, 'invalid');
  assert.equal(node(old, 'Measure bench').parent, station.key);
  assert.equal(node(old, 'Unclear'), undefined);

  const edited = linkHorizonProject(collection, before, find(before, 'Workshop'), find(before, 'Repair station'));
  const records = readRecords(edited);
  const changed = horizonNodes(records, diagnostics);
  assert.equal(node(changed, 'Workshop').key, workshop.key);
  assert.equal(node(changed, 'Repair station').parent, workshop.key);
  assert.equal(node(changed, 'Repair station').linkable, false);
  assert.match(edited['horizons.txt'], /Workshop h:2 parent:h5 id:h\d+\r\n/u);
  assert.match(edited['projects.txt'], /Repair station \+repair (?=.*custom:keep)(?=.*area:h\d+)/u);
  assert.equal(edited['todo.txt'], collection['todo.txt']);
  assert.throws(() => linkHorizonProject(edited, records, find(records, 'Workshop'), find(records, 'Repair station')), /already has an Area/u);
  assert.throws(() => linkHorizonProject(edited, records, find(records, 'Purpose'), find(records, 'Setup')), /open Area/u);
});
