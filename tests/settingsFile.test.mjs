// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const data = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key),
} });
const media = { matches: true, addEventListener() {} };
globalThis.document = { documentElement: { dataset: {} } };
globalThis.window = { matchMedia: () => media, localStorage, addEventListener() {} };
const { applySettingChanges, readDeviceSettings, settingsFileChanges, settingsFileText } = await import('../src/features/settings/settingsFile.ts');
const { readListSort, saveListSort } = await import('../src/features/inbox/listSort.ts');

const saved = [];
const setting = (key, label, value, options) => ({ key, label, value, show: (next) => Object.hasOwn(options, next) ? options[next] : undefined, save: (next) => { saved.push([key, next]); } });
const device = (theme = 'dark', time = '24') => [
  setting('theme', 'Theme', theme, { dark: 'Dark', light: 'Light' }),
  setting('timeFormat', 'Time format', time, { 24: '24-hour', 12: '12-hour' }),
];
const file = (settings, extra = {}) => JSON.stringify({ app: 'PlainDo', type: 'settings', format: 1, settings, ...extra });

test('the beta update preference imports and exports under the same key', async () => {
  const json = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      return result.url.endsWith('/holidays.json') ? { ...result, importAttributes: { type: 'json' } } : result;
    },
  });
  const settings = await readDeviceSettings().finally(() => json.deregister());
  const changes = settingsFileChanges(file({ lookForNewVersions: 'off' }), settings);
  assert.deepEqual(changes.map(({ setting: { label }, next }) => [label, next]), [['Check for updates automatically', 'off']]);
  try {
    assert.deepEqual(await applySettingChanges(changes), []);
    assert.equal(localStorage.getItem('plaindo.updateCheck'), 'off');
    assert.equal(JSON.parse(settingsFileText(await readDeviceSettings())).settings.lookForNewVersions, 'off');
  } finally {
    changes[0].setting.save('on');
  }
});

test('the first theme is Dark and saved System and Light choices take precedence', async () => {
  try {
    for (const savedTheme of [null, 'system', 'light']) {
      if (savedTheme === null) localStorage.removeItem('ninelists.appearance');
      else localStorage.setItem('ninelists.appearance', savedTheme);
      const { loadAppearance, readAppearance } = await import(`../src/design/appearance.ts?theme=${savedTheme}`);
      loadAppearance();
      assert.equal(readAppearance(), savedTheme ?? 'dark');
      assert.equal(document.documentElement.dataset.theme, savedTheme === 'light' ? 'light' : 'dark');
    }
  } finally {
    localStorage.removeItem('ninelists.appearance');
  }
});

test('a file from one device changes only what differs on another', async () => {
  const changes = settingsFileChanges(settingsFileText(device('light', '24')), device());
  assert.deepEqual(changes.map(({ setting: { label }, next }) => [label, next]), [['Theme', 'light']]);
  assert.deepEqual(await applySettingChanges(changes), []);
  assert.deepEqual(saved.splice(0), [['theme', 'light']]);
  assert.deepEqual(settingsFileChanges(settingsFileText(device()), device()), []);
});

test('startup defaults to Home and remembers a saved Next Actions choice', async () => {
  const { readStartupScreen, saveStartupScreen } = await import('../src/features/settings/startupScreen.ts');
  assert.equal(readStartupScreen(), 'home');
  saveStartupScreen('nextActions');
  const reopened = await import('../src/features/settings/startupScreen.ts?reopened');
  assert.equal(reopened.readStartupScreen(), 'nextActions');
  saveStartupScreen('home');
  assert.equal(reopened.readStartupScreen(), 'home');
  localStorage.removeItem('plaindo.startupScreen');
});

test('the time format defaults to 24-hour and updates and persists without changing stored time', async () => {
  const { formatTime } = await import('../src/design/timeFormat.ts');
  const { saveTimeFormat } = await import('../src/platform/timeFormatPreference.ts');
  const storedTime = '13:35';
  assert.equal(formatTime(storedTime), '13:35');
  saveTimeFormat('12');
  assert.equal(formatTime(storedTime), '1:35 PM');
  const { readTimeFormat: reopened } = await import('../src/platform/timeFormatPreference.ts?reopened');
  assert.equal(reopened(), '12');
  assert.equal(formatTime(storedTime, reopened()), '1:35 PM');
  localStorage.removeItem('plaindo.timeFormat');
});

test('a wrong or damaged file is rejected before anything is saved', () => {
  for (const text of ['', '{', 'null', '[]', '42', '"PlainDo"', '{"theme":"light"}', file([]), file(null), file({ theme: 'light' }, { app: 'Other' }), file({}, { type: 'views' })]) {
    assert.throws(() => settingsFileChanges(text, device()), /not a PlainDo settings file\. Nothing changed/u, text);
  }
  assert.throws(() => settingsFileChanges(file({}, { format: 2 }), device()), /newer PlainDo/u);
  // One unknown value rejects the whole file, also when the choice before it is valid.
  for (const value of ['25', 12, null, {}, 'toString']) {
    assert.throws(() => settingsFileChanges(file({ theme: 'light', timeFormat: value }), device()), /“Time format”/u);
  }
  assert.deepEqual(saved, []);
});

test('missing choices stay as they are and choices of another platform are left out', () => {
  assert.deepEqual(settingsFileChanges('\uFEFF' + file({ captureShortcut: 'Ctrl+Alt+Space', 'reminders.calendar': 'on' }), device()), []);
});

test('a choice that cannot be saved is named and the others are still saved', async () => {
  const [theme, time] = device();
  const changes = [{ setting: { ...theme, save: async () => { throw new Error('full'); } }, next: 'light' }, { setting: time, next: '12' }];
  assert.deepEqual(await applySettingChanges(changes), ['Theme']);
  assert.deepEqual(saved.splice(0), [['timeFormat', '12']]);
});

test('list sorting ignores unknown lists and values', () => {
  saveListSort({ 'inbox.txt': 'due' });
  assert.deepEqual(readListSort(), { 'inbox.txt': 'due' });
  data.set('ninelists.list-sort.v1', JSON.stringify({ 'inbox.txt': 'nope', 'other.txt': 'due', 'Next Actions': 'priority' }));
  assert.deepEqual(readListSort(), { 'Next Actions': 'priority' });
  for (const damaged of ['{', 'null', '4']) { data.set('ninelists.list-sort.v1', damaged); assert.deepEqual(readListSort(), {}); }
});
