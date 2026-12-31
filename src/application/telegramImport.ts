// SPDX-License-Identifier: MIT
import { availableAttachmentPath, fileLinkForPath } from '@plaindo/gtdtxt-core/models/attachments';
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { isStrongEtag } from '../sync/etag.ts';
import { occupiedAttachmentPaths } from './attachments.ts';
import type { ChecklistFiles } from './checklists.ts';
import { appendLine } from './collectionEdits.ts';
import { telegramDay, telegramDownloadLimit, telegramFile, telegramFilePath, telegramItem, telegramRecord } from './telegramMessages.ts';
import type { TelegramItem, TelegramState, TelegramUpdate } from './telegramMessages.ts';

const telegramStatePath = '.gtd/telegram.json';
const day = 24 * 60 * 60 * 1000;
const checkedInterval = 60 * 60 * 1000;
const claimRetentionDays = 90;
const updateLimit = 100;

export type TelegramConnection = { bot: number; username: string; owner: number };
export type TelegramReply<T = unknown> = {
  status: number; result?: T; retryAfter?: number;
};
export type TelegramApi = {
  /** One Bot API request. It resolves with status 0 when Telegram cannot be reached. */
  call<T>(method: string, params?: Record<string, unknown>): Promise<TelegramReply<T>>;
  /** Downloads a file to this device's private storage under the given id. */
  download(file: string, id: string): Promise<TelegramReply>;
};
export type TelegramFiles = Pick<ChecklistFiles, 'readText' | 'writeText'> & {
  destinationExists(path: string): Promise<boolean>;
};
/** `token`: rejected by Telegram. `webhook`: another service uses the bot. */
export type TelegramPause = 'token' | 'webhook';
export type TelegramResult = { checked?: number; pause?: TelegramPause; offline?: boolean; problem?: string };

type Claim = { message: number; date: string; claim: string };
type SharedBot = { owner: number; claimed: Claim[] };
export type SharedTelegram = { etag?: string; bots: Record<string, SharedBot> };

const positive = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const unreadable = () => new Error('The file .gtd/telegram.json could not be read. Telegram messages wait until it can.');

export async function readSharedTelegram(files: Pick<TelegramFiles, 'readText'>): Promise<SharedTelegram> {
  const { status, text, etag, offline, cached } = await files.readText(telegramStatePath);
  if (offline || cached) throw new Error('The collection is not available right now. Telegram messages wait until it is.');
  if (status === 404) return { bots: {} };
  if (status !== 200 || !text || !isStrongEtag(etag)) throw unreadable();
  let value: { version?: unknown; bots?: unknown };
  try { value = JSON.parse(text) as typeof value; } catch { throw unreadable(); }
  const bots = value?.bots as Record<string, SharedBot> | undefined;
  if (value?.version !== 1 || !bots || typeof bots !== 'object' || Array.isArray(bots) || !Object.values(bots).every((bot) =>
    !!bot && positive(bot.owner) && Array.isArray(bot.claimed) && bot.claimed.every((entry) =>
      !!entry && positive(entry.message) && typeof entry.claim === 'string' && isCalendarDate(entry.date)))) throw unreadable();
  return { etag, bots };
}

/**
 * Records messages in the shared import state, so that two devices never save the same one.
 * Returns the messages this device may save. Another device already claimed the rest.
 */
