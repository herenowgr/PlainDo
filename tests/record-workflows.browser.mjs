import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const pageFor = workflowPages();
const fixture = (t, platform) => pageFor(t, 'record-workflows', platform);

const save = page => button(page, 'Save').click();
const fill = (page, field, value) => page.locator('#record-' + field).fill(value);
async function open(page, input) { await page.evaluate(input => window.openEditor(input), input); }
async function saved(page, file) {
  await page.waitForFunction(() => window.saved);
  return page.evaluate(file => window.saved[file], file);
}
async function choose(page, picker, option) {
  await button(page, picker).click();
  await button(page.getByRole('dialog'), option).click();
}

const original = '2026-12-01 Παλιό  κείμενο +athens custom:a:b  @γραφείο @lowenergy id:a3 parent:a1 after:a2 est:15m due:2026-12-25 t:2026-12-20 rec:+1w url:https://example.test/old';
const related = 'Parent id:a1\r\nPrerequisite id:a2\n';
const base = { source: original, collection: { 'todo.txt': related + original + '\nTail  text', 'projects.txt': 'Athens +athens' } };

const collection = (page, files) => page.evaluate(files => window.openCollection(files), files);

async function sheetDrag(page) {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  return async (y, delta, end = 'touchEnd') => {
    const send = (type, top) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: top === undefined ? [] : [{ x: 120, y: top }],
    });
    await send('touchStart', y);
    for (const fraction of [.25, .6, 1]) await send('touchMove', y + fraction * delta);
    await send(end);
  };
}

test('Android bottom sheets dismiss from title, background or list top without choosing an option', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 800 });
  await collection(page, { 'todo.txt': 'Call' });
  await button(page, 'Settings').first().click();
  const trigger = button(page, /^Completed items/);
  const dialog = page.locator('.select-dialog[open]');
  const drag = await sheetDrag(page);
  for (const origin of ['h2', 'background', '.select-options']) {
    await trigger.click();
    await dialog.waitFor();
    const top = origin === 'background' ? 200 : (await dialog.locator(origin).boundingBox()).y + 10;
    await drag(top, 100);
    await dialog.waitFor({ state: 'hidden' });
    assert.match(await trigger.innerText(), /Keep in list/);
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
  }
  await trigger.click();
  const top = (await dialog.locator('h2').boundingBox()).y + 10;
  await drag(top, 30);
  await drag(top, 100, 'touchCancel');
  assert.equal(await dialog.evaluate(el => el.style.translate), '');
  await button(dialog, 'Move to Archive').click();
  assert.match(await trigger.innerText(), /Move to Archive/);
});

test('Android keeps list titles readable and touch targets intact with doubled text', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => window.openCollection({}, null, true));
  const bar = page.locator('.list-bar');
  for (const [width, list, expected] of [[320, 'Next Actions', 2], [320, 'Projects', 1], [360, 'Reference', 1]]) {
    await page.setViewportSize({ width, height: 680 });
    await button(page, new RegExp('^' + list)).first().click();
    const lines = await bar.locator('h1').evaluate(async title => {
      // Match the Android WebView text zoom, including the scaled title.
      document.documentElement.style.fontSize = '32px';
      title.style.fontSize = '38px';
      await document.fonts.ready;
      return Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight));
    });
    assert.equal(lines, expected, list);
    for (const name of ['Back to Home', 'Search', 'Filters and sort']) {
      const target = await button(bar, name).boundingBox();
      assert.ok(target.width >= 48 && target.height >= 48);
    }
    await button(bar, 'Back to Home').click();
  }
});

test('Android filters dismiss by dragging the header and restore focus', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 360, height: 640 });
  await collection(page, { 'projects.txt': 'Plan trip +trip' });
  await page.locator('[data-home-list="projects.txt"]').click();
  const trigger = button(page, 'Filters and sort');
  await trigger.click();
  const panel = page.locator('.filter-panel[open]');
  const drag = await sheetDrag(page);
  await drag((await panel.locator('h2').boundingBox()).y + 18, 110);
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(el => document.activeElement === el));
});

test('Android only offers Calendar pinning on supported launchers and lets the user retry', async t => {
  const page = await openDraft(t, 'android', { native: true, calendarHome: 'settings', launcher: true });
  await page.setViewportSize({ width: 320, height: 660 });
  const add = button(page, 'Add Calendar shortcut to Home Screen');
  await add.waitFor();
  assert.equal(await page.evaluate(() => window.launcher.requests), 0);
  assert.ok(await add.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight >= 56));
  await add.click();
  const error = page.getByText('Could not add the Calendar shortcut. Try again.');
  await error.waitFor();
  await add.click();
  await error.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.launcher.requests), 2);
  await page.evaluate(() => {
    window.launcher.supported = false;
    window.dispatchEvent(new Event('plaindo:resumed'));
  });
  await add.waitFor({ state: 'detached' });
  await page.getByRole('switch', { name: /^Contact birthdays/ }).waitFor();
});

test('Android default calendar preserves labels, overrides, selected radio and native list scrolling', async t => {
  const calendars = Array.from({ length: 20 }, (_, i) => ({
    url: 'https://calendar.example.test/' + (i || 'main') + '/', visible: true, access: 'writable',
    name: 'Calendar ' + i, color: '#334455', colorOverride: i === 1 ? '#228833' : undefined,
  }));
  const page = await openDraft(t, 'android', { calendarHome: 'settings', calendars });
  await page.setViewportSize({ width: 360, height: 640 });
  await button(page, /^Default calendar/).click();
  const list = page.locator('.select-dialog[open] .select-options');
  await list.waitFor();
  const selected = button(list, 'Calendar 0');
  assert.equal(await selected.getAttribute('aria-pressed'), 'true');
  assert.ok(await selected.locator('.lucide-circle-dot').isVisible());
  const colors = await list.locator('.calendar-color').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).backgroundColor));
  assert.deepEqual(colors.slice(0, 2), ['rgb(51, 68, 85)', 'rgb(34, 136, 51)']);
  const drag = await sheetDrag(page);
  await drag(390, -140);
  await page.waitForFunction(() => document.querySelector('.select-dialog[open] .select-options').scrollTop > 0);
  await drag(280, 100);
  assert.ok(await list.isVisible());
  await button(page, 'Cancel').click();
});

for (const offline of [false, true]) test('Android month restores cached events on the first frame ' + (offline ? 'offline' : 'during sync'), async t => {
  const calendars = ['One', 'Two'].map(name => ({
    url: 'https://calendar.example.test/' + name + '/', name, access: 'writable', visible: true,
  }));
  const page = await openDraft(t, 'android', { calendarHome: true, calendars, strip: { count: 60, delay: 30, busy: !offline, offline } });
  await page.setViewportSize({ width: 390, height: 840 });
  await page.evaluate(() => localStorage.setItem('plaindo.calendarView', 'month'));
  await page.locator('.calendar-home .list-link').first().click();
  const strip = page.locator('.calendar-strip');
  await page.locator('.calendar-date-event').filter({ hasText: 'Two0' }).first().waitFor();
  await strip.evaluate(el => {
    window.blank = [];
    window.watch = new MutationObserver(() => {
      const month = document.querySelector('.calendar-month');
      for (const shown of el.querySelectorAll('[aria-pressed=true]')) {
        if (!month.textContent.includes(shown.textContent + '0')) window.blank.push(shown.textContent);
      }
    });
    window.watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'] });
  });
  const one = button(strip, 'One');
  await one.click();
  await strip.locator('[aria-pressed=false]').waitFor();
  await one.click();
  await strip.locator('[aria-pressed=false]').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => { window.watch.disconnect(); return window.blank; }), []);
  await one.evaluate(el => { el.click(); el.click(); });
  await page.waitForFunction(() => window.stripWrites === 4 && !document.querySelector('.calendar-strip [aria-pressed=false]'));
  assert.equal(await one.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.replaceCalendarAccount());
  await page.locator('.calendar-date-event').filter({ hasText: 'New One0' }).first().waitFor();
  assert.equal(await page.getByText('One0', { exact: true }).count(), 0);
});

test('Android row menu is hidden until placed, fits above or below and restores keyboard focus', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 360, height: 680 });
  await collection(page, { 'inbox.txt': Array.from({ length: 14 }, (_, i) => 'Task ' + i).join('\n') });
  await page.locator('[data-home-list="inbox.txt"]').click();
  for (const i of [0, 13, 0]) {
    const trigger = rowMenu(page, 'Task ' + i);
    await trigger.scrollIntoViewIfNeeded();
    const hidden = await trigger.evaluate(el => {
      el.click();
      const panel = el.nextElementSibling;
      return !!panel.style.inset || getComputedStyle(panel).visibility === 'hidden';
    });
    assert.ok(hidden);
    const panel = page.locator('.record-action-menu[open] .record-action-overlay');
    await panel.waitFor();
    const rect = await panel.boundingBox();
    const anchor = await trigger.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 360 && rect.y >= 0 && rect.y + rect.height <= 680);
    assert.ok(i ? rect.y + rect.height <= anchor.y : rect.y >= anchor.y + anchor.height);
    await panel.getByRole('button').first().press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
  }
});

for (const reconnect of [false, true]) test(`WebDAV ${reconnect ? 'reconnection' : 'setup'} focuses the rejected password`, async t => {
  const page = await fixture(t);
  await page.evaluate(existing => window.openRejectedConnection(existing), reconnect);
  const url = page.getByLabel('WebDAV URL');
  const user = page.getByLabel('Username');
  if (!reconnect) {
    await url.fill('https://files.example.test/');
    await user.fill('fixture');
  }
  const password = page.getByLabel('Password');
  await password.fill('invalid');
  await button(page, reconnect ? 'Connect' : 'Browse folders').click();
  await page.locator('#webdav-password-error').waitFor();
  assert.equal(await password.getAttribute('aria-invalid'), 'true');
  assert.equal(await password.evaluate(input => input === document.activeElement), true);
  assert.equal(await url.inputValue(), 'https://files.example.test/');
  assert.equal(await user.inputValue(), 'fixture');
  await password.fill('retry');
  assert.equal(await page.locator('#webdav-password-error').count(), 0);
});

test('Android conflict fields and actions stay between the status bar and keyboard', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.evaluate(() => window.openMoveConflict());
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Edit and merge').check();
  await dialog.getByLabel('Result for inbox.txt').fill('First');
  await dialog.getByLabel('Result for todo.txt').fill('Second');
  for (const scale of [100, 160]) {
    await page.addStyleTag({ content: `:root { font-size: ${scale}%; --app-safe-top: 46px; --app-ime-available-height: 501px; }` });
    const box = await dialog.boundingBox();
    assert.ok(box.y >= 46 && box.y + box.height <= 501);
  }
  await button(dialog, 'Review result').click();
  await button(dialog, 'Back to choices').click();
  assert.equal(await dialog.getByLabel('Result for inbox.txt').inputValue(), 'First');
  assert.equal(await dialog.getByLabel('Result for todo.txt').inputValue(), 'Second');
});

