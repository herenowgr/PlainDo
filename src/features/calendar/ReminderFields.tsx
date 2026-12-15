// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useRef, useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { calendarReminderMinutes, maximumCalendarReminderMinutes } from '../../calendar/events.ts';

const presets = [['0', 'At start'], ['5', '5 minutes before'], ['10', '10 minutes before'],
  ['30', '30 minutes before'], ['60', '1 hour before']] as const;
const units = { minutes: 1, hours: 60, days: 1440 };
type Unit = keyof typeof units;

function ReminderRow({ id, value, label, onChange }: { id: number; value: string; label: string; onChange: (value: string) => void }) {
  const [custom, setCustom] = useState(!!value && value !== 'existing' && !presets.some(([preset]) => preset === value));
  const [unit, setUnit] = useState<Unit>('minutes');
  const [amount, setAmount] = useState(value === 'existing' ? '' : value);
  const max = Math.floor(maximumCalendarReminderMinutes / units[unit]);
  function customValue(next: string, selectedUnit: Unit) {
    const number = Number(next);
    onChange(Number.isSafeInteger(number) && number > 0 ? String(number * units[selectedUnit]) : 'custom');
  }
  return <div className="calendar-reminder-row" data-reminder-row={id}>
    <label>{label}<Select label={label} value={custom ? 'custom' : value} onChange={(choice) => {
      setCustom(choice === 'custom');
      if (choice === 'custom') customValue(amount, unit);
      else onChange(choice);
    }}>
      <option value="">No reminder</option>
      {presets.map(([minutes, text]) => <option key={minutes} value={minutes}>{text}</option>)}
      <option value="custom">Custom</option>
      {value === 'existing' && <option value="existing">Existing reminders</option>}
    </Select></label>
    {custom && <div className="calendar-fields">
      <label>Amount<input type="number" min="1" max={max} step="1" required value={amount} onChange={(event) => {
        setAmount(event.currentTarget.value);
        customValue(event.currentTarget.value, unit);
      }} /></label>
      <label>Unit<Select label="Unit" value={unit} onChange={(choice) => {
        const selected = choice as Unit;
        setUnit(selected);
        customValue(amount, selected);
      }}>
        <option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option>
      </Select></label>
    </div>}
  </div>;
}

export function ReminderFields({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [rows, setRows] = useState(() => (value ? value.split(',') : ['']).map((item, id) => ({ id, value: item })));
  const [nextId, setNextId] = useState(rows.length);
  const fields = useRef<HTMLFieldSetElement>(null);
  function apply(next: typeof rows) {
    setRows(next);
    onChange(next.map((row) => row.value).join(','));
  }
  function focusReminder(id: number) {
    requestAnimationFrame(() => fields.current?.querySelector(`[data-reminder-row="${id}"]`)
      ?.querySelector<HTMLElement>('select, .select-trigger')?.focus());
  }
  return <fieldset className="calendar-reminder-fields" ref={fields}>
    <legend>Reminders</legend>
    {rows.map((row, index) => <ReminderRow key={row.id} id={row.id} value={row.value}
      label={rows.length === 1 ? 'Reminder' : `Reminder ${index + 1}`}
      onChange={(selected) => {
        if (!selected && rows.length > 1) {
          const remaining = rows.filter(({ id }) => id !== row.id);
          apply(remaining);
          focusReminder(remaining[Math.min(index, remaining.length - 1)].id);
        } else apply(rows.map((item) => item.id === row.id ? { ...item, value: selected } : item));
      }} />)}
    {rows.length < 3 && value && value !== 'existing' && !value.includes('custom') && <button type="button" className="text-button"
      onClick={() => {
        const chosen = calendarReminderMinutes(value);
        const next = presets.find(([minutes]) => !chosen.includes(Number(minutes)))![0];
        apply([...rows, { id: nextId, value: next }]);
        setNextId(nextId + 1);
        focusReminder(nextId);
      }}>Add reminder</button>}
  </fieldset>;
}
