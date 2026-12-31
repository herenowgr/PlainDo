import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readStartupScreen, saveStartupScreen } from '../src/features/settings/startupScreen.ts';

const startupScreenKey = 'plaindo.startupScreen';
const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function createStorage(initial = {}, { failGet = false, failSet = false } = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      if (failGet) throw new Error('getItem failed');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (failSet) throw new Error('setItem failed');
      data.set(key, String(value));
    },
    removeItem(key) { data.delete(key); },
    clear() { data.clear(); },
  };
}

function installStorage(storage) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: storage,
  });
  return storage;
}

after(() => {
  if (originalDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
  } else {
    delete globalThis.localStorage;
  }
});

test('absent and malformed values fall back to home', () => {
  installStorage(createStorage());
  assert.equal(readStartupScreen(), 'home');
  for (const bad of ['', 'bogus', 'Home', 'NEXTACTIONS', '"nextActions"', 'null', 'undefined']) {
    installStorage(createStorage({ [startupScreenKey]: bad }));
    assert.equal(readStartupScreen(), 'home', `malformed value ${JSON.stringify(bad)}`);
  }
});

test('persisted selection round-trips for both values', () => {
  const storage = installStorage(createStorage());
  saveStartupScreen('nextActions');
  assert.equal(storage.data.get(startupScreenKey), 'nextActions');
  assert.equal(readStartupScreen(), 'nextActions');
  saveStartupScreen('home');
  assert.equal(storage.data.get(startupScreenKey), 'home');
  assert.equal(readStartupScreen(), 'home');
});

test('storage get exception falls back to home', () => {
  installStorage(createStorage({ [startupScreenKey]: 'nextActions' }, { failGet: true }));
  assert.doesNotThrow(() => readStartupScreen());
  assert.equal(readStartupScreen(), 'home');
});

test('storage set exception propagates and leaves stored value unchanged', () => {
  const storage = installStorage(createStorage({ [startupScreenKey]: 'home' }, { failSet: true }));
  assert.throws(() => saveStartupScreen('nextActions'), /setItem failed/);
  assert.equal(storage.data.get(startupScreenKey), 'home');
  assert.equal(storage.data.size, 1);
  assert.equal(readStartupScreen(), 'home');
});
