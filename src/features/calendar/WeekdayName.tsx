// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from 'react';

const short = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const narrow = new Intl.DateTimeFormat(undefined, { weekday: 'narrow', timeZone: 'UTC' });
/** Room for the widest three letters, in text sizes. */
const shortWidth = 2.4;

/** Mon, or M when large text leaves no room for it. All seven columns have the same width, so they switch together. */
export function WeekdayName({ date }: { date: Date }) {
  const element = useRef<HTMLSpanElement>(null);
  const [tight, setTight] = useState(false);
  useLayoutEffect(() => {
    const cell = element.current;
    if (!cell) return;
    // CSS cannot compare them: Android's text size scales the computed font size and leaves em in container queries alone.
    const measure = () => setTight(cell.clientWidth > 0 && cell.clientWidth < shortWidth * parseFloat(getComputedStyle(cell).fontSize));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    return () => observer.disconnect();
  }, []);
  const name = short.format(date);
  return <span className="calendar-weekday-name" ref={element}>
    {tight ? <><span className="calendar-weekday-full">{name}</span><span aria-hidden>{narrow.format(date)}</span></> : name}
  </span>;
}