for (const platform of ['desktop', 'android']) test(`${platform} keeps an invalid Estimate and its hint above Save`, async t => {
  const page = await fixture(t, platform);
  await page.setViewportSize(platform === 'desktop' ? { width: 520, height: 440 } : { width: 320, height: 397 });
  await collection(page, { 'todo.txt': 'Read' });
  if (platform === 'desktop') await button(page.getByRole('navigation'), 'Next Actions').click();
  else {
    await page.locator('[data-home-list="todo.txt"]').click();
    await page.addStyleTag({ content: ':root { font-size: 160%; }' });
  }
  await button(page, 'Edit Read').click();
  const input = page.locator('#record-editor-est');
  await input.fill('zzz');
  await save(page);
  await page.locator('#record-editor-est:focus[aria-invalid=true]').waitFor();
  const check = async () => {
    const hint = await page.locator('#record-editor-est-error').boundingBox();
    const field = await input.boundingBox();
    const footer = await button(page, 'Save').boundingBox();
    assert.ok(field.y >= 0 && field.y + field.height <= hint.y && hint.y + hint.height <= footer.y);
  };
  await check();
  await page.setViewportSize(platform === 'desktop' ? { width: 520, height: 420 } : { width: 320, height: 307 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await check();
});

for (const platform of ['android', 'desktop']) test(`${platform} a known checklist shows progress when returning to its task`, async t => {
  const page = await fixture(t, platform);
  await page.evaluate(() => window.openCollection({ 'todo.txt': 'Pack bags file:checklists/Packing.txt' }, undefined, false,
    { checklistTexts: { 'checklists/Packing.txt': 'x Passport\nCharger\nKeys' } }));
  if (platform === 'desktop') await button(page.getByRole('navigation'), 'Next Actions').click();
  else await page.locator('[data-home-list="Next Actions"]').click();
  await button(page, 'Open checklist Packing').click();
  await page.getByText('1 of 3 checked').waitFor();
  await page.locator('.checklist-screen .page-header button').first().click();
  await button(page, 'Open checklist Packing, 1 of 3 done').waitFor();
});

for (const platform of ['android', 'desktop']) test(`${platform} deleting a saved view leaves list items intact`, async t => {
  const page = await fixture(t, platform);
  const initial = 'Pick up keys';
  await page.evaluate(text => window.openCollection({ 'todo.txt': text }, undefined, false, { withViews: true }), initial);
  if (platform === 'android') await button(page, 'Create view').click();
  else {
    await button(page, 'My Views').click();
    await button(page, 'New view').first().click();
  }
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Morning');
  await button(page, 'Save').click();
  if (platform === 'desktop') await button(page, /^Morning/).first().click();
  await button(page, 'Edit view').click();
  await button(page, 'Delete view').click();
  const confirm = page.getByRole('dialog', { name: 'Delete view?' });
  await confirm.getByText('Items stay in their lists.', { exact: false }).waitFor();
  await button(confirm, 'Cancel').click();
  await button(page, 'Delete view').click();
  await button(confirm, 'Delete view').click();
  await confirm.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(async () => (await window.readCollection())['todo.txt']), initial);
});

for (const platform of ['desktop', 'android']) test(`${platform} Archive only sorts done.txt after confirmation and preserves view order`, async t => {
  const page = await fixture(t, platform);
  const desktop = platform === 'desktop';
  const newer = 'x 2026-12-14 Send the itinerary from:todo';
  const older = 'x 2026-12-11 Review studio supplies from:todo';
  await page.setViewportSize(desktop ? { width: 520, height: 420 } : { width: 320, height: 480 });
  const initial = [newer, '', older].join('\r\n');
  await page.evaluate(text => window.openCollection({ 'done.txt': text }, null, true), initial);
  const menu = page.locator('[aria-label="Archive actions"]');
  const action = button(page, 'Sort done.txt by date…');
  const dialog = page.getByRole('dialog', { name: 'Sort done.txt by date?' });
  const read = () => page.evaluate(async () => (await window.readCollection())['done.txt']);
  const focused = control => control.evaluate(element => element === document.activeElement);
  await page.getByRole('heading', { name: 'Home', exact: true }).or(page.locator('[data-home-list="done.txt"]')).first().waitFor();
  assert.equal(await menu.count(), 0);
  if (desktop) {
    await page.getByText('GTD Lists', { exact: true }).click();
    await button(page.getByRole('navigation'), 'Archive').click();
  } else {
    await page.evaluate(() => { window.isTauri = true; });
    await page.locator('[data-home-list="done.txt"]').click();
  }
  await menu.press('Enter');
  await action.waitFor();
  const box = await action.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width);
  assert.ok(await menu.evaluate(element => element.getBoundingClientRect().top ===
    element.closest('.page-header').querySelector('.lucide-search').closest('button').getBoundingClientRect().top));
  await page.keyboard.press('Escape');
  assert.equal(await action.isVisible(), false);
  assert.ok(await focused(menu));
  const confirm = async () => {
    await menu.click();
    await action.click();
    await dialog.waitFor();
    assert.ok(await focused(button(dialog, 'Cancel')));
  };
  await confirm();
  if (desktop) await page.keyboard.press('Escape');
  else assert.ok(await page.evaluate(() => window.plainDoBack()));
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await focused(menu));
  assert.equal(await read(), initial);

  await confirm();
  await button(dialog, 'Sort file').click();
  const notice = page.locator('.undo-notice');
  await notice.getByText('Sorted done.txt by date').waitFor();
  assert.equal(await read(), [older, '', newer].join('\r\n'));
  assert.match(await page.locator('#archive-records > li').first().innerText(), /Send the itinerary/);
  await menu.click();
  await action.click();
  await dialog.getByText('No dated items need to move.').waitFor();
  assert.equal(await button(dialog, 'Sort file').count(), 0);
  await button(dialog, 'Close').click();
  await button(notice, 'Undo').click();
  await notice.waitFor({ state: 'hidden' });
  assert.equal(await read(), initial);
});

test('Archive confirmation refuses a replacement done.txt received while the dialog is open', async t => {
  const page = await fixture(t);
  const text = 'x 2026-12-14 Later\nx 2026-12-11 Earlier';
  await page.evaluate(text => window.openCollection({ 'done.txt': text }, null, true), text);
  await page.locator('[data-home-list="done.txt"]').click();
  await button(page, 'Archive actions').click();
  await button(page, 'Sort done.txt by date…').click();
  await page.evaluate(text => window.receiveCollection({ 'done.txt': text + '\nx 2026-12-01 Received' }), text);
  await button(page, 'Sort file').click();
  await page.getByText('The archive changed. Review it before sorting again.').waitFor();
  await page.getByText('Received', { exact: true }).waitFor();
  assert.equal(await page.locator('.undo-notice').count(), 0);
});

test('Archive all counts closed actions and Undo restores both originals', async t => {
  const page = await fixture(t, 'desktop');
  const initial = 'x 2026-12-01 Send notes\nx 2026-12-02 Visit gallery\nStill open';
  await collection(page, { 'todo.txt': initial });
  await button(page.getByRole('navigation'), 'Next Actions').click();
  const closed = page.locator('.closed-list');
  await button(closed, 'Completed').click();
  assert.equal(await closed.locator('.success-check').count(), 2);
  await button(closed, 'Archive all (2)').click();
  const notice = page.locator('.undo-notice');
  await notice.getByText('Archived 2 items').waitFor();
  assert.equal(await notice.locator('.success-check').count(), 1);
  await button(notice, 'Undo').click();
  await button(closed, 'Completed').waitFor();
  assert.equal(await page.evaluate(async () => (await window.readCollection())['todo.txt']), initial);
});

for (const [platform, choice] of [['android', 'Complete all'], ['desktop', 'Cancel remaining subtasks']]) {
  test(`${platform} closing a parent requires a subtask choice`, async t => {
    const page = await fixture(t, platform);
    const initial = 'Parent action id:t1 t:2099-01-01\nChild action parent:t1 t:2099-01-01';
    await collection(page, { 'todo.txt': initial });
    if (platform === 'desktop') await button(page.getByRole('navigation'), 'Next Actions').click();
    else await page.locator('[data-home-list="Next Actions"]').click();
    await button(page, 'View All Actions').click();
    const dialog = page.getByRole('dialog');
    await button(page, 'Complete Parent action').click();
    await button(dialog, 'Keep open').click();
    assert.equal(await page.evaluate(async () => (await window.readCollection())['todo.txt']), initial);
    await button(page, 'Complete Parent action').click();
    assert.ok(await button(dialog, 'Complete').isDisabled());
    await dialog.getByRole('radio', { name: choice }).check();
    await button(dialog, 'Complete').click();
    await dialog.waitFor({ state: 'hidden' });
    const data = await page.evaluate(() => window.readCollection());
    const written = data['todo.txt'] + data['done.txt'];
    assert.match(written, /^x .*Parent action/m);
    assert.match(written, /^x .*Child action/m);
  });
}

for (const platform of ['android', 'desktop']) test(`${platform} Lists settings keep contexts out of the initial list`, async t => {
  const page = await fixture(t, platform);
  await collection(page, { 'todo.txt': 'Call @desk' });
  await button(page, 'Settings').first().click();
  if (platform === 'desktop') {
    await button(page, 'Lists').click();
    const toggle = page.locator('.context-toggle');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  } else {
    await button(page, /^Contexts/).click();
  }
  await button(page, 'New context').waitFor();
  await page.locator('.context-settings-label').filter({ hasText: 'desk' }).waitFor();
  if (platform === 'android') {
    await button(page, 'Settings').click();
    await page.getByText('Completed items', { exact: true }).waitFor();
    assert.equal(await button(page, 'New context').count(), 0);
  }
});

for (const platform of ['android', 'desktop']) test(`${platform} Edit item and row menu share a local reminder`, async t => {
  const page = await fixture(t, platform);
  await page.clock.setFixedTime(new Date(2027, 0, 31, 12, 0));
  await page.setViewportSize(platform === 'desktop' ? { width: 1280, height: 840 } : { width: 360, height: 800 });
  await collection(page, { 'inbox.txt': 'Demo reminder' });
  if (platform === 'desktop') await button(page.getByRole('navigation'), 'Inbox').click();
  else await page.locator('[data-home-list="inbox.txt"]').click();

  const edit = button(page, 'Edit Demo reminder');
  await edit.waitFor();
  assert.equal(await edit.locator('.record-open-icon').count(), 0);
  const fromMenu = async () => {
    await page.locator('[aria-label="More actions for Demo reminder"]').click();
    await button(page, 'Remind me').click();
  };
  const dialog = page.getByRole('dialog', { name: 'Remind me' });
  const row = button(page.locator('.record-editor'), /Remind me/);
  const time = dialog.getByLabel('Time', { exact: true });
  await fromMenu();
  await save(dialog);
  await edit.click();
  assert.doesNotMatch(await row.innerText(), /Off/);
  await row.click();
  await time.fill('08:15');
  if (platform === 'android') {
    assert.ok(await button(dialog, 'Save').isDisabled());
    await button(dialog, 'Use tomorrow at the same time').click();
  } else await dialog.locator('input[type=date]').fill('2027-02-01');
  await save(dialog);
  assert.match(await row.innerText(), /Tomorrow/);
  await button(page, 'Cancel').click();

  await fromMenu();
  assert.equal(await dialog.locator('input[type=date]').inputValue(), '2027-02-01');
  assert.match(await time.inputValue(), /8:15/);
  await time.fill('16:30');
  await save(dialog);
  await edit.click();
  await row.click();
  assert.match(await time.inputValue(), /(16|4):30/);
  await button(dialog, 'Remove').click();
  assert.match(await row.innerText(), /Off/);
  await row.click();
  await save(dialog);
  await button(page, 'Cancel').click();
  await fromMenu();
  await button(dialog, 'Remove').click();
  assert.equal(await page.locator('.task-reminder').count(), 0);
  assert.equal(await page.evaluate(async () => (await window.readCollection())['inbox.txt']), 'Demo reminder');
});

test('Desktop project detail stays visible behind its editor', async t => {
  const page = await fixture(t, 'desktop');
  await page.setViewportSize({ width: 1100, height: 600 });
  await page.evaluate(() => window.openCollection({
    'projects.txt': 'Plan a garden +garden id:p1',
    'todo.txt': Array.from({ length: 18 }, (_, i) => `Garden action ${i + 1} +garden`).join('\n'),
    'waitingfor.txt': 'Seed catalog +garden',
  }, 'Garden visit'));
  await button(page.getByRole('navigation'), 'Projects').click();
  await button(page, 'Search').click();
  const search = page.getByRole('searchbox');
  await search.fill('Plan a garden');
  await search.press('Enter');
  await button(page, /Plan a garden/).click();
  const workspace = page.locator('.desktop-workspace > .workspace');
  const content = workspace.locator('.page-content');
  const detail = content.locator('.project-detail');
  const editor = page.getByRole('complementary', { name: 'Editor', exact: true });
  for (const [name, dirty] of [
    ['New Action', false], ['Add waiting item', false], ['Edit Garden action 18', true], ['Edit project', false],
  ]) {
    const trigger = button(detail, name);
    await trigger.scrollIntoViewIfNeeded();
    const top = await content.evaluate(element => element.scrollTop);
    await trigger.press('Enter');
    await editor.waitFor();
    assert.ok(await detail.isVisible(), `Project detail must stay visible after ${name}`);
    assert.equal(await workspace.evaluate(element => element.inert), true);
    assert.equal(await content.evaluate(element => element.scrollTop), top, name);
    assert.equal(await content.locator('.desktop-list-header').count(), 0);
    assert.equal(await content.locator('.query-screen').count(), 0);
    assert.ok(await detail.getByText('Garden visit', { exact: true }).isVisible());
    if (dirty) {
      assert.ok(top > 0);
      await editor.locator('#record-editor-description').fill('Unsaved garden action');
    }
    await button(editor, 'Close editor').click();
    if (dirty) {
      const dialog = page.getByRole('dialog', { name: 'Discard changes?' });
      await button(dialog, 'Keep editing').click();
      assert.equal(await editor.locator('#record-editor-description').inputValue(), 'Unsaved garden action');
      await button(editor, 'Close editor').click();
      await button(dialog, 'Discard').click();
    }
    await editor.waitFor({ state: 'detached' });
    assert.equal(await content.evaluate(element => element.scrollTop), top, name);
    assert.equal(await trigger.evaluate(element => element === document.activeElement), true, name);
  }
});

