// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { formatClock, useTimeFormat } from '../../design/timeFormat.ts';
import type { TelegramState } from '../../application/telegramMessages.ts';
import { isTelegramPairing } from '../../platform/telegram.ts';
import type { TelegramPairing } from '../../platform/telegram.ts';
import { checkTelegramToken, pairingProblem, pollTelegramOwner } from './telegramPairing.ts';
import { checkTelegram, dismissTelegramGap, removeTelegram, startTelegramSetup, stopTelegramSetup, useTelegram } from './telegramStore.ts';
import './telegram.css';

function moment(time: number) {
  const date = new Date(time);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? 'today' : days === 1 ? 'yesterday'
    : `on ${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${day} at ${formatClock(date)}`;
}
/** Step by step, from creating the bot to the first message. */
export const telegramGuideUrl = 'https://github.com/herenowgr/PlainDO-addons/blob/main/plaindo-telegram/README.md';
const guide = <p><a className="telegram-guide" href={telegramGuideUrl} target="_blank" rel="noreferrer">Telegram guide on GitHub <ExternalLink aria-hidden size="1em" /></a></p>;

function telegramSummary(state: ReturnType<typeof useTelegram>, saved?: TelegramState) {
  const { phase, connection, setup, pause, problem, offline } = state;
  const attention = phase === 'ready' && !!(pause || problem || (connection && (offline || saved?.gap)));
  const label = phase === 'loading' ? 'Checking…' : phase === 'browser' ? '' : setup ? 'Finish setup' : pause ? 'Paused'
    : connection && offline ? 'Unreachable' : attention ? 'Needs attention' : connection ? 'Connected' : 'Off';
  return { label, attention, setup, connected: !!connection, ready: phase === 'ready' };
}

export function useTelegramSummary(saved?: TelegramState) {
  return telegramSummary(useTelegram(), saved);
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
  const state = useTelegram();
  const { phase, connection, setup, checking, checked, pause, offline, problem } = state;
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  async function disconnect() {
    setBusy(true);
    setFailure('');
    try { await removeTelegram(); }
    catch (error) { setFailure(pairingProblem(error)); }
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
    catch (error) { setFailure(pairingProblem(error)); }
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
        {desktop && <p><strong>@{connection.username}</strong></p>}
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
      <h2 id={heading}>{connection ? `@${connection.username}` : 'Telegram to Inbox'}</h2>
      {phase === 'ready' && <strong>{telegramSummary(state, saved).label}</strong>}
    </div>}
    {body}
    {!setup && waiting > 0 && <p className="telegram-quiet" role="status">{waiting === 1 ? '1 message is' : `${waiting} messages are`} waiting on this device.</p>}
    {!setup && (failure || problem) && <p className="error" role="alert">{failure || problem}</p>}
  </section>;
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
    catch (error) { setProblem(pairingProblem(error)); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = token.current;
    if (busy || !field) return;
    setBusy(true);
    setProblem('');
    try {
      await checkTelegramToken(id, field.value, () => active.current);
    } catch (error) { setProblem(pairingProblem(error)); }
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
    return pollTelegramOwner(pairing, setProblem);
  }, [pairing, id, code]);

  async function cancel() {
    setCanceling(true);
    try { await stopTelegramSetup(id); onCancel?.(); }
    catch (error) { setProblem(pairingProblem(error)); }
    finally { setCanceling(false); }
  }

  const actions = (
    <span className="telegram-actions">
      <button type="button" className="text-button" disabled={canceling} onClick={() => void cancel()}>Cancel setup</button>
      <a ref={link} className="primary telegram-link" href={`https://t.me/${username}?start=${code}`} target="_blank" rel="noreferrer">Open Telegram</a>
    </span>
  );
  const instruction = <>Open the bot in Telegram and tap Start to send messages to Inbox.</>;
  return desktop ? <>
    <div className="desktop-preference-row add-on-row telegram-pairing-row">
      <div><h3>Telegram to Inbox</h3><p>{instruction}</p></div>
      {actions}
    </div>
    {problem && <p className="error" role="alert">{problem}</p>}
  </> : <div className="telegram-pairing">
    <h3>Telegram to Inbox</h3>
    <p>{instruction}</p>
    {actions}
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
