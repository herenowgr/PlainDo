// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { SettingsRow } from '../../design/SettingsRow.tsx';
import { holidayCalendar } from '../../calendar/days.ts';
import { saveWeekStart, useWeekStart, weekStarts } from '../../calendar/weekStart.ts';
import type { WeekStart } from '../../calendar/weekStart.ts';
import { openAndroidCalendarSettings, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { loadHolidays, saveContactBirthdays, saveHolidayColor, saveHolidayCountry, useCalendarDaySettings } from '../../platform/calendarDays.ts';
import { isDesktop } from '../../platform/windows.ts';
import { CalendarColorSwatch } from './CalendarColorSwatch.tsx';

export function CalendarDaySettings() {
  const { country, holidayColor, birthdays, data, contactsBlocked } = useCalendarDaySettings();
  const weekStart = useWeekStart();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const fail = (error: unknown) => setProblem(error instanceof Error ? error.message : 'The setting could not be saved.');
  function changeHolidayColor(color?: string) {
    setProblem('');
    try { saveHolidayColor(color); } catch (error) { fail(error); }
  }
  useEffect(() => { void loadHolidays().catch(() => setProblem('Holidays could not be opened.')); }, []);
  const countries = Object.entries(data?.countries ?? {}).sort(([, a], [, b]) => a.name.localeCompare(b.name, 'en'));

  return <div className="calendar-day-settings">
    <Select label="Start of the week" value={weekStart} rowValue={weekStarts[weekStart]} onChange={(value) => {
      setProblem('');
      try { saveWeekStart(value as WeekStart); } catch (error) { fail(error); }
    }}>
      {Object.entries(weekStarts).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </Select>
    <Select label="Holidays" value={country} rowValue={data?.countries[country]?.name ?? 'Off'}
      busy={!data} disabled={!data} searchable={!isDesktop} onChange={(value) => {
        setProblem('');
        try { saveHolidayCountry(value); } catch (error) { fail(error); }
      }}>
      <option value="">Off</option>
      {countries.map(([code, { name }]) => <option key={code} value={code}>{name}</option>)}
    </Select>
    {country && <SettingsRow label="Holiday color">
      <span className="record-controls">
        {holidayColor && <button type="button" className="text-button" aria-label="Reset color for Holidays"
          onClick={() => changeHolidayColor()}>Reset color</button>}
        <CalendarColorSwatch name="Holidays" color={holidayColor ?? holidayCalendar.color} disabled={!data} onChange={changeHolidayColor} />
      </span>
    </SettingsRow>}
    {supportsAndroidCalendar() && <label>
      <SettingsRow label={<>Contact birthdays<small className="calendar-source-label">Names and dates stay on this phone.</small></>}>
        <input type="checkbox" role="switch" checked={birthdays} disabled={busy} onChange={(event) => {
          const on = event.currentTarget.checked;
          setBusy(true);
          setProblem('');
          void saveContactBirthdays(on).catch(fail).finally(() => setBusy(false));
        }} />
      </SettingsRow>
    </label>}
    {contactsBlocked && <div className="settings-line"><p>Allow access to contacts in Android Settings to show birthdays.</p>
      <button type="button" className="text-button" onClick={() => void openAndroidCalendarSettings().catch(fail)}>Open Android Settings</button></div>}
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
