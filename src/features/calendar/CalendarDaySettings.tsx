// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { holidayCalendar } from '../../calendar/days.ts';
import { saveWeekStart, useWeekStart, weekStarts } from '../../calendar/weekStart.ts';
import type { WeekStart } from '../../calendar/weekStart.ts';
import { openAndroidCalendarSettings, supportsAndroidCalendar } from '../../platform/androidCalendar.ts';
import { loadHolidays, saveContactBirthdays, saveHolidayColor, saveHolidayCountry, useCalendarDaySettings } from '../../platform/calendarDays.ts';
import { windowsDesktop } from '../../platform/windows.ts';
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

  return <div className={`calendar-day-settings${windowsDesktop ? ' desktop-calendar-days' : ''}`}>
    <label className="calendar-default-field">Start of the week
      <Select label="Start of the week" value={weekStart} onChange={(value) => {
        setProblem('');
        try { saveWeekStart(value as WeekStart); } catch (error) { fail(error); }
      }}>
        {Object.entries(weekStarts).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </Select>
    </label>
    <div className="calendar-holidays">
      <label className="calendar-default-field">Holidays
        <Select label="Holidays" value={country} busy={!data} disabled={!data} searchable={!windowsDesktop} onChange={(value) => {
          setProblem('');
          try { saveHolidayCountry(value); } catch (error) { fail(error); }
        }}>
          <option value="">Off</option>
          {countries.map(([code, { name }]) => <option key={code} value={code}>{name}</option>)}
        </Select>
      </label>
      {country && <div className="calendar-default-field">Color
        <CalendarColorSwatch name="Holidays" color={holidayColor ?? holidayCalendar.color} disabled={!data} onChange={changeHolidayColor} />
      </div>}
    </div>
    {country && holidayColor && <button type="button" className="text-button" aria-label="Reset color for Holidays"
      onClick={() => changeHolidayColor()}>Reset color</button>}
    {supportsAndroidCalendar() && <label className="calendar-choice">
      <input type="checkbox" checked={birthdays} disabled={busy} onChange={(event) => {
        const on = event.currentTarget.checked;
        setBusy(true);
        setProblem('');
        void saveContactBirthdays(on).catch(fail).finally(() => setBusy(false));
      }} />
      <span>Contact birthdays<small className="calendar-source-label">Names and dates stay on this phone.</small></span>
    </label>}
    {contactsBlocked && <div className="settings-line"><p>Allow access to contacts in Android Settings to show birthdays.</p>
      <button type="button" className="text-button" onClick={() => void openAndroidCalendarSettings().catch(fail)}>Open Android Settings</button></div>}
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
