// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { formatClock, useTimeFormat } from '../../design/timeFormat.ts';
import { readSharedTelegram, shareTelegramOwner } from '../../application/telegramImport.ts';
import type { TelegramReply } from '../../application/telegramImport.ts';
import type { TelegramState, TelegramUpdate } from '../../application/telegramMessages.ts';
import { candidateTelegram, isTelegramPairing, prepareTelegram } from '../../platform/telegram.ts';
import type { TelegramPairing } from '../../platform/telegram.ts';
import { checkTelegram, connectTelegram, dismissTelegramGap, removeTelegram, stageTelegramSetup, startTelegramSetup, stopTelegramSetup, telegramHost, useTelegram } from './telegramStore.ts';
import './telegram.css';

const pollInterval = 3000;

function moment(time: number) {
  const date = new Date(time);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? 'today' : days === 1 ? 'yesterday'
    : `on ${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${day} at ${formatClock(date)}`;
}
const text = (failure: unknown) => failure instanceof Error ? failure.message : 'Telegram could not be connected. Try again.';
const refused = ({ status }: TelegramReply) => status === 401 || status === 404
  ? 'Telegram did not accept this token. Copy it again from @BotFather.'
  : status === 429 ? 'Telegram asks PlainDo to wait. Try again in a minute.' : 'Telegram could not be reached. Check the connection and try again.';

/** Step by step, from creating the bot to the first message. */
export const telegramGuideUrl = 'https://github.com/herenowgr/PlainDO-addons/blob/main/plaindo-telegram/README.md';
const guide = <p><a className="telegram-guide" href={telegramGuideUrl} target="_blank" rel="noreferrer">Telegram guide on GitHub <ExternalLink aria-hidden size="1em" /></a></p>;

/** The state shown next to Telegram in Settings → Add-ons. */
export function useTelegramSummary(saved?: TelegramState) {
  const { phase, connection, setup, pause, problem } = useTelegram();
  const attention = phase === 'ready' && !!(pause || problem || (connection && saved?.gap));
  const label = phase === 'loading' ? 'Checking…' : phase === 'browser' ? '' : setup ? 'Finish setup' : pause ? 'Paused'
    : attention ? 'Needs attention' : connection ? 'Connected' : 'Off';
  return { label, attention, setup, connected: !!connection, ready: phase === 'ready' };
}

/** Telegram in Settings → Add-ons. On Windows the row above it shows the name and state, and Connect opens the first step. */
export function TelegramSettings({ desktop, deviceFolder, saved, onCancel }: {
  desktop: boolean;
  deviceFolder: boolean;
  saved?: TelegramState;
  /** Closes the details when the first setup is cancelled. */
  onCancel?: () => void;
}) {
  useTimeFormat();
  const { phase, connection, setup, checking, checked, pause, offline, problem } = useTelegram();
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  async function disconnect() {
    setBusy(true);
    setFailure('');
    try { await removeTelegram(); }
    catch (error) { setFailure(text(error)); }
    finally { setBusy(false); }
  }

  const last = checked ?? (saved?.bot === connection?.bot ? saved?.checked : undefined);
  const waiting = saved?.items.length ?? 0;
  const privacy = <p className="telegram-quiet">Telegram can read what you send to the bot.</p>;
  const folderNote = deviceFolder && <p className="telegram-quiet">Connect Telegram on one device only.</p>;
  async function start() {
    setBusy(true);
    setFailure('');
    try { await startTelegramSetup(); }
    catch (error) { setFailure(text(error)); }
    finally { setBusy(false); }
  }

  if (isTelegramPairing(setup)) return <TelegramOwner key={setup.id} pairing={setup} onCancel={onCancel} />;
  const body = phase === 'browser' ? <p>Telegram is available in the PlainDo app.</p>
    : phase === 'loading' ? <p className="telegram-quiet" role="status">Checking Telegram…</p>
    : setup ? <TelegramToken key={setup.id} id={setup.id} notes={<>{privacy}{folderNote}</>} onCancel={onCancel} />
    : !connection ? <>
      <p>Send text, voice messages or photos to your own Telegram bot. PlainDo adds them to Inbox.</p>
      {guide}
      {privacy}
      {folderNote}
      <div className="telegram-actions"><button type="button" className="primary" disabled={busy} onClick={() => void start()}>Connect Telegram</button></div>
    </> : <>
      <div>
        <p><strong>@{connection.username}</strong></p>
        <p className="telegram-quiet" role="status">{checking ? 'Checking for messages…'
          : `${last ? `Last checked ${moment(last)}` : 'Not checked yet'}${offline ? '. Telegram could not be reached.' : ''}`}</p>
      </div>
      {pause === 'token' && <p className="error" role="alert">Telegram no longer accepts the saved token. Connect the bot again.</p>}
      {pause === 'webhook' && <p className="error" role="alert">Another service now receives this bot’s messages. Connect a bot that only PlainDo uses.</p>}
      {saved?.gap && <div className="telegram-gap" role="status">
        <p>Messages sent before {moment(saved.gap).replace(/^on /u, '')} may be missing. Telegram kept them for only 24 hours.</p>
        <button type="button" className="text-button" onClick={() => void dismissTelegramGap()}>Dismiss</button>
      </div>}
      <p className="telegram-quiet">Open PlainDo at least once a day. Telegram keeps new messages for PlainDo for 24 hours.</p>
      {privacy}
      {folderNote}
      <div className="telegram-actions">
        {pause && <button type="button" className="primary" disabled={busy} onClick={() => void start()}>Connect again</button>}
        <button type="button" className="text-button" aria-disabled={checking || busy || undefined}
          onClick={() => { if (!checking && !busy) void checkTelegram({ manual: true }); }}>Check now</button>
        <button type="button" className="text-button" aria-disabled={busy || undefined}
          onClick={() => { if (!busy) void disconnect(); }}>Disconnect</button>
      </div>
    </>;

  return <section className={desktop ? 'telegram-card' : 'settings-section telegram-card'}
    aria-labelledby={!desktop && !setup ? heading : undefined} aria-label={desktop || setup ? 'Telegram settings' : undefined}>
    {!desktop && !setup && <div className="telegram-heading">
      <h2 id={heading}>Telegram to Inbox</h2>
      {phase === 'ready' && <strong>{!connection ? 'Off' : pause ? 'Paused' : 'Connected'}</strong>}
    </div>}
    {body}
    {!setup && waiting > 0 && <p className="telegram-quiet" role="status">{waiting === 1 ? '1 message is' : `${waiting} messages are`} waiting on this device.</p>}
    {!setup && (failure || problem) && <p className="error" role="alert">{failure || problem}</p>}
  </section>;
}

