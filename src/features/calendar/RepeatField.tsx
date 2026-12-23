// SPDX-License-Identifier: MIT
import { Select } from '../../design/Select.tsx';
import { calendarWallTime } from '../../calendar/events.ts';
import { useWeekStart, weekDayOrder } from '../../calendar/weekStart.ts';

const frequencies = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' };
const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ordinals = ['first', 'second', 'third', 'fourth', 'fifth'];
const monthlyWeekday = /^([1-5]|-1)(SU|MO|TU|WE|TH|FR|SA)$/u;

function readRule(value: string) {
  const entries = value ? value.split(';').map((part) => part.split('=')) : [];
  const fields: Record<string, string> = Object.fromEntries(entries);
  const { FREQ, INTERVAL, BYDAY, BYMONTHDAY, COUNT, UNTIL } = fields;
  const supported = !value || (
    Object.hasOwn(frequencies, FREQ) && Object.keys(fields).length === entries.length &&
    entries.every(([key, , extra]) => extra === undefined &&
      ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'COUNT', 'UNTIL'].includes(key)) &&
    (!INTERVAL || /^[1-9]\d*$/u.test(INTERVAL)) &&
    (!COUNT || /^[1-9]\d*$/u.test(COUNT)) && !(COUNT && UNTIL) &&
    (!UNTIL || /^\d{8}(?:T\d{6}Z?)?$/u.test(UNTIL)) &&
    (!BYMONTHDAY || (FREQ === 'MONTHLY' && BYMONTHDAY === '-1' && !BYDAY)) &&
    (!BYDAY || (FREQ === 'WEEKLY' && BYDAY.split(',').every((day) => weekdays.includes(day))) ||
      (FREQ === 'MONTHLY' && monthlyWeekday.test(BYDAY)))
  );
  return supported ? fields : undefined;
}

function endDate(until: string | undefined, zone: string) {
  if (!until) return '';
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/u.exec(until);
  const date = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`;
  if (!match?.[4] || !zone || zone === 'floating') return date;
  const instant = new Date(`${date}T${match[4]}:${match[5]}:${match[6]}Z`);
  return Number.isFinite(instant.getTime()) ? calendarWallTime(instant, zone).slice(0, 10) : date;
}

function monthlyLabel(rule: string) {
  const match = monthlyWeekday.exec(rule);
  if (!match) return rule;
  const ordinal = match[1] === '-1' ? 'last' : ordinals[Number(match[1]) - 1];
  return `${ordinal} ${weekdayNames[weekdays.indexOf(match[2])]}`;
}

export function RepeatField({ value, date, zone, onChange }: {
  value: string; date: string; zone: string; onChange: (value: string) => void;
}) {
  const fields = readRule(value);
  const firstDay = useWeekStart();
  const frequency = fields ? fields.FREQ ?? '' : 'existing';
  const start = new Date(`${date}T00:00:00Z`);
  const startDay = weekdays[start.getUTCDay()] ?? 'MO';
  const ordinal = Math.ceil((start.getUTCDate() || 1) / 7);
  const week = fields?.BYDAY?.split(',') ?? [startDay];
  const byDay = fields?.BYDAY ?? '';
  const monthly = fields?.BYMONTHDAY ?? byDay;
  const monthlyOptions = [...new Set([`${ordinal}${startDay}`, `-1${startDay}`, ...(byDay ? [byDay] : [])])];
  const ends = fields?.COUNT ? 'count' : fields?.UNTIL ? 'date' : 'never';

  function update(patch: Record<string, string>) {
    const next = { ...fields, ...patch };
    onChange(Object.entries(next).filter(([, property]) => property)
      .map(([key, property]) => `${key}=${property}`).join(';'));
  }

  return <>
    <div className="calendar-fields">
      <label>Repeat<Select label="Repeat" value={frequency} onChange={(chosen) => {
        if (chosen) update({ FREQ: chosen, BYDAY: '', BYMONTHDAY: '' });
        else onChange('');
      }}>
        <option value="">Does not repeat</option>
        {Object.entries(frequencies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        {!fields && <option value="existing">Existing recurrence rule</option>}
      </Select></label>
      {fields?.FREQ && <label>Repeat every<input type="number" min="1" step="1" required
        key={frequency} defaultValue={fields.INTERVAL ?? '1'} onChange={(event) => {
          if (event.currentTarget.validity.valid) update({ INTERVAL: event.currentTarget.value });
        }} /></label>}
    </div>
    {frequency === 'WEEKLY' && <fieldset className="calendar-reminder-fields">
      <legend>Repeat on</legend>
      <div className="calendar-weekdays">
        {weekDayOrder(firstDay).map((index) => {
          const day = weekdays[index];
          return <label className="confirmation" key={day}>
            <input type="checkbox" checked={week.includes(day)} disabled={week.length === 1 && week.includes(day)}
              onChange={(event) => {
                const next = event.currentTarget.checked ? [...week, day] : week.filter((item) => item !== day);
                update({ BYDAY: weekdays.filter((item) => next.includes(item)).join(',') });
              }} />
            {weekdayNames[index].slice(0, 3)}
          </label>;
        })}
      </div>
    </fieldset>}
    {frequency === 'MONTHLY' && <label>Repeat on<Select label="Repeat on" value={monthly} onChange={(choice) => {
      update({ BYDAY: choice === '-1' ? '' : choice, BYMONTHDAY: choice === '-1' ? choice : '' });
    }}>
      <option value="">Same day of the month</option>
      {monthlyOptions.map((option) => <option key={option} value={option}>The {monthlyLabel(option)}</option>)}
      <option value="-1">Last day of the month</option>
    </Select></label>}
    {fields?.FREQ && <div className="calendar-fields">
      <label>Ends<Select label="Ends" value={ends} onChange={(choice) => update({
        COUNT: choice === 'count' ? '10' : '', UNTIL: choice === 'date' ? date.replaceAll('-', '') : '',
      })}>
        <option value="never">Never</option><option value="date">On a date</option><option value="count">After a number of events</option>
      </Select></label>
      {ends === 'date' && <label>Last date<input type="date" min={date} required
        defaultValue={endDate(fields.UNTIL, zone)} onChange={(event) => {
          if (event.currentTarget.validity.valid) update({ UNTIL: event.currentTarget.value.replaceAll('-', '') });
        }} /></label>}
      {ends === 'count' && <label>Number of events<input type="number" min="1" step="1" required
        defaultValue={fields.COUNT} onChange={(event) => {
          if (event.currentTarget.validity.valid) update({ COUNT: event.currentTarget.value });
        }} /></label>}
    </div>}
  </>;
}