test('Desktop record Undo stays in the top bar and shares it with calendar feedback', async t => {
  const page = await fixture(t, 'desktop');
  await page.setViewportSize({ width: 1080, height: 600 });
  await page.clock.install();
  await collection(page, { 'todo.txt': 'Order seeds\nDraw a planting map' });
  await button(page.getByRole('navigation'), 'Next Actions').click();
  await button(page, 'Complete Order seeds').click();
  const notice = page.locator('.undo-notice');
  const bar = page.locator('.desktop-bar');
  await notice.waitFor();
  assert.equal(await bar.locator('.undo-notice').count(), 1, 'record Undo is in the top bar');
  assert.equal(await notice.getByRole('status').textContent(), 'Completed');
  assert.equal(await page.locator('.workspace > .page-footer').count(), 0);
  const centered = await notice.boundingBox();
  assert.ok(Math.abs(centered.x + centered.width / 2 - 540) < 1);
  await notice.hover();
  await page.clock.fastForward(6000);
  assert.ok(await notice.isVisible(), 'hover pauses Undo expiry');
  const undo = button(notice, 'Undo');
  await undo.focus();
  await page.mouse.move(0, 100);
  await page.clock.fastForward(6000);
  assert.ok(await notice.isVisible(), 'focus keeps Undo paused when the pointer leaves');

  await page.setViewportSize({ width: 520, height: 600 });
  const calendar = bar.locator('.calendar-reschedule-notice');
  await page.locator('#desktop-calendar-notice').evaluate(slot => {
    slot.innerHTML = '<div class="calendar-reschedule-notice"><span role="status">Occurrence deleted. Removed from 10 projects.</span><button class="text-button">Undo</button></div>';
  });
  const [recordBox, calendarBox, toolsBox] = await Promise.all([
    notice.boundingBox(), calendar.boundingBox(), bar.locator('.desktop-tools').boundingBox(),
  ]);
  assert.ok(recordBox.x + recordBox.width <= calendarBox.x || calendarBox.x + calendarBox.width <= recordBox.x,
    `record notice ${recordBox.x}+${recordBox.width} overlaps calendar notice ${calendarBox.x}+${calendarBox.width}`);
  assert.ok(Math.max(recordBox.x + recordBox.width, calendarBox.x + calendarBox.width) <= toolsBox.x);
  await undo.press('Enter');
  await button(page, 'Complete Order seeds').waitFor();
  await notice.waitFor({ state: 'detached' });

  await button(page, 'Complete Order seeds').press('Enter');
  await notice.waitFor();
  await page.clock.fastForward(4000);
  assert.ok(await notice.isVisible(), 'Undo is still offered before five seconds');
  await page.clock.fastForward(1100);
  await notice.waitFor({ state: 'detached' });
});

const rowMenu = (page, title) => page.locator('.record-action-menu > summary').filter({
  visible: true,
}).and(page.locator(`[aria-label="More actions for ${title}"]`));

for (const [label, draftId] of [['unused', 't999'], ['taken', 't1'], ['invalid', 'p999']]) {
  test(`QA-WIN-04 parent draft saves after adding its first subtask (${label} ID)`, async t => {
    const page = await fixture(t);
    await collection(page, { 'todo.txt': 'Parent action\nOther action id:t1' });
    await page.locator('[data-home-list="Next Actions"]').click();
    await button(page, 'Edit Parent action').click();
    await page.getByText('More details', { exact: true }).click();
    await button(page, 'Edit as plain text').click();
    await page.locator('#record-editor-raw').fill(`Updated parent id:${draftId}`);
    await button(page, 'Add subtask').click();
    await page.locator('#record-editor-description').fill('Child action');
    await save(page);
    await page.locator('#record-editor-raw').waitFor();
    const childSave = await page.evaluate(() => window.readCollection());
    const id = /^Parent action id:(\S+)/mu.exec(childSave['todo.txt'])?.[1];
    assert.ok(id);
    assert.match(childSave['todo.txt'], new RegExp(`Child action parent:${id}\\b`, 'u'));
    if (label === 'unused') assert.equal(id, draftId);
    else assert.notEqual(id, draftId);
    assert.equal(await page.locator('#record-editor-raw').inputValue(), `Updated parent id:${id}`);
    await save(page);
    await page.waitForFunction(async () => (await window.readCollection())['todo.txt'].startsWith('Updated parent '));
    assert.match((await page.evaluate(() => window.readCollection()))['todo.txt'], new RegExp(`^Updated parent id:${id}\\b`, 'u'));
  });
}

for (const platform of ['android', 'desktop']) {
  test(`Saved subtask actions preserve the parent draft (${platform})`, async t => {
    const page = await fixture(t, platform);
    await page.setViewportSize({ width: platform === 'android' ? 390 : 1100, height: 700 });
    const original = 'Check the trail map parent:t1 t:2099-01-01\nPlan a hike id:t1 t:2099-01-01';
    await collection(page, { 'todo.txt': original });
    if (platform === 'desktop') await button(page.getByRole('navigation'), 'Next Actions').click();
    else await page.locator('[data-home-list="Next Actions"]').click();
    await button(page, 'View All Actions').click();
    await button(page, 'Edit Plan a hike').click();
    const editor = page.locator('#record-editor');
    const description = editor.locator('#record-editor-description');
    const children = editor.getByRole('region', { name: 'Subtasks' });
    const child = button(children, 'Check the trail map');
    const openChild = () => child.click();
    const draft = 'Plan a weekend hike';
    const checkDraft = async () => {
      await children.waitFor();
      assert.equal(await description.inputValue(), draft);
    };
    const undo = async () => {
      await button(page.locator('.undo-notice'), 'Undo').click();
      await child.waitFor();
      await checkDraft();
      assert.equal((await page.evaluate(() => window.readCollection()))['todo.txt'], original);
    };

    await description.fill(draft);
    await editor.getByText('More details', { exact: true }).click();
    await button(children, 'Add subtask').click();
    assert.equal(await button(page, 'Move to list').count(), 0);
    assert.equal(await button(page, 'Delete item').count(), 0);
    await button(page, 'Cancel').click();
    await checkDraft();

    await openChild();
    assert.equal(await button(editor, 'Move to list').count(), 1, 'saved subtask offers Move to list');
    assert.equal(await button(page, 'Delete item').count(), 1, 'saved subtask offers Delete');
    await button(editor, 'Move to list').click();
    await button(page, platform === 'desktop' ? 'Cancel move' : 'Cancel').click();
    await checkDraft();
    assert.equal(await child.evaluate(element => element === document.activeElement), true);

    await openChild();
    await button(page, 'Delete item').click();
    const confirmation = page.getByRole('dialog', { name: 'Delete item?' });
    await button(confirmation, 'Cancel').click();
    assert.equal(await description.inputValue(), 'Check the trail map');
    await button(page, 'Delete item').click();
    await button(confirmation, 'Delete').click();
    await checkDraft();
    assert.equal(await child.count(), 0);
    assert.equal((await page.evaluate(() => window.readCollection()))['todo.txt'], 'Plan a hike id:t1 t:2099-01-01');
    await undo();

    await openChild();
    await button(editor, 'Move to list').click();
    const destination = platform === 'desktop' ? page.getByRole('dialog', { name: 'Move' }) : page.locator('.destination-list');
    await button(destination, 'Someday / Maybe').click();
    await button(page, 'Back').click();
    await button(page, platform === 'desktop' ? 'Cancel move' : 'Cancel').click();
    await checkDraft();

    await openChild();
    await description.fill('Read the trail map');
    await button(editor, 'Move to list').click();
    await button(page, platform === 'desktop' ? 'Cancel move' : 'Cancel').click();
    await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
    await checkDraft();

    await openChild();
    await button(editor, 'Move to list').click();
    await button(destination, 'Someday / Maybe').click();
    await editor.getByRole('checkbox', { name: /Remove unsupported fields/ }).check();
    await button(page, 'Move').click();
    await checkDraft();
    assert.equal(await child.count(), 0);
    assert.match((await page.evaluate(() => window.readCollection()))['somedaymaybe.txt'], /Check the trail map/);
    await undo();
    await save(page);
    await page.waitForFunction(async () => (await window.readCollection())['todo.txt'].includes('Plan a weekend hike id:t1'));
  });
}

for (const platform of ['android', 'desktop']) for (const action of ['Copy', 'Move']) {
  test(`${platform} Someday / Maybe ${action} keeps the intended records after reload`, async t => {
    const page = await fixture(t, platform);
    const desktop = platform === 'desktop';
    const copy = action === 'Copy';
    const source = { 'somedaymaybe.txt': 'Learn sailing' };
    await collection(page, source);
    if (desktop) await page.getByText('GTD Lists', { exact: true }).click();
    await page.getByText('Someday / Maybe', { exact: true }).first().click();
    const menu = rowMenu(page, 'Learn sailing');
    await menu.click();
    await button(page, 'Remind me').click();
    await save(page.getByRole('dialog', { name: 'Remind me' }));
    const chooseInbox = async () => {
      await menu.click();
      await button(page, action + ' to…').click();
      const picker = desktop ? page.getByRole('dialog', { name: action }) : page.locator('.destination-list');
      await button(picker, 'Inbox').click();
    };
    await chooseInbox();
    await button(page, 'Back').click();
    await button(page, desktop ? 'Cancel ' + action.toLowerCase() : 'Cancel').click();
    const untouched = await page.evaluate(() => window.readCollection());
    assert.equal(untouched['inbox.txt'], '');
    assert.equal(untouched['somedaymaybe.txt'], 'Learn sailing');
    await chooseInbox();
    await button(page.locator('.editor-actions'), action).click();
    await page.waitForFunction(async () => (await window.readCollection())['inbox.txt'].includes('Learn sailing'));
    await page.reload();
    await page.waitForFunction(() => window.openCollection);
    await collection(page, {});
    const result = await page.evaluate(() => window.readCollection());
    assert.equal(result['inbox.txt'].trim(), 'Learn sailing');
    assert.equal(result['somedaymaybe.txt'].trim(), copy ? 'Learn sailing' : '');
    if (desktop) await button(page.getByRole('navigation'), 'Inbox').click();
    else await page.locator('[data-home-list="inbox.txt"]').click();
    await menu.waitFor();
    assert.equal(await page.locator('.task-reminder').count(), copy ? 0 : 1);
  });
}

test('QA-AND-03 compact attachment menus put Edit before Move', async t => {
  const page = await fixture(t);
  await collection(page, { 'inbox.txt': 'Voice note 09:00 file:files/voice.m4a\nPhoto 09:01 file:files/photo.jpg\nFile note file:files/notes.pdf' });
  await page.locator('[data-home-list="inbox.txt"]').click();
  for (const title of ['Voice note 09:00', 'Photo 09:01', 'File note']) {
    const summary = rowMenu(page, title);
    await summary.click();
    const actions = summary.locator('..').locator('.record-action-overlay button');
    assert.deepEqual((await actions.allTextContents()).slice(0, 3), ['Edit', 'Move to…', 'Remind me'], title);
    await actions.first().click();
    await page.locator('.record-editor').waitFor();
    await button(page, 'Cancel').click();
    await summary.waitFor();
  }
});

test('Android anchors the menu above the row when both sides fit', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 1100 });
  await collection(page, { 'inbox.txt': Array.from({ length: 10 }, (_, i) => 'Task ' + i).join('\n') });
  await page.locator('[data-home-list="inbox.txt"]').click();
  for (const index of [0, 7]) {
    const trigger = rowMenu(page, 'Task ' + index);
    await trigger.click();
    const panel = trigger.locator('..').locator('.record-action-overlay');
    await page.waitForFunction(() => document.querySelector('.record-action-overlay[style*="inset"]'));
    const anchor = await trigger.boundingBox();
    const menu = await panel.boundingBox();
    assert.ok(index ? menu.y + menu.height <= anchor.y : menu.y >= anchor.y + anchor.height);
    await trigger.press('Escape');
    await panel.waitFor({ state: 'hidden' });
  }
});

test('QA-AND-04 cancel Move focuses the originating duplicate title', async t => {
  const page = await fixture(t);
  await collection(page, { 'inbox.txt': 'Same title @first\nSame title @second' });
  await page.locator('[data-home-list="inbox.txt"]').click();
  const second = rowMenu(page, 'Same title').nth(1);
  await second.press('Enter');
  await button(page, 'Move to…').press('Enter');
  await button(page, 'Cancel').click();
  assert.equal(await second.evaluate(element => element === document.activeElement), true);
});

test('Android project sections keep words intact and actions right-aligned with large text', async t => {
  const page = await fixture(t);
  await collection(page, { 'projects.txt': 'Garden +garden', 'waitingfor.txt': 'Seed catalog +garden' });
  await page.locator('[data-home-list="projects.txt"]').click();
  await button(page, 'Open project Garden').click();
  const sections = page.locator('.project-section-heading');
  await sections.last().waitFor();
  assert.equal(await sections.count(), 2);
  for (const [width, size] of [[320, 16], [320, 32], [360, 32]]) {
    await page.setViewportSize({ width, height: 680 });
    const layout = await sections.evaluateAll(async (rows, size) => {
      document.documentElement.style.fontSize = size + 'px';
      await document.fonts.ready;
      return rows.map(row => {
        const title = row.querySelector('h2');
        const label = title.getBoundingClientRect();
        const action = row.querySelector('button').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(title);
        return {
          lines: range.getClientRects().length,
          stacked: action.top >= label.bottom,
          inset: row.getBoundingClientRect().right - action.right,
        };
      });
    }, size);
    for (const row of layout) {
      assert.ok(row.lines <= (size === 32 ? 2 : 1), `${width}px, ${size}px font, ${row.lines} lines`);
      assert.equal(row.stacked, size === 32);
      assert.ok(Math.abs(row.inset) < 1);
    }
  }
});

