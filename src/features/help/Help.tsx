// SPDX-License-Identifier: MIT
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import './help.css';

/**
 * Help: a short reference to how PlainDo works, opened from Settings.
 * Every sentence describes what the app does today; update it with the feature (APP_SPEC §3, DS-HELP-01).
 */
export function Help({ storage, onBack }: { storage?: StorageProvider; onBack: () => void }) {
  const folder = storage === 'folder';
  const remote = folder ? 'Folder' : 'Server';
  return <section className="query-screen help-screen" aria-labelledby="help-heading">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back onClick={onBack}>
        <ArrowLeft aria-hidden size={18} /> Settings
      </button>
      <h1 id="help-heading" tabIndex={-1}>Help</h1>
    </header>
    <p className="help-intro">PlainDo keeps your lists as plain text files in the GTD.txt format.
      You can also read and edit them with any text editor. Your installed version appears at the bottom of <b>Settings</b>.</p>
    <div className="help-topics">
      <Topic title="Your lists and where they live">
        {storage === 'folder' && <p>Your lists are <code>.txt</code> files in the folder you chose on this device.
          Other apps, such as a sync app, can read and change them. PlainDo saves your changes to the folder and reads
          the changes other apps made. Pull down on Home or a list, or use <b>Refresh from folder</b> in Settings, to do it now.</p>}
        {storage === 'webdav' && <p>Your lists are <code>.txt</code> files in a folder on your WebDAV server.
          PlainDo keeps a copy on this device, so you can read and edit without a connection. Changes are saved on this device
          first and sync when the server can be reached, and every minute while PlainDo is open. Pull down on Home or a list,
          or use <b>Sync now</b> in Settings, to sync now.</p>}
        {storage && <p>While PlainDo {folder ? 'refreshes your folder' : 'syncs your lists'}, a thin bar appears just below
          the Android status bar. The blue segment moves along a grey track. The bar disappears when the check ends.</p>}
        {!storage && <p>This is a test collection. It is kept in this browser only.</p>}
        <dl className="help-lists">
          <dt>Inbox</dt><dd>Everything you capture, until you decide what it is.</dd>
          <dt>Actions</dt><dd>Every action. <b>Next Actions</b> shows the ones you can do now, <b>All Actions</b> shows them all.</dd>
          <dt>Projects</dt><dd>Outcomes that need more than one action.</dd>
          <dt>Waiting For</dt><dd>Things other people owe you.</dd>
          <dt>Someday / Maybe</dt><dd>Ideas you have not committed to.</dd>
          <dt>Ticklers</dt><dd>Items to bring back to Inbox on a date.</dd>
          <dt>Reference</dt><dd>Information you keep, with links and files.</dd>
          <dt>Horizons</dt><dd>Areas of focus, goals, vision, and purpose and principles.</dd>
          <dt>Archive</dt><dd>Completed and cancelled items.</dd>
        </dl>
      </Topic>
      <Topic title="Capture and clarify">
        <p><b>New Item</b> at the bottom of Home and of every list captures a thought. Write a description and save.
          From Home it goes to Inbox, from a list to that list, and you can choose another list before you save.</p>
        <p>Empty your Inbox one item at a time: <b>Move to</b> lets you choose a list and review its fields before moving the item.
          From the move editor, tap <b>Back</b> to choose a different list. The form description carries over, and PlainDo asks before discarding other edits.
          If you don't need it, use <b>More actions</b> (the <span aria-hidden>•••</span> button) and <b>Delete item</b>.</p>
        <p>Tap an item's title to edit it. For actions, <b>Estimate</b> and <b>Energy required</b> are next to <b>Contexts</b>.
          {' '}<b>More details</b> holds the less common fields, and <b>Edit as plain text</b>
          shows the line as it is written in the file. To write the line before creating an item outside Inbox,
          choose the destination, tap <b>Continue</b>, then use <b>More details → Edit as plain text</b>.</p>
        <p>After you complete, move or delete an item, <b>Undo</b> stays above New Item for five seconds, or until you leave the screen.
          It stays longer with TalkBack or with Android's "Time to take action" setting, and while you touch or focus it.
          If you repeat the same action while it is visible, such as deleting three items, it says so and one Undo reverses
          all of them. Another kind of action replaces it, and only the latest one can be undone.</p>
      </Topic>
      <Topic title="Next Actions">
        <p>A next action is the very next thing you can actually do, with nothing in the way: “Call Tom about the garage”,
          not “Garage”. Next Actions shows only those. All Actions shows every action and says why one stays off the list:</p>
        <ul>
          <li>its start date is still in the future,</li>
          <li>it waits for another item that is not done yet,</li>
          <li>it has open subtasks: do those first,</li>
          <li>its project is waiting for something, or</li>
          <li>something is wrong in the file, such as a circular link, a start date that does not exist or two start dates.
            The item's menu lets you keep one of the dates.</li>
        </ul>
        <p>A subtask also waits while its parent waits. If an item it waited for no longer exists, it stops waiting and
          PlainDo shows a warning. If that item was cancelled, it keeps waiting until you remove the prerequisite.</p>
        <p>Tap the circle to complete an action. It goes to the Archive.</p>
        <p>The chips above the list narrow it to the time and energy you have and the context you are in.
          A time chip shows only actions with an estimate that fits. The line under the chips says how many actions fit,
          and <b>Clear</b> removes the chip choices. Contexts, energy and estimates are set in the action's editor.</p>
        <p>In <b>Settings → Contexts</b>, <b>Delete context</b> shows how many records use the tag. Confirming removes the tag from those records and keeps the records in their lists.</p>
        <p><b>Subtask</b> adds a step under an action. In the editor, <b>Prerequisites</b> lists the actions or projects
          that must be completed first.</p>
      </Topic>
      <Topic title="Projects">
        <p>A project is an outcome you want, with a tag such as <code>+kitchen</code>. An action can use the <b>Project</b> field
          to select one project. A Waiting For item can link to several projects.</p>
        <p>To link a project to an Area of Focus, open its editor and choose <b>More details → Area</b>.</p>
        <p>In <b>Projects</b>, tap <b>Without next action or waiting item</b> to see active projects with neither an
          available action nor an open Waiting For item. An action scheduled for later is available when its start date arrives
          and its prerequisites are met.</p>
        <p>When all active projects have a next action or a waiting item, tap <b>Show all projects</b> to clear the filters.</p>
        <p>Open a project to see its available actions, blocked actions and waiting items. Use <b>New Action</b> or <b>Add waiting item</b>
          from the project page. The project is filled in for you.
          The page says so when the project has no available action or waiting item.
          <b>Complete project</b> and <b>Cancel project</b> are in its menu.</p>
        <p>To defer a project, choose <b>Move to</b> and then <b>Someday / Maybe</b>. Its actions and waiting items keep
          their project tag. To make the project active again, move it back to <b>Projects</b>.</p>
      </Topic>
      <Topic title="The other lists">
        <p><b>Waiting For:</b> note who you are waiting for. Tap the circle when it arrives.</p>
        <p><b>Ticklers:</b> on its reminder date, an item moves to Inbox by itself.</p>
        <p><b>Someday / Maybe:</b> when you are ready, use Move to.</p>
        <p><b>Reference:</b> open its links and files from the list. In Actions, Projects and Reference, use
          <b> More details → URLs</b> to enter one web address per line.</p>
        <p>On Windows, <b>Link external file</b> and <b>Link external folder</b> keep a target in its existing location.
          Android shows the stored path.</p>
        <p><b>Horizons:</b> statements grouped from Areas of Focus (2) to Purpose &amp; Principles (5).</p>
        <p>In the Horizon editor, <b>More details → Parent horizon</b> links the record to a higher level.</p>
        <p>A parent or area link with an invalid ID appears with a warning and stays inactive until you fix or remove the link.</p>
        <p><b>Archive:</b> completed and cancelled items, with their dates and priority when available. <b>Restore</b> returns an item to its list and names the destination.</p>
      </Topic>
      <Topic title="Dates and repeats">
        <p><b>Start date:</b> the action appears in Next Actions from that day. <b>Due date:</b> the last day; overdue items are marked.</p>
        <p><b>Repeat:</b> every so many days, weeks, months or years, counted <b>After completion</b> or <b>On schedule</b>.
          Completing a repeating action creates the next one. Cancelling it does not.</p>
        <p>When the completion dialog shows several repeat rules, choose one or choose <b>Complete without repeating</b>.
          If it shows several project tags, choose the one to carry forward or choose <b>No project</b>.</p>
        <p>An invalid or repeated start or due date, or a next date outside the supported range, prevents a new occurrence.
          You can still complete the action. A monthly or yearly repeat that lands
          in a shorter month uses its last day. An on-schedule repeat then continues from the saved date.</p>
        <p>On Android, <b>Settings → Notifications</b> can remind you of due items around 9:00 and of ticklers when they reach Inbox.
          Both are off until you turn them on.</p>
        <p>For CalDAV events, turn on <b>Calendar reminders</b> and allow <b>Alarms &amp; reminders</b> in Android if asked. This access is required for delivery at the scheduled time.</p>
      </Topic>
      <Topic title="Search, filters and views">
        <p><b>Search</b> looks through every list and your calendar, also without a connection.</p>
        <p>Search and saved views show why an action is blocked, or warn if a prerequisite is missing.</p>
        <p><b>Unconfirmed prerequisite</b> means sync could not read a list. Refresh the collection to confirm the prerequisite before completing the action.</p>
        <p><b>Filters and sort</b> on each list narrows and orders it. Sorting never changes the order in the file.
          <b>Save as view</b> keeps a combination under <b>My Views</b>, and <b>Pin to Home</b> shows it on Home.
          Under <b>Appearance</b> you pick a color and an icon for the view.</p>
      </Topic>
      <Topic title="Calendar">
        <p>From <b>Connect calendar</b>, choose <b>Android calendars</b> or <b>CalDAV</b>. Enter your CalDAV account URL to find its calendars, or enter a specific calendar URL to connect just that calendar. Choose what to show and tap <b>Done</b> to start syncing. Home shows today’s count. Open Calendar for Day, Week, Month or Agenda. The Agenda heading shows the 30-day range covered by the list.</p>
        <p>To refresh calendars, pull down from the top of the Calendar view and release when prompted, or use <b>Settings → Calendar → Sync now</b>.</p>
        <p>If a CalDAV refresh is incomplete, PlainDo keeps previously saved events it could not verify and tries again on the next sync.</p>
        <p>On Android, the event editor uses 24-hour time for the start and end of an event.</p>
        <p>To move a standalone event, choose another writable <b>Calendar</b> while editing and tap <b>Save event</b>. The move stays pending until the destination saves the event. If the move stalls, open Calendar to see the reason or stop it.</p>
        <p>Allow Android calendar access to choose calendars available on your device, including Google Calendar when it syncs to Android. You can also create a device-only calendar. Open <b>Calendars</b> to choose what to show, set the writable <b>Default calendar</b>, or use <b>Add calendar</b>.</p>
        <p>In writable Android calendars you can create repeating events and choose <b>This event</b> or <b>All events</b> when editing or deleting a series. In <b>More details → Repeat</b>, set the frequency and how often it repeats. Invitations open for viewing. Android syncs its own calendars. PlainDo syncs direct CalDAV connections separately.</p>
        <p>On Android, the color of each event in <b>Week</b> and <b>Month</b> shows its calendar. In <b>Week</b>, all-day events appear above the hours. Tap an event to see its full title and details.</p>
        <p>You can edit an Android event with extra sync details in its current calendar. PlainDo keeps those details with the event. A series with extra sync details on an individual occurrence opens for viewing.</p>
        <p>Under <b>More details → Repeat</b>, choose the weekdays for a weekly event or a day pattern for a monthly event. Use <b>Ends</b> to stop on a date or after a number of events.</p>
        <p>To reschedule a standalone event, touch and hold it in <b>Day</b>, <b>Week</b> or <b>Month</b>, then drag it. Drop on a date to keep its time, or on an hour grid to choose a new time. Use <b>Undo</b> to move it back. You can also open the event and edit its dates.</p>
        <p>In <b>More details → Reminders</b>, choose <b>At start</b> or a time before the event. <b>Custom</b> takes a number in minutes, hours or days. Use <b>Add reminder</b> to set up to three reminders and <b>No reminder</b> to remove one. In an Android calendar that supports email reminders, select <b>Notification</b> or <b>Email</b> under <b>Type</b>. Your calendar provider handles email delivery.</p>
        <p>To turn a list item into an event, use <b>Move to → Calendar</b>. Review and confirm any list fields that will be left behind. From a calendar event, use <b>Move to list</b> and review its schedule and reminders. For <b>All Actions</b>, PlainDo suggests the event’s last day as the <b>Due date</b>, which you can change or clear. For a repeating event, open the occurrence you want to move. <b>Copy to list</b> keeps the original event in Calendar. PlainDo confirms the destination before removing the source of a move. If the destination already contains an identical record, change the record text and try again.</p>
      </Topic>
      <Topic title="Files and checklists">
        <p>In an item's editor, <b>Import file</b> copies a file from your device next to your lists, in the <code>files</code> folder
          unless you choose another, and <b>Link existing file</b> links one that is already there.
          The picker marks files attached to this item as <b>Already linked</b>. Removing a link keeps the file.</p>
        <p>Checklists are in Home → Lists → <b>Checklists</b>. Each one is a text file in the <code>checklists</code> folder,
          and a checked item starts with <code>x</code>. From <b>Link checklist</b> in an item, choose a saved checklist, start a blank one,
          or make a copy from a template. You can also create the template there. Existing checklist names can contain spaces.</p>
        <p>Use <b>Templates</b> to manage your reusable templates. Blank lines add visual spacing. If a name is taken in the destination
          folder, PlainDo shows the numbered name it will use for the new file.</p>
        {storage === 'webdav' && <>
          <p>You can browse saved checklists and templates offline. In an ordinary checklist, you can add an item, check or uncheck it, or use <b>Uncheck all</b>. You can also queue deletion of a saved checklist or template. If someone changes that file before you reconnect, review the current version before deleting it.</p>
          <p>After opening the checklist or template folder once online, you can create a draft there offline. You can also copy a saved template into the checklist folder. <b>Link checklist</b> can link a draft to an item. The link stays on this device until WebDAV confirms the checklist. If the name was taken, use <b>Rename draft</b> to update the draft and its pending links.</p>
          <p>To open the shared Weekly Review, PlainDo checks the active review on WebDAV. If you start while offline, the request stays on this device. Reconnect and use <b>Retry Weekly Review</b> on Home, or cancel the pending request.</p>
        </>}
      </Topic>
      <Topic title="Weekly Review">
        <p>On Windows, open <b>Weekly Review</b> from Home or Checklists. At desktop width the review stays beside
          the workspace, including when you open Calendar. If you close the guide, use <b>Back to Weekly Review</b> on
          the current step’s destination to reopen it.</p>
        <p>Tap <b>Start Weekly Review</b> below <b>Lists</b> on Home. Tap a step to open its list, calendar or editor.
          Use Back to return to the step, then check it off. <b>Continue Weekly Review</b> keeps your checks and returns to the
          last step you opened on this device, even after restarting the app.</p>
        <p>To repeat it, choose a day under <b>Settings → Weekly Review → Repeat every</b>. On that day, open the scheduled action in <b>Next Actions</b>.
          If a review is already open, you can continue it with its checks or start a new one and clear them.
          Choose <b>Off</b> to stop the schedule. <b>Skip this week</b> is in the scheduled action’s menu.</p>
        <p>Tap <b>Finish Weekly Review</b> when you’re done. The checklist is saved in <code>checklists/weekly-review.txt</code>
          and opens as an ordinary checklist from <b>Checklists</b>. If the file is removed, opening the review restores the standard steps.</p>
      </Topic>
      <Topic title={folder ? 'Changes made by other apps' : 'Changes on more than one device'}>
        <p>When a row says <b>Record details need review</b>, open the item to see its diagnostics and the original GTD.txt line.
          Choose <b>Edit original line</b> to make a correction, then use <b>Save</b> to apply it.</p>
        <p>Conflicting IDs show the affected values and the file and line of other records. For a closed item, expand the review notice in the list.</p>
        <p>On an action or project with several valid prerequisite fields, <b>Merge prerequisite fields</b> combines them in the draft.
          Choose <b>Save</b> to apply the edit. The same prerequisites still apply.</p>
        <p><b>Due date is before the start date</b> lets you review the two dates. The action still follows the usual start
          date and prerequisite rules for <b>Next Actions</b>.</p>
        <p><b>Invalid creation date</b> and <b>Invalid closure date</b> show the original date as it appears in the file.</p>
        {storage === 'webdav' && <p>If a WebDAV list contains an invalid date or a duplicate ID, open <b>Collection diagnostics</b> on Home.
          Choose <b>Review line</b> to see the original GTD.txt line in the editor. Save only after correcting it.
          For a closed item, correct the source file with another editor and refresh PlainDo.
          If a list cannot be read, fix the file or restore access and sync again.</p>}
        <p>{folder ? 'When PlainDo detects changes from another app, it combines independent edits.'
          : 'When the same lists change on the server and on this device, PlainDo combines independent edits.'}</p>
        <p>If both changed the same item, it asks you to choose a version, such as <b>This device</b>, <b>{remote}</b> or <b>Edit and merge</b>.
          Other changes keep saving in the meantime.</p>
        {folder && <p>If PlainDo reports that a file changed while saving, it names the recovery copy so you can compare it with the file in the folder.</p>}
        <p>If one list file is deleted {folder ? 'from the folder' : 'on the server'}, PlainDo tells you and creates a new empty one.
          If several are missing at once, or the folder itself is gone, PlainDo stops and changes nothing until you restore
          the files or choose a different folder.</p>
      </Topic>
      <Topic title="WebDAV and CalDAV services">
        <p>PlainDo can use WebDAV for lists and CalDAV for calendars. For example:</p>
        <ul>
          <li><b>Nextcloud</b> provides both: WebDAV for files and CalDAV for calendars. You can run it yourself or use a hosted one.</li>
          <li><b>Hetzner</b> offers hosted Nextcloud (Storage Share).</li>
          <li><b>mailbox.org</b> has its own low-cost CalDAV calendars, and WebDAV storage (Drive) from its Standard plan.</li>
        </ul>
        <p>The server needs a certificate that Android trusts, as public services have. Self-signed certificates and
          certificates from your own certificate authority are not supported.</p>
        <p>PlainDo is not endorsed by, sponsored by or affiliated with any of them.</p>
      </Topic>
      <Topic title="Android shortcuts and sharing">
        <p>Touch and hold the PlainDo icon for New Item, Next Actions, Calendar and Search.</p>
        <p>Share text, a link or a file from another app to PlainDo to capture it as a new item, in Inbox unless you choose
          another list. Shared files are saved in the <code>files</code> folder.</p>
      </Topic>
    </div>
  </section>;
}

function Topic({ title, children }: { title: string; children: ReactNode }) {
  return <details className="help-topic">
    <summary><h2>{title}</h2></summary>
    <div className="help-topic-body">{children}</div>
  </details>;
}
