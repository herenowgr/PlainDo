// SPDX-License-Identifier: MIT
export const spacingExceptions = [
  // Page layout keeps content clear of the sidebar and aligns controls within each pane.
  'src/features/desktop/desktop.css .desktop-setup-main { padding: clamp(28px, 8vh, 84px) clamp(22px, 4vw, 48px) 36px }',
  'src/features/desktop/desktop.css .desktop-workspace > .workspace > .page-content { padding: var(--space-5) clamp(22px, 4vw, 60px) }',
  'src/features/desktop/desktop.css .desktop-calendar { padding: 25px 22px }',
  'src/features/desktop/desktop.css .desktop-review { padding: 25px 22px }',
  'src/features/desktop/desktop.css .desktop-editor-content { padding: var(--space-5) 22px }',
  'src/features/desktop/desktop.css .desktop-editor-actions { padding: var(--space-3) 22px }',
  'src/features/desktop/desktop.css .desktop-event-editor > form { padding: var(--space-5) 22px 0 }',
  'src/features/desktop/desktop.css .desktop-workspace .workspace > .capture-dock { padding-inline: clamp(12px, 3vw, 36px) }',
  'src/features/desktop/desktop.css .desktop-calendar { padding-inline: 15px }',
  'src/features/desktop/desktop.css .desktop-review { padding-inline: 15px }',
  // Reserve the width of the clock button inside the input.
  'src/design/clock-picker.css .time-input-with-clock > input { padding-inline-end: 2rem }',
  // Keep the group caption close to its first option.
  'src/design/select.css .select-group { padding: var(--space-2) var(--space-2) 2px }',
  // Fit six weeks and join event bars across cell borders and safe insets.
  'src/features/calendar/calendar.css .calendar-date { padding: 3px 2px }',
  'src/features/calendar/calendar.css .calendar-date-events { gap: 2px }',
  'src/features/calendar/calendar.css .calendar-date-events { margin-inline: -2px }',
  'src/features/calendar/calendar.css .calendar-date-event > span { padding-inline: 3px }',
  'src/features/calendar/calendar.css .calendar-date-event[data-from-before] { margin-inline-start: calc(-1px - var(--month-gap, var(--space-1)) / 2) }',
  'src/features/calendar/calendar.css .calendar-date-event[data-goes-on] { margin-inline-end: calc(-1px - var(--month-gap, var(--space-1)) / 2) }',
  'src/features/calendar/calendar.css .calendar-month { --month-gap: 2px }',
  'src/features/calendar/calendar.css [data-calendar-touch-navigation="month"] .calendar-month { --month-gap: 2px }',
  'src/features/calendar/calendar.css [data-calendar-touch-navigation="month"] .calendar-month { margin-left: calc(2px + var(--app-safe-left) - max(var(--space-2), var(--app-safe-left))) }',
  'src/features/calendar/calendar.css [data-calendar-touch-navigation="month"] .calendar-month { margin-right: calc(2px + var(--app-safe-right) - max(var(--space-2), var(--app-safe-right))) }',
  'src/features/calendar/calendar.css [data-calendar-touch-navigation="month"] .calendar-date-events { margin-inline: -3px }',
  'src/features/calendar/calendar.css [data-calendar-touch-navigation="month"] .calendar-date-event > span { padding-inline: 1px }',
  // Match the drag preview and the fixed time slots, including short events.
  'src/features/calendar/calendar.css .calendar-event-drag-ghost { gap: 2px }',
  'src/features/calendar/calendar.css .calendar-event-drag-ghost { padding-inline: 6px }',
  'src/features/calendar/calendar.css .calendar-event-drag-ghost[data-short] { gap: 6px }',
  'src/features/calendar/calendar.css .desktop-timeline-event { padding: 2px 6px }',
  'src/features/calendar/calendar.css .calendar-day-event { gap: 0 6px }',
  'src/features/calendar/calendar.css .calendar-day-event { padding: var(--space-1) 6px }',
  'src/features/calendar/calendar.css .desktop-timeline-past button { padding: 2px 6px }',
  'src/features/calendar/calendar.css .desktop-timeline-past button + button { margin-top: 2px }',
  // Keep all view switches on one line.
  'src/features/calendar/calendar.css .calendar-modes { gap: 2px }',
  // Keep weekday labels and all-day chips inside their lanes.
  'src/features/calendar/calendar.css .calendar-week-head .calendar-week-date { gap: 1px }',
  'src/features/calendar/calendar.css .calendar-week-all-day > span { padding: var(--space-1) 2px }',
  'src/features/calendar/calendar.css .calendar-week-all-day { row-gap: 2px }',
  'src/features/calendar/calendar.css .calendar-week-all-day { padding-block: 2px }',
  'src/features/calendar/calendar.css .calendar-week-all-day > div { margin-block: -2px }',
  'src/features/calendar/calendar.css .calendar-week-event { padding: 0 1px }',
  'src/features/calendar/calendar.css .calendar-week-lane .calendar-week-event { padding-block-start: 1px }',
  'src/features/calendar/calendar.css .calendar-week-all-day .calendar-week-event { margin-inline: 1px }',
  'src/features/calendar/calendar.css .calendar-week .calendar-week-all-day .calendar-week-event { padding-inline: 3px }',
  'src/features/calendar/calendar.css .calendar-day-top { gap: 2px }',
  'src/features/calendar/calendar.css .calendar-day-top { margin-block-end: 2px }',
  'src/features/calendar/calendar.css .calendar-day-all { gap: 2px var(--space-2) }',
  // Centre the checkbox hit area on the text edge.
  'src/features/checklists/checklists.css .review-step label { margin-inline: calc((1.375em - 48px) / 2) }',
  'src/features/desktop/desktop.css .desktop-review .review-step label { margin-inline: -5.5px }',
  // Align nested labels with the text after the navigation icon.
  'src/features/desktop/desktop.css .desktop-nav .desktop-contexts :is(.desktop-nav-link, .desktop-nav-empty) { padding-inline-start: calc(21px + 1.05em) }',
  'src/features/desktop/desktop.css .desktop-overview .desktop-overdue { padding-inline-start: 34px }',
  // Separate calendar choices without increasing the picker height.
  'src/features/desktop/desktop.css .desktop-main-calendar-picker fieldset { gap: 1px }',
  // Keep metadata and file badges within the existing row height.
  'src/features/desktop/desktop.css .desktop-frame .record-summary:has(.record-mail-link) { row-gap: 2px }',
  'src/features/inbox/attachments.css .file-external { padding: 1px var(--space-2) }',
  'src/features/inbox/preview.css .desktop-frame .record-summary-with-source { gap: 2px }',
  'src/features/inbox/preview.css .record-metadata { gap: 2px var(--space-2) }',
  'src/features/inbox/preview.css .desktop-frame .compact-row .record-summary { gap: 2px }',
  // Align project metadata after the title icon.
  // Align the warning icon with the first text line.
  'src/features/settings/add-ons.css .mailcraft-warning svg { margin-block-start: 3px }',
];
