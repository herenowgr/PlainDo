// SPDX-License-Identifier: MIT
import { useId, useRef, useState } from 'react';
import ICAL from 'ical.js';
import { formatTime } from '../../design/timeFormat.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import { connectionProblemKind } from '../../sync/connectionStatus.ts';
import type { CalendarSync } from './useCalendarSync.ts';
import { useCalendar } from './CalendarContext.tsx';

export function CalendarMoveStatus() {
  const moves = useCalendar()?.moves;
  if (!moves) return null;
  return <>
    {moves.loadError && <p className="error" role="alert">{moves.loadError}</p>}
    {moves.pending?.filter(({ id }) => moves.problems[id]).map(({ id, title }) => <div className="calendar-sync" key={id}>
      <p className="error" role="alert">{title} · {moves.problems[id]}</p>
      <button type="button" className="text-button" disabled={!!moves.stopping} onClick={() => void moves.stop(id)}>Stop move</button>
    </div>)}
  </>;
}

export function CalendarSyncStatus({ sync, compact = false, showAction = true }: {
  sync: CalendarSync; compact?: boolean; showAction?: boolean;
}) {
  const conflicts = sync.cache.changes.filter(({ conflict }) => conflict).length;
  const pending = sync.cache.changes.length - conflicts;
  const failure = connectionProblemKind(sync.error);
  const status = sync.busy ? 'Syncing calendar…' : conflicts ? 'Conflict'
    : sync.error ? failure === 'offline' ? 'Offline' : failure === 'credentials' ? 'Sign-in required' : 'Sync unavailable'
    : pending ? 'Pending sync' : sync.cache.lastRefresh ? 'Synced' : 'Waiting for first sync';
  // Inside the calendar, routine sync stays quiet (pending events are marked in the views); Settings shows the status.
  const message = compact && <p role="status">{status}{pending > 0 && ` · ${pending} pending`}</p>;
  const action = showAction && !sync.busy && <button className="text-button" type="button" onClick={sync.sync}>
    {compact ? 'Sync now' : 'Sync calendar now'}
  </button>;
  return <div className={`calendar-sync${compact ? ' compact-sync' : ''}`}>
    {compact ? <div className="sync-row">{message}{action}</div> : <>{message}{action}</>}
    {sync.error && !sync.busy && <p className="error" role="alert">{sync.error}</p>}
  </div>;
}

function eventVersion(data: string | null) {
  if (data === null) return { title: 'Event absent' };
  try {
    const root = new ICAL.Component(ICAL.parse(data));
    const event = root.getFirstSubcomponent('vevent');
    const title = event?.getFirstPropertyValue('summary');
    const location = event?.getFirstPropertyValue('location');
    const start = event?.getFirstPropertyValue('dtstart');
    const end = event?.getFirstPropertyValue('dtend');
    const zone = event?.getFirstProperty('dtstart')?.getParameter('tzid');
    const format = (time: InstanceType<typeof ICAL.Time>) => {
      const [date, clock] = time.toString().split('T');
      return clock ? `${date} ${formatTime(clock)}` : date;
    };
    const when = start instanceof ICAL.Time &&
      [format(start), end instanceof ICAL.Time ? format(end) : null].filter(Boolean).join(' → ');
    return {
      title: typeof title === 'string' && title ? title : 'Untitled event',
      when: when && typeof zone === 'string' ? `${when} · ${zone}` : when,
      location: typeof location === 'string' ? location : undefined,
    };
  } catch { return { title: 'Event details' }; }
}

function ConflictVersion({ label, data, absent }: { label: string; data: string | null; absent?: string }) {
  const version = eventVersion(data);
  return <section className="calendar-conflict-version">
    <h4>{label}</h4>
    <p>{data === null && absent ? absent : version.title}</p>
    {version.when && <p>{version.when}</p>}
    {version.location && <p>{version.location}</p>}
    {data !== null && <details><summary>Full event data</summary><pre>{data}</pre></details>}
  </section>;
}

export function CalendarConflicts({ account, sync }: { account: CalendarAccount; sync: CalendarSync }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const conflicts = sync.cache.changes.flatMap((change) => change.conflict ? [{ ...change, conflict: change.conflict }] : []);
  if (!conflicts.length) return null;

  async function resolve(url: string, id: string, choice: 'server' | 'device') {
    setBusy(true);
    setProblem('');
    try { await sync.resolve(url, id, choice); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'Could not resolve this conflict.'); }
    finally { setBusy(false); }
  }

  return <>
    <button className="text-button calendar-conflict-trigger" type="button" aria-haspopup="dialog"
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        dialog.current?.showModal();
      }}>
      Review {conflicts.length === 1 ? '1 conflict' : `${conflicts.length} conflicts`}
    </button>
    <dialog ref={dialog} aria-labelledby={heading} className="calendar-dialog calendar-conflicts">
    <h2 id={heading}>Calendar conflicts</h2>
    {problem && <p className="error" role="alert">{problem}</p>}
    {conflicts.map(({ url, calendar, data, base, conflict }) => {
      const collection = account.calendars.find((item) => item.url === calendar);
      const server = conflict.server?.data ?? null;
      const writeProblem = !collection?.visible ? 'Show this calendar in Settings before keeping the device version.'
        : !canWriteCalendar(collection) ? 'This calendar is read-only. Check its access in Settings.'
        : conflict.server && !conflict.server.etag ? 'The server version could not be verified. Sync the calendar and try again.' : '';
      return <details key={conflict.id}>
        <summary>{collection?.name ?? 'Calendar'} · {eventVersion(data ?? base?.data ?? server).title}</summary>
        <ConflictVersion label="This device" data={data} />
        <ConflictVersion label="Server" data={server} absent="Deleted or missing on the server" />
        {base && <details><summary>Last common version</summary><ConflictVersion label="Base event" data={base.data} /></details>}
        {writeProblem && <p role="status" id={`keep-device-${conflict.id}`}>{writeProblem}</p>}
        <div className="record-controls">
          {writeProblem && <button type="button" className="text-button" disabled={busy || sync.busy} onClick={sync.sync}>Sync calendar now</button>}
          <button type="button" className="text-button" disabled={busy || !!writeProblem}
            aria-describedby={writeProblem ? `keep-device-${conflict.id}` : undefined}
            onClick={() => void resolve(url, conflict.id, 'device')}>Keep this device</button>
          <button type="button" className="text-button" disabled={busy}
            onClick={() => void resolve(url, conflict.id, 'server')}>{server ? 'Keep server' : 'Accept deletion'}</button>
        </div>
      </details>;
    })}
    <footer className="calendar-conflicts-footer">
      <button type="button" className="text-button" data-android-back onClick={() => dialog.current?.close()}>Close review</button>
    </footer>
    </dialog>
  </>;
}
