// SPDX-License-Identifier: MIT
import { canRemind, matchesReminder } from './taskReminders.ts';
import type { TaskReminder } from './taskReminders.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities } from '../core/rules/relationships.ts';
import { isCalendarDate } from '@plaindo/gtdtxt-core/parser/tokens';
import { calendarOccurrences, calendarSearchEntries, offsetDays } from '../calendar/events.ts';
import type { EventResource } from '../calendar/events.ts';

export type ReminderActivation = { kind: 'task' | 'event'; key: string };

export function taskForReminder(key: string, collection: string, reminders: readonly TaskReminder[], records: readonly LocatedRecord[]) {
  const reminder = reminders.find((entry) => entry.key === key && entry.collection === collection);
  if (!reminder) return;
  if (reminder.id) {
    const row = indexIdentities(records).resolve(reminder.id);
    return row && canRemind(row) ? row : undefined;
  }
  const matches = records.filter((row) => matchesReminder(reminder, row) && canRemind(row));
  if (matches.length === 1) return matches[0];
}

export function eventForReminder(key: string, resources: readonly EventResource[]) {
  try {
    const reminder: unknown = JSON.parse(key);
    if (!Array.isArray(reminder) || reminder.length !== 2 || typeof reminder[0] !== 'string') return;
    const occurrenceKey = reminder[0];
    const sourceEnd = occurrenceKey.indexOf('\n');
    const recurrenceStart = occurrenceKey.lastIndexOf('\n');
    if (sourceEnd < 1 || recurrenceStart === sourceEnd) return;
    const matches = resources.filter(({ url }) => url === occurrenceKey.slice(0, sourceEnd));
    if (matches.length !== 1) return;
    const [resource] = matches;
    const saved = calendarSearchEntries(resource).find((event) => event.key === occurrenceKey);
    if (saved) return saved;
    // The recurrence identity can be in UTC while the App groups the occurrence by its local date.
    const date = occurrenceKey.slice(recurrenceStart + 1, recurrenceStart + 11);
    if (!isCalendarDate(date)) return;
    return calendarOccurrences(resource, offsetDays(date, -1), offsetDays(date, 2))
      .find((event) => event.key === occurrenceKey);
  } catch {
    return undefined;
  }
}
