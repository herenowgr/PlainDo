// SPDX-License-Identifier: MIT
import { Clock3 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { windowsDesktop } from '../platform/windows.ts';
import { ClockPicker } from './ClockPicker.tsx';
import { formatTime, parseTime, useTimeFormat } from './timeFormat.ts';

/** A typed time in the chosen format. The time field of the system follows the system format instead. */
export function TimeInput({ label, value, onChange, duration, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  label: string;
  value: string; onChange: (time: string) => void;
  duration?: (time: string) => string | undefined;
}) {
  const format = useTimeFormat();
  const generatedId = useId();
  const id = props.id ?? generatedId;
  const input = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [typing, setTyping] = useState<{ text: string; near: string }>();
  const textInput = <input {...props} id={id} ref={input} type="text" required autoComplete="off" value={typing?.text ?? (value && formatTime(value, format))}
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
  if (!windowsDesktop) return <label>{label}{textInput}</label>;
  return <div className="time-input-field">
    <label htmlFor={id}>{label}</label>
    <span className="time-input-with-clock">
      {textInput}
      <button className="clock-trigger" type="button" aria-label={`Choose ${label.toLowerCase()}`}
        aria-haspopup="dialog" aria-expanded={choosing} disabled={props.disabled || props.readOnly} onClick={() => setChoosing(true)}>
        <Clock3 size={16} aria-hidden />
      </button>
      {choosing && createPortal(<ClockPicker label={label} value={value} duration={duration} onCancel={() => setChoosing(false)}
        onPick={(time) => {
          setChoosing(false);
          input.current?.setCustomValidity('');
          setTyping(undefined);
          if (time !== value.slice(0, 5)) onChange(time);
        }} />, document.body)}
    </span>
  </div>;
}