async function finish(pairing: TelegramPairing, owner: number, target = telegramHost()) {
  await connectTelegram(pairing, owner);
  // The host can change while setup is open. Do not publish the owner to the old collection.
  if (target?.active()) await shareTelegramOwner(target.files, pairing.bot, owner).catch(() => undefined);
  void checkTelegram({ manual: true });
}

function TelegramToken({ id, notes, onCancel }: { id: string; notes: ReactNode; onCancel?: () => void }) {
  const token = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const active = useRef(false);
  const problemId = useId();
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function cancel() {
    setProblem('');
    try { await stopTelegramSetup(id); onCancel?.(); }
    catch (error) { setProblem(text(error)); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = token.current;
    if (busy || !field) return;
    setBusy(true);
    setProblem('');
    try {
      const target = telegramHost();
      if (!target?.active()) throw new Error('Connect your collection in Storage first.');
      await prepareTelegram(id, field.value);
      const candidate = candidateTelegram(id);
      const me = await candidate.call<{ id: number; username: string }>('getMe');
      if (me.status !== 200 || !me.result) throw new Error(refused(me));
      const webhook = await candidate.call<{ url?: string }>('getWebhookInfo');
      if (webhook.status !== 200) throw new Error(refused(webhook));
      if (webhook.result?.url) throw new Error('Another service already uses this bot. Create a new bot for PlainDo.');
      const { id: bot, username } = me.result;
      const known = (await readSharedTelegram(target.files)).bots[bot];
      if (!active.current) return;
      const pairing = await stageTelegramSetup({ id, bot, username, code: crypto.randomUUID().replaceAll('-', '') });
      if (known && target.active() && active.current) await finish(pairing, known.owner, target);
    } catch (error) { setProblem(text(error)); }
    finally { setBusy(false); }
  }

  return <form className="telegram-setup" onSubmit={(event) => void submit(event)} autoComplete="off">
    <ol>
      <li>In Telegram, open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>.</li>
      <li>Send <strong>/newbot</strong> and choose a name.</li>
      <li>Copy the token and paste it here.</li>
    </ol>
    {guide}
    <label>Bot token
      <input ref={token} type="password" autoComplete="off" spellCheck={false} readOnly={busy} autoFocus
        aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined} />
    </label>
    <p className="telegram-quiet">The token is encrypted on this device. It is never saved with your lists.</p>
    {notes}
    {problem && <p className="error" id={problemId} role="alert">{problem}</p>}
    <div className="telegram-actions">
      <button type="submit" className="primary" aria-disabled={busy || undefined}>{busy ? 'Checking…' : 'Continue'}</button>
      <button type="button" className="text-button" onClick={() => void cancel()}>Cancel setup</button>
    </div>
  </form>;
}

/** Learns which Telegram account may add to Inbox, from a one-time code in the Start link. */
export function TelegramOwner({ pairing, desktop, onCancel }: { pairing: TelegramPairing; desktop?: boolean; onCancel?: () => void }) {
  const { id, username, code } = pairing;
  const [problem, setProblem] = useState('');
  const [canceling, setCanceling] = useState(false);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => { link.current?.focus(); }, []);
  useEffect(() => {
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
        if (updates.length === 100) offset = Math.max(...updates.map(({ update_id }) => update_id)) + 1;
        if (reply.status === 429) wait = Math.max(1, reply.retryAfter ?? 60) * 1000;
        setProblem(reply.status === 200 || reply.status === 409 || reply.status === 429 ? '' : refused(reply));
        if (reply.status === 401 || reply.status === 404) return;
      } catch (error) { if (!stopped) setProblem(text(error)); }
      if (!stopped) timer = window.setTimeout(() => void poll(), wait);
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [pairing, id, code]);

  async function cancel() {
    setCanceling(true);
    try { await stopTelegramSetup(id); onCancel?.(); }
    catch (error) { setProblem(text(error)); }
    finally { setCanceling(false); }
  }

  const actions = (
    <span className="telegram-actions">
      <a ref={link} className="primary telegram-link" href={`https://t.me/${username}?start=${code}`} target="_blank" rel="noreferrer">Open Telegram</a>
      <button type="button" className="text-button" disabled={canceling} onClick={() => void cancel()}>Cancel setup</button>
    </span>
  );
  const instruction = <>Tap Start in Telegram.</>;
  return desktop ? <>
    <div className="desktop-preference-row add-on-row telegram-pairing-row">
      <div><h3>Telegram</h3><p>{instruction}</p></div>
      {actions}
    </div>
    {problem && <p className="error" role="alert">{problem}</p>}
  </> : <div className="telegram-pairing">
    <p>{instruction}</p>
    {actions}
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
