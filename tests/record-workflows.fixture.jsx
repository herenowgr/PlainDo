// SPDX-License-Identifier: MIT
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useState } from 'react';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { saveRecord } from '../src/application/recordEditor.ts';
import { UnsavedChangesDialog } from '../src/design/UnsavedChanges.tsx';
import { AttachmentsContext } from '../src/features/inbox/Attachments.tsx';
import { memoryChecklistFiles } from '../src/application/checklists.ts';
import { ChecklistScreen } from '../src/features/checklists/Checklists.tsx';
import { PhotoThumbnail } from '../src/features/inbox/PhotoThumbnail.tsx';
import { RecordEditor } from '../src/features/inbox/RecordEditor.tsx';
import { useVoiceRecorder } from '../src/features/inbox/VoiceRecorder.tsx';
import { openJournal } from '../src/repository/localJournal.ts';
import { previewJournalStore } from '../src/platform/journalStore.ts';

const root = createRoot(document.querySelector('main'));
const actionsTarget = document.querySelector('footer');
const error = document.querySelector('[role=alert]');

window.openRejectedConnection = async reconnect => {
  const { ConnectionForm } = await import('../src/features/webdav/ConnectionForm.tsx');
  const account = { endpoint: 'https://files.example.test/', username: 'fixture' };
  window.__TAURI_INTERNALS__ = {
    invoke: async (_, { payload }) => {
      if (['prepare', 'browse_endpoint'].includes(payload.action)) return account;
      if (['browse_folders', 'request'].includes(payload.action)) return { status: 401 };
      throw new Error('Unexpected storage request');
    },
  };
  root.render(<ConnectionForm journal={reconnect ? { webdav: { account } } : null} />);
};

window.openMoveConflict = async () => {
  await import('../src/features/inbox/preview.css');
  await import('../src/features/webdav/webdav.css');
  const { ConflictDialog } = await import('../src/features/webdav/ConflictDialog.tsx');
  const versions = ['inbox.txt', 'todo.txt'].map(file => ({ file, base: 'Original', local: 'Edited', server: { text: 'Remote' } }));
  const remote = Object.fromEntries(versions.map(({ file, server }) => [file, server]));
  root.render(<ConflictDialog review={{ versions, remote, uncertainMove: true }} />);
};

window.openCollection = async (collection, linkedEvent, sync = false, { withViews, checklistTexts, storage } = {}) => {
  const { CollectionPreview } = await import('../src/features/inbox/PreviewApp.tsx');
  const store = previewJournalStore();
  const initial = await openJournal(store, () => ({ collection: { ...emptyCollection(), ...collection }, undo: null }));
  window.readCollection = async () => (await store.read()).snapshot.collection;
  if (linkedEvent) {
    const { createLinkAddition } = await import('../src/application/projectCalendarLinks.ts');
    const { projectCalendarCollectionKey } = await import('../src/platform/projectCalendarLinkJournal.ts');
    const account = { endpoint: 'https://files.example.test/', username: 'fixture' };
    const key = projectCalendarCollectionKey(account, true);
    const { id, text } = createLinkAddition('p1', {
      source: { kind: 'caldav', key: 'fixture' }, uid: 'garden-visit', occurrence: null,
      snapshot: {
        title: linkedEvent, calendar: 'Garden', start: '2026-12-28', end: '2026-12-29',
        checkedAt: '2026-12-27T12:00:00Z', state: 'confirmed',
      },
    });
    initial.webdav = { account, files: Object.fromEntries(
      Object.entries(initial.snapshot.collection).map(([file, value]) => [file, { text: value }]),
    ) };
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === 'read_local_journal' && args?.scope === 'project-calendar-links') {
        return { format: 1, revision: 0, collections: { [key]: { known: { [id]: text }, pending: {} } } };
      }
      throw new Error('Unavailable in fixture');
    } };
  }
  const syncPanel = sync ? (journal, receive) => {
    window.receiveCollection = files => flushSync(() => receive({
      ...journal, snapshot: { ...journal.snapshot, collection: { ...journal.snapshot.collection, ...files } },
    }));
    return null;
  } : undefined;
  const files = new Map();
  const attachments = withViews ? {
    readText: async path => files.has(path) ? { status: 200, text: files.get(path), etag: 'fixture' } : { status: 404 },
    writeText: async (path, text) => { files.set(path, text); return { status: 201 }; },
  } : {};
  root.render(<CollectionPreview initial={initial} store={store} attachments={attachments} checklists={checklistTexts && memoryChecklistFiles(checklistTexts)} storage={linkedEvent ? 'folder' : storage} syncPanel={syncPanel} />);
};