test('Android project toolbar aligns the painted arrows and dots to the title insets', async t => {
  const page = await fixture(t);
  await collection(page, { 'projects.txt': 'Plant trees +trees' });
  await page.locator('[data-home-list="projects.txt"]').click();
  await button(page, 'Open project Plant trees').click();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await page.locator('.project-header').evaluate(header => {
      const rect = selector => header.querySelector(selector).getBoundingClientRect();
      const back = rect('[data-android-back]');
      const menu = rect('summary');
      const title = rect('h1');
      const dots = [...header.querySelectorAll('summary circle')].map(dot => dot.getBoundingClientRect());
      const arrow = rect('button path');
      return {
        center: Math.abs(arrow.y + arrow.height / 2 - dots[0].y - dots[0].height / 2),
        left: arrow.left - title.left, right: innerWidth - Math.max(...dots.map(dot => dot.right)) - title.left,
        target: Math.min(back.width, back.height, menu.width, menu.height),
        gap: title.top - menu.bottom,
      };
    });
    assert.ok(layout.center < 1 && Math.abs(layout.left) <= 1 && Math.abs(layout.right) <= 1);
    assert.ok(layout.target >= 48);
    assert.equal(layout.gap, 24);
  }
});

test('Android Projects clears the needs-a-next-step filter in place', async t => {
  const page = await fixture(t);
  await collection(page, { 'projects.txt': 'Plan trip +trip\nPlant trees +trees', 'todo.txt': 'Buy seeds +trees' });
  await page.locator('[data-home-list="projects.txt"]').click();
  await page.setViewportSize({ width: 320, height: 640 });
  const covered = button(page, 'Open project Plant trees');
  assert.match(await covered.innerText(), /1 available/);
  const alignment = await covered.evaluate(el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    return Math.abs(rect('.record-title').left - rect('.record-metadata').left);
  });
  assert.ok(alignment < 1);
  await button(page, 'Filters and sort').click();
  const panel = page.getByRole('dialog');
  await panel.getByLabel(/Needs a next step/).check();
  await button(panel, /Show results/).click();
  await button(page, 'Open project Plan trip').waitFor();
  assert.equal(await button(page, 'Open project Plant trees').count(), 0);
  await button(page, 'Remove filter: Needs a next step').click();
  await button(page, 'Open project Plant trees').waitFor();
  assert.equal(await page.locator('.list-bar h1').innerText(), 'Projects');
});

test('cancel Move from a project returns focus to its actions menu', async t => {
  const page = await fixture(t);
  await collection(page, { 'projects.txt': 'Plan trip +trip' });
  await page.locator('[data-home-list="projects.txt"]').click();
  await button(page, 'Open project Plan trip').click();
  const menu = button(page, 'Project actions');
  await menu.press('Enter');
  await button(page, 'Move to…').press('Enter');
  await button(page, 'Cancel').click();
  assert.equal(await menu.evaluate(element => element === document.activeElement), true);
});

test('Horizons retains the focused record when switching views', async t => {
  const page = await fixture(t);
  await collection(page, { 'horizons.txt': 'Look ahead h:2' });
  await button(page, 'Horizons of Focus').click();
  await button(page, 'Focus Look ahead').click();
  for (const mode of ['Hierarchy', 'Altitudes']) {
    await button(page, mode).click();
    assert.equal(await button(page, mode).getAttribute('aria-pressed'), 'true');
    const title = mode === 'Hierarchy' ? '.horizons-tree [aria-current="true"] bdi' : '[data-horizons-focus-heading]';
    assert.equal(await page.locator(title).innerText(), 'Look ahead');
  }
});

test('QA-DS-05 Horizons pill hit area extends above and below the visible pill', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await collection(page, { 'horizons.txt': 'Look ahead h:2' });
  await button(page, 'Horizons of Focus').click();
  const hits = await button(page, 'Hierarchy').evaluate(pill => {
    const { left, width, top, bottom } = pill.getBoundingClientRect();
    return [top - 8.5, bottom + 8.5].map(y => document.elementFromPoint(left + width / 2, y) === pill);
  });
  assert.deepEqual(hits, [true, true]);
  const updated = await page.screenshot();
  await page.addStyleTag({ content: `
    .horizons-tools.mobile-action-quick-filters .next-action-filter-row {
      padding-block: 0;
      margin-block: 0;
    }
    .horizons-tools.mobile-action-quick-filters .next-action-filter-row > .mobile-quick-filter::after { inset-block: -9px; }
  ` });
  assert.ok(updated.equals(await page.screenshot()), 'Horizons screenshot matches the original layout pixel for pixel');
  t.diagnostic('Horizons screenshot matches the original layout pixel for pixel');
});

test('fields mode keeps token order and neighboring bytes while editing Greek text, scheduling and URLs', async t => {
  const page = await fixture(t);
  await open(page, base);
  await fill(page, 'description', 'Νέο  κείμενο https://example.test/inline');
  await fill(page, 'est', '1,5h');
  await choose(page, /^Energy required/, 'High');
  await fill(page, 'due', '2026-12-26');
  await page.getByText('More details', { exact: true }).click();
  await fill(page, 't', '2026-12-21');
  await page.getByRole('spinbutton', { name: 'Every', exact: true }).fill('2');
  await choose(page, /^Interval unit:/, 'Months');
  await fill(page, 'url', 'https://example.test/old\nhttps://example.test/new?x=1#notes\nhttps://example.test/new?x=1#notes');
  await save(page);
  assert.equal(await saved(page, 'todo.txt'), related +
    '2026-12-01 Νέο κείμενο +athens custom:a:b  @γραφείο @highenergy id:a3 parent:a1 after:a2 est:90m due:2026-12-26 t:2026-12-21 rec:+2m url:https://example.test/old url:https://example.test/new?x=1#notes https://example.test/inline\nTail  text');
});

test('plain text keeps user token order, spacing and energy and estimate forms', async t => {
  const page = await fixture(t);
  await open(page, base);
  await page.getByText('More details', { exact: true }).click();
  await button(page, 'Edit as plain text').click();
  assert.equal(await page.locator('#record-raw').inputValue(), original);
  const raw = '2026-12-01 Νέο  κείμενο  custom:a:b t:2026-12-21 @highenergy +athens est:2h @γραφείο after:a2 parent:a1 id:a3 due:2026-12-26 rec:1w url:https://example.test/νέο';
  await fill(page, 'raw', raw);
  await save(page);
  assert.equal(await saved(page, 'todo.txt'), related + raw + '\nTail  text');
});

test('relationship pickers write a parent and prerequisites in the saved action', async t => {
  const page = await fixture(t);
  await open(page, { collection: { 'todo.txt': 'Parent id:t1\nPrerequisite id:t2' } });
  await fill(page, 'description', 'Write notes');
  await page.getByText('More details', { exact: true }).click();
  await choose(page, /^Parent action:/, 'Parent (Action)');
  await button(page, 'Choose prerequisites').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('Prerequisite');
  assert.equal(await dialog.getByRole('group', { name: 'Record categories' }).count(), 0);
  await dialog.getByRole('checkbox', { name: 'Prerequisite', exact: true }).check();
  await button(dialog, 'Done').click();
  await save(page);
  assert.equal(await saved(page, 'todo.txt'), 'Parent id:t1\nPrerequisite id:t2\n2026-12-16 Write notes parent:t1 after:t2');
});

test('project created in the action editor is saved with its first action', async t => {
  const page = await fixture(t);
  await open(page, {});
  await fill(page, 'description', 'Κλείσε εισιτήρια');
  await choose(page, /^Project:/, 'New project');
  await page.getByLabel('Name', { exact: true }).fill('Νέο ταξίδι');
  await page.getByLabel('Project description').fill('Ταξίδι οργανωμένο');
  await button(page, 'Add project').click();
  await save(page);
  assert.equal(await saved(page, 'projects.txt'), '2026-12-16 Ταξίδι οργανωμένο +νέο_ταξίδι');
  assert.equal(await saved(page, 'todo.txt'), '2026-12-16 Κλείσε εισιτήρια +νέο_ταξίδι');
});

test('calendar transfer draft preserves the event date and its selected project', async t => {
  const page = await fixture(t);
  await open(page, { collection: base.collection, options: {
    calendarTransfer: true, draft: 'Συνάντηση  ομάδας', calendarDueDate: '2026-12-24',
    calendarProjects: [{ project: 'p1', tag: 'athens', title: 'Athens' }, { project: 'p2', tag: 'trip', title: 'Trip' }],
  } });
  await save(page);
  await page.getByText('Choose one of the linked projects for this action.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.attempt), undefined);
  await choose(page, /^Project:/, /Athens/);
  await save(page);
  assert.equal((await saved(page, 'todo.txt')).split('\n').at(-1), '2026-12-16 Συνάντηση ομάδας +athens due:2026-12-24');
});

test('moving an item removes unsupported fields only after confirmation', async t => {
  const page = await fixture(t);
  const raw = '2026-12-01 Περιμένω  who:Maria custom:keep id:w1';
  await open(page, {
    source: raw, collection: { 'waitingfor.txt': raw }, options: { destination: 'ticklers.txt' },
  });
  await fill(page, 't', '2026-12-24');
  await save(page);
  assert.equal(await page.evaluate(() => window.attempt), undefined);
  await page.getByRole('checkbox', { name: /Remove unsupported fields/ }).check();
  await save(page);
  assert.equal(await saved(page, 'ticklers.txt'), '2026-12-01 Περιμένω custom:keep id:w1 t:2026-12-24');
  assert.equal(await saved(page, 'waitingfor.txt'), '');
});

test('estimate below one minute stays in the editor and focuses the estimate field', async t => {
  const page = await fixture(t);
  await open(page, {});
  await fill(page, 'description', 'Read');
  await fill(page, 'est', '0.001h');
  await save(page);
  await page.getByText('Enter at least one minute.', { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'record-est');
  assert.equal(await page.evaluate(() => window.attempt), undefined);
});

test('a whitespace-only mail subject is rejected while its original reference is retained', async t => {
  const page = await fixture(t);
  const suffix = ' \u2014 Open in Thunderbird (mid:a%2Bb@example.test)';
  const raw = 'Read message' + suffix;
  await open(page, { source: raw, collection: { 'inbox.txt': raw } });
  await fill(page, 'description', '   ');
  await save(page);
  await page.getByText('Enter a subject.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.attempt), undefined);
  await fill(page, 'description', 'Read update');
  await save(page);
  assert.equal(await saved(page, 'inbox.txt'), 'Read update' + suffix);
});

const editorErrors = [
  [{ calendarTransfer: true, calendarProjectsChecking: true }, 'Check the original event’s project links before saving.'],
  [{ calendarTransfer: true, calendarProjectsError: 'Unavailable' }, 'Check the original event’s project links before saving.'],
  [{ calendarTransfer: true, calendarProjects: [{ project: 'p1', tag: 'athens' }], destination: 'reference.txt' }, 'Keep the linked project tags in the record.'],
  [{ calendarTransfer: true, destination: 'ticklers.txt' }, 'Choose one valid reminder date.'],
  [{ initialProject: 'athens', destination: 'waitingfor.txt' }, 'Keep +athens on this waiting item.'],
  [{ initialProject: 'athens', destination: 'waitingfor.txt', seedRaw: 'Read +athens +other' }, 'Choose each active project only once.'],
  [{ initialProject: 'athens' }, 'Keep +athens as the only project tag for this item.'],
  [{ initialProject: 'missing', seedRaw: 'Read +missing' }, 'This project is no longer available.'],
];

for (const [options, message] of editorErrors) {
  test('editor rejects ' + message, async t => {
    const page = await fixture(t);
    await open(page, { collection: base.collection, options: { startInPlainText: true, ...options } });
    await fill(page, 'raw', options.seedRaw ?? 'Read');
    await save(page);
    await page.getByText(message, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.attempt), undefined);
  });
}

test('new project and context dialogs reject invalid entries before editing the draft', async t => {
  const page = await fixture(t);
  await open(page, { collection: base.collection });
  await fill(page, 'description', 'Read');
  await choose(page, /^Project:/, 'New project');
  let dialog = page.getByRole('dialog');
  await button(dialog, 'Add project').click();
  await dialog.getByText('Enter a project name and description.', { exact: true }).waitFor();
  await dialog.getByLabel('Name', { exact: true }).fill('Athens');
  await dialog.getByLabel('Project description').fill('An existing outcome');
  await button(dialog, 'Add project').click();
  await dialog.getByText('That project tag is already in use.', { exact: true }).waitFor();
  await button(dialog, 'Cancel').click();
  await choose(page, /^Choose context/, 'New context');
  dialog = page.getByRole('dialog');
  for (const [name, message] of [
    ['two words', 'Enter a single context name without spaces.'],
    ['lowenergy', 'Choose an energy level in Energy required.'],
  ]) {
    await dialog.getByLabel('Name', { exact: true }).fill(name);
    await button(dialog, 'Add context').click();
    await dialog.getByText(message, { exact: true }).waitFor();
  }
  await button(dialog, 'Cancel').click();
  await save(page);
  assert.equal((await saved(page, 'todo.txt')).split('\n').at(-1), '2026-12-16 Read');
  assert.equal(await saved(page, 'projects.txt'), 'Athens +athens');
});

test('staged imports use collision-free names and stay available after a save failure until discard', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { window.picks = 0; window.discarded = []; });
  await open(page, { options: { destination: 'projects.txt' }, failSave: true });
  await fill(page, 'description', 'Collect notes');
  await button(page, 'Import file').click();
  await page.getByRole('dialog').getByText('notes-2.txt', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.attachment-destination-options code').allTextContents(), ['files', 'notes-2.txt']);
  await button(page.getByRole('dialog'), 'Cancel').click();
  assert.deepEqual(await page.evaluate(() => window.discarded), ['1']);
  await button(page, 'Import file').click();
  await button(page.getByRole('dialog'), 'Add file').click();
  await button(page, 'Remove link to notes-2.txt').click();
  await button(page, 'Import file').click();
  await button(page.getByRole('dialog'), 'Add file').click();
  await button(page, 'Remove link to notes-3.txt').waitFor();
  await save(page);
  await page.getByText('Fixture write failed', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.discarded), ['1']);
  const { raw, staged } = await page.evaluate(() => window.attempt);
  assert.equal(raw, '2026-12-16 Collect notes +collect_notes file:files/notes-3.txt');
  assert.deepEqual(staged.map(({ id, path }) => [id, path]), [['2', 'files/notes-2.txt'], ['3', 'files/notes-3.txt']]);
  await button(page, 'Cancel').click();
  await button(page.getByRole('dialog'), 'Discard').click();
  assert.deepEqual(await page.evaluate(() => window.discarded), ['1', '2', '3']);
});

