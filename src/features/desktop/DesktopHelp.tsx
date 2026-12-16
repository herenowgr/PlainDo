// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { ChevronLeft } from 'lucide-react';

const topics = [
  ['Capture and clarify', 'Use New Item in a list or Context. In Inbox, use Import file or drop a file on the same button. Open an Inbox item to clarify it and choose Move to… when it belongs in another list.'],
  ['Quick capture', 'Press Ctrl+Shift+Space while PlainDo is running to open Quick capture. Enter saves to Inbox and Escape closes the window.'],
  ['Next Actions and projects', 'Low energy and 15 min or less filter Next Actions. Clear filters keeps the current list or Context. On Home, open the count next to Projects to see which projects need an available action or waiting item.'],
  ['Lists and storage', 'On first launch, Choose folder opens the Windows folder picker. Open an existing GTD.txt collection or choose a folder where PlainDo can create the missing lists. Calendar setup is optional. Settings → Setup can run the wizard with your current folder or restart it with fresh choices. Settings → Storage shows the active folder. If the folder becomes unavailable while you save, your draft stays in the editor.'],
  ['Calendar', 'Use the calendar icon to open the pane. Choose a day or open Calendars from the sidebar. Connect Local calendar to keep events on this device or CalDAV to see the events from your calendar service. Move to list opens the editor with Inbox selected. Change Destination there if you want to use another list.'],
  ['Reschedule an event', 'Drag a standalone event in Day, Week, Month or the right Calendar pane. Drop it on a date to keep its time or on the hour grid to choose a new time. Select Undo to move it back. You can also open the event and change its dates with the keyboard.'],
  ['Files and checklists', 'Use Files and checklists in the editor to link a file or a checklist. Removing the link keeps the original file. Reference → Files lets you move or rename a file and update its links.'],
  ['Search and My Views', 'Enter a term and select Search to find records and events in visible calendars. Results are grouped by source. To reuse Next Actions filters, apply them and choose Save view. Use Pin to Home to see that view in the Home overview.'],
  ['Event reminders', 'In More details → Reminders, set up to three reminder times for an event. Custom takes a number and a unit in minutes, hours or days. The calendar stores these times with the event.'],
  ['Repeating events', 'In More details → Repeat, choose weekly weekdays or a monthly pattern. Use Ends to stop on a date or after a number of events.'],
  ['Weekly Review', 'Open GTD Lists → Checklists and choose Start Weekly Review. Continue Weekly Review keeps your checkmarks and returns you to the last step you opened. Start a new review clears the existing checkmarks after confirmation.'],
] as const;

export function DesktopHelp({ onBack }: { onBack: () => void }) {
  return <section className="desktop-help">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back onClick={onBack}><ChevronLeft aria-hidden size="1em" /> Back</button>
      <h1 id="help-heading" tabIndex={-1}>Help</h1>
    </header>
    {topics.map(([title, detail]) => <details key={title}><summary>{title}</summary><p>{detail}</p></details>)}
  </section>;
}