async function claimMessages(files: TelegramFiles, items: readonly TelegramItem[], now: number) {
  const key = ({ message, claim }: Pick<TelegramItem, 'message' | 'claim'>) => `${message}:${claim}`;
  let failure: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    // After a lost response, this device finds its own claim here.
    const shared = await readSharedTelegram(files);
    const taken = new Map(Object.entries(shared.bots).flatMap(([bot, { claimed }]) =>
      claimed.map((entry) => [`${bot}:${entry.message}`, entry] as const)));
    const won = items.filter((item) => {
      const entry = taken.get(`${item.bot}:${item.message}`);
      return !entry || key(entry) === key(item);
    });
    const added = won.filter((item) => !taken.has(`${item.bot}:${item.message}`));
    if (!added.length) return won;
    const oldest = telegramDay({ sent: (now - claimRetentionDays * day) / 1000 });
    const bots = Object.fromEntries(Object.entries(shared.bots).map(([bot, value]) =>
      [bot, { ...value, claimed: value.claimed.filter(({ date }) => date >= oldest) }]));
    for (const item of added) {
      const { owner, claimed } = bots[item.bot] ?? { owner: item.owner, claimed: [] };
      bots[item.bot] = { owner, claimed: [...claimed, { message: item.message, date: telegramDay(item), claim: item.claim }] };
    }
    try {
      const { status, offline } = await files.writeText(telegramStatePath, JSON.stringify({ version: 1, bots }),
        shared.etag ? { etag: shared.etag } : { create: true });
      if (!offline && status >= 200 && status < 300) return won;
      failure = status === 412 ? undefined : new Error('The Telegram import state could not be saved.');
    } catch (error) { failure = error; }
  }
  throw failure ?? new Error('Another device is importing from Telegram. PlainDo tries again soon.');
}

/** Saves the owner of a newly connected bot without replacing existing claims. */
export async function shareTelegramOwner(files: TelegramFiles, bot: number, owner: number) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const shared = await readSharedTelegram(files);
    if (shared.bots[bot]) return;
    const { status } = await files.writeText(telegramStatePath,
      JSON.stringify({ version: 1, bots: { ...shared.bots, [bot]: { owner, claimed: [] } } }),
      shared.etag ? { etag: shared.etag } : { create: true });
    if (status >= 200 && status < 300) return;
  }
}

/** Persist a full pairing page before the next offset acknowledges it. */
export async function stagePairingPage(store: JournalStore, bot: number, updates: TelegramUpdate[]) {
  const items = updates.flatMap(({ message }) => {
    const sender = message?.from?.id;
    const item = sender && positive(sender) ? telegramItem(message, bot, sender) : undefined;
    return item ? { ...item, pairing: true as const } : [];
  });
  const current = await store.read();
  if (!current) return;
  const telegram = current.telegram ?? { items: [] };
  const known = new Map(telegram.items.filter(item => item.bot === bot).map(item => [item.message, item.owner]));
  const fresh: TelegramItem[] = [];
  for (const item of items) {
    if (!known.has(item.message)) {
      fresh.push(item);
      known.set(item.message, item.owner);
    } else if (known.get(item.message) !== item.owner) return;
  }
  if (!fresh.length) return current;
  const next = { ...advanceJournal(current, {}), telegram: { ...telegram, items: [...telegram.items, ...fresh] } };
  const result = await store.compareAndWrite(current.revision, next);
  if (result.saved) return result.current;
}

/** Forgets the notes of a pairing that ended without this bot. They would keep the collection from closing. */
export async function dropPairingNotes(store: JournalStore, connectedBot?: number) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.read();
    const items = current?.telegram?.items.filter((item) => !item.pairing || item.bot === connectedBot);
    if (!current?.telegram || items!.length === current.telegram.items.length) return;
    const result = await store.compareAndWrite(current.revision,
      { ...advanceJournal(current, {}), telegram: { ...current.telegram, items: items! } });
    if (result.saved) return result.current;
  }
}

