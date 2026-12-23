// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { formatClock, useTimeFormat } from '../../design/timeFormat.ts';
import { readSharedTelegram, shareTelegramOwner } from '../../application/telegramImport.ts';
import type { TelegramReply } from '../../application/telegramImport.ts';
import type { TelegramState, TelegramUpdate } from '../../application/telegramMessages.ts';
import { cancelTelegram, candidateTelegram, prepareTelegram } from '../../platform/telegram.ts';
import { checkTelegram, connectTelegram, dismissTelegramGap, removeTelegram, telegramHost, useTelegram } from './telegramStore.ts';
import './telegram.css';

type Bot = { bot: number; username: string };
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
  const { phase, connection, pause, problem } = useTelegram();
  const attention = phase === 'ready' && !!(pause || problem || (connection && saved?.gap));
  const label = phase === 'loading' ? 'Checking…' : phase === 'browser' ? '' : pause ? 'Paused'
    : attention ? 'Needs attention' : connection ? 'Connected' : 'Off';
  return { label, attention, connected: !!connection, ready: phase === 'ready' };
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
  const { phase, connection, checking, checked, pause, offline, problem } = useTelegram();
  const heading = useId();
  const [setup, setSetup] = useState(desktop && phase === 'ready' && !connection && !problem);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [step, setStep] = useState(1);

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
  const start = () => { setStep(1); setFailure(''); setSetup(true); };
  const body = phase === 'browser' ? <p>Telegram is available in the PlainDo app.</p>
    : phase === 'loading' ? <p className="telegram-quiet" role="status">Checking Telegram…</p>
    : setup ? <TelegramSetup notes={desktop && <>{privacy}{folderNote}</>} onStep={setStep} onClose={(cancelled) => {
      setSetup(false);
      if (cancelled && !connection) onCancel?.();
    }} />
    : !connection ? <>
      <p>Send text, voice messages or photos to your own Telegram bot. PlainDo adds them to Inbox.</p>
      {guide}
      {privacy}
      {folderNote}
      <div className="telegram-actions"><button type="button" className="primary" onClick={start}>Connect Telegram</button></div>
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
        {pause && <button type="button" className="primary" onClick={start}>Connect again</button>}
        <button type="button" className="text-button" aria-disabled={checking || busy || undefined}
          onClick={() => { if (!checking && !busy) void checkTelegram({ manual: true }); }}>Check now</button>
        <button type="button" className="text-button" aria-disabled={busy || undefined}
          onClick={() => { if (!busy) void disconnect(); }}>Disconnect</button>
      </div>
    </>;

  const Heading = desktop ? 'h3' : 'h2';
  return <section className={desktop ? 'telegram-card' : 'settings-section telegram-card'}
    aria-labelledby={!desktop || setup ? heading : undefined} aria-label={!desktop || setup ? undefined : 'Telegram settings'}>
    {(!desktop || setup) && <div className="telegram-heading">
      <Heading id={heading}>{desktop ? 'Connect Telegram' : 'Telegram to Inbox'}</Heading>
      {phase === 'ready' && <strong>{setup ? `Step ${step} of 2` : !connection ? 'Off' : pause ? 'Paused' : 'Connected'}</strong>}
    </div>}
    {body}
    {!setup && waiting > 0 && <p className="telegram-quiet" role="status">{waiting === 1 ? '1 message is' : `${waiting} messages are`} waiting on this device.</p>}
    {!setup && (failure || problem) && <p className="error" role="alert">{failure || problem}</p>}
  </section>;
}

