// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import { minutesPerDay } from '../../calendar/layout.ts';
import { formatHour } from '../../design/timeFormat.ts';

const firstHour = 8;
export type AddAt = (date: string, time: string) => void;
export const hourTime = (hour: number) => `${String(Math.max(0, Math.min(23, hour))).padStart(2, '0')}:00`;

/** Opens the hours a third above the current time, or at 08:00 on days without it. */
export function showNow(hours: HTMLElement | null | undefined) {
  if (!hours) return;
  const line = hours.querySelector<HTMLElement>('.calendar-now');
  const first = hours.querySelectorAll<HTMLElement>('.calendar-week-times > span')[firstHour];
  hours.scrollTop = line ? line.offsetTop - hours.clientHeight / 3 : first?.offsetTop ?? 0;
}

export function useOpeningHours(period: string) {
  const hours = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = hours.current;
    if (!element) return;
    if (element.clientHeight) { showNow(element); return; }
    // The calendar opens after its first render, and nothing scrolls before that.
    const observer = new ResizeObserver(() => {
      if (!element.clientHeight) return;
      observer.disconnect();
      showNow(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [period]);
  return hours;
}

export function HourLabels() {
  return <div className="calendar-week-times" aria-hidden>{Array.from({ length: 24 }, (_, hour) => <span key={hour}>{formatHour(hour)}</span>)}</div>;
}

/** The current time across the hours. In Week, `column` is today and carries the strong part. */
export function NowLine({ now, column }: { now: Date; column?: number }) {
  return <div className="calendar-now" aria-hidden data-week={column === undefined ? undefined : ''}
    style={{ insetBlockStart: `${100 * (now.getHours() * 60 + now.getMinutes()) / minutesPerDay}%` }}>
    <span style={column === undefined ? undefined : { insetInlineStart: `${100 * column / 7}%`, inlineSize: `${100 / 7}%` }} />
  </div>;
}

/** A tap on an empty hour. Screen readers and the keyboard use New event. */
export function emptyHour(day: string, onAdd: AddAt) {
  return (event: MouseEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    const { top, height } = event.currentTarget.getBoundingClientRect();
    onAdd(day, hourTime(Math.floor(24 * (event.clientY - top) / height)));
  };
}