export async function runTelegramImport({ store, files, api, connection, receive, now = Date.now, active = () => true }: {
  store: JournalStore;
  files: TelegramFiles;
  api: TelegramApi;
  connection: TelegramConnection | null;
  receive: (journal: JournalDocument) => void;
  now?: () => number;
  /** False once the collection changed or closed: nothing more is written. */
  active?: () => boolean;
}): Promise<TelegramResult> {
  async function update(change: (current: JournalDocument, telegram: TelegramState) => JournalDocument | undefined) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await store.read();
      if (!current || !active()) return undefined;
      const next = change(current, current.telegram ?? { items: [] });
      if (!next) return current;
      const result = await store.compareAndWrite(current.revision, next);
      if (result.saved && result.current) {
        receive(result.current);
        return result.current;
      }
    }
    throw new Error('The collection changed while Telegram messages were saved. PlainDo tries again soon.');
  }
  const save = (journal: JournalDocument, telegram: TelegramState): JournalDocument => ({ ...advanceJournal(journal, {}), telegram });

  async function claim() {
    // Notes saved while pairing wait until their bot is connected. Only the owner's are kept.
    const staged = (await store.read())?.telegram?.items.filter((item) =>
      !item.claimed && (!item.pairing || item.bot === connection?.bot)) ?? [];
    if (!staged.length) return;
    const verified = staged.filter((item) => !item.pairing || item.owner === connection?.owner);
    const won = new Set((await claimMessages(files, verified, now())).map(({ claim }) => claim));
    const seen = new Set(staged.map(({ claim }) => claim));
    await update((current, telegram) => save(current, { ...telegram,
      items: telegram.items.flatMap((item) => !seen.has(item.claim) ? [item] : won.has(item.claim) ? [{ ...item, claimed: true, pairing: undefined }] : []) }));
  }

  /**
   * Adds one record per group to Inbox and forgets its messages in the same revision, so a restart never adds one twice.
   * `files` has the path of each downloaded file under the claim of its message.
   */
  async function record(groups: readonly (readonly TelegramItem[])[], files = new Map<string, string>()) {
    await update((current, telegram) => {
      const waiting = new Set(telegram.items.flatMap(({ claim, claimed }) => claimed ? [claim] : []));
      const lines: string[] = [];
      const added: TelegramItem[] = [];
      for (const group of groups) {
        if (!group.every(({ claim }) => waiting.has(claim))) continue;
        try {
          lines.push(telegramRecord(group, group.flatMap(({ claim }) => files.get(claim) ?? [])));
        } catch {
          // Keep the entire message or album for retry without blocking later messages.
          result.problem = 'A Telegram message could not be added to Inbox. It is still on this device.';
          continue;
        }
        added.push(...group);
      }
      if (!lines.length) return undefined;
      const add = (text: string) => lines.reduce((result, line) => appendLine(result, line), text);
      const { snapshot } = current;
      const collection = { ...snapshot.collection, 'inbox.txt': add(snapshot.collection['inbox.txt']) };
      // Undo of an earlier edit must not take the new messages back out.
      const undo = snapshot.undo && { ...snapshot.undo,
        collection: { ...snapshot.undo.collection, 'inbox.txt': add(snapshot.undo.collection['inbox.txt']) } };
      const next = journalChange(current, { ...snapshot, collection, undo }, 'edit');
      const claims = new Set(added.map(({ claim }) => claim));
      const uploads = added.flatMap(({ claim, upload }) => {
        const path = files.get(claim);
        return path === undefined ? [] : [{ id: upload, path, state: 'queued' as const }];
      });
      return { ...next, telegram: { ...telegram, items: telegram.items.filter((item) => !claims.has(item.claim)) },
        ...(uploads.length > 0 && { uploads: [...current.uploads ?? [], ...uploads] }) };
    });
  }

  const recordText = async () => {
    const ready = (await store.read())?.telegram?.items.filter((item) => item.claimed && !telegramFile(item)) ?? [];
    if (ready.length) await record(ready.map((item) => [item]));
  };

  const result: TelegramResult = {};
  /** Returns true when the request succeeded. Everything else ends the use of Telegram for this check. */
  async function accepted(reply: TelegramReply) {
    if (reply.status === 200) return true;
    if (reply.status === 401 || reply.status === 404) result.pause = 'token';
    else if (reply.status === 409) {
      const webhook = await api.call<{ url?: string }>('getWebhookInfo');
      // Without a webhook, another device is checking at this moment.
      if (webhook.result?.url) result.pause = 'webhook';
    } else if (reply.status === 429) {
      const retryAt = now() + Math.max(1, reply.retryAfter ?? 60) * 1000;
      await update((current, telegram) => save(current, { ...telegram, retryAt }));
    } else result.offline = true;
    return false;
  }
  const waiting = async () => ((await store.read())?.telegram?.retryAt ?? 0) > now();

  async function fetchMessages({ bot, owner }: TelegramConnection) {
    let offset: number | undefined;
    for (let page = 0; page < 50 && active(); page++) {
      const reply = await api.call<TelegramUpdate[]>('getUpdates', {
        limit: updateLimit, timeout: page ? 0 : 2, allowed_updates: ['message'], ...(offset !== undefined && { offset }),
      });
      if (!await accepted(reply)) return;
      const updates = Array.isArray(reply.result) ? reply.result : [];
      // An offset request also confirms: Telegram forgets everything before it. The first empty answer ends the check.
      if (!updates.length) {
        result.checked = now();
        return;
      }
      const items = updates.flatMap(({ message }) => telegramItem(message, bot, owner) ?? []);
      if (items.length) {
        await update((current, telegram) => {
          const known = new Set(telegram.items.map((item) => `${item.bot}:${item.message}`));
          const fresh = items.filter((item) => !known.has(`${item.bot}:${item.message}`));
          return fresh.length ? save(current, { ...telegram, items: [...telegram.items, ...fresh] }) : undefined;
        });
        await claim();
      }
      if (!active()) return;
      offset = Math.max(...updates.map(({ update_id }) => update_id)) + 1;
    }
  }

  /** `saved` and `lost` are final. `later`: try again on the next check. */
  async function download(item: TelegramItem): Promise<'saved' | 'lost' | 'later'> {
    if (item.image?.saved) return 'saved';
    const { file, size = 0 } = telegramFile(item)!;
    if (connection?.bot !== item.bot || size > telegramDownloadLimit) return 'lost';
    if (result.pause || result.offline || await waiting()) return 'later';
    const reply = await api.download(file, item.upload);
    // 400: Telegram will never supply this file.
    if (reply.status === 400) return 'lost';
    if (!await accepted(reply)) return 'later';
    if (item.image?.album) await update((current, telegram) => save(current, { ...telegram, items: telegram.items.map((other) =>
      other.claim === item.claim && other.image ? { ...other, image: { ...other.image, saved: true } } : other) }));
    return 'saved';
  }

  async function saveFiles() {
    const groups = new Map<string, TelegramItem[]>();
    for (const item of (await store.read())?.telegram?.items ?? []) {
      if (!item.claimed || !telegramFile(item)) continue;
      const key = item.image?.album ? `${item.bot}:${item.image.album}` : item.claim;
      groups.set(key, [...groups.get(key) ?? [], item]);
    }
    for (const group of groups.values()) {
      const saved: TelegramItem[] = [];
      let later = false;
      for (const item of group) {
        if (!active()) return;
        const state = await download(item);
        if (state === 'saved') saved.push(item);
        // The photos of an album become one record, so all of them wait.
        else if (state === 'later') { later = true; break; }
      }
      if (later) continue;
      const journal = await store.read();
      if (!journal) return;
      const occupied = occupiedAttachmentPaths(journal);
      const paths = new Map<string, string>();
      for (const item of saved) {
        const wanted = fileLinkForPath(telegramFilePath(item))!;
        let path = availableAttachmentPath(wanted, occupied);
        while (await files.destinationExists(path)) {
          occupied.add(path);
          path = availableAttachmentPath(wanted, occupied);
        }
        occupied.add(path);
        paths.set(item.claim, path);
      }
      await record([group], paths);
    }
  }

  // Messages left by an interrupted check come first. They need the collection, not Telegram.
  await claim();
  await recordText();
  if (connection) {
    if (!await waiting()) {
      try { await fetchMessages(connection); }
      finally { await recordText(); }
    }
    if (result.checked !== undefined) {
      const checked = result.checked;
      await update((current, telegram) => {
        const previous = telegram.bot === connection.bot ? telegram.checked : undefined;
        const late = previous !== undefined && checked - previous > day;
        if (telegram.bot === connection.bot && previous !== undefined && checked - previous < checkedInterval && !telegram.retryAt) return undefined;
        return save(current, { ...telegram, bot: connection.bot, checked, retryAt: undefined, gap: late ? checked - day : telegram.gap });
      });
    }
  }
  await saveFiles();
  return result;
}
