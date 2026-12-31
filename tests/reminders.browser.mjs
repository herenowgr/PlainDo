// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const fixture = workflowPages();

for (const platform of ['android', 'desktop']) test(`${platform} blocked ticklers explain the item once and reminder retries preserve one activation and Undo`, async t => {
  const page = await fixture(t, 'record-workflows', platform);
  await page.setViewportSize(platform === 'desktop' ? { width: 1280, height: 840 } : { width: 360, height: 800 });
  await page.clock.setFixedTime(new Date(2027, 0, 31, 12, 0));
  const blocked = 't:2027-01-31 2027-02-01 Flight id:t1';
  const safe = 'Pack id:t2 t:2027-01-31';
  const source = blocked + '\n' + safe;
  await page.evaluate(async ({ source, safe }) => {
    localStorage.setItem('plaindo.taskReminders', JSON.stringify({ items: [{
      key: 'pack', collection: 'device', line: safe, file: 'ticklers.txt', title: 'Pack', id: 't2', at: '2027-02-01T10:00',
    }], dropped: [] }));
    const put = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'plaindo.taskReminders') throw new DOMException('Full', 'QuotaExceededError');
      return put.call(this, key, value);
    };
    window.restoreStorage = () => { Storage.prototype.setItem = put; };
    await window.openCollection({ 'ticklers.txt': source });
  }, { source, safe });
  const blockedNotice = page.getByText(/2027-02-01 Flight.*Ticklers.*change its title/);
  await blockedNotice.waitFor();
  await page.locator('.undo-notice').waitFor();
  const storageNotice = page.getByText(/retry saving reminders/);
  await storageNotice.waitFor();
  const read = () => page.evaluate(() => window.readCollection());
  const alarms = () => page.evaluate(() => JSON.parse(localStorage.getItem('plaindo.taskReminders')).items);
  assert.equal((await read())['inbox.txt'].trim(), 'Pack id:t2');
  assert.equal((await read())['ticklers.txt'].trim(), blocked);
  assert.equal((await alarms())[0].file, 'ticklers.txt');
  await page.evaluate(() => { window.restoreStorage(); window.dispatchEvent(new Event('focus')); });
  await storageNotice.waitFor({ state: 'hidden' });
  assert.equal((await alarms())[0].file, 'inbox.txt');
  assert.equal((await read())['inbox.txt'].trim(), 'Pack id:t2');
  await button(page.locator('.undo-notice'), 'Undo').click();
  await page.locator('.undo-notice').waitFor({ state: 'hidden' });
  assert.equal((await read())['inbox.txt'], '');
  assert.equal((await read())['ticklers.txt'], source);
  assert.equal((await alarms())[0].line, safe);
  if (platform === 'desktop') await button(page.getByRole('navigation'), 'Inbox').click();
  else await page.locator('[data-home-list="inbox.txt"]').click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await blockedNotice.count(), 0);
});
