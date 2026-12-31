// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { button, workflowPages } from './workflow-browser.mjs';

const pageFor = workflowPages({ native: true });
test('the official Linux AppImage waits for download and restart consent separately', async t => {
  const page = await pageFor(t, 'desktop-platform', 'linux');
  await page.addInitScript(() => {
    window.__PLAINDO_APPIMAGE__ = true;
    sessionStorage.setItem('connected', 'yes');
    localStorage.setItem('plaindo.updateCheck', 'off');
  });
  await page.reload();
  const root = page.locator('#root');
  await button(root, 'Settings').click();
  const section = root.getByRole('region', { name: 'App version' });
  await button(root, 'Privacy').click();
  await root.getByText('App Lock', { exact: true }).waitFor();
  assert.equal(await section.count(), 0);
  const automatic = root.getByRole('switch', { name: 'Check for updates automatically' });
  assert.equal(await automatic.count(), 0);
  await button(root, 'Updates').click();
  assert.equal(await automatic.isChecked(), false);
  await button(section, 'Check for updates').click();
  const actions = () => page.evaluate(() => window.fixture.calls.map(([name]) => name)
    .filter(name => ['check_app_update', 'download_update', 'install_update'].includes(name)));
  await button(section, 'Update').waitFor();
  assert.deepEqual(await actions(), ['check_app_update']);
  await button(section, 'Update').click();
  await button(section, 'Restart to update').waitFor();
  assert.deepEqual(await actions(), ['check_app_update', 'download_update']);
  await page.evaluate(() => { window.fixture.version = '9.1.0'; return window.fixture.recheck(); });
  await section.getByText('Version 9.0.0 is available').waitFor();
  await button(section, 'Restart to update').click();
  assert.deepEqual(await actions(), ['check_app_update', 'download_update', 'check_app_update', 'install_update']);
  assert.deepEqual(await page.evaluate(() => window.fixture.calls.filter(([name]) =>
    name === 'download_update' || name === 'install_update')), [['download_update', '9.0.0'], ['install_update', '9.0.0']]);
});

test('a retired AppImage does not block a new manual check and signed download', async t => {
  const page = await pageFor(t, 'desktop-platform', 'linux');
  await page.addInitScript(() => {
    window.__PLAINDO_APPIMAGE__ = true;
    sessionStorage.setItem('connected', 'yes');
    localStorage.setItem('plaindo.updateCheck', 'off');
  });
  await page.reload();
  const root = page.locator('#root');
  const section = root.getByRole('region', { name: 'App version' });
  await button(root, 'Settings').click();
  await button(root, 'Updates').click();
  await button(section, 'Check for updates').click();
  await page.evaluate(() => { window.fixture.retired = '9.0.0'; window.fixture.version = '9.1.0'; });
  await button(section, 'Update').click();
  await button(section, 'Download').waitFor();
  await button(root, 'Appearance').click();
  await button(root, 'Updates').click();
  await button(section, 'Check for updates').click();
  await section.getByText('Version 9.1.0 is available').waitFor();
  await button(section, 'Update').click();
  await button(section, 'Restart to update').waitFor();
  await button(root, 'Appearance').click();
  await button(root, 'Updates').click();
  await button(section, 'Restart to update').waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.calls.filter(([name]) =>
    name === 'check_app_update' || name === 'download_update')), [
    ['check_app_update', undefined], ['download_update', '9.0.0'],
    ['check_app_update', undefined], ['download_update', '9.1.0'],
  ]);
});

