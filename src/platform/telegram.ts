// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import type { TelegramApi, TelegramConnection, TelegramReply } from '../application/telegramImport.ts';
import type { DavAccount } from '../sync/webdav/types.ts';

type NativeReply = { status: number; text?: string };
export type TelegramSetup = {
  id: string;
  bot?: number;
  username?: string;
  code?: string;
};
export type TelegramPairing = TelegramSetup & Required<Pick<TelegramSetup, 'bot' | 'username' | 'code'>>;
export const isTelegramPairing = (setup: TelegramSetup | null | undefined): setup is TelegramPairing =>
  !!setup?.bot && !!setup.username && !!setup.code;

async function native<T>(payload: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>('telegram_native', { payload }); }
  catch (error) {
    const message = (error as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : typeof error === 'string' ? error : 'The Telegram operation failed. Try again.');
  }
}

function reply<T>({ status, text }: NativeReply): TelegramReply<T> {
  let body: { ok?: boolean; result?: T; parameters?: { retry_after?: number } } | undefined;
  try { body = JSON.parse(text ?? '') as typeof body; } catch { /* Not an answer from the Bot API. */ }
  // A captive portal can answer 200 with a page of its own.
  if (status === 200 && body?.ok !== true) return { status: 0 };
  return { status, result: body?.result, retryAfter: body?.parameters?.retry_after };
}

/** The bot connected on this device. The token stays in native storage. */
export async function telegramAccount(): Promise<TelegramConnection | null> {
  const { bot, username, owner } = await native<Partial<TelegramConnection>>({ action: 'account' });
  return bot && owner ? { bot, owner, username: username ?? '' } : null;
}

const call = (target: Record<string, unknown>) => async <T>(method: string, params: Record<string, unknown> = {}) =>
  reply<T>(await native<NativeReply>({ ...target, action: 'call', method, body: JSON.stringify(params) }));

export const telegramApi = ({ bot }: TelegramConnection, account: DavAccount): TelegramApi => ({
  call: call({ bot }),
  // Only the status of a download matters, because native code already saved the bytes.
  download: async (file, id) => {
    const { status, text } = await native<NativeReply>({ action: 'download', bot, file, id, url: account.endpoint, account: account.username });
    return status === 200 ? { status } : { status, retryAfter: reply({ status, text }).retryAfter };
  },
});

/** The native store owns setup and sends only the redacted progress to the App. */
export async function telegramSetup() {
  const setup = await native<TelegramSetup | null>({ action: 'setup' });
  return setup?.id ? setup : null;
}
export const beginTelegram = () => native<TelegramSetup>({ action: 'begin', id: crypto.randomUUID() });
export const candidateTelegram = (id: string): Pick<TelegramApi, 'call'> => ({ call: call({ candidate: true, id }) });
export const prepareTelegram = (id: string, token: string) => native<void>({ action: 'prepare', id, token });
export const stageTelegram = (pairing: TelegramPairing) => native<TelegramPairing>({ ...pairing, action: 'stage' });
export const cancelTelegram = (id: string) => native<void>({ action: 'cancel', id });
export const saveTelegram = (id: string, owner: number) => native<void>({ action: 'save', id, owner });
export const disconnectTelegram = () => native<void>({ action: 'disconnect' });
