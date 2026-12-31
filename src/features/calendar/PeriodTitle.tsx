// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { ChevronDown } from 'lucide-react';

/** The period on screen. A tap opens the device's date picker. A title that does not fit uses its short form. */
export function PeriodTitle({ as: Heading, id, ref, text, short, date, current, onDate }: {
  as: 'h2' | 'h3'; id?: string; ref?: Ref<HTMLHeadingElement>; text: string; short?: string; date: string; current?: boolean; onDate: (date: string) => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const full = useRef<HTMLSpanElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [pointer, setPointer] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || !short) return;
    const measure = () => { if (full.current) setNarrow(full.current.scrollWidth > element.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (full.current) observer.observe(full.current);
    return () => observer.disconnect();
  }, [text, short]);
  return <Heading className="calendar-title" id={id} ref={ref} tabIndex={-1} aria-current={current ? 'date' : undefined}>
    <span className="calendar-title-box" ref={box} data-narrow={(short && narrow) || undefined}>
      <span aria-live="polite">{short && narrow ? short : text}</span>
      <ChevronDown aria-hidden size={16} />
      {short && <span className="calendar-title-full" aria-hidden ref={full}>{text}<ChevronDown size={16} /></span>}
    </span>
    <input type="date" className="calendar-day-picker" aria-label="Go to date" value={date}
      data-pointer={pointer || undefined} onPointerDown={() => setPointer(true)}
      onKeyDown={() => setPointer(false)} onBlur={() => setPointer(false)}
      onChange={(event) => { if (event.currentTarget.value) onDate(event.currentTarget.value); }} />
  </Heading>;
}
