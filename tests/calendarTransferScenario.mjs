// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { beginMoveToCalendar, beginMoveToList } from '../src/application/calendarTransfers.ts';
import { projectCalendarLinkAddition } from '../src/application/projectCalendarIdentity.ts';
import { createLinkAddition } from '../src/application/projectCalendarLinks.ts';
import { calendarOccurrences, emptyEventDraft } from '../src/calendar/events.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { account, day, fixture, memoryJournal, projectService } from './calendarTransferFixture.mjs';

const installationId = '60000000-0000-4000-8000-000000000001';
const end = '2027-03-31';

export async function transferScenario(direction, { linked = false, restored } = {}) {
  const forward = direction.startsWith('task to event');
  const recurring = direction === 'occurrence to task';
  const local = direction === 'task to event (local)';
  const f = await fixture(forward ? 'Handoff +work id:source' : '', memoryJournal(restored?.journal), undefined, restored?.calendar);
  const projects = linked ? projectService(f, restored?.projects) : undefined;
  const service = projects?.service;
  if (local) {
    const url = 'https://local-calendar.invalid/work/';
    f.calendar.account = { ...account, provider: 'local', endpoint: url, calendars: [{ ...account.calendars[0], url }] };
    service.installationId = async () => installationId;
  }
  const profile = f.calendar.account;
  let event = restored?.event;
  let record = restored?.record;
  if (!restored) {
    if (linked) {
      f.replaceFile('projects.txt', 'Project +work id:p1');
    }
    await f.sync();
    f.writes.length = 0;
    const options = service && { collection: service.collection };
    let saved;
    if (forward) {
      const source = readRecords((await f.store.read()).snapshot.collection).find(({ file }) => file === 'inbox.txt');
      const draft = { ...emptyEventDraft(day, profile.calendars[0].url), title: 'Calendar handoff', allDay: true };
      saved = await f.save((current) => beginMoveToCalendar(current, profile, source, 'outgoing', draft, true, options));
    } else {
      const series = f.addEvent('event', recurring ? { repeat: 'FREQ=DAILY;COUNT=3' } : {});
      const selected = recurring ? calendarOccurrences(series.source, day, end)[1] : series;
      if (linked) {
        const addition = await projectCalendarLinkAddition(selected, profile, { checkedAt: new Date() });
        await service.publish([createLinkAddition('p1', addition)]);
        options.links = projects.links();
      }
      saved = await f.save((current) => beginMoveToList(current, profile, selected, 'incoming', 'inbox.txt', 'Converted +work', {}, [], true, options));
    }
    [{ event, record }] = saved.calendarTransfers;
  }

  const copies = () => {
    const records = f.files[record.file].text.split(/\r?\n/u).filter((line) => line === record.raw).length;
    const remote = f.remoteEvents.get(event.url);
    const events = recurring ? Number(!!remote && calendarOccurrences(remote, day, end).some(({ date }) => date === '2027-03-28'))
      : Number(f.remoteEvents.has(event.url));
    assert.equal(f.remoteEvents.size, recurring ? 1 : events);
    return { records, events };
  };
  const retain = () => {
    const { records, events } = copies();
    assert.ok(records + events >= 1, 'Both versions disappeared');
    assert.ok(records <= 1, 'The list has duplicate records');
  };
  f.afterRemoteWrite = retain;
  const advance = async () => assert.deepEqual(await f.advance(service), []);
  const sync = () => f.sync(service);
  const finish = async () => {
    retain();
    await advance();
    retain();
    await sync();
    retain();
    await advance();
    assert.deepEqual(copies(), forward ? { records: 0, events: 1 } : { records: 1, events: 0 });
    assert.deepEqual((await f.store.read()).calendarTransfers, []);
    assert.deepEqual(f.cachedEvents.get(event.url), f.remoteEvents.get(event.url));
    if (forward && projects) {
      assert.equal(projects.links().length, 1);
      assert.equal(projects.writes.length, 1);
    }
    assert.deepEqual(f.writes, forward ? ['event:PUT', 'list:inbox.txt'] : ['list:inbox.txt', `event:${recurring ? 'PUT' : 'DELETE'}`]);
    const writes = projects?.writes.length;
    await sync();
    await advance();
    assert.equal(f.writes.length, 2);
    assert.equal(projects?.writes.length, writes);
  };

  return { f, event, projects, copies, retain, finish, advance, sync,
    snapshot: () => ({ journal: f.store.serialize(), calendar: f.snapshot(), projects: projects?.snapshot(), event, record }) };
}
