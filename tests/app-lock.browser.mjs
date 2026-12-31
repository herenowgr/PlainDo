// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const fixture = workflowPages({ native: true });

test('Windows announces the retry delay in the passcode error area', async t => {
  const page = await fixture(t, 'app-lock', 'desktop');
  await page.evaluate(() => window.fixture.mount('main'));
  const passcode = page.getByLabel('PlainDo passcode');
  const alert = page.getByRole('alert');
  const sample = 'invented-passcode';
  const logs = [];
  page.on('console', message => logs.push(message.text()));
  const generic = 'That passcode did not unlock PlainDo.';

  for (const [response, expected] of [
    ['Try again in 2 seconds.', 'Try again in 2 seconds.'],
    ['Try again in 1 seconds.', 'Try again in 1 second.'],
    ['Try again in 300 seconds.', 'Try again in 300 seconds.'],
    ['Try again in 301 seconds.', generic],
    ['Try again in 0 seconds.', generic],
    ['That passcode is incorrect.', generic],
    [`Try again in 2 seconds. ${sample}`, generic],
    [{ message: 'Try again in 2 seconds.' }, generic],
  ]) {
    await page.evaluate(value => window.fixture.rejectUnlockWith(value), response);
    await passcode.fill(sample);
    await button(page, 'Unlock').click();
    assert.equal(await alert.innerText(), expected);
    assert.equal(await passcode.inputValue(), '');
  }
  assert.ok(logs.every(message => !message.includes(sample)));

  const capture = await fixture(t, 'app-lock', 'desktop');
  await capture.evaluate(() => {
    window.fixture.mount('quick-capture');
    window.fixture.rejectUnlockWith('Try again in 2 seconds.');
  });
  await capture.getByLabel('PlainDo passcode').fill(sample);
  await button(capture, 'Unlock').click();
  assert.equal(await capture.getByRole('alert').innerText(), generic);
});
