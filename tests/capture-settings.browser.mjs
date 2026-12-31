import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from './capture-settings-workflows.mjs';
import { button, workflowPages } from './workflow-browser.mjs';

const fixture = workflowPages({ native: true });
register(fixture, button);

test('Windows keeps Restore visible after resizing the open dialog and pressing Escape', async t => {
  const page = await fixture(t, 'desktop-platform', 'desktop');
  await page.evaluate(() => sessionStorage.setItem('connected', 'yes'));
  await page.reload();
  const app = page.locator('#root');
  await button(app, 'Settings').click();
  await button(app, 'Storage').click();
  const restore = button(app, 'Restore');
  await restore.click();
  await page.getByRole('dialog').waitFor();
  await page.setViewportSize({ width: 520, height: 420 });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await restore.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    return node.matches(':focus-visible') && rect.top >= ring && rect.bottom + ring <= innerHeight;
  }));
});

test('MailCraft requires an Inbox and keeps the shortcut when checking again', async t => {
  const page = await fixture(t, 'capture-settings', 'desktop');
  await page.evaluate(() => window.fixture.mailCraft([
    { collection: null }, { collection: null }, { collection: null },
    { collection: 'Work' }, { collection: 'Work' }, { collection: 'Home', open: false }, { collection: 'Home' },
  ]));
  const status = page.getByRole('status');
  await page.getByText('Finish setup').waitFor();
  await button(page, 'Manage MailCraft').click();
  await button(page, 'Choose folder').click();
  assert.equal(await status.innerText(), 'Finish setup');
  await button(page, 'Choose folder').click();
  await page.getByText('Work', { exact: true }).waitFor();
  assert.equal(await status.innerText(), 'Connected');
  await button(page, 'Change folder').click();
  assert.equal(await page.getByText('Work', { exact: true }).count(), 1);
  await button(page, 'Change folder').click();
  await page.getByText('Offline').waitFor();
  await button(page, 'Check connection').click();
  await page.getByText('Connected').waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.published), ['status', 'status', 'choose', 'choose', 'choose', 'choose', 'status']);
});

test('MailCraft refreshes an Inbox chosen by the shortcut when PlainDo regains focus', async t => {
  const page = await fixture(t, 'capture-settings', 'desktop');
  await page.evaluate(() => window.fixture.mailCraft([
    { collection: null }, { collection: null }, { collection: 'Work' },
  ]));
  await button(page, 'Manage MailCraft').click();
  await button(page, 'Choose folder').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('Work', { exact: true }).waitFor({ timeout: 3000 });
  assert.equal(await page.getByRole('status').innerText(), 'Connected');
  assert.equal(await button(page, 'Change folder').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.fixture.published), ['status', 'status', 'status']);
});

test('settings import applies theme, time labels and sorting to the live preferences', async t => {
  const page = await fixture(t, 'capture-settings');
  const result = await page.evaluate(() => window.fixture.importAppearance());
  assert.deepEqual(result, { failures: [], theme: 'light', time: '1:35 PM', sort: 'due', storedTheme: 'light', storedTime: '12' });
});

for (const platform of ['android', 'desktop']) test(platform + ' update checks and download retry keep the displayed release', async t => {
  const page = await fixture(t, 'capture-settings', platform);
  await page.evaluate(desktop => window.fixture.updates(desktop), platform === 'desktop');
  const settings = page.getByRole('region', { name: 'App version' });
  await button(settings, 'Check for updates').click();
  await settings.getByText('PlainDo is up to date').waitFor();
  const checked = await settings.getByText(/^Last checked/).innerText();
  await button(settings, 'Check for updates').click();
  await settings.getByText("Couldn't check for updates").waitFor();
  assert.equal(await settings.getByText(/^Last checked/).innerText(), checked);
  await button(settings, 'Try again').click();
  await button(settings, 'Download').click();
  await settings.getByRole('alert').waitFor();
  await settings.getByText('Version 1.2.3 is available').waitFor();
  await settings.getByText(/^Last checked/).waitFor();
  const url = 'https://github.com/herenowgr/PlainDo/releases/tag/v1.2.3';
  assert.equal(await settings.getByRole('link', { name: "What's new" }).getAttribute('href'), url);
  await button(settings, 'Try again').click();
  await button(settings, 'Download').waitFor();
  assert.equal(await settings.getByRole('alert').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.fixture.published), [url, url]);
});
