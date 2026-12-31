// SPDX-License-Identifier: MIT
import { hasTelegram } from '../../platform/windows.ts';
import { isTauri } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';
import { dropPairingNotes, runTelegramImport } from '../../application/telegramImport.ts';
import type { TelegramConnection, TelegramFiles, TelegramPause } from '../../application/telegramImport.ts';
import { beginTelegram, cancelTelegram, disconnectTelegram, saveTelegram, telegramAccount, telegramApi, telegramSetup } from '../../platform/telegram.ts';
import type { TelegramPairing, TelegramSetup } from '../../platform/telegram.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';

type TelegramStatus = {
  phase: 'browser' | 'loading' | 'ready';
  /** Undefined until the device confirms the account. Null means disconnected. */
  connection?: TelegramConnection | null;
  setup?: TelegramSetup | null;
  checking: boolean;
  /** Milliseconds since 1970 of the last successful check in this session. */
  checked?: number;
  pause?: TelegramPause;
  offline?: boolean;
  problem?: string;
};
/** The open collection that receives the messages. */
export type TelegramHost = {
  store: JournalStore;
  files: TelegramFiles;
  receive: (journal: JournalDocument) => void;
  active: () => boolean;
};

/** Automatic checks run with sync, which can start many times a minute. */
const automaticInterval = 30_000;
let status: TelegramStatus = { phase: isTauri() && hasTelegram ? 'loading' : 'browser', checking: false };
let host: TelegramHost | undefined;
let loading: Promise<void> | undefined;
let running: Promise<void> | undefined;
let lastRun = -Infinity;
const listeners = new Set<() => void>();

function update(change: Partial<TelegramStatus>) {
  status = { ...status, ...change };
  for (const listener of listeners) listener();
}
const text = (failure: unknown) => failure instanceof Error ? failure.message : 'Telegram messages could not be imported. Try again.';

function load() {
  if (status.phase === 'browser' || status.connection !== undefined) return Promise.resolve();
  loading ??= Promise.all([telegramAccount(), telegramSetup()]).then(
    ([connection, setup]) => update({ phase: 'ready', connection, setup, problem: undefined }),
    (failure) => update({ phase: 'ready', problem: text(failure) }),
  ).finally(() => { loading = undefined; });
  return loading;
}

export function setTelegramHost(next: TelegramHost) {
  host = next;
  return () => { if (host === next) host = undefined; };
}
export const telegramHost = () => host;

/** Imports new messages into the open collection. Only one import runs at a time. */
export function checkTelegram({ manual = false } = {}): Promise<void> {
  if (running) return running;
  if (!host || status.phase === 'browser') return Promise.resolve();
  if (!manual && (status.pause || Date.now() - lastRun < automaticInterval)) return Promise.resolve();
  lastRun = Date.now();
  const target = host;
  running = (async () => {
    await load();
    const { connection } = status;
    if (connection === undefined) return;
    const journal = await target.store.read();
    const account = journal?.webdav?.account;
    if (!account || (!connection && !journal.telegram?.items.length)) return;
    update({ checking: true });
    try {
      const { checked, pause, offline, problem } = await runTelegramImport({ ...target, connection,
        api: connection ? telegramApi(connection, account) : { call: async () => ({ status: 0 }), download: async () => ({ status: 0 }) } });
      update({ pause, offline, problem, ...(checked !== undefined && { checked }) });
    } catch (failure) { update({ problem: text(failure) }); }
  })().finally(() => {
    running = undefined;
    if (status.checking) update({ checking: false });
  });
  return running;
}

export async function startTelegramSetup() {
  const setup = await beginTelegram();
  update({ setup });
}

export function showTelegramPairing(setup: TelegramPairing) {
  if (status.setup?.id === setup.id) update({ setup });
}

async function forgetPairing(connectedBot?: number) {
  if (!host) return;
  const target = host;
  const saved = await dropPairingNotes(target.store, connectedBot);
  if (saved && target.active()) target.receive(saved);
}

export async function stopTelegramSetup(id: string) {
  await cancelTelegram(id);
  if (status.setup?.id === id) update({ setup: null });
  await forgetPairing();
}

export async function connectTelegram(pairing: TelegramPairing, owner: number) {
  await saveTelegram(pairing.id, owner);
  const { bot, username } = pairing;
  update({ phase: 'ready', connection: { bot, owner, username }, setup: null, pause: undefined, problem: undefined, checked: undefined });
  await forgetPairing(bot);
}

export async function removeTelegram() {
  await running;
  await disconnectTelegram();
  update({ connection: null, setup: null, pause: undefined, problem: undefined, offline: undefined, checked: undefined });
  // Messages that are already on this device still go to Inbox.
  void checkTelegram({ manual: true });
}

export async function dismissTelegramGap() {
  if (!host) return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await host.store.read();
    if (!current?.telegram?.gap) return;
    const result = await host.store.compareAndWrite(current.revision,
      { ...advanceJournal(current, {}), telegram: { ...current.telegram, gap: undefined } });
    if (result.current) host.receive(result.current);
    if (result.saved) return;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void load();
  return () => { listeners.delete(listener); };
}
export const useTelegram = () => useSyncExternalStore(subscribe, () => status);
