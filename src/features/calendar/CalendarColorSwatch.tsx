// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from 'react';
import { calendarColorOverride } from '../../calendar/calendars.ts';

// @design-system FC-3247
export function CalendarColorSwatch({ name, color, disabled, onChange }: {
  name: string; color?: string; disabled?: boolean; onChange: (color: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const value = calendarColorOverride(color?.slice(0, 7)) ?? '#245caa';
  // The native change event commits the picker selection, unlike its live input events.
  const apply = useEffectEvent((event: Event) => {
    const element = event.currentTarget as HTMLInputElement;
    const choice = calendarColorOverride(element.value);
    element.value = value;
    if (choice && !disabled && choice !== value) onChange(choice);
  });
  useEffect(() => {
    const element = input.current;
    element?.addEventListener('change', apply);
    return () => { element?.removeEventListener('change', apply); };
  }, []);
  useEffect(() => { if (input.current) input.current.value = value; }, [value]);
  return <span className="calendar-color-swatch">
    <span aria-hidden style={{ backgroundColor: value }} />
    <input ref={input} type="color" aria-label={`Color for ${name}`} defaultValue={value} disabled={disabled} />
  </span>;
}
