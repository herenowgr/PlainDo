// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { CompactDialog } from './CompactDialog.tsx';
import { useTimeFormat } from './timeFormat.ts';
import './clock-picker.css';

const pad = (value: number) => String(value).padStart(2, '0');
const dialValues = Array.from({ length: 12 }, (_, index) => index);

export function ClockPicker({ label, value, duration, onPick, onCancel }: {
  label: string;
  value: string;
  duration?: (time: string) => string | undefined;
  onPick: (time: string) => void;
  onCancel: () => void;
}) {
  const format = useTimeFormat();
  const [hour, setHour] = useState(Number(value.slice(0, 2)) || 0);
  const [minute, setMinute] = useState(Number(value.slice(3, 5)) || 0);
  const [step, setStep] = useState<'hour' | 'minute'>('hour');
  const minuteButton = useRef<HTMLButtonElement>(null);
  const choosingHours = step === 'hour';
  const period = hour < 12 ? 0 : 12;
  const innerHour = choosingHours && format === '24' && (hour === 0 || hour > 12);
  const selected = choosingHours ? hour : minute;
  const digits = choosingHours
    ? [...dialValues.map((slot) => format === '12' ? period + slot : slot || 12),
      ...format === '24' ? dialValues.map((slot) => slot ? 12 + slot : 0) : []]
    : dialValues.map((slot) => slot * 5);
  const time = `${pad(hour)}:${pad(minute)}`;
  const elapsed = duration?.(time);

  function chooseHour(next: number) {
    setHour(next);
    setStep('minute');
    minuteButton.current?.focus();
  }

  function nudge(event: KeyboardEvent, part: 'hour' | 'minute') {
    const change = ['ArrowUp', 'ArrowRight'].includes(event.key) ? 1 :
      ['ArrowDown', 'ArrowLeft'].includes(event.key) ? -1 : 0;
    if (!change) return;
    event.preventDefault();
    setStep(part);
    if (part === 'hour') setHour((hour + change + 24) % 24);
    else setMinute((minute + change + 60) % 60);
  }

  return <CompactDialog title={label} onCancel={onCancel}>
    <div className="clock-picker">
      <div className="clock-digits">
        <button type="button" aria-label="Hours" aria-pressed={choosingHours} autoFocus onClick={() => setStep('hour')}
          onKeyDown={(event) => nudge(event, 'hour')}>{pad(format === '12' ? hour % 12 || 12 : hour)}</button>
        <span aria-hidden>:</span>
        <button ref={minuteButton} type="button" aria-label="Minutes" aria-pressed={!choosingHours} onClick={() => setStep('minute')}
          onKeyDown={(event) => nudge(event, 'minute')}>{pad(minute)}</button>
        {format === '12' && <div className="clock-period">
          {[0, 12].map((half) => <button key={half} type="button" aria-pressed={period === half}
            onClick={() => setHour(hour % 12 + half)}>{half ? 'PM' : 'AM'}</button>)}
        </div>}
      </div>
      {duration && <p className="quiet-text" aria-live="polite">
        {elapsed ? `Duration · ${elapsed}` : 'Choose a time after the start'}
      </p>}
      <div className="clock-face" role="group" aria-label={choosingHours ? 'Hour dial' : 'Minute dial'} onClick={(event) => {
        if (choosingHours || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const angle = Math.atan2(event.clientX - bounds.left - bounds.width / 2, bounds.top + bounds.height / 2 - event.clientY);
        setMinute((Math.round(angle * 30 / Math.PI) + 60) % 60);
      }}>
        <span className="clock-hand" aria-hidden
          style={{ height: innerHour ? '28%' : '41%', transform: `rotate(${choosingHours ? hour % 12 * 30 : minute * 6}deg)` }} />
        <span className="clock-centre" aria-hidden />
        {digits.map((digit, index) => {
          const angle = index % 12 * Math.PI / 6;
          const radius = index < 12 ? 41 : 28;
          return <button key={digit} type="button" tabIndex={-1}
            aria-label={`${choosingHours && format === '12' ? digit % 12 || 12 : pad(digit)} ${choosingHours ? 'hours' : 'minutes'}`}
            aria-pressed={digit === selected}
            style={{ left: `${50 + Math.sin(angle) * radius}%`, top: `${50 - Math.cos(angle) * radius}%` }}
            onClick={() => choosingHours ? chooseHour(digit) : setMinute(digit)}>
            {pad(choosingHours && format === '12' ? digit % 12 || 12 : digit)}
          </button>;
        })}
      </div>
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
        <button type="button" className="primary" onClick={() => onPick(time)}>OK</button>
      </div>
    </div>
  </CompactDialog>;
}
