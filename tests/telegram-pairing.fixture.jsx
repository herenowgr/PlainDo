import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TelegramSettings } from '../src/features/telegram/TelegramSettings.tsx';
import { setTelegramHost } from '../src/features/telegram/telegramStore.ts';

const root = createRoot(document.querySelector('main'));
const bot = { id: 501, username: 'invented_example_bot' };
const reply = (result, extra = {}, status = 200) => ({ status, text: JSON.stringify({ ok: status === 200, result, ...extra }) });

function start({ known, wrong, publish, hold } = {}) {
  let setup;
  let active = true;
  let version = 0;
  let shared = known === true ? { [bot.id]: { owner: 42, claimed: [] } } : known;
  const state = { actions: [], owners: [], polls: [], writes: [], reads: [], cancelled: false };
  function files(label) {
    return {
      async readText(path) {
        state.reads.push({ label, path });
        if (known === 'unreadable') throw Error('Collection storage is unavailable');
        return shared ? { status: 200, etag: '"' + version + '"', text: JSON.stringify({ version: 1, bots: shared }) } : { status: 404 };
      },
      async writeText(path, text, condition) {
        state.writes.push({ label, path, text, condition });
        if (publish === 'fails') throw Error('Collection storage is unavailable');
        if (publish === 'conflicts' && version === 0) {
          shared = { 777: { owner: 101, claimed: [] } };
          version++;
          return { status: 412 };
        }
        shared = JSON.parse(text).bots;
        return { status: 201 };
      },
    };
  }
  const store = { read: async () => null };
  setTelegramHost({ files: files('original'), store, active: () => active });
  const switchCollection = () => {
    active = false;
    setTelegramHost({ files: files('replacement'), store, active: () => true });
  };

  let release;
  let waiting;
  let token;
  window.__TAURI_INTERNALS__ = { invoke: async (command, { payload }) => {
    if (command !== 'telegram_native') throw Error(command);
    const { action, method, id, owner } = payload;
    const step = method ?? action;
    state.actions.push(step);
    if (step === hold) {
      waiting = step;
      await new Promise(resolve => { release = resolve; });
    }
    switch (action) {
      case 'account': return {};
      case 'setup': return null;
      case 'begin': return setup = { id };
      case 'prepare': token = payload.token; return;
      case 'stage': {
        if (state.cancelled) throw Error('Setup was cancelled');
        const { bot, username, code } = payload;
        return setup = { id, bot, username, code };
      }
      case 'cancel': state.cancelled = true; return;
      case 'save': state.owners.push(owner); return;
      case 'call':
        if (method === 'getMe') return wrong ? reply(undefined, { description: 'Rejected ' + token }, 401) : reply(bot);
        if (method === 'getWebhookInfo') return reply({ url: '' });
        if (method === 'getUpdates') return new Promise(resolve => { state.polls.push(resolve); });
        break;
    }
    throw Error(step);
  } };
  flushSync(() => root.render(<TelegramSettings desktop={false} deviceFolder={false} />));
  Object.assign(window.fixture, { state, switchCollection, waiting: () => waiting, release: () => release(),
    close: () => flushSync(() => root.unmount()),
    answer(index, messages) {
      state.polls[index](messages === 'limit' ? reply([], { parameters: { retry_after: 7 } }, 429) : reply(
        messages.map(({ sender, code, chat = sender }) => ({ message: {
          from: { id: sender }, chat: { id: chat, type: 'private' }, text: '/start ' + (code ? setup.code : 'wrong-code'),
        } })),
      ));
    },
    result: () => ({ ...state, polls: state.polls.length, shared }),
  });
}
window.fixture = { start };
