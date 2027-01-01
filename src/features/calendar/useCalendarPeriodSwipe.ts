// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { MouseEvent, PointerEvent, RefObject } from 'react';

const directionThreshold = 12;
const horizontalBias = 1.5;
/** Pixels per millisecond above which a release counts as a flick, whatever distance it covered. */
const flick = 0.3;
/** Stiffness of the settling motion, per millisecond. It stops without a bounce. */
const pull = 0.018;
type Mode = 'day' | 'week' | 'month';
type Swipe = { id: number; x: number; y: number; from: number; width: number; mode: Mode; sliding: boolean; moved: boolean; trail: [time: number, x: number][] };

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
 * Settle the existing pages before React expands the next range of events.
 */
export function useCalendarPeriodSwipe(
  dialog: RefObject<HTMLDialogElement | null>,
  mode: Mode | undefined, period: string, navigate: (amount: number) => void, isTouchRescheduling: () => boolean,
) {
  const pages = useRef<HTMLDivElement>(null);
  const swipe = useRef<Swipe>(undefined);
  const suppressClick = useRef(false);
  const offset = useRef(0);
  const motion = useRef<{ frame: number; amount: number }>(undefined);
  const ownsTouch = useEffectEvent(isTouchRescheduling);

  // The next page starts one gap after the current one.
  const step = () => pages.current ? pages.current.getBoundingClientRect().width + (parseFloat(getComputedStyle(pages.current).columnGap) || 0) : 0;

  function place(x: number) {
    offset.current = x;
    if (pages.current) pages.current.style.transform = x ? `translate3d(${devicePixel(x)}px, 0, 0)` : '';
  }

  function stopMotion() {
    if (motion.current) cancelAnimationFrame(motion.current.frame);
    motion.current = undefined;
  }

  function takeOver(width: number) {
    if (!motion.current || !pages.current) return false;
    const { amount } = motion.current;
    const x = devicePixel(offset.current);
    stopMotion();
    // Keep the page already selected by the previous flick under the finger.
    if (amount) flushSync(() => navigate(amount));
    place(x + amount * width);
    return true;
  }

  function settle(speed: number, amount = 0, width = 0) {
    const target = -amount * width;
    const from = offset.current - target;
    const started = performance.now();
    const move = (now: number) => {
      const x = settlingOffset(from, speed, Math.max(0, now - started));
      place(target + (x ?? 0));
      if (x === undefined) {
        motion.current = undefined;
        if (amount) navigate(amount);
      } else motion.current = { frame: requestAnimationFrame(move), amount };
    };
    if (!from || reducedMotion()) {
      place(0);
      if (amount) navigate(amount);
    } else motion.current = { frame: requestAnimationFrame(move), amount };
  }

  /** The neighbors open at the same hours as the week on screen. */
  function alignHours() {
    const hours = [...pages.current?.querySelectorAll<HTMLElement>('.calendar-week-hours') ?? []];
    const current = hours.find((element) => !element.closest('[inert]'));
    if (current) for (const element of hours) if (element !== current) element.scrollTop = current.scrollTop;
  }

  useLayoutEffect(() => {
    place(0);
    swipe.current = undefined;
    return stopMotion;
  }, [mode, period]);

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
    const { width } = start;
    const x = Math.max(-width, Math.min(width, start.from + event.clientX - start.x));
    if (x !== offset.current) { start.moved = true; place(x); }
    return start;
  }

  return {
    pages,
    slide: (amount: number) => {
      const width = step();
      takeOver(width);
      alignHours();
      settle(0, amount, width);
    },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDialogElement>) {
        suppressClick.current = false;
        if (swipe.current) { swipe.current = undefined; settle(0); }
        if (!mode || event.pointerType !== 'touch' || !event.isPrimary || isTouchRescheduling()) return;
        const { target, currentTarget, pointerId, clientX, clientY, timeStamp } = event;
        if (!(target instanceof Element) || target.closest('dialog') !== currentTarget ||
            (target !== currentTarget && !target.closest('.calendar-pages'))) return;
        // A touch stops a page that is still moving, and does not open what is under it.
        const width = step();
        const moving = takeOver(width);
        suppressClick.current = moving;
        swipe.current = { id: pointerId, x: clientX, y: clientY, from: offset.current, width, mode, sliding: moving, moved: false,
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
        const amount = start.moved ? releasedPeriod(offset.current, speed, start.width) : 0;
        settle(speed, amount, start.width);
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
