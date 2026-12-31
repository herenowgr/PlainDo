// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const pageFor = workflowPages();

async function openParent(t, records) {
  const page = await pageFor(t, 'record-workflows', 'desktop');
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.evaluate(records => window.openCollection({ 'todo.txt': records }, undefined, true), records);
  await page.getByText('GTD Lists', { exact: true }).click();
  await button(page.getByRole('navigation'), 'All Actions').click();
  await button(page, 'Edit Parent').click();
  return page;
}

const subtasks = page => page.getByRole('region', { name: 'Subtasks' });
const editPlainText = async page => {
  const details = page.locator('details', { has: page.getByText('More details', { exact: true }) });
  if (await details.getAttribute('open') === null) await details.locator('summary').click();
  await button(page, 'Edit as plain text').click();
};
async function deleteSubtask(page, name) {
  await button(subtasks(page), name).click();
  await button(page, 'Delete item').click();
  await button(page.getByRole('dialog', { name: 'Delete item?' }), 'Delete').click();
  await page.locator('.undo-notice').waitFor();
}

for (const undo of [false, true]) {
  test(undo ? 'QA restored prerequisite survives saving the live parent draft'
    : 'QA deleted prerequisite is removed from the suspended parent draft', async t => {
    const page = await openParent(t, 'Child parent:t1 id:t2\nParent id:t1 after:t2\n');
    const raw = page.locator('#record-editor-raw');
    if (!undo) {
      await editPlainText(page);
      await raw.fill('Renamed id:t1 after:t2');
    } else await page.getByText('More details', { exact: true }).click();
    await deleteSubtask(page, 'Child');
    if (undo) {
      await editPlainText(page);
      await raw.fill('Renamed id:t1');
      await button(page.locator('.undo-notice'), 'Undo').click();
      await button(subtasks(page), 'Child').waitFor();
    }
    const expected = undo ? 'Renamed id:t1 after:t2' : 'Renamed id:t1';
    assert.equal(await raw.inputValue(), expected);
    await button(page, 'Save').click();
    await page.locator('#record-editor').waitFor({ state: 'detached' });
    const files = await page.evaluate(() => window.readCollection());
    assert.equal(files['todo.txt'], (undo ? 'Child parent:t1 id:t2\n' : '') + expected + '\n');
  });
}

test('QA nested controls follow an unchanged shifted subtask', async t => {
  const records = 'Child parent:t1 id:t2\nParent id:t1\n';
  const page = await openParent(t, records);
  await page.getByText('More details', { exact: true }).click();
  await button(subtasks(page), 'Child').click();
  await page.evaluate(records => window.receiveCollection({ 'todo.txt': 'Unrelated\n' + records }), records);
  assert.equal(await button(page, 'Move to list').count(), 1);
  assert.equal(await button(page, 'Delete item').count(), 1);
  await page.evaluate(records => window.receiveCollection({ 'todo.txt': records.replace('Child', 'Changed child') }), records);
  assert.equal(await button(page, 'Move to list').count(), 0);
  assert.equal(await button(page, 'Delete item').count(), 0);
  assert.ok(await button(page, 'Save').isDisabled());
  await button(page, 'Open latest version').click();
  assert.equal(await page.locator('#record-editor-description').inputValue(), 'Changed child');
  assert.ok(await button(page, 'Save').isEnabled());
});

test('QA an ambiguous replacement cannot be reopened by line number', async t => {
  const page = await openParent(t, 'Parent id:t1\n');
  await page.evaluate(() => window.receiveCollection({ 'todo.txt': 'First id:t1\nSecond id:t1\n' }));
  assert.ok(await button(page, 'Save').isDisabled());
  assert.equal(await button(page, 'Open latest version').count(), 0);
  await page.getByText(/Return to the list to check/).waitFor();
  await button(page, 'Close editor').click();
});

test('QA returning from two nested editors focuses the shifted child', async t => {
  const page = await openParent(t, 'Grandchild id:t3 parent:t2\nChild id:t2 parent:t1\nSibling id:t4 parent:t1\nParent id:t1\n');
  await page.getByText('More details', { exact: true }).click();
  await button(subtasks(page), 'Child').click();
  await page.getByText('More details', { exact: true }).click();
  await deleteSubtask(page, 'Grandchild');
  await button(page, 'Close editor').click();
  assert.equal(await page.locator('.editor-subtasks button:focus').textContent(), 'Child');
});

test('QA Desktop project stays visible through a synced rename', async t => {
  const page = await pageFor(t, 'record-workflows', 'desktop');
  await page.evaluate(() => window.openCollection({
    'projects.txt': 'First title +trip id:p1\n', 'todo.txt': 'Pack +trip\n',
  }, undefined, true));
  await button(page.getByRole('navigation'), 'Projects').click();
  await button(page, 'Open project First title').click();
  await button(page, 'Edit Pack').click();
  await page.evaluate(() => window.receiveCollection({ 'projects.txt': 'Changed title +trip id:p1\n' }));
  assert.equal(await page.locator('.project-detail h1').textContent({ timeout: 1000 }), 'Changed title');
  await button(page, 'Close editor').click();
  assert.equal(await page.locator('.project-detail h1').textContent(), 'Changed title');
});

test('QA toolbar Undo buttons describe their own status', async t => {
  const page = await pageFor(t, 'record-workflows', 'desktop');
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.route(/\/src\/features\/calendar\/CalendarContext\.tsx(?:\?|$)/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\nexport { CalendarContext };\n' });
  });
  await page.evaluate(() => window.openDraftCollection({}));
  await button(page.getByRole('navigation'), 'Next Actions').click();
  const calendarToggle = button(page, 'Show calendar pane');
  if (await calendarToggle.count()) await calendarToggle.click();
  const event = page.locator('[data-calendar-drag-source]').filter({ hasText: 'Fixture event' }).first();
  const target = page.locator('[data-calendar-drop-minutes]').first();
  await event.waitFor();
  await event.scrollIntoViewIfNeeded();
  const eventBox = await event.boundingBox();
  const targetBox = await target.boundingBox();
  await button(page, 'Complete Fixture action').click();
  await page.mouse.move(eventBox.x + 10, eventBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + 20, eventBox.y + 65, { steps: 6 });
  await page.mouse.up();
  const bar = page.locator('.desktop-bar');
  const record = bar.locator('.undo-notice');
  const calendar = bar.locator('.calendar-reschedule-notice');
  await button(calendar, 'Undo').waitFor();
  assert.match(await calendar.getByRole('status').innerText(), /\d+:\d{2}.*–.*\d+:\d{2}/);
  for (const notice of [record, calendar]) {
    const undo = button(notice, 'Undo');
    const status = notice.getByRole('status');
    assert.equal(await undo.getAttribute('aria-describedby'), await status.getAttribute('id') ?? 'missing status id');
  }
  assert.notEqual(await record.getByRole('status').getAttribute('id'), await calendar.getByRole('status').getAttribute('id'));
});
