// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';
import { collectionFiles } from '../src/core/models/document.ts';
import { openJournal } from '../src/repository/localJournal.ts';
import { nativeJournalStore } from '../src/platform/journalStore.ts';
import { calendarCacheStore } from '../src/platform/calendarCacheStore.ts';
import { syncCalendarTransfers } from '../src/sync/calendarTransfers.ts';
import { readWeekStart, saveWeekStart } from '../src/calendar/weekStart.ts';
import { readTimeFormat, saveTimeFormat } from '../src/platform/timeFormatPreference.ts';
import { archiveOnCompletion, saveArchiveOnCompletion } from '../src/features/settings/completion.ts';

const fixture = name => readFile(new URL(`./fixtures/beta-0.1.30/${name}.json`, import.meta.url), 'utf8');

test('opens beta storage and preserves its data on a no-change save', async () => {
  const [journalText, calendarText, appearanceText, preferencesText, settingsText] = await Promise.all(
    ['journal', 'calendar', 'appearance', 'preferences', 'settings'].map(fixture),
  );
  const disk = new Map([['webdav', journalText], ['caldav', calendarText], ['appearance', appearanceText]]);
  const preferences = JSON.parse(preferencesText);
  Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: key => preferences[key] ?? null,
    setItem: (key, value) => { preferences[key] = String(value); },
  } });
  globalThis.isTauri = true;
  globalThis.document = { documentElement: { dataset: {} } };
  globalThis.window = {
    localStorage, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {},
    __TAURI_INTERNALS__: {
      async invoke(command, { scope, expected, next }) {
        if (command === 'set_system_bar_appearance') return false;
        assert.ok(disk.has(scope), scope);
        const current = JSON.parse(disk.get(scope));
        if (command === 'read_local_journal') return current;
        assert.equal(command, 'commit_local_journal');
        assert.equal(next.revision, expected + 1);
        if (expected !== current.revision) {
          return { saved: JSON.stringify(current) === JSON.stringify(next), current };
        }
        disk.set(scope, JSON.stringify(next, null, 2) + '\n');
        return { saved: true, current: next };
      },
    },
  };

  const store = nativeJournalStore('webdav');
  const journal = await openJournal(store, () => assert.fail('The saved snapshot should be used'));
  const saved = JSON.parse(journalText);
  assert.deepEqual(Object.keys(journal.snapshot.collection).sort(), [...collectionFiles].sort());
  const collection = Object.fromEntries(collectionFiles.map(file => {
    const text = serializeDocument(parseDocument(journal.snapshot.collection[file], file));
    assert.deepEqual(Buffer.from(text), Buffer.from(saved.snapshot.collection[file]), file);
    return [file, text];
  }));
  assert.deepEqual(journal.pending, saved.pending);
  assert.deepEqual(journal.pending.map(({ files }) => files.map(({ file }) => file)), [
    ['todo.txt'], ['todo.txt', 'done.txt'], ['reference.txt'], ['somedaymaybe.txt'],
  ]);
  assert.equal(journal.snapshot.undo.collection['somedaymaybe.txt'], 'Try pottery\nVisit the planetarium\n');
  assert.equal(journal.uploads[0].state, 'queued');
  assert.equal(journal.webdav.conflict.file, 'todo.txt');

  const account = { endpoint: 'https://calendar.example.invalid/', username: 'invented-calendar-user' };
  const cache = calendarCacheStore(account);
  const loaded = await cache.read();
  assert.deepEqual(loaded.changes, JSON.parse(calendarText).accounts[0].changes);
  assert.deepEqual(loaded.changes.map(({ url }) => url.split('/').at(-1)), ['pending-one.ics', 'pending-two.ics']);
  const transfers = [];
  const problems = await syncCalendarTransfers(store, () => assert.fail('No list request needed'), transfer => {
    transfers.push({ id: transfer.id, account: transfer.account });
    return undefined;
  }, () => assert.fail('No transfer completed'));
  assert.deepEqual(transfers, [{ id: 'interrupted-move', account }]);
  assert.deepEqual(problems, ['Reconnect the calendar account used by the transfer.']);
  assert.match(collection['todo.txt'], /Book a room id:room/);

  const { readAppearance, setAppearance } = await import('../src/design/appearance.ts');
  const { settingsFileChanges, settingsFileText } = await import('../src/features/settings/settingsFile.ts');
  const settings = [
    { key: 'theme', value: readAppearance(), save: setAppearance },
    { key: 'timeFormat', value: readTimeFormat(), save: saveTimeFormat },
    { key: 'weekStart', value: readWeekStart(), save: saveWeekStart },
    { key: 'afterCompletion', value: archiveOnCompletion() ? 'archive' : 'keep',
      save: value => saveArchiveOnCompletion(value === 'archive') },
  ].map(setting => ({ ...setting, show: value => value === setting.value ? value : undefined }));
  assert.deepEqual(settingsFileChanges(settingsText, settings), []);
  assert.equal(settingsFileText(settings), settingsText);
  for (const { save, value } of settings) await save(value);

  const next = { ...journal, snapshot: { ...journal.snapshot, collection } };
  assert.equal((await store.compareAndWrite(journal.revision - 1, next)).saved, true);
  await cache.update(current => current);
  assert.deepEqual([...disk.values()], [journalText, calendarText, appearanceText]);
  assert.deepEqual(preferences, JSON.parse(preferencesText));
});