window.openEditor = ({ collection, source, options, failSave = false }) => {
  const base = { ...emptyCollection(), ...collection };
  const records = readRecords(base);
  const item = records.find(({ raw }) => raw === source);
  const service = {
    pick: async () => ({ file: { id: String(++window.picks), name: 'notes.txt' } }),
    list: async () => ({ entries: [{ path: 'files/notes.txt' }] }),
    discard: async id => { window.discarded.push(id); },
  };
  root.render(<AttachmentsContext.Provider value={{ service, occupied: () => new Set(['files/notes.txt']) }}>
    <RecordEditor formId="record" destination={item?.file ?? 'todo.txt'} item={item}
      today="2026-12-16" records={records} savedContexts={['γραφείο']} listMoveAvailable={false}
      actionsTarget={actionsTarget} submitLabel="Save" onError={message => { error.textContent = message; }}
      onCancel={() => root.render(null)}
      onSave={(raw, removeIncompatible, links, staged, newProjects) => {
        window.attempt = { raw, staged };
        if (failSave) throw new Error('Fixture write failed');
        window.saved = saveRecord(base, {
          source: item, destination: options?.destination ?? item?.file ?? 'todo.txt', raw,
          removeIncompatible, links, newProjects,
        });
      }} {...options} />
    <UnsavedChangesDialog />
  </AttachmentsContext.Provider>);
};

function Voice() {
  const voice = useVoiceRecorder({
    available: true, recover: false,
    save: async name => { window.voiceCalls.push(['save', name]); return true; },
    saved: () => { window.voiceCalls.push(['saved']); },
    onError: message => { error.textContent = message; },
  });
  return <><button data-voice-enabled={voice.enabled} {...voice.newItem(() => {})}>New Item</button>{voice.dialog}</>;
}
window.openVoice = () => root.render(<Voice />);

const collection = {};
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 1;
const photo = new Promise(resolve => canvas.toBlob(resolve));
window.showPhotos = ids => root.render(ids.map(id => (
  <PhotoThumbnail key={id} collection={collection} id={String(id)} name={String(id)} title={String(id)}
    busy={false} onOpen={() => {}} fallback={<span>Unavailable</span>}
    load={async () => {
      window.photoReads.push(id);
      if (id === 0 && window.firstPhoto) await window.firstPhoto;
      return photo;
    }} />
)));

const checklistFiles = {
  readText: path => new Promise(resolve => { window.checklistReads[path].push(resolve); }),
  discardChecks: async path => { window.discardedChecks.push(path); },
};
window.showChecklist = path => root.render(<ChecklistScreen
  files={checklistFiles} path={path} backLabel="Back" onBack={() => {}} footer={actionsTarget} />);

window.showEventReminders = async () => {
  const { ReminderFields } = await import('../src/features/calendar/ReminderFields.tsx');
  root.render(<ReminderFields value="10,120" onChange={value => { window.reminderResult = value; }} />);
};

window.showConflict = async ({ access = 'writable', busy = false, missing = false, error = '' }) => {
  const { CalendarConflicts, CalendarSyncStatus } = await import('../src/features/calendar/CalendarSyncPanel.tsx');
  const calendar = 'https://calendar.example.test/main/';
  const event = hour => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:test',
    'SUMMARY:Meeting', 'DTSTART:20261228T' + hour + '0000', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const account = { calendars: [{ name: 'Main', url: calendar, visible: true, access: access === 'readonly' ? access : 'writable' }] };
  const server = missing ? null : { data: event('12'), etag: access === 'unverified' ? null : '"etag"' };
  const sync = { busy, error, cache: { changes: [{ calendar, url: calendar + 'meeting.ics', data: event('11'),
    conflict: { id: 'one', server } }] }, resolve: async (_, id, choice) => { window.choice = choice; } };
  flushSync(() => root.render(<><CalendarSyncStatus compact sync={{ ...sync, cache: { changes: [{}] } }} /><CalendarConflicts account={account} sync={sync} /></>));
};