for (const action of ['save', 'discard', 'interruption']) {
  test('voice recording ' + action, async t => {
    const page = await fixture(t);
    await page.evaluate(() => {
      window.voiceCalls = [];
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = { invoke: async (command, { payload }) => {
        if (command !== 'voice_recorder_native') throw Error(command);
        const { action, name } = payload;
        if (action === 'level') return { level: 0.1, ended: !!window.interrupted };
        window.voiceCalls.push(name ? [action, name] : [action]);
        if (action === 'start') return { name: '12345_fixture' };
        if (action === 'support') return { supported: true };
      } };
      window.openVoice();
    });
    await page.locator('[data-voice-enabled=true]').waitFor();
    await button(page, 'New Item').press('Shift+Enter');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    if (action === 'interruption') await page.evaluate(() => { window.interrupted = true; });
    else {
      await button(dialog, 'Stop').click();
      await button(dialog, 'Play Voice note.ogg').waitFor();
      await button(dialog, action === 'save' ? 'Save to Inbox' : 'Discard').click();
    }
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.voiceCalls.filter(([call]) => call !== 'support')),
      [['start'], ['stop'], ...(action === 'discard' ? [['discard', '12345_fixture']] : [['save', '12345_fixture'], ['saved']])]);
  });
}

test('thumbnails read in order and evict and revoke the oldest cached URL', async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.photoReads = [];
    window.revoked = [];
    window.firstPhoto = new Promise(resolve => { window.finishPhoto = resolve; });
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
    window.IntersectionObserver = class {
      constructor(callback) { this.callback = callback; }
      observe() { queueMicrotask(() => this.callback([{ isIntersecting: true }])); }
      disconnect() {}
    };
    window.showPhotos([0, 1, 2]);
  });
  await page.waitForFunction(() => window.photoReads.length === 1);
  assert.deepEqual(await page.evaluate(() => window.photoReads), [0]);
  await page.evaluate(() => window.finishPhoto());
  const first = button(page, 'Open photo 0').locator('img');
  await first.waitFor();
  const url = await first.getAttribute('src');
  await page.evaluate(() => window.showPhotos(Array.from({ length: 198 }, (_, i) => i + 3)));
  await page.waitForFunction(() => window.revoked.length === 1 && window.photoReads.length === 201);
  assert.deepEqual(await page.evaluate(() => window.revoked), [url]);
  assert.deepEqual(await page.evaluate(() => window.photoReads), Array.from({ length: 201 }, (_, i) => i));
  await page.evaluate(() => window.showPhotos([1, 0]));
  await page.waitForFunction(() => window.photoReads.length === 202);
  assert.equal(await page.evaluate(() => window.photoReads.at(-1)), 0);
});

test('a late checklist read cannot replace the checklist opened after it', async t => {
  const page = await fixture(t);
  const first = 'checklists/first.txt';
  const second = 'checklists/second.txt';
  await page.evaluate(([first, second]) => {
    window.checklistReads = { [first]: [], [second]: [] };
    window.showChecklist(first);
  }, [first, second]);
  await page.waitForFunction(path => window.checklistReads[path].length, first);
  await page.evaluate(path => window.showChecklist(path), second);
  await page.waitForFunction(path => window.checklistReads[path].length, second);
  await page.evaluate(path => window.checklistReads[path][0]({ status: 200, text: 'Current list item', etag: '"2"' }), second);
  await page.getByText('Current list item', { exact: true }).waitFor();
  await page.evaluate(async path => {
    window.checklistReads[path][0]({ status: 200, text: 'Stale list item', etag: '"1"' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, first);
  assert.equal(await page.getByText('Current list item', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Stale list item', { exact: true }).count(), 0);
});

test('discarding pending checklist changes requires confirmation and reloads the server copy', async t => {
  const page = await fixture(t);
  const path = 'checklists/packing.txt';
  await page.evaluate(path => {
    window.checklistReads = { [path]: [] };
    window.discardedChecks = [];
    window.showChecklist(path);
  }, path);
  await page.waitForFunction(path => window.checklistReads[path].length, path);
  await page.evaluate(path => window.checklistReads[path][0]({
    status: 200, text: 'x Pack charger', etag: '"1"', conflict: true, pending: true,
  }), path);
  await button(page, 'Review pending changes').click();
  await button(page, 'Keep pending changes').click();
  assert.deepEqual(await page.evaluate(() => window.discardedChecks), []);
  await button(page, 'Review pending changes').click();
  await button(page, 'Discard pending changes').click();
  await page.waitForFunction(path => window.checklistReads[path].length === 2, path);
  await page.evaluate(path => window.checklistReads[path][1]({
    status: 200, text: 'Pack charger', etag: '"2"',
  }), path);
  await button(page, 'Review pending changes').waitFor({ state: 'hidden' });
  const item = page.getByRole('checkbox', { name: 'Pack charger' });
  await item.waitFor();
  assert.equal(await item.isChecked(), false);
  assert.deepEqual(await page.evaluate(() => window.discardedChecks), [path]);
});

test('Windows editor refuses a relative path returned by the native picker', async t => {
  const page = await fixture(t, 'desktop');
  await page.evaluate(() => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = { invoke: async (command, { payload }) => {
      if (command !== 'windows_folder_native' || payload.action !== 'external_location_pick') throw Error(command);
      return { path: 'relative/notes.txt' };
    } };
  });
  await open(page, {});
  await fill(page, 'description', 'Read notes');
  await page.getByText('Files and checklists', { exact: true }).click();
  await button(page, 'Link a file or folder').click();
  await button(page.getByRole('dialog'), 'Link external file').click();
  await page.getByText('Choose a file or folder with an absolute Windows path.', { exact: true }).waitFor();
  await save(page);
  assert.equal(await saved(page, 'todo.txt'), '2026-12-16 Read notes');
});

test('Android Home restores focus after Search, Create view and Manage views', async t => {
  const page = await fixture(t);
  await page.evaluate(() => window.openCollection({}, undefined, false, { withViews: true }));
  const search = page.locator('[data-home-list="search"]');
  await search.press('Enter');
  await page.getByRole('searchbox').waitFor();
  await button(page, 'Back').click();
  assert.ok(await search.evaluate(entry => entry === document.activeElement));
  const create = button(page, 'Create view');
  await create.press('Enter');
  await button(page, 'Cancel').click();
  await button(page, 'Home').click();
  assert.ok(await create.evaluate(entry => entry === document.activeElement));
  await create.press('Enter');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Morning');
  await button(page, 'Save').click();
  await button(page, 'My Views').click();
  await button(page, 'Home').click();
  const manage = button(page, 'Manage views');
  assert.ok(await manage.evaluate(entry => entry === document.activeElement));
  await manage.press('Enter');
  await button(page, 'Home').click();
  assert.ok(await manage.evaluate(entry => entry === document.activeElement));
});

test('Android area deletion explains preserved links and Cancel leaves the collection intact', async t => {
  const page = await fixture(t);
  const files = { 'horizons.txt': 'Travel id:h12 h:2', 'projects.txt': 'Lisbon +lisbon area:h12\nAthens +athens area:h12' };
  await collection(page, files);
  await button(page, 'Horizons of Focus').click();
  await page.locator('[aria-label="More actions for Travel"]').click();
  await button(page, 'Delete item').click();
  const question = page.getByRole('dialog', { name: 'Delete item?' });
  assert.match(await question.innerText(), /2 projects will keep their area:h12 link/);
  await button(question, 'Cancel').click();
  const current = await page.evaluate(() => window.readCollection());
  for (const [file, text] of Object.entries(files)) assert.equal(current[file], text);
});

test('All Actions gives an unmet dependency the attention tone until completion', async t => {
  const page = await fixture(t);
  await collection(page, { 'todo.txt': 'Compare flights id:t1\nBook the hotel after:t1' });
  await page.locator('[data-home-list="todo.txt"]').click();
  const reason = page.getByText('Blocked by “Compare flights”', { exact: true });
  assert.equal(await reason.getAttribute('data-tone'), 'attention');
  await button(page, 'Complete Compare flights').click();
  await reason.waitFor({ state: 'hidden' });
});

test('Android duplicate checklist name and actions stay reachable above the keyboard', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.evaluate(() => window.openCollection({}, undefined, false, {
    checklistTexts: { 'checklists/Packing.txt': 'Passport' },
  }));
  await page.locator('[data-home-list="checklists"]').click();
  await button(page, 'New checklist').click();
  await button(page, 'Blank checklist').click();
  const dialog = page.getByRole('dialog', { name: 'New checklist' });
  await dialog.getByLabel('Name', { exact: true }).fill('Packing');
  await page.addStyleTag({ content: 'html { font-size: 200%; --app-safe-top: 24px; --app-ime-available-height: 380px; }' });
  for (const element of [dialog.getByText('checklists/Packing-2.txt'), button(dialog, 'Create checklist'), button(dialog, 'Back')]) {
    await element.scrollIntoViewIfNeeded();
    const box = await element.boundingBox();
    assert.ok(box.y >= 24 && box.y + box.height <= 380 && box.x >= 0 && box.x + box.width <= 320);
  }
  await button(dialog, 'Back').click();
  await button(page, 'Blank checklist').waitFor();
});

test('Android New Item keeps its draft and pins Cancel opposite the destination action', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 320, height: 460 });
  await collection(page, {});
  await button(page, 'New Item').click();
  const description = page.getByLabel('Description', { exact: true });
  const destination = button(page, 'Destination: Inbox');
  assert.ok((await destination.boundingBox()).y < (await description.boundingBox()).y);
  await description.fill('Keep this draft');
  const footer = page.locator('.page-footer');
  const cancel = button(footer, 'Cancel');
  const original = await button(footer, 'Save to Inbox').boundingBox();
  assert.ok((await cancel.boundingBox()).x < original.x);
  const zoom = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  for (const action of [cancel, button(footer, 'Save to Inbox')]) {
    assert.ok(await action.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await zoom.evaluate(el => el.remove());
  await cancel.click();
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Keep editing').click();
  assert.equal(await description.inputValue(), 'Keep this draft');
  await choose(page, 'Destination: Inbox', 'Actions');
  assert.equal(await description.inputValue(), 'Keep this draft');
  const next = await button(footer, 'Continue').boundingBox();
  assert.equal(next.x + next.width, original.x + original.width);
  assert.ok(next.y + next.height <= 460);
  await button(footer, 'Continue').click();
  assert.equal(await page.locator('#record-editor-description').inputValue(), 'Keep this draft');
});

for (const platform of ['android', 'desktop']) test(`${platform} Home keeps Weekly Review last and resumes the same checklist`, async t => {
  const page = await fixture(t, platform);
  await page.evaluate(() => window.openCollection({}, null, false, { checklistTexts: {} }));
  const entry = page.locator('[data-home-list="weekly-review"]');
  async function checkReviewInsets() {
    if (platform !== 'android') return;
    const insets = await entry.evaluate(row => {
      const bounds = row.getBoundingClientRect();
      return [row.firstElementChild.getBoundingClientRect().left - bounds.left,
        bounds.right - row.lastElementChild.getBoundingClientRect().right];
    });
    assert.deepEqual(insets, [16, 16]);
  }
  await entry.waitFor();
  assert.equal(await entry.getAttribute('aria-label'), 'Start Weekly Review');
  await checkReviewInsets();
  assert.equal(await entry.evaluate(row => row.nextElementSibling === null), true);
  await entry.click();
  const review = page.locator('.checklist-screen');
  const firstStep = review.getByRole('checkbox').first();
  await firstStep.check();
  await review.locator('header button').first().click();
  await entry.waitFor();
  assert.equal(await entry.getAttribute('aria-label'), 'Continue Weekly Review');
  if (platform === 'android') assert.ok(await entry.evaluate(row => row === document.activeElement));
  await checkReviewInsets();
  await entry.click();
  await firstStep.waitFor();
  assert.equal(await firstStep.isChecked(), true);
});

test('Android Weekly Review opens all days directly and Cancel preserves the schedule', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => window.openCollection({}, null, false, { checklistTexts: {} }));
  await button(page, 'Settings').first().click();
  const schedule = button(page, /Weekly Review/);
  const original = await schedule.innerText();
  await schedule.click();
  const day = original.includes('Friday') ? 'Monday' : 'Friday';
  const radio = page.getByRole('radio', { name: day });
  await radio.check();
  assert.equal(await page.getByRole('radio').count(), 8);
  for (const [width, size] of [[360, 16], [320, 32]]) {
    await page.setViewportSize({ width, height: 640 });
    await page.evaluate(async size => {
      document.documentElement.style.fontSize = size + 'px';
      await document.fonts.ready;
    }, size);
    const cancel = await button(page, 'Cancel').boundingBox();
    const save = await button(page, 'Save').boundingBox();
    assert.ok(cancel.height >= 48 && save.height >= 48 && cancel.x + cancel.width <= save.x);
    assert.equal(cancel.y + cancel.height / 2, save.y + save.height / 2);
  }
  await button(page, 'Cancel').click();
  assert.equal(await schedule.innerText(), original);
  await schedule.click();
  await radio.check();
  await button(page, 'Save').click();
  assert.ok((await schedule.innerText()).includes(day));
});

