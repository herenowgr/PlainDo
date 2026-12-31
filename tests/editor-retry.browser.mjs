// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const pageFor = workflowPages();

for (const platform of ['linux', 'desktop', 'android']) {
  test(platform + ' keeps the editor actions after a rejected write and retries the draft', async t => {
    const page = await pageFor(t, 'record-workflows', platform);
    await page.evaluate(() => window.openCollection({ 'todo.txt': 'Read' }));
    if (platform === 'android') await page.locator('[data-home-list="todo.txt"]').click();
    else await button(page.getByRole('navigation'), 'Next Actions').click();
    await button(page, 'Edit Read').click();
    const description = page.getByLabel('Description', { exact: true });
    await description.fill('Read again');
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      window.allowWrites = () => { IDBObjectStore.prototype.put = put; };
      IDBObjectStore.prototype.put = () => { throw new Error('Permission denied'); };
    });
    await button(page, 'Save').click();
    await page.locator('.editor-save-error').waitFor();
    assert.equal(await page.evaluate(async () => (await window.readCollection())['todo.txt']), 'Read');
    await page.evaluate(() => window.allowWrites());
    assert.equal(await description.inputValue(), 'Read again');
    assert.equal(await button(page, 'Cancel').isVisible(), true);
    assert.equal(await button(page, 'Save').isVisible(), true);
    await button(page, 'Save').click();
    await button(page, 'Edit Read again').waitFor();
    assert.equal(await page.evaluate(async () => (await window.readCollection())['todo.txt']), 'Read again');
  });
}