function TelegramSetup({ notes, onStep, onClose }: { notes: ReactNode; onStep: (step: number) => void; onClose: (cancelled: boolean) => void }) {
  const token = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<Bot>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const active = useRef(false);
  const problemId = useId();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      void cancelTelegram().catch(() => undefined);
    };
  }, []);

  async function finish(bot: Bot, owner: number) {
    await connectTelegram({ ...bot, owner });
    const files = telegramHost()?.files;
    // The first import writes the owner too, so a failure here only means one more Start on another device.
    if (files) await shareTelegramOwner(files, bot.bot, owner).catch(() => undefined);
    void checkTelegram({ manual: true });
    if (active.current) onClose(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = token.current;
    if (busy || !field) return;
    setBusy(true);
    setProblem('');
    try {
      const files = telegramHost()?.files;
      if (!files) throw new Error('Connect your collection in Storage first.');
      await prepareTelegram(field.value);
      const me = await candidateTelegram.call<{ id: number; username: string }>('getMe');
      if (me.status !== 200 || !me.result) throw new Error(refused(me));
      const webhook = await candidateTelegram.call<{ url?: string }>('getWebhookInfo');
      if (webhook.status !== 200) throw new Error(refused(webhook));
      if (webhook.result?.url) throw new Error('Another service already uses this bot. Create a new bot for PlainDo.');
      const bot = { bot: me.result.id, username: me.result.username };
      const known = (await readSharedTelegram(files)).bots[bot.bot];
      if (!active.current) return;
      if (known) { await finish(bot, known.owner); return; }
      setFound(bot);
      onStep(2);
    } catch (error) { setProblem(text(error)); }
    finally { setBusy(false); }
  }

  if (found) return <TelegramOwner bot={found} finish={finish} onClose={() => onClose(true)} />;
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
      <button type="button" className="text-button" data-android-back onClick={() => onClose(true)}>Cancel</button>
    </div>
  </form>;
}

/** Learns which Telegram account may add to Inbox, from a one-time code in the Start link. */
function TelegramOwner({ bot, finish, onClose }: { bot: Bot; finish: (bot: Bot, owner: number) => Promise<void>; onClose: () => void }) {
  const [code] = useState(() => crypto.randomUUID().replaceAll('-', ''));
  const [problem, setProblem] = useState('');
  const link = useRef<HTMLAnchorElement>(null);
  const complete = useRef(finish);
  useEffect(() => { link.current?.focus(); }, []);
  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    let offset: number | undefined;
    async function poll() {
      let wait = pollInterval;
      try {
        const reply = await candidateTelegram.call<TelegramUpdate[]>('getUpdates',
          { limit: 100, timeout: 0, allowed_updates: ['message'], ...(offset !== undefined && { offset }) });
        if (stopped) return;
        const updates = reply.result ?? [];
        const owner = updates.find(({ message }) => message?.text === `/start ${code}` && message.chat?.type === 'private' &&
          message.chat.id === message.from?.id)?.message?.from?.id;
        if (owner) {
          await complete.current(bot, owner);
          return;
        }
        // Older messages can fill the whole answer and hide the code. The next request moves past them.
        if (updates.length === 100) offset = Math.max(...updates.map(({ update_id }) => update_id)) + 1;
        if (reply.status === 429) wait = Math.max(1, reply.retryAfter ?? 60) * 1000;
        setProblem(reply.status === 200 || reply.status === 409 || reply.status === 429 ? '' : refused(reply));
      } catch (error) { if (!stopped) setProblem(text(error)); }
      if (!stopped) timer = window.setTimeout(() => void poll(), wait);
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [bot, code]);

  return <>
    <p>Found <strong>@{bot.username}</strong>. Open it in Telegram and tap <strong>Start</strong>, so PlainDo knows the messages come from you.</p>
    <div className="telegram-actions">
      <a ref={link} className="primary telegram-link" href={`https://t.me/${bot.username}?start=${code}`} target="_blank" rel="noreferrer">Open bot in Telegram</a>
      <button type="button" className="text-button" data-android-back onClick={onClose}>Cancel</button>
    </div>
    <p className="telegram-quiet" role="status">Waiting for you to tap Start…</p>
    {problem && <p className="error" role="alert">{problem}</p>}
  </>;
}
