import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { formatTime } from '../src/design/timeFormat.ts';
import { readListSort } from '../src/features/inbox/listSort.ts';
import { readSnoozeTime } from '../src/application/reminderSettings.ts';
import { DesktopReminderSettings } from '../src/features/desktop/DesktopReminderSettings.tsx';
import { writeDesktopViewIcon } from '../src/features/desktop/DesktopViewEditor.tsx';
import { UpdateButton } from '../src/features/desktop/UpdateButton.tsx';
import { VersionSettings } from '../src/features/settings/VersionSettings.tsx';
import { MailCraftAddOn } from '../src/features/settings/MailCraftSettings.tsx';
import { ReminderSettings } from '../src/features/settings/ReminderSettings.tsx';
import { applySettingChanges, readDeviceSettings, settingsFileChanges } from '../src/features/settings/settingsFile.ts';

const root = createRoot(document.querySelector('main'));
const published = [];
const status = { supported: true, allowed: true };
async function snooze(path, fails) {
  localStorage.setItem('plaindo.windows-reminders', '{"actions":true}');
  window.__TAURI_INTERNALS__ = { invoke: async (command, { payload } = {}) => {
    if (command === 'capture_shortcut_status') return { label: null };
    if (command === 'voice_recorder_native' && payload.action === 'support') return { supported: false };
    if (command !== 'reminders_native') throw Error(command);
    if (payload.action === 'status') return status;
    published.push({ ...payload, local: readSnoozeTime() });
    if (fails) throw Error('Delivery unavailable');
    return status;
  } };
  if (path === 'settings import') {
    const settings = await readDeviceSettings();
    const file = JSON.stringify({ app: 'PlainDo', type: 'settings', format: 1, settings: { snoozeTime: '30' } });
    const failures = await applySettingChanges(settingsFileChanges(file, settings));
    if (failures.length) throw Error(failures.join(', '));
  } else {
    flushSync(() => root.render(path === 'Android screen' ? <ReminderSettings syncProblem="" /> : <DesktopReminderSettings />));
  }
}

async function icons(conflicts, initial) {
  let final = initial;
  let version = 0;
  const reads = [];
  const writes = [];
  const service = {
    async readText(path) {
      reads.push(path);
      return final ? { status: 200, text: JSON.stringify(final), etag: '"' + version + '"' } : { status: 404 };
    },
    async writeText(path, text, condition) {
      const data = JSON.parse(text);
      writes.push({ path, data, condition });
      if (version < conflicts) {
        version++;
        final = { other: 'Inbox' };
        return { status: 412 };
      }
      final = data;
      return { status: 204 };
    },
  };
  let saved;
  let error;
  try { saved = await writeDesktopViewIcon(service, 'focus', 'Focus'); }
  catch (failure) { error = failure.message; }
  return { reads, writes, saved, error, final };
}

async function importAppearance() {
  window.isTauri = false;
  const settings = await readDeviceSettings();
  const file = JSON.stringify({ app: 'PlainDo', type: 'settings', format: 1,
    settings: { theme: 'light', timeFormat: '12', 'sort.inbox.txt': 'due' } });
  const failures = await applySettingChanges(settingsFileChanges(file, settings));
  return {
    failures, theme: document.documentElement.dataset.theme, time: formatTime('13:35'), sort: readListSort()['inbox.txt'],
    storedTheme: localStorage.getItem('ninelists.appearance'), storedTime: localStorage.getItem('plaindo.timeFormat'),
  };
}

function updates(desktop) {
  let checks = 0;
  window.__TAURI_INTERNALS__ = { invoke: async (command, { payload } = {}) => {
    if (command === 'can_install_update') return false;
    if (command === 'check_app_update') {
      checks++;
      if (checks === 2) throw Error('Offline');
      return checks === 1 ? null : '1.2.3';
    }
    if (payload?.action !== 'open_external') throw Error(command);
    published.push(payload.url);
    if (published.length === 1) throw Error('Browser unavailable');
  } };
  flushSync(() => root.render(<>{desktop && <UpdateButton />}<VersionSettings version="1.2.2" desktop={desktop} /></>));
}

function mailCraft(replies) {
  window.__TAURI_INTERNALS__ = { invoke: async (_, { payload }) => {
    published.push(payload.operation);
    return { helper: 'ready', open: true, shortcut: 'Ctrl+Alt+M', ...replies.shift() };
  } };
  flushSync(() => root.render(<MailCraftAddOn helperUrl="https://example.test/helper" />));
}

window.fixture = { mailCraft, updates, snooze, icons, importAppearance, published, snoozeResult: () => ({ local: readSnoozeTime(), published }) };