window.openDraftCollection = async ({ native, inbox = 'Fixture task', share, readOnly, calendarHome, missingCalendar, calendarStatus, shortcut, reminder, eventZone, calendars, strip, launcher }) => {
  const { CollectionPreview } = await import('../src/features/inbox/PreviewApp.tsx');
  const { CalendarContext } = await import('../src/features/calendar/CalendarContext.tsx');
  const url = 'https://calendar.example.test/main/';
  const store = previewJournalStore();
  const initial = await openJournal(store, () => ({
    collection: { ...emptyCollection(), 'inbox.txt': inbox, 'todo.txt': 'Fixture action',
      ...calendarHome === 'widget' && { 'projects.txt': 'Trip +trip\nGarden +garden', 'todo.txt': 'Fixture action +garden' } }, undo: null,
  }));
  if (native) {
    if (!initial.webdav) {
      initial.webdav = {
        account: { endpoint: 'https://files.example.test/', username: 'fixture' },
        files: Object.fromEntries(Object.entries(initial.snapshot.collection).map(([file, text]) => [file, { text, etag: '"initial"' }])),
      };
      await store.compareAndWrite(initial.revision, initial);
    }
    window.readCollection = async () => (await store.read()).snapshot.collection;
    let drafts = share ? [{ id: 'one', text: 'Original share', files: [], textTruncated: false, unavailable: 0 }] : [];
    window.sendShortcut = entry => {
      shortcut = entry;
      window.dispatchEvent(new Event('plaindo:entries'));
    };
    let activation;
    if (reminder) {
      const { endpoint, username } = initial.webdav.account;
      const task = { key: 'tap', collection: JSON.stringify([endpoint, username]), at: '2099-12-29T10:00',
        title: 'Fixture task', file: 'inbox.txt', line: 'Fixture task' };
      localStorage.setItem('plaindo.taskReminders', JSON.stringify({ items: [task] }));
      window.tapReminder = () => {
        activation = { kind: reminder, key: reminder === 'task' ? task.key : JSON.stringify([url + 'event.ics\nfixture\n', 0]) };
        window.dispatchEvent(new Event('plaindo:entries'));
      };
    }
    if (launcher) {
      Object.defineProperty(navigator, 'userAgent', { value: 'Android' });
      window.launcher = { supported: true, requests: 0 };
    }
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, { payload } = {}) => {
        if (launcher && command === 'android_calendar_native') {
          if (payload.action === 'canPinCalendar') return { ok: window.launcher.supported };
          if (payload.action === 'pinCalendar') return { ok: ++window.launcher.requests > 1 };
        }
        if (reminder && payload?.action === 'takeActivation') {
          const entry = activation;
          activation = undefined;
          return entry ?? {};
        }
        if (payload?.action === 'share_entries') {
          const entries = { drafts, shortcut };
          shortcut = undefined;
          return entries;
        }
        if (payload?.action === 'share_remove') { drafts = []; return; }
        throw new Error('Unavailable in fixture');
      },
    };
    window.isTauri = true;
  }
  const initialAccount = {
    id: 'fixture', endpoint: 'https://calendar.example.test/', username: 'fixture', revision: '1',
    calendars: calendars ?? [{ name: 'Main', url, visible: true, access: readOnly ? 'readonly' : 'writable' }], defaultCalendar: url,
  };
  const now = new Date();
  const date = String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0');
  const eventDate = (eventZone ? ';TZID=' + eventZone : '') + ':' + date;
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:fixture', 'DTSTAMP:20261201T120000Z',
    'DTSTART' + eventDate + 'T100000', 'DTEND' + eventDate + 'T110000',
    'SUMMARY:Fixture event', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  function DraftCalendar() {
    const [account, setAccount] = useState(initialAccount);
    const [eventData, setEventData] = useState(data);
    const [events, setEvents] = useState(() => strip && account.calendars.flatMap(({ url: calendar, name }) =>
      Array.from({ length: strip.count }, (_, i) => ({
        calendar, url: calendar + i + '.ics', etag: '"fixture"',
        data: data.replace('UID:fixture', 'UID:' + name + i).replace('Fixture event', name + i)
          .replaceAll(date + 'T', (i ? '20210101' : date) + 'T'),
      }))));
    const sync = {
      cache: { calendars: missingCalendar ? [] : [url], resources: [{ calendar: url, url: url + 'event.ics', etag: '"fixture"', data: eventData }], changes: [] },
      save: async ({ data }) => setEventData(data),
      ready: true, busy: !!strip?.busy, error: strip?.offline ? 'Offline' : '', deletions: [],
    };
    if (strip) sync.cache = { calendars: account.calendars.map(c => c.url), resources: events, changes: [] };
    if (calendarStatus) {
      sync.cache = { calendars: [], resources: [], changes: [] };
      sync.ready = calendarStatus !== 'loading';
      sync.error = calendarStatus === 'offline' ? 'Offline' : '';
    }
    const source = { key: 'caldav:fixture', account, sync };
    if (strip) window.replaceCalendarAccount = () => {
      setEvents(events.map(item => ({ ...item, data: item.data.replace('SUMMARY:', 'SUMMARY:New ') })));
      setAccount({ ...account, username: 'other', id: 'other' });
    };
    const state = {
      account, sources: [source], sync, loaded: true,
      moves: { pending: [], problems: {}, moves: [] },
      caldav: { accounts: [account], reminders: { account: reminder ? account : undefined, cache: sync.cache, ready: true }, broken: [], loadError: '' },
      sourceFor: calendar => account.calendars.some(entry => entry.url === calendar) ? source : undefined,
      async saveCalendars(owner, calendars, defaultCalendar = account.defaultCalendar) {
        if (strip?.delay) await new Promise(resolve => setTimeout(resolve, strip.delay));
        if (strip) {
          window.stripWrites = (window.stripWrites ?? 0) + 1;
          setEvents(events.map(item => ({ ...item })));
        }
        setAccount({ ...owner.account, calendars, defaultCalendar, revision: String(+owner.account.revision + 1) });
      },
    };
    return <CalendarContext.Provider value={state}>
      {calendarHome === 'widget' ? <CollectionPreview initial={initial} store={store} calendar={onSearch => <CalendarHome onSearch={onSearch} />} />
        : CalendarHome ? <CalendarHome settings={calendarHome === 'settings'} onSearch={() => {}} /> : <CollectionPreview initial={initial} store={store} />}
    </CalendarContext.Provider>;
  }
  const CalendarHome = calendarHome ? (await import('../src/features/calendar/CalendarHome.tsx')).CalendarHome : null;
  root.render(<DraftCalendar />);
};
