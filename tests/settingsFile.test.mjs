// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key),
} });
const media = { matches: true, addEventListener() {} };
globalThis.document = { documentElement: { dataset: {} } };
globalThis.window = { matchMedia: () => media, localStorage, addEventListener() {} };
const { applySettingChanges, settingsFileChanges, settingsFileText } = await import('../src/features/settings/settingsFile.ts');
const { readListSort, saveListSort } = await import('../src/features/inbox/listSort.ts');

const saved = [];
const setting = (key, label, value, options) => ({ key, label, value, show: (next) => Object.hasOwn(options, next) ? options[next] : undefined, save: (next) => { saved.push([key, next]); } });
const device = (theme = 'dark', time = '24') => [
  setting('theme', 'Theme', theme, { dark: 'Dark', light: 'Light' }),
  setting('timeFormat', 'Time format', time, { 24: '24-hour', 12: '12-hour' }),
];
const file = (settings, extra = {}) => JSON.stringify({ app: 'PlainDo', type: 'settings', format: 1, settings, ...extra });

test('the first theme is Dark and saved System and Light choices take precedence', async () => {
  try {
    for (const savedTheme of [null, 'system', 'light']) {
      if (savedTheme === null) localStorage.removeItem('ninelists.appearance');
      else localStorage.setItem('ninelists.appearance', savedTheme);
      const { readAppearance } = await import(`../src/design/appearance.ts?theme=${savedTheme}`);
      assert.equal(readAppearance(), savedTheme ?? 'dark');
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
