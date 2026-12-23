// SPDX-License-Identifier: MIT
import { useEffect, useRef } from 'react';

type Participant = { start: () => void; running: () => boolean };

declare global {
  interface Window { plainDoBackgroundSync?: (start: boolean) => boolean }
}

const participants = new Set<Participant>();

/**
 * Android asks for this from a scheduled job while PlainDo is in memory but not on screen.
 * It runs the same sync as an open PlainDo, so a collection never has two writers.
 * Returns whether something is still running.
 */
export function backgroundSync(start: boolean): boolean {
  if (start) for (const participant of participants) participant.start();
  return [...participants].some((participant) => participant.running());
}

export function addBackgroundSync(participant: Participant): () => void {
  participants.add(participant);
  if (typeof window !== 'undefined') window.plainDoBackgroundSync = backgroundSync;
  return () => { participants.delete(participant); };
}

/** Joins the background sync while the component is mounted. */
export function useBackgroundSync(active: boolean, start: () => void, running: () => boolean) {
  const latest = useRef({ start, running });
  latest.current = { start, running };
  useEffect(() => active ? addBackgroundSync({
    start: () => latest.current.start(), running: () => latest.current.running(),
  }) : undefined, [active]);
}