for (const platform of ['android', 'desktop']) test(platform + ' diagnostics group problems by line and open the original text', async t => {
  const page = await fixture(t, platform);
  const raw = 'Check appointment due:2027-02-31 t:2027-02-30';
  await page.evaluate(text => window.openCollection({ 'inbox.txt': text }, null, false, { storage: 'webdav' }), raw);
  const diagnostics = page.locator('.collection-diagnostics');
  await diagnostics.locator('summary').click();
  assert.equal(await diagnostics.locator('li').count(), 1);
  assert.match(await diagnostics.innerText(), /due:2027-02-31/);
  assert.match(await diagnostics.innerText(), /t:2027-02-30/);
  await button(diagnostics, 'Review inbox.txt, line 1').click();
  await page.locator('textarea').first().waitFor();
  assert.equal(await page.locator('textarea').first().inputValue(), raw);
});

for (const platform of ['android', 'desktop']) test(`CalDAV connection keeps rejected credentials editable on ${platform}`, async t => {
  const page = await openDraft(t, platform, { calendarHome: 'settings' });
  await page.locator('.calendar-account').first().click();
  await page.getByText('Connection options', { exact: true }).click();
  await button(page, 'Change connection').click();
  const dialog = page.getByRole('dialog', { name: 'Connect to CalDAV' });
  const password = dialog.getByLabel('Password');
  await password.fill('invalid');
  if (platform === 'android') {
    await page.setViewportSize({ width: 360, height: 800 });
    for (const scale of [100, 160]) {
      await page.addStyleTag({ content: `:root { font-size: ${scale}%; --app-safe-top: 46px; --app-ime-available-height: 472px; }` });
      const box = await dialog.boundingBox();
      assert.ok(box.y >= 46 && box.y + box.height <= 472);
    }
  }
  await page.evaluate(() => {
    window.__TAURI_INTERNALS__ = { invoke: async (_, { payload }) => {
      if (payload.action === 'prepare') return { endpoint: payload.url, candidate: 'fixture' };
      if (payload.action === 'propfind') return { status: 401 };
    } };
  });
  if (platform === 'android') await password.press('Enter');
  else await button(dialog, 'Connect').click();
  const error = dialog.getByRole('alert');
  await error.waitFor();
  assert.match(await error.innerText(), /username and password/i);
  assert.equal(await password.getAttribute('aria-describedby'), await error.getAttribute('id'));
  assert.equal(await password.evaluate(input => input === document.activeElement), true);
  const box = await dialog.boundingBox();
  const message = await error.boundingBox();
  assert.ok((await password.boundingBox()).y >= box.y && message.y + message.height <= box.y + box.height);
  assert.equal(await dialog.getByLabel('CalDAV URL').inputValue(), 'https://calendar.example.test/');
  assert.equal(await dialog.getByLabel('Username').inputValue(), 'fixture');
  await password.fill('retry');
  assert.equal(await error.count(), 0);
  assert.equal(await dialog.getByLabel('Username').getAttribute('aria-invalid'), null);
});

test('Calendar disconnect keeps the account when cancelled', async t => {
  const page = await openDraft(t, 'desktop', { calendarHome: 'settings' });
  await page.locator('.calendar-account').first().click();
  await page.getByText('Show in calendar', { exact: true }).waitFor();
  await page.getByText('Connection options', { exact: true }).click();
  const disconnect = button(page, 'Disconnect account');
  for (const escape of [true, false]) {
    await disconnect.click();
    const confirm = page.getByRole('dialog', { name: 'Disconnect account?' });
    await button(confirm, 'Confirm disconnect').waitFor();
    assert.match(await confirm.innerText(), /fixture/);
    assert.equal(await button(page, 'Done').count(), 0);
    if (escape) await page.keyboard.press('Escape');
    else await button(confirm, 'Keep connection').click();
    await button(page, 'Done').waitFor();
    assert.ok(await disconnect.evaluate(el => document.activeElement === el));
  }
});

async function openDraft(t, platform, options) {
  const page = await fixture(t, platform);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.route(/\/src\/features\/calendar\/CalendarContext\.tsx(?:\?|$)/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\nexport { CalendarContext };\n' });
  });
  await page.evaluate(options => window.openDraftCollection(options), options);
  return page;
}

test('Windows calendar pane drops into the open Next Actions list once across reload', async t => {
  const page = await openDraft(t, 'desktop', { native: true });
  await page.setViewportSize({ width: 1305, height: 917 });
  const actions = button(page.getByRole('navigation'), 'Next Actions');
  await actions.click();
  const toggle = button(page, 'Show calendar pane');
  if (await toggle.count()) await toggle.click();
  const event = page.locator('[data-calendar-drag-source]').filter({ hasText: 'Fixture event' }).first();
  const list = page.locator('main.workspace');
  const task = list.getByText('Fixture event', { exact: true });
  await event.scrollIntoViewIfNeeded();
  const start = await event.boundingBox();
  const end = await list.getByText('Fixture action', { exact: true }).boundingBox();
  await page.mouse.move(start.x + 10, start.y + 8);
  await page.mouse.down();
  await page.mouse.move(end.x + 5, end.y + 5, { steps: 20 });
  assert.equal(await list.getAttribute('data-event-drop-list'), 'todo.txt');
  assert.equal(await list.evaluate(node => node.hasAttribute('data-record-drop-over')), true);
  await page.mouse.up();
  await page.getByText('Moving to All Actions removes this event from Main.').waitFor();
  await page.getByRole('checkbox', { name: /Leave out calendar schedule/ }).check();
  await button(page, 'Move').last().click();
  async function checkTask() {
    await task.first().waitFor();
    assert.equal(await task.count(), 1);
    const collection = await page.evaluate(() => window.readCollection());
    assert.equal(collection['todo.txt'].split('Fixture event').length, 2);
    assert.equal(collection['inbox.txt'], 'Fixture task');
  }
  await checkTask();
  await page.reload();
  await page.waitForFunction(() => window.openDraftCollection);
  await page.evaluate(() => window.openDraftCollection({ native: true }));
  await actions.click();
  await checkTask();
});

for (const [entry, label] of [['inbox', 'Fixture task'], ['next', 'Fixture action'], ['projects', 'Trip']]) {
  test('Android Overview opens ' + entry + ' on startup', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', shortcut: entry });
    await page.getByText(label, { exact: true }).first().waitFor();
    if (entry === 'projects') await page.getByRole('button', { name: /Needs a next step/i }).waitFor();
  });

  test('Android Overview opens ' + entry + ' from the Home calendar', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget' });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.locator('.calendar-home .list-link').first().click();
    await page.locator('.calendar-workspace[open]').waitFor();
    await page.evaluate(entry => window.sendShortcut(entry), entry);
    await page.getByText(label, { exact: true }).first().waitFor({ timeout: 3000 });
    assert.equal(await page.locator('.calendar-workspace[open]').count(), 0);
    if (entry === 'projects') {
      assert.equal(await page.getByText('Garden', { exact: true }).count(), 0);
      await page.getByRole('button', { name: /Needs a next step/i }).click();
      await page.getByText('Garden', { exact: true }).first().waitFor();
    }
  });
}

for (const reminder of ['task', 'event']) {
  test('Android reminder opens the specific ' + reminder + ' from the Home calendar', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', reminder });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.locator('.calendar-home .list-link').first().click();
    await page.locator('.calendar-workspace[open]').waitFor();
    await page.evaluate(() => window.tapReminder());
    const field = reminder === 'task' ? 'Description' : 'Title';
    assert.equal(await page.getByLabel(field, { exact: true }).first().inputValue(), 'Fixture ' + reminder);
    if (reminder === 'event') assert.equal(await page.locator('.calendar-day-options span').count(), 0);
  });
}

test('Android reminder shows a non-local zone above the dates without opening More details', async t => {
  const eventZone = Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Athens' ? 'America/New_York' : 'Europe/Athens';
  const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', reminder: 'event', eventZone });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.locator('.calendar-home .list-link').first().click();
  await page.locator('.calendar-workspace[open]').waitFor();
  await page.evaluate(() => window.tapReminder());
  const zone = page.getByText('Time zone · ' + eventZone, { exact: true });
  await zone.waitFor();
  const options = await page.locator('.calendar-day-options').boundingBox();
  const fields = await page.locator('.calendar-editor-fields .calendar-fields').first().boundingBox();
  assert.equal(options.width, fields.width);
  assert.equal(await page.getByLabel('Start time', { exact: true }).inputValue(), '10:00');
  await page.getByLabel('All day', { exact: true }).check();
  await zone.waitFor({ state: 'detached' });
});

for (const state of ['loading', 'offline']) {
  test('Android Search avoids a false zero while Calendar is ' + state, async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', calendarStatus: state });
    await button(page, 'Search').first().click();
    await page.getByRole('searchbox').fill('Missing event');
    await page.getByRole('status').filter({ hasText: state === 'loading'
      ? 'Opening saved calendar events' : 'No events from visible calendars are available on this device.' }).waitFor();
    assert.equal(await page.getByText('No matching records.').count(), 0);
    await page.getByRole('searchbox').fill('Fixture task');
    await page.getByText('Fixture task', { exact: true }).first().waitFor();
    await page.getByText('1 result', { exact: true }).waitFor();
  });
}

for (const warm of [false, true]) {
  test('Android launcher restores ' + (warm ? 'Inbox' : 'Home') + ' after the Calendar shortcut', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', shortcut: warm ? undefined : 'calendar' });
    if (warm) {
      await page.locator('[data-home-list="inbox.txt"]').click();
      await page.getByText('Fixture task', { exact: true }).first().waitFor();
      await page.evaluate(() => window.sendShortcut('calendar'));
    }
    const calendar = page.locator('.calendar-workspace[open]');
    await calendar.waitFor();
    await page.evaluate(() => window.sendShortcut('launcher'));
    await calendar.waitFor({ state: 'detached' });
    if (warm) await page.getByText('Fixture task', { exact: true }).first().waitFor();
    else await page.locator('[data-home-list="inbox.txt"]').waitFor();
  });
}

test('Android launcher preserves an event draft from a Calendar shortcut', async t => {
  const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget', shortcut: 'calendar' });
  await button(page, 'New event').click();
  const title = page.locator('.calendar-event-editor').getByLabel('Title');
  await title.fill('Preserve this event');
  await page.evaluate(() => window.sendShortcut('launcher'));
  await title.press('End');
  assert.equal(await title.inputValue(), 'Preserve this event');
  await button(page.locator('.calendar-event-editor'), 'Cancel').click();
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
  await page.locator('[data-home-list="inbox.txt"]').waitFor();
});

test('Android Calendar shortcut waits for a written New Item before leaving Inbox', async t => {
  const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget' });
  await page.locator('[data-home-list="inbox.txt"]').click();
  await button(page, 'New Item').click();
  const field = page.getByLabel('Description', { exact: true });
  await field.fill('Keep this draft');
  await page.evaluate(() => window.sendShortcut('calendar'));
  await field.press('End');
  const calendar = page.locator('.calendar-workspace[open]');
  assert.equal(await calendar.count(), 0);
  assert.equal(await field.inputValue(), 'Keep this draft');
  await button(page, 'Cancel').click();
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
  await calendar.waitFor();
});

test('Android Overview waits for an unsaved calendar draft', async t => {
  const page = await openDraft(t, 'android', { native: true, calendarHome: 'widget' });
  await page.locator('.calendar-home .list-link').first().click();
  await button(page, 'New event').click();
  const title = page.locator('.calendar-event-editor').getByLabel('Title');
  await title.fill('Keep this draft');
  await page.evaluate(() => window.sendShortcut('inbox'));
  await title.press('End');
  assert.equal(await title.inputValue(), 'Keep this draft');
  await button(page.locator('.calendar-event-editor'), 'Cancel').click();
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
  await page.getByText('Fixture task', { exact: true }).first().waitFor();
});

