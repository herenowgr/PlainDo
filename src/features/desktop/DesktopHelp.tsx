// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { ArrowUpRight, BookOpen, ChevronLeft } from 'lucide-react';
import { useState } from 'react';
import { openDesktopLink } from '../../platform/localFolder.ts';
import { openQuickCapture, useCaptureShortcut } from './captureShortcut.ts';

const guideUrl = 'https://plaindo.eu/docs';

const topics = [
  ['Capture and clarify', 'Use New Item in a list or Context. In Inbox, use Import file or drop a file on the same button. Open an Inbox item to clarify it and choose Move to… when it belongs in another list.'],
  ['Next Actions and projects', 'Low energy and 15 min or less filter Next Actions. To change the order, open Filters and sort, choose Sort by and select Apply. Clear filters keeps the current list or Context and its order. On Home, open the count next to Projects to see which projects need an available action or waiting item.'],
  ['Review record details', 'When a row says Record details need review, open the item and choose Edit original line. Check the original text and any related file and line numbers. Save applies your correction. Close keeps the original text. For a closed item, expand its review notice in the list.'],
  ['Archive and Restore', 'In Archive, check the original list, priority and the dates available for a closed item. Restore returns it to its original list and names the destination in the confirmation. Choose Undo to move it back to Archive.'],
  ['Lists and storage', 'On first launch, Choose folder opens the Windows folder picker. Open an existing GTD.txt collection or choose a folder where PlainDo can create the missing lists. Calendar setup is optional. Settings → Setup can run the wizard with your current folder or restart it with fresh choices. Settings → Storage shows the active folder. If the folder becomes unavailable while you save, your draft stays in the editor.'],
  ['Calendar', 'Use the calendar icon to open the pane. Choose a day or open Calendars from the sidebar. Connect Local calendar to keep events on this device or CalDAV for your calendar service. From the calendar picker, Manage calendars opens Settings. Choose which calendars are visible and select Save to apply a new default. Back returns to the previous calendar view. Move to list opens the editor with Inbox selected. Use Destination to choose another list.'],
  ['Reschedule an event', 'Drag a standalone event in Day, Week, Month or the right Calendar pane. Drop it on a date to keep its time or on the hour grid to choose a new time. Select Undo to move it back. You can also open the event and change its dates with the keyboard.'],
  ['Files and checklists', 'Choose Link a file or folder in the editor to attach a copy, link a file already in the collection, or keep an external file or folder in its existing location. Link checklist stays available in the same section. Remove link keeps the original file. Reference → Files lets you move or rename a file and update its links.'],
  ['Search and My Views', 'Enter a term and select Search to find records and events in visible calendars. Results are grouped by source. To reuse Next Actions filters, apply them and choose Save view. Use Pin to Home to see that view in the Home overview.'],
  ['Event reminders', 'In More details → Reminders, set up to three reminder times for an event. Custom takes a number and a unit in minutes, hours or days. The calendar stores these times with the event.'],
  ['Repeating events', 'In More details → Repeat, choose weekly weekdays or a monthly pattern. Use Ends to stop on a date or after a number of events.'],
  ['Weekly Review', 'Open Weekly Review from Home or GTD Lists → Checklists. Continue keeps your checkmarks and returns you to the last step you opened. While the guide is beside the workspace, the Calendar button opens Calendars without closing the guide. Back to Weekly Review appears on the active step’s destination while the guide is closed.'],
] as const;

export function DesktopHelp({ onBack }: { onBack: () => void }) {
  const shortcut = useCaptureShortcut();
  const [problem, setProblem] = useState('');

  async function tryCapture() {
    setProblem('');
    if (!isTauri()) {
      setProblem('Quick Capture opens in the Windows app.');
      return;
    }
    try { await openQuickCapture(); }
    catch { setProblem('Could not open Quick Capture. Try again.'); }
  }

  return <section className="desktop-help">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back onClick={onBack}><ChevronLeft aria-hidden size="1em" /> Back</button>
      <h1 id="help-heading" tabIndex={-1}>Help</h1>
    </header>
    <section className="desktop-help-feature desktop-help-guide" aria-labelledby="desktop-help-guide-title">
      <BookOpen aria-hidden className="desktop-help-guide-icon" />
      <div>
        <h2 id="desktop-help-guide-title">PlainDo user guide</h2>
        <p>Browse the full guide to lists, projects, calendars, and Weekly Review.</p>
      </div>
      <a className="primary desktop-help-guide-link" href={guideUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => {
        if (!isTauri()) return;
        event.preventDefault();
        event.stopPropagation();
        setProblem('');
        void openDesktopLink(guideUrl).catch(() => setProblem('Could not open the PlainDo user guide. Try again.'));
      }}>Open user guide <ArrowUpRight aria-hidden size="1em" /></a>
    </section>
    <section className="desktop-help-feature" aria-labelledby="desktop-help-capture-title">
      <div>
        <h2 id="desktop-help-capture-title">Quick Capture</h2>
        <p>Send a thought to Inbox. Enter saves and Escape closes the window.</p>
        <p role="status">{shortcut.label}</p>
      </div>
      <button type="button" className="text-button desktop-secondary-button" onClick={() => void tryCapture()}>Try Quick Capture</button>
    </section>
    {problem && <p className="error" role="alert">{problem}</p>}
    {topics.map(([title, detail]) => <details key={title}><summary>{title}</summary><p>{detail}</p></details>)}
  </section>;
}
