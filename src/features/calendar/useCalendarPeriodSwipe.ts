// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent, RefObject } from 'react';

const directionThreshold = 12;
const horizontalBias = 1.5;
/** Pixels per millisecond above which a release counts as a flick, whatever distance it covered. */
const flick = 0.3;
/** Stiffness of the settling motion, per millisecond. It stops without a bounce. */
const pull = 0.018;
type Mode = 'day' | 'week' | 'month';
type Swipe = { id: number; x: number; y: number; from: number; mode: Mode; sliding: boolean; moved: boolean; trail: [time: number, x: number][] };

const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function devicePixel(x: number) {
  const scale = window.devicePixelRatio || 1;
  return Math.round(x * scale) / scale;
}

/** Where a release goes: 1 for the next period, -1 for the previous one, 0 back to the current one. */
export function releasedPeriod(offset: number, speed: number, width: number): -1 | 0 | 1 {
  if (!offset) return 0;
  const leaves = Math.abs(speed) > flick ? Math.sign(speed) === Math.sign(offset) : Math.abs(offset) > width / 2;
  return leaves ? offset < 0 ? 1 : -1 : 0;
}

/** Evaluate the critically damped spring at elapsed time so a delayed frame still catches up. */
export function settlingOffset(from: number, speed: number, elapsed: number): number | undefined {
  // A fast flick close to the edge must not carry the track past the selected page.
  const tangent = Math.sign(from) * Math.max(0, Math.sign(from) * speed + pull * Math.abs(from));
  const decay = Math.exp(-pull * elapsed);
  const x = (from + tangent * elapsed) * decay;
  const velocity = (speed - pull * tangent * elapsed) * decay;
  if (Math.abs(x) < 0.5 && Math.abs(velocity) < 0.02) return undefined;
  return x;
}

/**
 * The current period and its two neighbors sit side by side in `pages`, and follow the finger.
 * A period changes as soon as the finger lifts, and the motion continues from where the pages are.
 */
export function useCalendarPeriodSwipe(
  dialog: RefObject<HTMLDialogElement | null>,
  mode: Mode | undefined, period: string, navigate: (amount: number) => void, isTouchRescheduling: () => boolean,
) {
  const pages = useRef<HTMLDivElement>(null);
  const swipe = useRef<Swipe>(undefined);
  const suppressClick = useRef(false);
  const offset = useRef(0);
  const frame = useRef(0);
  const shown = useRef(period);
  const leaving = useRef<{ amount: number; speed: number }>(undefined);
  const ownsTouch = useEffectEvent(isTouchRescheduling);

  // The next page starts one gap after the current one.
  const step = () => pages.current ? pages.current.getBoundingClientRect().width + (parseFloat(getComputedStyle(pages.current).columnGap) || 0) : 0;

  function place(x: number) {
    offset.current = x;
    // Keep the gesture precise, but paint text on whole device pixels.
    const painted = devicePixel(x);
    if (pages.current) pages.current.style.transform = painted ? `translate3d(${painted}px, 0, 0)` : '';
  }

  function settle(speed: number) {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!offset.current || reducedMotion()) { place(0); return; }
    const from = offset.current;
    const started = performance.now();
    const move = (now: number) => {
      const x = settlingOffset(from, speed, Math.max(0, now - started));
      place(x ?? 0);
      frame.current = x === undefined ? 0 : requestAnimationFrame(move);
    };
    frame.current = requestAnimationFrame(move);
  }

  /** The neighbors open at the same hours as the week on screen. */
  function alignHours() {
    const hours = [...pages.current?.querySelectorAll<HTMLElement>('.calendar-week-hours') ?? []];
    const current = hours.find((element) => !element.closest('[inert]'));
    if (current) for (const element of hours) if (element !== current) element.scrollTop = current.scrollTop;
  }

  function slide(amount: number, speed = 0) {
    leaving.current = { amount, speed };
    navigate(amount);
  }

  useLayoutEffect(() => {
    if (shown.current === period) return;
    shown.current = period;
    const change = leaving.current;
    leaving.current = undefined;
    const width = step();
    // The page that was current is now a neighbor: keep it where the eye left it.
    place(change ? Math.max(-width, Math.min(width, devicePixel(offset.current) + change.amount * width)) : 0);
    settle(change?.speed ?? 0);
  });

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    const surface = dialog.current;
    if (!mode || !surface) return;
    // Register before the touch starts so a long press can claim its first movement.
    const keepDrag = (event: TouchEvent) => {
      if (event.cancelable && ownsTouch()) event.preventDefault();
    };
    surface.addEventListener('touchmove', keepDrag, { passive: false });
    return () => surface.removeEventListener('touchmove', keepDrag);
  }, [dialog, mode]);

  function track(event: PointerEvent<HTMLDialogElement>) {
    const start = swipe.current;
    if (!start || event.pointerId !== start.id) return;
    if (start.mode !== mode || isTouchRescheduling()) {
      swipe.current = undefined;
      settle(0);
      return;
    }

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.sliding) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < directionThreshold) return;
      if (Math.abs(dx) < horizontalBias * Math.abs(dy)) {
        swipe.current = undefined;
        return;
      }
      start.sliding = true;
      // Discard only the direction threshold, including when Android batches moves.
      start.x += Math.sign(dx) * directionThreshold;
      alignHours();
    }
    start.trail = [...start.trail.filter(([time]) => event.timeStamp - time < 100), [event.timeStamp, event.clientX]];
    const width = step();
    const x = Math.max(-width, Math.min(width, start.from + event.clientX - start.x));
    if (x !== offset.current) { start.moved = true; place(x); }
    return start;
  }

  return {
    pages,
    slide: (amount: number) => { alignHours(); slide(amount); },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDialogElement>) {
        suppressClick.current = false;
        if (swipe.current) { swipe.current = undefined; settle(0); }
        if (!mode || event.pointerType !== 'touch' || !event.isPrimary || isTouchRescheduling()) return;
        const { target, currentTarget, pointerId, clientX, clientY, timeStamp } = event;
        if (!(target instanceof Element) || target.closest('dialog') !== currentTarget ||
            (target !== currentTarget && !target.closest('.calendar-pages'))) return;
        // A touch stops a page that is still moving, and does not open what is under it.
        const moving = !!frame.current;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        suppressClick.current = moving;
        swipe.current = { id: pointerId, x: clientX, y: clientY, from: offset.current, mode, sliding: moving, moved: false,
          trail: [[timeStamp, clientX]] };
      },
      onPointerMove(event: PointerEvent<HTMLDialogElement>) { track(event); },
      onPointerUp(event: PointerEvent<HTMLDialogElement>) {
        const start = track(event);
        if (!start) { if (event.pointerId === swipe.current?.id) swipe.current = undefined; return; }
        swipe.current = undefined;
        suppressClick.current = true;
        const [time, x] = start.trail[0];
        const speed = event.timeStamp > time ? (event.clientX - x) / (event.timeStamp - time) : 0;
        const amount = start.moved ? releasedPeriod(offset.current, speed, step()) : 0;
        if (amount) slide(amount, speed);
        else settle(speed);
      },
      onPointerCancel(event: PointerEvent<HTMLDialogElement>) {
        if (event.pointerId !== swipe.current?.id) return;
        swipe.current = undefined;
        settle(0);
      },
      onClickCapture(event: MouseEvent<HTMLDialogElement>) {
        if (!suppressClick.current || !event.detail) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