for (const platform of ['desktop', 'macos', 'linux', 'third', 'android']) {
  test(platform + ' routes storage to its own adapter', async t => {
    const page = await pageFor(t, 'desktop-platform', platform);
    if (platform === 'android') {
      await page.getByText('A WebDAV server').waitFor();
      assert.equal(await page.locator('.storage-option').count(), 2);
      return;
    }
    if (platform === 'macos') {
      await page.getByRole('alert').waitFor();
      assert.equal(await button(page, 'Choose folder').count(), 0);
    } else {
      await button(page, 'Choose folder').click();
      const command = platform === 'desktop' ? 'windows_folder_native' : platform === 'linux' ? 'linux_folder_native' : 'fixture_folder_native';
      await page.waitForFunction(command => window.fixture.calls.some(([name, action]) =>
        name === command && action === 'folder_pick'), command);
      assert.equal(await button(page, 'Reminders').count(), Number(platform === 'desktop'));
      assert.equal(await button(page, 'Updates').count(), Number(platform === 'desktop'));
    }
    if (platform !== 'macos') {
      await page.evaluate(() => sessionStorage.setItem('connected', 'yes'));
      await page.reload();
      await page.locator('#root .desktop-frame').waitFor({ timeout: 15000 });
      await page.getByText('GTD Lists', { exact: true }).click();
      await button(page.getByRole('navigation'), 'Inbox').click();
      await button(page, 'Edit Test attachment').waitFor();
      if (platform === 'third') {
        const root = page.locator('#root');
        await button(root, 'Help').click();
        const help = await root.locator('.help-content').textContent();
        assert.doesNotMatch(help, /Windows|Android|Remind me|Backup and restore|Telegram|Transfer settings|Quick Capture|Import file/);
        await button(root, 'Settings').click();
        await button(root, 'Setup').click();
        await root.getByRole('heading', { name: 'Setup', exact: true }).waitFor();
        assert.equal(await button(root, 'Import').count(), 0);
        await button(root, 'Add-ons').click();
        assert.equal(await root.getByText('Telegram', { exact: true }).count(), 0);
        await button(page.getByRole('navigation'), 'Inbox').click();
        await button(page, 'Edit Test attachment').click();
        assert.equal(await page.getByText('Remind me', { exact: true }).count(), 0);
      } else {
        const drop = page.locator('.desktop-import');
        await page.waitForFunction(() => window.fixture.events.has('tauri://drag-drop'));
        await drop.scrollIntoViewIfNeeded();
        await drop.evaluate(node => {
          const { left, top, width, height } = node.getBoundingClientRect();
          const position = { x: (left + width / 2) * devicePixelRatio, y: (top + height / 2) * devicePixelRatio };
          window.fixture.events.get('tauri://drag-drop')({ payload: { position, paths: ['missing.txt'] } });
        });
        await page.waitForFunction(() => window.fixture.calls.some(([, action]) => action === 'attachment_stage_path'));
        if (platform === 'linux') {
          const root = page.locator('#root');
          await button(root, 'Help').click();
          const help = await root.locator('.help-content').textContent();
          assert.doesNotMatch(help, /Windows|Android|Remind me|Backup and restore|Telegram|Transfer settings|NSIS/);
          assert.match(help, /Import file/);
          await button(root, 'Settings').click();
          await button(root, 'Appearance').click();
          await root.getByText('Global shortcuts are unavailable in this session.', { exact: true }).waitFor();
          assert.equal(await root.getByPlaceholder('Press a shortcut').isDisabled(), true);
          await button(root, 'Try Quick Capture').click();
          await page.waitForFunction(() => window.fixture.calls.some(([name]) => name === 'open_quick_capture'));
          assert.equal(await root.getByText('Voice recording', { exact: true }).count(), 0);
          await button(root, 'Add-ons').click();
          await root.getByText('Extensions', { exact: true }).waitFor();
          assert.equal(await root.getByText(/Thunderbird|Telegram|MailCraft/).count(), 0);
        }
      }
    }
    const calls = await page.evaluate(() => window.fixture.calls);
    assert.ok(!calls.some(([name, action]) => name === 'webdav_native' || action === 'preview'));
    if (platform === 'linux') {
      assert.ok(!calls.some(([name]) => /windows|android|reminders|voice_recorder|telegram_native|settings_file_native|_update/.test(name)));
    } else if (platform !== 'desktop') assert.ok(!calls.some(([name]) => /windows|linux|android|reminders|voice_recorder|telegram_native|settings_file_native|capture_shortcut|_update/.test(name)));
  });
}