test('Android month handoff stays within half a device pixel at fractional widths in both directions', async t => {
  const page = await openDraft(t, 'android', { native: true, calendarHome: true });
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 840, deviceScaleFactor: 3.25, mobile: false });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Android' });
    localStorage.setItem('plaindo.calendarView', 'month');
  });
  await page.locator('.calendar-home .list-link').first().click();
  await page.addStyleTag({ content: '.calendar-pages-track { width: 350.4375px; }' });
  const track = page.locator('.calendar-pages-track');
  for (const side of [1, -1]) {
    const jump = await track.evaluate(async (el, side) => {
      const touch = (type, x) => el.dispatchEvent(new PointerEvent(type, {
        clientX: x, clientY: 345, pointerId: 23, pointerType: 'touch', isPrimary: true, bubbles: true,
      }));
      const incoming = el.querySelector('[data-side="' + side + '"]');
      const x = side === 1 ? 330 : 50;
      touch('pointerdown', x);
      touch('pointermove', x - side * 240);
      const release = incoming.getBoundingClientRect().left;
      // Step past a delayed frame. The old page must still be mounted when motion starts.
      const request = window.requestAnimationFrame;
      let move;
      window.requestAnimationFrame = fn => { move = fn; return 0; };
      try { touch('pointerup', x - side * 240); }
      finally { window.requestAnimationFrame = request; }
      const start = incoming.getBoundingClientRect().left;
      const shifted = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          resolve(incoming.getBoundingClientRect().left);
        });
        observer.observe(incoming, { attributes: true, attributeFilter: ['data-side'] });
      });
      move(performance.now() + 1000);
      const before = incoming.getBoundingClientRect().left;
      return Math.max(Math.abs(start - release), Math.abs(await shifted - before)) * devicePixelRatio;
    }, side);
    assert.ok(jump <= .55, 'Handoff jumped ' + jump + ' device pixels');
    await page.waitForFunction(() => !document.querySelector('.calendar-pages-track').style.transform);
  }
});

for (const view of ['day', 'week', 'month']) {
  test('Android ' + view + ' takes over a slide in place and reverses with reduced motion', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: true });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.evaluate(view => {
      Object.defineProperty(navigator, 'userAgent', { value: 'Android' });
      localStorage.setItem('plaindo.calendarView', view);
    }, view);
    await page.locator('.calendar-home .list-link').first().click();
    const track = page.locator('.calendar-pages-track');
    const title = await page.locator('#calendar-view-title').innerText();
    const delta = await track.evaluate(async el => {
      const touch = (type, x) => el.dispatchEvent(new PointerEvent(type, {
        clientX: x, clientY: 345, pointerId: 31, pointerType: 'touch', isPrimary: true, bubbles: true,
      }));
      const incoming = el.querySelector('[data-side="1"]');
      touch('pointerdown', 320);
      touch('pointermove', 70);
      touch('pointerup', 70);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const before = incoming.getBoundingClientRect().left;
      touch('pointerdown', 40);
      const after = incoming.getBoundingClientRect().left;
      touch('pointermove', 310);
      return Math.abs(before - after) * devicePixelRatio;
    });
    assert.ok(delta <= .55, 'New touch jumped ' + delta + ' device pixels');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await track.evaluate(el => el.dispatchEvent(new PointerEvent('pointerup', {
      clientX: 310, clientY: 345, pointerId: 31, pointerType: 'touch', isPrimary: true, bubbles: true,
    })));
    assert.equal(await track.evaluate(el => el.style.transform), '');
    assert.equal(await page.locator('#calendar-view-title').innerText(), title);
  });

  test('Android ' + view + ' follows a batched first move and cancels in place', async t => {
    const page = await openDraft(t, 'android', { native: true, calendarHome: true });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.evaluate(view => {
      Object.defineProperty(navigator, 'userAgent', { value: 'Android' });
      localStorage.setItem('plaindo.calendarView', view);
    }, view);
    await page.locator('.calendar-home .list-link').first().click();
    const track = page.locator('.calendar-pages-track');
    const offsets = await track.evaluate(el => {
      const touch = (type, x) => el.dispatchEvent(new PointerEvent(type, {
        clientX: x, clientY: 345, pointerId: 22, pointerType: 'touch', isPrimary: true, bubbles: true,
      }));
      const offset = () => new DOMMatrix(getComputedStyle(el).transform).m41;
      let reads = 0;
      const measure = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => { reads++; return measure(); };
      touch('pointerdown', 350);
      touch('pointermove', 244.65); // Render on a physical pixel even with fractional touch coordinates.
      const first = offset();
      touch('pointermove', 160);
      const second = offset();
      touch('pointercancel', 160);
      return [first, second, reads];
    });
    assert.deepEqual(offsets, [-93, -178, 1]);
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.calendar-pages-track')).transform).m41 === 0);
  });
}

for (const platform of ['android', 'desktop']) {
  test(platform + ' normal Help opens with all topics collapsed', async t => {
    const page = await fixture(t, platform);
    await collection(page, {});
    if (platform === 'android') await button(page, 'Settings').first().click();
    await button(page, 'Help').first().click();
    const topics = page.locator('details.help-topic');
    await topics.first().waitFor();
    assert.equal(await page.locator('details.help-topic[open]').count(), 0);
    assert.equal(await page.getByText('Acknowledgements').count(), 0);
    await page.getByText('Where your data lives', { exact: true }).click();
    const guide = await page.locator('details.help-topic[open]').innerText();
    assert.ok(guide.includes('Settings → Updates'));
    assert.ok(guide.includes('Check for updates automatically'));
  });

  test(platform + ' calendar date changes only on selection and Today restores the original day', async t => {
    const page = await openDraft(t, platform, { calendarHome: platform === 'android' });
    if (platform === 'android') await page.locator('.calendar-home .list-link').first().click();
    else await button(page.getByRole('navigation'), 'Calendars').click();
    const picker = page.locator('input.calendar-day-picker:visible').first();
    const today = await picker.inputValue();
    await picker.focus();
    await picker.blur();
    assert.equal(await picker.inputValue(), today);
    const chosen = today === '2028-02-29' ? '2028-03-01' : '2028-02-29';
    await picker.fill(chosen);
    assert.equal(await picker.inputValue(), chosen);
    if (platform === 'android') await page.locator('.calendar-visibility-menu > summary').click();
    await button(page, 'Week').first().click();
    assert.equal(await picker.inputValue(), chosen);
    await button(page, platform === 'android' ? 'Go to today' : 'Today').first().click();
    assert.equal(await picker.inputValue(), today);
  });

  test(platform + ' calendar help opens its answer and returns to the same calendar', async t => {
    const page = await openDraft(t, platform, { calendarHome: platform === 'android', missingCalendar: true });
    if (platform === 'android') await page.locator('.calendar-home .list-link').first().click();
    else await button(page.getByRole('navigation'), 'Calendars').click();
    const trigger = button(page, 'Calendar help');
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Help', exact: true });
    assert.deepEqual(await dialog.locator('details[open] > summary').allTextContents(), ['I can’t see a calendar event']);
    assert.equal(await dialog.getByText('Acknowledgements').count(), 0);
    await button(dialog, 'Back to Calendar').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
  });

  test(platform + ' event dates, custom reminder and fixed actions fit the editor', async t => {
    const page = await openDraft(t, platform, { calendarHome: true });
    const desktop = platform === 'desktop';
    await page.setViewportSize(desktop ? { width: 768, height: 640 } : { width: 320, height: 460 });
    await button(page, /Calendar 1 today/).click();
    await button(page, 'New event').click();
    const form = page.locator('.calendar-event-editor');
    if (desktop) await form.evaluate(el => el.closest('main').classList.add('desktop-frame'));
    const allDay = form.getByLabel('All day');
    await allDay.check();
    assert.equal(await form.getByLabel('Start time', { exact: true }).count(), 0);
    const start = await form.getByLabel('Start date').boundingBox();
    const end = await form.getByLabel('End date').boundingBox();
    assert.equal(start.y, end.y);
    if (!desktop) {
      const zoom = await page.addStyleTag({ content: 'html { font-size: 160%; }' });
      const largeStart = await form.getByLabel('Start date').boundingBox();
      const largeEnd = await form.getByLabel('End date').boundingBox();
      assert.ok(largeStart.width > start.width && largeEnd.y >= largeStart.y + largeStart.height);
      await zoom.evaluate(el => el.remove());
    }
    await allDay.uncheck();
    if (desktop) await form.getByLabel('Reminder', { exact: true }).selectOption('custom');
    else await choose(page, 'Reminder: No reminder', 'Custom');
    const amount = form.getByLabel('Amount');
    await amount.focus();
    await amount.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const field = await amount.boundingBox();
    const unit = await (desktop ? form.getByLabel('Unit', { exact: true }) : button(form, /^Unit:/)).boundingBox();
    assert.equal(field.y, unit.y);
    assert.equal(field.height, unit.height);
    const cancel = await button(form, 'Cancel').boundingBox();
    const saveButton = await button(form, 'Save').boundingBox();
    assert.ok(Math.abs(cancel.x - field.x) < 1);
    assert.ok(Math.abs(saveButton.x + saveButton.width - unit.x - unit.width) < 1);
    assert.ok(field.y > 0 && field.y + field.height <= saveButton.y);
    assert.ok(saveButton.y + saveButton.height <= page.viewportSize().height);
  });

  test(platform + ' removing one calendar reminder leaves the custom value intact', async t => {
    const page = await fixture(t, platform);
    await page.setViewportSize({ width: platform === 'android' ? 320 : 1280, height: 800 });
    await page.evaluate(() => window.showEventReminders());
    await button(page, 'Remove reminder 1').click();
    assert.equal(await page.evaluate(() => window.reminderResult), '120');
    assert.equal(await page.getByLabel('Amount').inputValue(), '120');
    await button(page, 'Remove reminder').click();
    assert.equal(await page.evaluate(() => window.reminderResult), '');
    assert.equal(await page.getByLabel('Amount').count(), 0);
    assert.equal(await page.locator('[data-reminder-row]').count(), 1);
  });

  test(platform + ' calendar sync distinguishes delays, errors and missing server events', async t => {
    const page = await fixture(t, platform);
    await page.setViewportSize({ width: platform === 'android' ? 320 : 1280, height: 800 });
    const show = state => page.evaluate(state => window.showConflict(state), state);
    await show({});
    const panel = page.locator('.compact-sync');
    await panel.getByText('1 change pending').waitFor();
    const before = await panel.boundingBox();
    await show({ busy: true });
    await panel.getByText('Syncing 1 change…').waitFor();
    assert.equal(await panel.getByText('Sync now').isVisible(), false);
    assert.deepEqual(await panel.boundingBox(), before);
    await show({ error: 'Network is not available' });
    await panel.getByText(/Offline/).waitFor();
    assert.equal(await panel.getByRole('alert').count(), 0);
    await show({ error: 'Calendar unavailable.' });
    await panel.getByText(/Sync failed/).waitFor();
    await button(page, 'Review 1 conflict').click();
    const dialog = page.getByRole('dialog', { name: 'Calendar conflicts' });
    await dialog.locator('summary').first().click();
    assert.equal(await dialog.locator('.calendar-conflict-version strong').count(), 2);
    for (const access of ['readonly', 'unverified']) {
      await show({ access });
      await dialog.locator('.calendar-warning').waitFor();
      assert.equal(await button(dialog, 'Keep this device').isDisabled(), true);
    }
    await show({ missing: true });
    await dialog.getByText(/on the next sync/).waitFor();
    await button(dialog, 'Restore to calendar').click();
    assert.equal(await page.evaluate(() => window.choice), 'device');
    await button(dialog, 'Delete local copy').click();
    assert.equal(await page.evaluate(() => window.choice), 'server');
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  });
}

const question = page => page.getByRole('dialog', { name: 'Discard changes?' });
const title = page => page.getByRole('textbox', { name: 'Title', exact: true });

test('Android Month keeps its arrows visible and its date focus inside the header', async t => {
  const page = await openDraft(t, 'android', { calendarHome: true });
  await page.setViewportSize({ width: 360, height: 760 });
  await page.clock.setFixedTime(new Date(2026, 11, 12, 12));
  await page.evaluate(() => localStorage.setItem('plaindo.calendarView', 'month'));
  await page.locator('.calendar-home .list-link').first().click();
  const bar = page.locator('.calendar-bar');
  const picker = bar.getByLabel('Go to date', { exact: true });
  const previous = button(bar, 'Previous month');
  const next = button(bar, 'Next month');
  const top = await button(bar, 'Go to today').boundingBox();
  const left = await previous.boundingBox();
  const right = await next.boundingBox();
  assert.ok(left.y >= top.y + top.height && left.y === right.y);
  for (const rect of [left, right]) assert.deepEqual([rect.width, rect.height], [48, 48]);
  await next.click();
  await page.waitForFunction(() => document.querySelector('.calendar-day-picker').value.startsWith('2027-01-'));
  await previous.click();
  await page.waitForFunction(() => document.querySelector('.calendar-day-picker').value.startsWith('2026-12-'));
  await page.addStyleTag({ content: 'html { font-size: 150%; }' });
  const title = bar.locator('.calendar-title');
  const label = bar.locator('.calendar-title-box > span:first-child');
  assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))));
  await previous.focus();
  await page.keyboard.press('Tab');
  assert.ok(await picker.evaluate(el => el === document.activeElement));
  assert.equal(await title.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await previous.evaluate(el => getComputedStyle(el).outlineOffset), '-2px');
  await picker.click();
  assert.equal(await title.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
});

