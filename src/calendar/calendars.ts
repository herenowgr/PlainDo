// SPDX-License-Identifier: MIT
import { calendarCollectionKey, calendarDisplayColor as providerDisplayColor, mergeDiscoveredCalendars as mergeCoreCalendars } from '@plaindo/dav-core/calendars';
import type { CalendarAccount as CoreAccount, CalendarCollection as CoreCollection, CalendarSettings as CoreSettings } from '@plaindo/dav-core/calendars';

export * from '@plaindo/dav-core/calendars';

export type CalendarCollection = CoreCollection & { colorOverride?: string };
export type CalendarSettings = Omit<CoreSettings, 'calendars'> & { calendars: CalendarCollection[] };
export type CalendarAccount = Omit<CoreAccount, 'calendars'> & { calendars: CalendarCollection[] };

export function calendarColorOverride(value?: string) {
  return value && /^#[\da-f]{6}$/iu.test(value) ? value.toLowerCase() : undefined;
}

export function calendarDisplayColor(calendar: CalendarCollection) {
  return calendarColorOverride(calendar.colorOverride) ?? providerDisplayColor(calendar);
}

export function calendarColorsInUse(accounts: readonly CalendarAccount[]) {
  return accounts.flatMap(({ calendars }) => calendars.flatMap(calendar => calendarDisplayColor(calendar) ?? []));
}

export function mergeDiscoveredCalendars(discovered: CalendarCollection[], previous?: CalendarSettings, reserved: readonly string[] = []) {
  const overrides = new Map(previous?.calendars.flatMap(({ url, colorOverride }) => {
    const color = calendarColorOverride(colorOverride);
    return color ? [[calendarCollectionKey(url), color] as const] : [];
  }));
  const settings = mergeCoreCalendars(discovered, previous, [...reserved, ...overrides.values()]);
  return { ...settings, calendars: settings.calendars.map(calendar => {
    const colorOverride = overrides.get(calendarCollectionKey(calendar.url));
    return colorOverride ? { ...calendar, colorOverride } : calendar;
  }) };
}
