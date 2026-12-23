// SPDX-License-Identifier: MIT
import { useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { formatTime, parseTime, useTimeFormat } from './timeFormat.ts';

/** A typed time in the chosen format. The time field of the system follows the system format instead. */
export function TimeInput({ value, onChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string; onChange: (time: string) => void;
}) {
  const format = useTimeFormat();
  const [typing, setTyping] = useState<{ text: string; near: string }>();
  return <input {...props} type="text" required autoComplete="off" value={typing?.text ?? (value && formatTime(value, format))}
    onChange={({ currentTarget }) => {
      const text = currentTarget.value;
      const near = typing?.near ?? value;
      const time = parseTime(text, format === '12' ? near : undefined);
      currentTarget.setCustomValidity(time || !text ? '' : format === '24' ? 'Enter a time, such as 13:35.' : 'Enter a time, such as 1:35 PM.');
      setTyping({ text, near });
      // Report each valid time while typing, so Enter saves what the field shows.
      if (time && time !== value.slice(0, 5)) onChange(time);
    }}
    onBlur={() => { if (typing && parseTime(typing.text)) setTyping(undefined); }} />;
}
