// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { birthdayCalendar, birthdayEvents, holidayCalendar, holidayEvents } from '../calendar/days.ts';
import type { ContactBirthday, HolidayData } from '../calendar/days.ts';
import { calendarColorOverride } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { supportsAndroidCalendar } from './androidCalendar.ts';

type State = { country: string; holidayColor?: string; birthdays: boolean; data?: HolidayData; contacts: ContactBirthday[]; contactsBlocked: boolean };
const countryKey = 'plaindo.holidays';
const holidayColorKey = 'plaindo.holidayColor';
const birthdaysKey = 'plaindo.contactBirthdays';
const listeners = new Set<() => void>();
const read = (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
let state: State | undefined;
let loading: Promise<void> | undefined;

const current = () => state ??= { country: read(countryKey), holidayColor: calendarColorOverride(read(holidayColorKey)),
  birthdays: supportsAndroidCalendar() && read(birthdaysKey) === 'on', contacts: [], contactsBlocked: false };
function update(patch: Partial<State>) {
  state = { ...current(), ...patch };
  for (const listener of listeners) listener();
}
const watch = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useCalendarDaySettings = () => useSyncExternalStore(watch, current);

export function loadHolidays() {
  return loading ??= import('../calendar/holidays.json').then(({ default: data }) => update({ data: data as unknown as HolidayData }))
    .catch((error: unknown) => { loading = undefined; throw error; });
}

export const readHolidayCountry = () => current().country;

/** The name of each country by its code. */
export async function holidayCountries(): Promise<Record<string, string>> {
  await loadHolidays();
  return Object.fromEntries(Object.entries(current().data?.countries ?? {}).map(([code, { name }]) => [code, name]));
}

export function saveHolidayCountry(country: string) {
  localStorage.setItem(countryKey, country);
  update({ country });
}

export function saveHolidayColor(color?: string) {
  const holidayColor = calendarColorOverride(color);
  if (color !== undefined && !holidayColor) throw new Error('Choose a valid holiday color.');
  if (holidayColor === undefined) localStorage.removeItem(holidayColorKey);
  else localStorage.setItem(holidayColorKey, holidayColor);
  update({ holidayColor });
}

async function contacts<T>(action: string) {
  try { return await invoke<T>('android_calendar_native', { payload: { action } }); }
  catch (error) { throw new Error(typeof error === 'string' ? error : 'Contacts are unavailable.'); }
}

/** Contacts stay in memory. PlainDo reads them again when it opens or returns to the screen. */
export async function refreshBirthdays() {
  if (!current().birthdays) return;
  const { allowed, birthdays } = await contacts<{ allowed: boolean; birthdays: ContactBirthday[] }>('birthdays');
  const { birthdays: on, contacts: shown, contactsBlocked } = current();
  if (on && (contactsBlocked === allowed || JSON.stringify(birthdays) !== JSON.stringify(shown))) update({ contacts: birthdays, contactsBlocked: !allowed });
}

export async function saveContactBirthdays(on: boolean) {
  if (on && !(await contacts<{ allowed: boolean }>('contactsPermission')).allowed) { update({ contactsBlocked: true }); return; }
  localStorage.setItem(birthdaysKey, on ? 'on' : 'off');
  update({ birthdays: on, contacts: [], contactsBlocked: false });
  await refreshBirthdays();
}

export function useCalendarDays(from: string, to: string, enabled: boolean) {
  const { country, data, birthdays, contacts } = useCalendarDaySettings();
  useEffect(() => { if (enabled && country) void loadHolidays().catch(() => undefined); }, [enabled, country]);
  return useMemo(() => {
    const holidays = country ? data?.countries[country] : undefined;
    return enabled ? [...holidays ? holidayEvents(holidays, from, to) : [], ...birthdays ? birthdayEvents(contacts, from, to) : []] : [];
  }, [enabled, country, data, birthdays, contacts, from, to]);
}

/** The connected calendars plus the ones PlainDo shows itself, for names and colors in a view. */
export function useShownCalendars(account: CalendarAccount): CalendarAccount {
  const { holidayColor } = useCalendarDaySettings();
  return useMemo(() => ({ ...account, calendars: [...account.calendars,
    holidayColor ? { ...holidayCalendar, colorOverride: holidayColor } : holidayCalendar, birthdayCalendar] }), [account, holidayColor]);
}
