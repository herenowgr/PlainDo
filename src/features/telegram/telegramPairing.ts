// SPDX-License-Identifier: MIT
import { shareTelegramOwner, stagePairingPage } from '../../application/telegramImport.ts';
import type { TelegramReply } from '../../application/telegramImport.ts';
import type { TelegramUpdate } from '../../application/telegramMessages.ts';
import { candidateTelegram, prepareTelegram, stageTelegram } from '../../platform/telegram.ts';
import type { TelegramPairing } from '../../platform/telegram.ts';
import { checkTelegram, connectTelegram, showTelegramPairing, telegramHost } from './telegramStore.ts';

const pollInterval = 3000;

export const pairingProblem = (failure: unknown) => failure instanceof Error ? failure.message : 'Telegram could not be connected. Try again.';
const refused = ({ status }: TelegramReply) => status === 401 || status === 404
  ? 'Telegram did not accept this token. Copy it again from @BotFather.'
  : status === 429 ? 'Telegram asks PlainDo to wait. Try again in a minute.' : 'Telegram could not be reached. Check the connection and try again.';

async function finish(pairing: TelegramPairing, owner: number) {
  const target = telegramHost();
  await connectTelegram(pairing, owner);
  // The host can change while setup is open. Do not publish the owner to the old collection.
  if (target?.active()) await shareTelegramOwner(target.files, pairing.bot, owner).catch(() => undefined);
  void checkTelegram({ manual: true });
}

export async function checkTelegramToken(id: string, token: string, active: () => boolean) {
  const target = telegramHost();
  if (!target?.active()) throw new Error('Connect your collection in Storage first.');
  await prepareTelegram(id, token);
  const candidate = candidateTelegram(id);
  const me = await candidate.call<{ id: number; username: string }>('getMe');
  if (me.status !== 200 || !me.result) throw new Error(refused(me));
  const webhook = await candidate.call<{ url?: string }>('getWebhookInfo');
  if (webhook.status !== 200) throw new Error(refused(webhook));
  if (webhook.result?.url) throw new Error('Another service already uses this bot. Create a new bot for PlainDo.');
  const { id: bot, username } = me.result;
  if (!active()) return;
  const pairing = await stageTelegram({ id, bot, username, code: crypto.randomUUID().replaceAll('-', '') });
  showTelegramPairing(pairing);
}

export function pollTelegramOwner(pairing: TelegramPairing, setProblem: (problem: string) => void) {
  const { id, code } = pairing;
  let timer: number | undefined;
  let stopped = false;
  let offset: number | undefined;
  async function poll() {
    let wait = pollInterval;
    try {
      const reply = await candidateTelegram(id).call<TelegramUpdate[]>('getUpdates',
        { limit: 100, timeout: 0, allowed_updates: ['message'], ...(offset !== undefined && { offset }) });
      if (stopped) return;
      const updates = reply.result ?? [];
      const owner = updates.find(({ message }) => message?.text === `/start ${code}` && message.chat?.type === 'private' &&
        message.chat.id === message.from?.id)?.message?.from?.id;
      if (owner) {
        await finish(pairing, owner);
        return;
      }
      // Older messages can fill the whole answer and hide the code. The next request moves past them.
      if (reply.status === 200 && updates.length === 100) {
        const target = telegramHost();
        if (!target?.active()) return;
        const saved = await stagePairingPage(target.store, pairing.bot, updates);
        if (stopped || !target.active()) return;
        if (saved) {
          target.receive(saved);
          offset = Math.max(...updates.map(({ update_id }) => update_id)) + 1;
        }
      }
      if (reply.status === 429) wait = Math.max(1, reply.retryAfter ?? 60) * 1000;
      setProblem(reply.status === 200 || reply.status === 409 || reply.status === 429 ? '' : refused(reply));
      if (reply.status === 401 || reply.status === 404) return;
    } catch (error) { if (!stopped) setProblem(pairingProblem(error)); }
    if (!stopped) timer = window.setTimeout(() => void poll(), wait);
  }
  void poll();
  return () => { stopped = true; window.clearTimeout(timer); };
}