test('Desktop calendar keeps keyboard focus and complete date and time fields at narrow widths', async t => {
  const page = await openDraft(t, 'desktop', { calendarHome: false });
  await button(page.getByRole('navigation'), 'Calendars').click();
  const title = page.locator('.desktop-calendar-range .calendar-title');
  await button(page, 'Previous period').first().click();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await title.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
  await button(page, 'New event').click();
  const form = page.locator('.desktop-event-editor');
  for (const width of [971, 970, 760, 520]) {
    await page.setViewportSize({ width, height: 800 });
    const fields = form.locator('.calendar-editor-fields');
    assert.ok(await fields.evaluate(el => el.scrollWidth <= el.clientWidth), 'No horizontal scroll at ' + width);
    for (const edge of ['Start', 'End']) {
      const date = await form.getByLabel(edge + ' date', { exact: true }).boundingBox();
      const time = await form.getByLabel(edge + ' time', { exact: true }).boundingBox();
      assert.equal(date.y === time.y, width > 970);
      assert.ok(time.x + time.width <= width);
    }
  }
});

test('Android calendar toolbar fits 48 px targets and large date text at 320 px', async t => {
  const page = await openDraft(t, 'android', { calendarHome: true });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date(2026, 11, 30, 12));
  await page.evaluate(() => localStorage.setItem('plaindo.calendarView', 'week'));
  await page.locator('.calendar-home .list-link').click();
  const toolbar = page.locator('.calendar-bar');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await toolbar.getByRole('button', { name: 'Search', exact: true }).waitFor();

  const layout = await toolbar.evaluate(bar => {
    const controls = [...bar.querySelectorAll(':scope > button:not(.calendar-step), summary')];
    const bounds = bar.getBoundingClientRect();
    const title = bar.querySelector('.calendar-title-box');
    const label = title.firstElementChild;
    return {
      sizes: controls.map(control => [control.offsetWidth, control.offsetHeight]),
      fits: controls.every(control => {
        const rect = control.getBoundingClientRect();
        return rect.left >= bounds.left && rect.right <= Math.min(bounds.right, window.innerWidth);
      }),
      titleFits: title.scrollWidth <= title.clientWidth && label.scrollWidth <= label.clientWidth,
      singleLine: label.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(label).lineHeight)),
    };
  });
  assert.deepEqual(layout.sizes, Array.from({ length: 4 }, () => [48, 48]));
  assert.ok(layout.fits, 'Calendar buttons fit in the viewport');
  assert.ok(layout.titleFits, 'The date label and picker icon fit in the title');
  assert.ok(layout.singleLine, 'The date label stays on one line');
});

for (const [platform, date] of [['android', '2026-02-31'], ['desktop', '2026-01-02']]) {
  test(platform + ' calendar transfer confirms the literal creation date', async t => {
    const page = await openDraft(t, platform, { native: true, inbox: date + ' Fixture task' });
    if (platform === 'desktop') {
      await button(page.getByRole('navigation'), 'Inbox').click();
      await button(page, 'Move item: Fixture task').click();
    } else {
      await page.locator('[data-home-list="inbox.txt"]').click();
      await page.getByLabel('More actions for Fixture task').click();
      await button(page, 'Move to…').click();
    }
    await button(page, 'Calendar').click();
    const confirmation = page.getByRole('checkbox', { name: 'Leave out creation date (' + date + ')' });
    assert.equal(await confirmation.evaluate(input => input.required && !input.checked), true);
  });
}

test('QA-AND-01 Android Back asks before discarding a calendar move draft', async t => {
  const page = await openDraft(t, 'android', { native: true });
  await page.locator('[data-home-list="inbox.txt"]').click();
  await page.locator('[aria-label="More actions for Fixture task"]').click();
  await button(page, 'Move to…').click();
  await button(page, 'Calendar').click();
  await title(page).fill('Edited task');
  await page.evaluate(() => window.plainDoBack());
  await question(page).waitFor();
  await button(question(page), 'Keep editing').click();
  assert.equal(await title(page).inputValue(), 'Edited task');
  await button(page, 'Cancel').click();
  await button(question(page), 'Discard').click();
  await button(page, 'Calendar').click();
  assert.equal(await title(page).inputValue(), 'Fixture task');
  await page.evaluate(() => window.plainDoBack());
  await button(page, 'Calendar').waitFor();
  assert.equal(await question(page).count(), 0);
});

test('Android keeps shared item actions above the keyboard', async t => {
  const page = await openDraft(t, 'android', { native: true, share: true });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('textbox', { name: 'Description' }).fill('Edited share');
  const keyboard = await page.addStyleTag({ content: ':root { --app-safe-top: 40px; --app-ime-available-height: 440px; }' });
  for (const label of ['Discard', 'Save to Inbox']) {
    const box = await button(page, label).boundingBox();
    assert.ok(box.y >= 40 && box.y + box.height <= 440);
  }
  await keyboard.evaluate(el => el.remove());
  const save = await button(page, 'Save to Inbox').boundingBox();
  assert.ok(save.y > 440 && save.y + save.height <= 800);
});

test('QA-AND-02 Back keeps the shared description and destination until discard', async t => {
  const page = await openDraft(t, 'android', { native: true, share: true });
  const description = page.getByRole('textbox', { name: 'Description' });
  await description.fill('Edited share');
  await button(page, 'Destination: Inbox').click();
  await button(page.getByRole('dialog'), 'Actions').click();
  await button(page, 'Back').click();
  await page.locator('[data-home-list="inbox.txt"]').click();
  const shares = page.locator('.pending-shares');
  await shares.getByText('Pending shares (1)').waitFor();
  assert.equal(await shares.evaluate(el => el.open), false);
  await shares.locator(':scope > summary').click();
  await button(shares, /^Edited share/).click();
  assert.equal(await description.inputValue(), 'Edited share');
  await button(page, 'Destination: Actions').waitFor();
  await button(page, 'Continue').waitFor();
  await button(page, 'Discard').click();
  await button(page, 'Discard shared item').click();
  await button(page, 'Discard shared item').waitFor({ state: 'hidden' });
  await shares.waitFor({ state: 'hidden' });
});

test('QA-WIN-01 commands that replace the right pane ask before discarding event edits', async t => {
  const page = await openDraft(t, 'desktop', {});
  await button(page.getByRole('navigation'), 'Next Actions').click();
  await button(page, /Fixture event/).click();
  await title(page).fill('Edited event');
  await button(page, 'New Item').click();
  await question(page).waitFor();
  await button(question(page), 'Keep editing').click();
  assert.equal(await title(page).inputValue(), 'Edited event');
  await button(page, 'Search').click();
  await button(question(page), 'Keep editing').click();
  assert.equal(await title(page).inputValue(), 'Edited event');
  await button(page, 'New Item').click();
  await button(question(page), 'Discard').click();
  await page.locator('#record-editor-description').waitFor();
});

test('QA-AND-05 All Actions arrow returns to Next Actions', async t => {
  const page = await fixture(t);
  await collection(page, { 'todo.txt': 'Deferred action t:2099-01-01' });
  await page.locator('[data-home-list="Next Actions"]').click();
  await button(page, 'View All Actions').click();
  await page.locator('.list-bar button').first().click();
  assert.equal(await page.locator('.page-header h1').textContent(), 'Next Actions');
});

test('QA-DS-02 Android editor restores the originating duplicate row', async t => {
  const page = await fixture(t);
  await collection(page, { 'inbox.txt': 'Same title @first\nSame title @second' });
  await page.locator('[data-home-list="inbox.txt"]').click();
  const second = button(page, 'Edit Same title').nth(1);
  await second.press('Enter');
  await button(page, 'Cancel').click();
  assert.equal(await second.evaluate(element => element === document.activeElement), true);
  await second.press('Enter');
  await page.locator('#record-editor-description').fill('Updated title');
  await save(page);
  assert.equal(await button(page, 'Edit Updated title').evaluate(element => element === document.activeElement), true);
});

test('QA-DS-03 Escape closes the Android calendar destination chooser', async t => {
  const page = await openDraft(t, 'android', { native: true, readOnly: true });
  await button(page, 'Search').click();
  await page.getByRole('searchbox').fill('Fixture event');
  await button(page, /Fixture event/).click();
  await button(page, 'Copy to list').click();
  await page.getByRole('heading', { name: 'Copy to list', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('heading', { name: 'Copy to list', exact: true }).count(), 0);
});

test('QA-WIN-05 cancelling a Ticklers drop restores context and scroll', async t => {
  const page = await fixture(t, 'desktop');
  await page.setViewportSize({ width: 1400, height: 900 });
  const actions = Array.from({ length: 60 }, (_, index) => 'Action ' + index + ' @desk');
  await collection(page, { 'todo.txt': actions.join('\n') });
  await page.getByText('Contexts', { exact: true }).click();
  await button(page, /^@desk/).click();
  await page.getByText('GTD Lists', { exact: true }).click();
  const source = page.locator('[data-desktop-record]').nth(35);
  await source.scrollIntoViewIfNeeded();
  const content = page.locator('.workspace .page-content');
  const top = await content.evaluate(element => element.scrollTop);
  assert.ok(top > 0);
  const from = await source.boundingBox();
  const to = await page.locator('[data-record-drop-list="ticklers.txt"]').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await button(page, 'Back').click();
  await button(page, 'Cancel move').click();
  assert.equal(await page.locator('.workspace h1').textContent(), '@desk');
  assert.equal(await content.evaluate(element => element.scrollTop), top);
});

test('Desktop list actions stay on the first title line and stack below narrow titles', async t => {
  const page = await fixture(t, 'desktop');
  await page.setViewportSize({ width: 1176, height: 800 });
  await page.evaluate(() => window.openCollection({}, null, true, { checklistTexts: {} }));
  const nav = page.getByRole('navigation');
  await nav.getByText('GTD Lists', { exact: true }).click();
  const header = page.locator('.desktop-list-header');
  const filters = button(header, 'Filters');
  const title = header.getByRole('heading');
  await button(nav, 'Reference').click();
  await filters.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const single = await title.boundingBox();
  const first = await filters.boundingBox();
  await button(nav, 'Horizons of Focus').click();
  const wrapped = await title.boundingBox();
  assert.ok(wrapped.height > single.height);
  for (const name of ['Filters', 'Search', 'New Item']) {
    const action = await button(header, name).boundingBox();
    assert.equal(action.y, first.y);
    assert.ok(Math.abs(action.y + action.height / 2 - wrapped.y - single.height / 2) < 1);
  }
  await page.setViewportSize({ width: 1100, height: 800 });
  await button(nav, 'Archive').click();
  assert.equal((await filters.boundingBox()).y, first.y);
  const menu = await header.getByLabel('Archive actions').boundingBox();
  assert.ok(Math.abs(menu.y + menu.height / 2 - first.y - first.height / 2) < 1);
  await page.setViewportSize({ width: 900, height: 800 });
  const narrow = await title.boundingBox();
  assert.ok((await filters.boundingBox()).y >= narrow.y + narrow.height);
  await page.setViewportSize({ width: 520, height: 600 });
  for (const name of ['Reference', 'Checklists']) {
    const label = button(nav, name).locator('span').first();
    assert.ok(await label.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1));
  }
});

test('QA-WIN-07 Escape closes the row menu before using the visible list Back', async t => {
  const page = await fixture(t, 'desktop');
  await collection(page, { 'inbox.txt': 'Fixture task' });
  await button(page.getByRole('navigation'), 'Inbox').click();
  const menu = rowMenu(page, 'Fixture task');
  await menu.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.record-action-menu[open]').count(), 0);
  await button(page, 'Back to Home').waitFor();
  await button(page, 'Filters').click();
  const estimate = page.getByLabel('Maximum estimate (minutes)');
  await estimate.fill('15');
  await estimate.press('Escape');
  assert.equal(await estimate.inputValue(), '15');
  await button(page, 'Filters').click();
  await button(page, 'Search').click();
  await page.getByRole('searchbox').fill('Fixture task');
  await page.keyboard.press('Escape');
  await button(page, 'Back to Home').waitFor();
  await button(page, 'Edit Fixture task').press('Enter');
  await page.locator('#record-editor-description').fill('Changed draft');
  await page.keyboard.press('Escape');
  await question(page).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#record-editor-description').waitFor();
  await button(page, 'Close editor').click();
  await button(question(page), 'Discard').click();
  await button(page, 'Edit Fixture task').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.page-header h1').textContent(), 'Home');
});
