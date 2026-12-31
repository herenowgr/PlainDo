// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import { watchCalendarRefresh } from './calendarRefresh.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import type { updateCalendarMoves } from '../../platform/calendarCacheStore.ts';
import type { CalendarMove } from '../../sync/caldav/moves.ts';
import { calendarMoveError, changeCalendarMoves, findCalendarMoveSide, queueCalendarMove, syncCalendarMoves } from '../../application/calendarMoves.ts';
import type { CalendarSource } from './CalendarContext.tsx';

export function useCalendarMoves(sources: CalendarSource[]) {
  const [pending, setPending] = useState<CalendarMove[]>();
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState('');
  const [stopping, setStopping] = useState<string>();
  const latest = useRef(sources);
  latest.current = sources;
  const sequence = useRef<Promise<unknown>>(Promise.resolve());
  const running = useRef(false);
  const runAgain = useRef(false);
  const findSide = (calendar: string, owner?: CalendarMove['origin']) => findCalendarMoveSide(latest.current, calendar, owner);
  const publish = (next: CalendarMove[]) =>
    setPending((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);

  function serialize<T>(task: () => Promise<T>) {
    const result = sequence.current.then(task);
    sequence.current = result.catch(() => undefined);
    return result;
  }

  const change = (edit: Parameters<typeof updateCalendarMoves>[0]) => changeCalendarMoves(edit, publish);

  function sync(repeat = false) {
    if (running.current) {
      runAgain.current ||= repeat;
      return;
    }
    running.current = true;
    void serialize(() => syncCalendarMoves(findSide, change, publish, () => setLoadError(''),
      (failures) => setProblems((current) => JSON.stringify(current) === JSON.stringify(failures) ? current : failures),
    )).catch((failure) => setLoadError(calendarMoveError(failure))).finally(() => {
      running.current = false;
      if (runAgain.current) {
        runAgain.current = false;
        sync();
      }
    });
  }

  const connections = sources.map(({ account }) => account?.revision).join('\n');
  useEffect(() => {
    const resume = () => { if (!document.hidden) sync(); };
    resume();
    const stopRefresh = watchCalendarRefresh(resume);
    const timer = window.setInterval(resume, 60_000);
    return () => {
      stopRefresh();
      window.clearInterval(timer);
    };
  }, [connections]);

  function move(event: CalendarOccurrence, draft: EventDraft) {
    return queueCalendarMove(event, draft, findSide, change, () => sync(true));
  }

  async function stop(id: string) {
    setStopping(id);
    try { await serialize(() => change((moves) => moves.filter((item) => item.id !== id))); }
    catch (failure) { setProblems((current) => ({ ...current, [id]: calendarMoveError(failure) })); }
    finally { setStopping(undefined); }
  }

  return { pending, problems, loadError, stopping, sync, move, stop };
}
