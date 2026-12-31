// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { transferScenario } from './calendarTransferScenario.mjs';

for (const direction of ['task to event', 'event to task']) {
  const forward = direction === 'task to event';

  test(`${direction}: recovers from a receipt-cache failure after the confirmed ${forward ? 'create' : 'removal'}`, async () => {
    const scenario = await transferScenario(direction);
    const { f } = scenario;
    if (!forward) await scenario.sync();
    const storeReceipt = f.calendar.storeReceipt;
    f.calendar.storeReceipt = async () => {
      assert.deepEqual(scenario.copies(), forward ? { records: 1, events: 1 } : { records: 1, events: 0 });
      throw new Error('Receipt cache unavailable');
    };
    assert.deepEqual(await f.advance(), ['Receipt cache unavailable']);
    assert.equal((await f.store.read()).calendarTransfers.length, 1);
    f.calendar.storeReceipt = storeReceipt;
    await scenario.finish();
  });

  test(`${direction}: resumes after exhausting journal revision retries`, async () => {
    const scenario = await transferScenario(direction);
    const { f } = scenario;
    if (!forward) await scenario.sync();
    let attempts = 0;
    const compareAndWrite = f.store.compareAndWrite;
    f.store.compareAndWrite = async () => {
      attempts++;
      return { saved: false, current: await f.store.read() };
    };
    assert.deepEqual(await f.advance(), ['The transfer changed while syncing. Try again.']);
    assert.equal(attempts, 8);
    assert.deepEqual(scenario.copies(), { records: 1, events: 1 });
    f.store.compareAndWrite = compareAndWrite;
    await scenario.finish();
  });

  for (const [blocker, error] of [
    ['read-only access', /must be writable/u],
    ['an unrelated queued edit', /unrelated pending edits/u],
    ['a queued conflict', /Review the calendar conflict/u],
  ]) {
    test(`${direction}: ${blocker} blocks a queued transfer`, async () => {
      const scenario = await transferScenario(direction);
      const { f, event } = scenario;
      if (!forward) await scenario.sync();
      const { account } = f.calendar;
      if (blocker === 'read-only access') {
        f.calendar.account = { ...account, calendars: account.calendars.map((entry) => ({ ...entry, access: 'read-only' })) };
      } else {
        const data = event.data.replace(/^SUMMARY:.*$/mu, 'SUMMARY:An independent edit');
        assert.notEqual(data, event.data);
        f.queued.push({ url: event.url, calendar: event.calendar, data,
          conflict: blocker === 'a queued conflict' ? { remote: event } : undefined });
      }
      const before = scenario.copies();
      const writes = [...f.writes];
      assert.match((await f.advance()).join(' '), error);
      assert.deepEqual(scenario.copies(), before);
      assert.deepEqual(f.writes, writes);
      assert.equal((await f.store.read()).calendarTransfers.length, 1);
      f.calendar.account = account;
      f.queued.length = 0;
      await scenario.finish();
    });
  }
}

for (const stage of ['before queueing removal', 'before committing removal']) {
  test(`task to event: failed project-link verification keeps the task ${stage}`, async () => {
    const scenario = await transferScenario('task to event', { linked: true });
    const { f, projects } = scenario;
    if (stage === 'before committing removal') await scenario.advance();
    const { verify } = projects.service;
    projects.service.verify = async () => { throw new Error('Cannot verify published link'); };
    if (stage === 'before committing removal') {
      await assert.rejects(scenario.sync(), /Cannot verify published link/u);
    } else {
      assert.deepEqual(await f.advance(projects.service), ['Cannot verify published link']);
      assert.equal((await f.store.read()).calendarTransfers[0].removal, undefined);
    }
    assert.equal(projects.links().length, 1);
    assert.deepEqual(scenario.copies(), { records: 1, events: 1 });
    assert.deepEqual(f.writes, ['event:PUT']);
    projects.service.verify = verify;
    await scenario.finish();
  });
}
