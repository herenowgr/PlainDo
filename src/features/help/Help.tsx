// SPDX-License-Identifier: MIT
import { desktopAdapter, hasReminders, hasTelegram, isWindows } from '../../platform/windows.ts';
import { isTauri } from '@tauri-apps/api/core';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { openExternalLink } from '../../platform/androidApp.ts';
import { telegramGuideUrl } from '../telegram/TelegramSettings.tsx';
import { useVoiceRecordingSetting } from '../../platform/voiceRecorder.ts';
import './help.css';

const guideUrl = 'https://plaindo.eu/docs';

function Topic({ title, initiallyOpen, children }: { title: string; initiallyOpen?: boolean; children: ReactNode }) {
  return <details className="help-topic" open={initiallyOpen}>
    <summary autoFocus={initiallyOpen}>{title}</summary>
    <div className="help-topic-body">{children}</div>
  </details>;
}

/** Update the relevant offline topic whenever its feature changes (DS-HELP-01). */
export function HelpTopics({ storage, desktop = false, capture, calendar = false }: {
  storage?: StorageProvider; desktop?: boolean; capture?: ReactNode; calendar?: boolean;
}) {
  const [guideProblem, setGuideProblem] = useState(false);
  const recording = useVoiceRecordingSetting().supported;
  return <div className="help-content">
    <section aria-labelledby="help-troubleshooting">
      <h2 id="help-troubleshooting">When something is missing</h2>
      <Topic title="I can’t find an action">
        <p>Clear active filters, then check <strong>All Actions</strong> to see whether it is waiting. For a done action, check <strong>Completed</strong> in its list or look in <strong>Archive</strong>.</p>
        {desktop && <p>To narrow Archive to one source, choose <strong>Filters → Original list</strong>.</p>}
        <p>To put older entries first in the file, open <strong>Archive → ⋯ → Sort done.txt by date…</strong>. This includes items hidden by filters. Use <strong>Undo</strong> to restore the previous file order.</p>
        {!desktop && <p>To close a filter panel or picker, swipe down from its title or the shaded background. You can also swipe down on the list when it’s at the top.</p>}
      </Topic>
      <Topic title="I can’t see a calendar event" initiallyOpen={calendar}>
        <p>Check the date and which calendars are visible.{!desktop && <> A dot on the icon with three lines means that some are hidden.</>} If a linked event says <strong>Not found in calendar</strong>, look for it in the calendar where it was created.</p>
        <p>When you delete an event in PlainDo, <strong>Undo</strong> brings back the event and its project links. If it was deleted in another calendar app, the links stay visible with the last known time.</p>
        <p>If CalDAV asks you to wait, your saved events and changes stay available. PlainDo resumes syncing when the wait ends and the app is active.</p>
        {desktop && hasReminders && <p>Manage calendar alerts in <strong>Settings → Reminders</strong>. In supported builds, {isWindows ? 'Windows' : 'PlainDo'} can show reminders while PlainDo is open or minimized. Quitting PlainDo stops delivery.</p>}
      </Topic>
    </section>
    <section aria-labelledby="help-basics">
      <h2 id="help-basics">How PlainDo works</h2>
      <Topic title="From Inbox to a next action">
        <p>Capture what’s on your mind in <strong>Inbox</strong>. When you’re ready, open the item and decide what it means.</p>
        <p>{!desktop && <>Choose <strong>More details</strong> in <strong>New Item</strong> to carry your description into the Inbox editor. </>}Use <strong>{desktop ? 'Context' : 'Contexts'}</strong> and <strong>URLs</strong> in the Inbox editor when you need them. A web address typed in <strong>Description</strong> stays in your text. Add it under <strong>URLs</strong> to save it as a separate source link.</p>
        {!desktop && <p>From another app, tap <strong>Share</strong> and choose <strong>PlainDo</strong>. Review the shared item and tap <strong>Save to Inbox</strong>.</p>}
        {!desktop && <p>Sharing a page keeps its link and title when the browser provides them. To save an image, share the image itself.</p>}
        <p>For a web page saved to Inbox, {desktop ? 'select the hostname to open it.' : 'tap the title to open it or the pencil to edit.'}</p>
        {!desktop && <p>Emails saved from Thunderbird or MailCraft show their subject and source in PlainDo.</p>}
        <p>One step goes to <strong>Actions</strong>. More than one step goes to <strong>Projects</strong>. If someone else needs to act, use <strong>Waiting For</strong>.</p>
        <p>When you edit an item, project, event or saved view, use <strong>Cancel</strong> or <strong>Save</strong> at the bottom. When available, <strong>Delete</strong> opens a confirmation and <strong>Move to list</strong> is beside the title.</p>
        {desktop && desktopAdapter?.mail && <p>Get the PlainDo add-on for Thunderbird from <strong>Settings → Add-ons</strong>. In Thunderbird, open a message and select <strong>Save to PlainDo Inbox</strong>.
          In PlainDo, select <strong>Open in Thunderbird</strong> under the subject to reopen the message.</p>}
        {desktop && desktopAdapter?.mail && isWindows && <p>Start MailCraft with the control options, then connect it in <strong>Settings → Add-ons</strong>. The setup panel has instructions for ArtCraft Launcher and a Windows shortcut. Select one email in MailCraft and press the capture shortcut, <strong>Ctrl+Alt+M</strong> unless you change it. Choose the folder with your <code>inbox.txt</code> in MailCraft settings or when you first save. Use <strong>Manage → Change folder</strong> to switch later.
          The connection uses MailCraft’s control channel, which lets other programs on this computer read and move your email.</p>}
      </Topic>
      {(hasTelegram || recording) && <Topic title={hasTelegram ? 'Telegram and voice notes' : 'Voice notes'}>
        {recording && <p>Hold <strong>New Item</strong> to record a voice note.{!desktop && <> The <strong>Record</strong> widget starts one from your home screen.</>} You can lift your finger while it records.{!desktop && <> Tap <strong>Stop</strong> to listen before saving if you like.</>} <strong>Save to Inbox</strong> adds it to <strong>Inbox</strong> with a player.{desktop && <> From the keyboard, press <strong>Shift+Enter</strong> on <strong>New Item</strong>.</>}</p>}
        {recording && desktop && desktopAdapter?.capture && <p>In <strong>Quick capture</strong>, start with an empty Inbox field and select <strong>Record</strong>. Quick capture shows <strong>Saved to Inbox</strong> when the note and recording have been saved.</p>}
        {recording && <p>{desktop ? 'If you press Escape or lock PlainDo, the recording ends and is saved.' : 'If you go back, leave PlainDo, turn the screen off or answer a call, the recording ends and is saved.'} To delete it, select <strong>Discard</strong>. To turn recording off, choose <strong>Settings → Appearance → Voice recording → Off</strong>.</p>}
        <p>To turn a voice note into a task, select <strong>Move</strong> on it and choose a list, such as Actions. The recording moves with it and still plays there.</p>
        {hasTelegram && <>
        <p>Send text, voice messages, photos, PDFs or MP4 videos to your own Telegram bot, and PlainDo adds them to <strong>Inbox</strong>. Set it up in <strong>Settings → Add-ons</strong>. On each device, open the bot and press Start to confirm your Telegram account. For each step, see the <a href={telegramGuideUrl} target="_blank" rel="noreferrer">Telegram guide on GitHub</a>.</p>
        <p>To resume setup, open the Telegram row marked <strong>Finish setup</strong>{desktop ? ' and select Continue' : ''}. Select <strong>Cancel setup</strong> to clear your progress.</p>
        <p>In a message you type, <strong>@phone</strong> becomes a context and <strong>+project</strong> links to a project. A forwarded message stays as plain text.</p>
        <p>Open PlainDo at least once a day. Telegram keeps new messages for PlainDo for 24 hours. Older messages stay in your Telegram chat.</p>
        <p>Photos sent together become one item. Telegram makes photos smaller. To keep the original quality, send the photo as a file.</p>
        <p>PlainDo keeps audio in <code>files/audio/</code>, photos in <code>files/images/</code>, PDFs in <code>files/documents/</code> and MP4 videos in <code>files/videos/</code>. Round video messages are saved as MP4. Telegram downloads are limited to 20 MB per file. Open PDFs and videos from their Inbox entries.</p>
        <p>Telegram can read what you send to the bot. The bot’s token is encrypted on this device and is never saved with your lists.</p>
        {storage === 'folder' && <p>With a folder on this device, connect Telegram on one device only.</p>}
        </>}
      </Topic>}
      <Topic title="What shows up in Next Actions">
        <p><strong>Next Actions</strong> shows work you can do now. A future start date, an unfinished prerequisite or an open subtask can keep an action out. <strong>All Actions</strong> shows why an action is waiting.</p>
        {!desktop && <p>When an action has both dates, the list shows <strong>Starts</strong> and <strong>Due</strong> together under its title.</p>}
        <p>In <strong>Next Actions</strong> and <strong>All Actions</strong>, select <strong>Low energy</strong>, <strong>15 min or less</strong>, or both to narrow the list. When an item has an estimate or energy level, it appears below the item’s title.</p>
        <p>A context such as <strong>@home</strong> or <strong>@calls</strong> shows where or how you can do an action. Add, rename or delete contexts in <strong>Settings → Contexts</strong>.{desktop && <> In the sidebar, right-click a context for its menu.</>}</p>
        <p>In <strong>Someday / Maybe</strong>, choose <strong>Copy to…</strong> to keep the original idea or <strong>Move to…</strong> to take it out of that list.</p>
        <p>After <strong>Complete</strong>, look under <strong>Completed</strong> or <strong>Closed</strong> in the original list{desktop && ' or under Next Actions'}. Use <strong>Archive</strong> for one item or <strong>Archive all</strong> for the whole section. To archive as soon as you complete an item, choose <strong>Completed items → Move to Archive</strong> in Settings.</p>
        {desktop ? <p>Right-click an item for the same menu as its three dots. From the keyboard, press <strong>Shift+F10</strong>.</p>
          : <p>Tap the three dots beside an item to see its actions at the bottom of the screen.</p>}
        <p>A repeating action creates its next occurrence when you complete it. Archiving the closed item later leaves that occurrence in place.</p>
        {hasReminders && <>
        <p>Choose <strong>Remind me</strong> in the task editor or the task menu, then select a date and time. The reminder stays on this device and isn’t written in your files. Completing or removing the task cancels it, and a repeating task starts again without one.</p>
        <p>Open a reminder to go to its task or the specific calendar occurrence. If App Lock is on, unlock PlainDo first.</p>
        <p>A reminder shows the item name and time. An all-day event shows <strong>All day</strong>. With App Lock on, reminders use a general message. Select <strong>Snooze</strong> to see a reminder again later. Set <strong>Snooze time</strong> and the <strong>Default reminder</strong> for new events in <strong>Settings → {desktop ? 'Reminders' : 'Notifications'}</strong>.</p>
        </>}
      </Topic>
      <Topic title="Estimates, files and links">
        <p>In <strong>Estimate</strong>, enter <strong>1.5h</strong> or <strong>1,5h</strong> for 90 minutes.</p>
        <p>{desktop ? <>In the Inbox editor, open <strong>Files and checklists</strong>. Select <strong>Link a file or folder</strong> and then <strong>Copy a file into the collection</strong> to add a file.{desktopAdapter?.importFiles && <> To turn a file into a new Inbox item, select <strong>Import file</strong> in <strong>Inbox</strong> or drop the file on it.</>}{desktopAdapter?.externalPaths && <> For a large file, choose <strong>Link external file</strong> when the editor offers it. It stays where it is.</>}</>
          : <>To add a photo or file to an Inbox item, open <strong>More details → Files</strong> in its editor and select <strong>Import file</strong>. PlainDo saves a copy in your collection. To use a file that is already there, select <strong>Link existing file</strong>.</>}</p>
        <p>PlainDo skips a duplicate web address in the same item. You can use that address on other items.</p>
        <p>When deleting an item, select <strong>Also delete</strong> beside a file to remove it too. This is available for files in <code>files/</code> that only this item links to. The file stays in place while you can still undo the deletion. If PlainDo cannot check a file, it tells you that the file will stay.</p>
        <p>PlainDo shows the name of a linked file and a small picture of a photo. Open the menu next to a file to see or copy its full path. <strong>External</strong> marks a file outside your collection. {desktop ? 'You can also rest the pointer on the name to see the path.' : 'PlainDo for Android does not open external files.'}</p>
        <p>To delete only the file, open the menu next to it and select <strong>Delete file</strong>. Confirm to check the file and remove its link. The item stays. <strong>Undo</strong> keeps the file and restores its link.</p>
        <p>For a single voice note or photo capture, <strong>⋯</strong> lets you open it in another app, download it or delete the item. <strong>Delete both</strong> removes the item and its file. <strong>Undo</strong> restores them. A file linked from another item stays.</p>
        <p>If PlainDo confirms that another linked file is missing, choose <strong>Choose file again</strong> from its file menu to link a replacement.</p>
        <p>Play an audio file with the button next to it. Playback stops when you leave the list or PlainDo locks.</p>
        {desktop && desktopAdapter?.externalPaths && <p>Choosing an external file or folder that is already linked to the item shows <strong>Already linked</strong>.</p>}
      </Topic>
      <Topic title="Projects, Calendar and Weekly Review">
        <p>A <strong>Project</strong> holds the steps toward an outcome. Use <strong>Calendar</strong> for commitments that happen at a set time. Use <strong>Weekly Review</strong> to check what’s open, what’s coming up and what each active project needs next.</p>
        <p><strong>Needs a next step</strong> shows projects with no available action, open waiting item, upcoming linked event or scheduled next step. A future start or linked Tickler shows its date in Projects. Actions appear in <strong>Next Actions</strong> when they’re available.</p>
        <p>In <strong>Horizons</strong>, use <strong>Altitudes</strong> to browse levels or <strong>Hierarchy</strong> to follow relationships. {desktop && <>Use <strong>Mind map</strong> to see the same relationships from top to bottom. </>}Open an Area of Focus to see its active projects. Select <strong>Link existing project</strong> to connect a project. <strong>Undo</strong> restores its previous connection.</p>
        <p>To link an existing calendar event, open the project’s <strong>⋯</strong> menu and choose <strong>Link calendar event</strong>. Under <strong>Linked events</strong>, choose <strong>Remove from project</strong> from an event’s <strong>⋯</strong> menu to remove it from the project. The event stays in your calendar.</p>
        <p>At the bottom of Home, select <strong>Start</strong> beside <strong>Weekly Review</strong>. Choose <strong>Continue</strong> to pick up where you left off.{desktop && <> You can also start a review in <strong>GTD Lists → Checklists</strong>.</>}</p>
        <p>In <strong>Next Actions</strong>, select the scheduled Weekly Review to open it. To edit its action, open its menu and choose <strong>Edit item</strong>.</p>
        <p>To see times as 24-hour or 12-hour, choose <strong>Settings → Appearance → Time format</strong>. Your files and calendar events keep the same times.{desktop && <> In an event{hasReminders && <> or <strong>Remind me</strong></>}, type the time or open the clock and choose the hour and minute. <strong>End time</strong> shows the event duration.</>}</p>
        {desktop && <p>In the Calendar pane on the right, scroll to any hour. While dragging a task or an event, hold it near the top or bottom of the hours to scroll. Select an event to open it, <strong>Open day</strong> to see the day in the main view, or <strong>+ Event</strong> to add an event for that day.</p>}
        {desktop && <p>In the main Calendar view, select <strong>Calendars</strong> beside <strong>Agenda</strong> to show or hide calendars. Use <strong>Settings → Calendar</strong> to manage your calendars.</p>}
        <p>{!desktop && <>Touch and hold an event to start dragging it. </>}Over the hours, a faint copy shows the new start time. In <strong>Month</strong>, the target day gets a soft fill and the event keeps its time. Select <strong>Undo</strong> after a move to put it back.</p>
        {desktop && <p>While dragging an event, eligible lists get a soft fill and the active one says <strong>Move here</strong>. Drop there to open <strong>Move</strong> and review the change. To cancel, press Escape or release the event away from a destination.</p>}
        <p>Open an event and choose <strong>Move to list</strong>. When a move between a list and Calendar leaves fields out, confirm the listed fields before moving. If PlainDo is checking the server version, wait or choose <strong>Try again</strong> if the check fails. If the event shares a calendar file with a task or journal entry, PlainDo blocks the move to protect the other item. When available, <strong>Copy to list</strong> keeps the original event in Calendar.</p>
        <p>To duplicate an editable event in Calendar, select <strong>Copy</strong> beside its title. The new form starts with the selected event’s date and time. For a repeating event, it copies the occurrence you opened. Change any details and select <strong>Save</strong> to create the new event, or <strong>Cancel</strong> to return to the original.</p>
        {desktop && <p>Drag an event from the Calendar pane onto an open destination list or its sidebar button. On Home you can also drop it on <strong>Inbox</strong> or <strong>Next Actions</strong>. Next Actions moves it to <strong>All Actions</strong>, where it appears in Next Actions when available.</p>}
        <p>Moves between lists and Calendar keep the project links that PlainDo can match. If an event has several projects and you move it to All Actions, choose one. <strong>Copy to list</strong> keeps the event and its links in Calendar.</p>
        {desktop && <p>To link a calendar event to a project, drag it from the Calendar pane onto a project. Drop where it says <strong>Link here</strong>. Select <strong>Undo</strong> to remove the new link.</p>}
        <p>If a move between Inbox and Calendar needs the calendar account again, choose <strong>Calendar settings</strong> in the Inbox message. Reconnect that account to finish the move. <strong>Stop transfer and keep copies</strong> keeps the copies already saved.</p>
        {!desktop && <p>In Calendar, tap <strong>+</strong> to add an event. The icon with three lines opens <strong>Day</strong>, <strong>Week</strong>, <strong>Month</strong> and <strong>Agenda</strong>, and chooses which calendars you see. You can also tap a calendar’s name at the bottom. In Day, Week and Month, swipe left for the next period or right for the previous one. Touch the calendar again to stop a slide. In Month, you can also use the arrows beside the month or tap the month to choose a date. With reduced motion, the calendar settles as soon as you lift your finger. The icon with today’s date takes you back to today. To search your lists and events, tap the magnifier.</p>}
        <p>To go to another date, choose the title above the calendar, such as <strong>{desktop ? '7–13 Dec' : 'December 2026'}</strong>. In Day and Week, {desktop ? 'click' : 'tap'} an empty hour to add an event there. The red line shows the current time. When a day in Month has more events than fit, <strong>+2</strong> means two more: choose the day to see them all.</p>
        {!desktop && <p>In <strong>Settings → Calendar</strong>, tap <strong>Default calendar</strong> to choose where new events start. The dot shows each calendar’s color. The selected circle marks the default. Open <strong>Calendar strip</strong> to choose which names appear at the bottom of Calendar. This choice only changes the shortcuts. In a calendar view, open <strong>Views and calendars → Add calendar</strong> to connect a calendar.</p>}
        {!desktop && <p>On supported launchers, go to <strong>Settings → Calendar</strong>, tap <strong>Add</strong> beside <strong>Calendar shortcut</strong> and confirm in Android. After using the shortcut, tap the PlainDo icon to return to your previous screen or your startup screen. To remove the shortcut, touch and hold it on your home screen.</p>}
        <p>To change a calendar’s display color, select its color swatch in <strong>Settings → Calendar</strong> after opening its account. The row menu offers <strong>Reset color</strong> after a change. For holidays, select the swatch beside the country. These colors are preferences on this device.</p>
        <p>Calendar opens in the view you used last, and events that are over look fainter. To start the week on another day, choose <strong>Settings → Calendar → Start of the week</strong>.</p>
        <p>To see a country’s public holidays, choose it in <strong>Settings → Calendar → Holidays</strong>. {!desktop && <>To see birthdays from your contacts, select <strong>Contact birthdays</strong> there and allow access. Names and dates stay on this phone. </>}You can’t edit these days, and PlainDo doesn’t send reminders for them.</p>
      </Topic>
      {!desktop && <Topic title="Home screen widgets">
        <p>Add PlainDo from the widgets of your home screen.</p>
        <p><strong>Write</strong> opens a new item for <strong>Inbox</strong>. {recording && <><strong>Record</strong> starts a voice note. </>}<strong>Overview</strong> shows what is in your lists. Make it taller to see projects, today’s events and your pinned views. Tap a row to open it.</p>
        <p>While Overview is on your home screen, PlainDo also syncs about every 30 minutes in the background. Without it, or if Android has closed PlainDo, changes from another device arrive when you open the app.</p>
        <p>To see your wallpaper through Overview, touch and hold it, open its settings and change <strong>Background opacity</strong>.</p>
        <p>An email moved to Calendar shows its subject and email app. With App Lock on, Overview shows counts and hides event titles, email apps and view names.</p>
      </Topic>}
      <Topic title="Where your data lives">
        <p>Your lists are ordinary text files in the collection you chose. Calendar events stay in their own calendar. When you’re offline, you can still work with the lists already on your device.</p>
        <p>Open a saved item’s <strong>More details</strong> to see and copy its <strong>Original GTD.txt line</strong>. If the item needs review, the line appears with its diagnostics.</p>
        {storage === 'folder' && <p>To check for changes from other apps, use <strong>Settings → {desktop && 'Storage → '}Refresh from folder</strong>.</p>}
        {desktop && desktopAdapter?.backup && <p>For a full backup or to restore a saved copy, open <strong>Settings → Storage → Backup and restore</strong>.</p>}
        {!desktop && storage === 'folder' && <>
          <p>In <strong>Settings → Backup and restore</strong>, use <strong>Back up now</strong> to copy your lists, checklists and files to a folder you choose.</p>
          <p><strong>Restore</strong> creates a collection inside an empty folder. Choose <strong>Open collection</strong> and select the new subfolder to use it. Choose <strong>Done</strong> to keep using your current collection. On first setup, start with <strong>Restore from backup</strong>.</p>
        </>}
        {storage === 'webdav' && <p>Changes made on two devices are combined when they touch different items or different details of the same item. When both change the same detail, PlainDo asks you which one to keep.</p>}
        {storage && <p>If a list file is deleted outside PlainDo, choose <strong>Restore</strong> to bring back missing items or <strong>Keep empty</strong> to dismiss the saved copy. Restore counts identical lines across all lists, so an item you moved stays where you put it.</p>}
        {desktop && <p>If your sync app leaves a second copy of a list, such as <strong>inbox (conflicted copy).txt</strong>, PlainDo tells you its name. Copy what you need into your lists, then delete the second file.</p>}
        {storage === 'webdav' && <p>Changes sync when your WebDAV server is reachable. A locked list keeps its change pending. After the server unlocks the list, use <strong>Settings → Sync now</strong> to retry it.</p>}
        <p>PlainDo starts in <strong>Dark</strong> until you choose a theme in <strong>Settings → Appearance → Theme</strong>. Choose <strong>System</strong> to follow your device’s theme.</p>
        {(!desktop || desktopAdapter?.settingsTransfer) && <p>To use the same choices on another device, such as theme, time format and sorting, open <strong>Settings → {desktop ? 'Setup → ' : ''}Transfer settings</strong> and select <strong>Export</strong>. On the other device, select <strong>Import</strong> and choose that file. PlainDo shows what will change first. Accounts, passwords and lists are not in the file, so connect your accounts again there.</p>}
        {(!desktop || desktopAdapter?.updates) && <>
        <p>Open <strong>Settings → Updates</strong> to see your installed version.
          Choose <strong>Check for updates</strong> to check now. Turn <strong>Check for updates automatically</strong> on or off to control daily checks.</p>
        {desktop && <p>When an update is available, choose <strong>Update</strong> there or in the toolbar.</p>}
        {desktop && globalThis.window?.__PLAINDO_APPIMAGE__ && <p>Save your edits, then choose <strong>Restart to update</strong> to replace the AppImage. If you see <strong>Download</strong>, save the new AppImage in a folder you can write to and make it executable.</p>}
        </>}
        {desktop && isWindows && <p>If Windows says it cannot find WebView2, run the PlainDo setup while connected to the internet or install the <a href="https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download" target="_blank" rel="noreferrer">Microsoft Edge WebView2 Runtime</a> before opening the portable app. For an offline PC, use Microsoft’s Evergreen Standalone Installer.</p>}
      </Topic>
    </section>
    {capture}
    <a className="help-guide-link" href={guideUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => {
      if (!isTauri()) return;
      event.preventDefault();
      event.stopPropagation();
      setGuideProblem(false);
      void openExternalLink(guideUrl).catch(() => setGuideProblem(true));
    }}>Full PlainDo guide <ArrowUpRight aria-hidden size="0.85em" /></a>
    {guideProblem && <p className="error" role="alert">Could not open the guide. Try again.</p>}
  </div>;
}

export function Help({ storage, onBack }: { storage?: StorageProvider; onBack: () => void }) {
  return <section className="query-screen help-screen" aria-labelledby="help-heading">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back onClick={onBack}>
        <ArrowLeft aria-hidden size={18} /> Settings
      </button>
      <h1 id="help-heading" tabIndex={-1}>Help</h1>
    </header>
    <HelpTopics storage={storage} />
  </section>;
}
