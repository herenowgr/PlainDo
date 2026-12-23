// SPDX-License-Identifier: MIT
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
    <summary>{title}</summary>
    <div className="help-topic-body">{children}</div>
  </details>;
}

/** Update the relevant offline topic whenever its feature changes (DS-HELP-01). */
export function HelpTopics({ storage, desktop = false, capture }: {
  storage?: StorageProvider; desktop?: boolean; capture?: ReactNode;
}) {
  const [guideProblem, setGuideProblem] = useState(false);
  const recording = useVoiceRecordingSetting().supported;
  return <div className="help-content">
    <section aria-labelledby="help-basics">
      <h2 id="help-basics" className="help-basics-heading">How PlainDo works</h2>
      <Topic title="From Inbox to a next action" initiallyOpen={desktop}>
        <p>Capture what’s on your mind in <strong>Inbox</strong>. When you’re ready, open the item and decide what it means.</p>
        <p>One step goes to <strong>Actions</strong>. More than one step goes to <strong>Projects</strong>. If someone else needs to act, use <strong>Waiting For</strong>.</p>
        {desktop && <p>Get the PlainDo add-on for Thunderbird from <strong>Settings → Add-ons</strong>. In Thunderbird, open a message and select <strong>Save to PlainDo Inbox</strong>.
          In PlainDo, select <strong>Open in Thunderbird</strong> under the subject to reopen the message.</p>}
        {desktop && <p>MailCraft connects in <strong>Settings → Add-ons</strong> too. Select one email in MailCraft and press the shortcut, <strong>Ctrl+Alt+M</strong> unless you change it. The first time, choose the folder with your <code>inbox.txt</code>.
          The connection uses MailCraft’s control channel, which lets other programs on this computer read and move your email.</p>}
      </Topic>
      <Topic title="Telegram and voice notes">
        {recording && <p>Hold <strong>New Item</strong> to record a voice note.{!desktop && <> The <strong>Record</strong> widget starts one from your home screen.</>} You can lift your finger while it records. <strong>Save to Inbox</strong> adds it to <strong>Inbox</strong> with a player.{desktop && <> From the keyboard, press <strong>Shift+Enter</strong> on <strong>New Item</strong>.</>}</p>}
        {recording && <p>{desktop ? 'If you press Escape or lock PlainDo, the recording ends and is saved.' : 'If you go back, leave PlainDo, turn the screen off or answer a call, the recording ends and is saved.'} To delete it, select <strong>Discard</strong>. To turn recording off, choose <strong>Settings → Appearance → Voice recording → Off</strong>.</p>}
        <p>To turn a voice note into a task, open <strong>Move to</strong> on it and choose a list, such as Actions. The recording moves with it and still plays there.</p>
        <p>Send text, voice messages or photos to your own Telegram bot, and PlainDo adds them to <strong>Inbox</strong>. Set it up in <strong>Settings → Add-ons</strong>. It is off until you connect a bot. For each step, see the <a href={telegramGuideUrl} target="_blank" rel="noreferrer">Telegram guide on GitHub</a>.</p>
        <p>In a message you type, <strong>@phone</strong> becomes a context and <strong>+project</strong> links to a project. A forwarded message stays as plain text.</p>
        <p>Open PlainDo at least once a day. Telegram keeps new messages for PlainDo for 24 hours. Older messages stay in your Telegram chat.</p>
        <p>Photos sent together become one item. Telegram makes photos smaller. To keep the original quality, send the photo as a file.</p>
        <p>Audio is saved in <code>files/audio/</code> and photos in <code>files/images/</code>. Telegram gives PlainDo files of up to 20 MB. Videos and other files are not imported.</p>
        <p>Telegram can read what you send to the bot. The bot’s token is encrypted on this device and is never saved with your lists.</p>
        {storage === 'folder' && <p>With a folder on this device, connect Telegram on one device only.</p>}
      </Topic>
      <Topic title="What shows up in Next Actions">
        <p><strong>Next Actions</strong> shows work you can do now. A future start date, an unfinished prerequisite or an open subtask can keep an action out. <strong>All Actions</strong> shows why an action is waiting.</p>
        <p>A context such as <strong>@home</strong> or <strong>@calls</strong> shows where or how you can do an action. Add, rename or delete contexts in <strong>Settings → Contexts</strong>.{desktop && <> In the sidebar, right-click a context for its menu.</>}</p>
        <p>After <strong>Complete</strong>, look under <strong>Completed</strong> or <strong>Closed</strong> in the original list{desktop && ' or under Next Actions'}. Use <strong>Archive</strong> for one item or <strong>Archive all</strong> for the whole section. To archive as soon as you complete an item, choose <strong>After completion → Move to Archive</strong> in Settings.</p>
        {desktop && <p>Right-click an item for the same menu as its three dots. From the keyboard, press <strong>Shift+F10</strong>.</p>}
        <p>A repeating action creates its next occurrence when you complete it. Archiving the closed item later leaves that occurrence in place.</p>
        <p>To set a reminder for a task, open its menu, select <strong>Remind me</strong> and choose a date and time. The reminder stays on this device and isn’t written in your files. Completing or removing the task cancels it, and a repeating task starts again without one.</p>
        <p>When a reminder appears, select <strong>Snooze</strong> to see it again later. Set <strong>Snooze time</strong> and the <strong>Default reminder</strong> for new events in <strong>Settings → {desktop ? 'Reminders' : 'Notifications'}</strong>.</p>
      </Topic>
      <Topic title="Estimates, files and links">
        <p>In <strong>Estimate</strong>, enter <strong>1.5h</strong> or <strong>1,5h</strong> for 90 minutes.</p>
        <p>{desktop ? <>To add a photo or file to an item, open it, select <strong>Link a file or folder</strong> and then <strong>Copy a file into the collection</strong>. To turn a file into a new Inbox item, select <strong>Import file</strong> in <strong>Inbox</strong> or drop the file on it. For a large file, choose <strong>Link external file</strong>. It stays where it is.</>
          : <>To add a photo or file to an item, open it and select <strong>Import file</strong>. PlainDo saves a copy in your collection. To use a file that is already there, select <strong>Link existing file</strong>.</>}</p>
        <p>PlainDo skips a duplicate web address in the same item. You can use that address on other items.</p>
        <p>When deleting an item, select <strong>Also delete</strong> beside a file to remove it too. This is available for files in <code>files/</code> that only this item links to. The file stays in place while you can still undo the deletion. If PlainDo cannot check a file, it tells you that the file will stay.</p>
        <p>PlainDo shows the name of a linked file and a small picture of a photo. Open the menu next to a file to see or copy its full path. <strong>External</strong> marks a file outside your collection. {desktop ? 'You can also rest the pointer on the name to see the path.' : 'PlainDo for Android does not open external files.'}</p>
        <p>To delete only the file, open the menu next to it and select <strong>Delete file</strong>. The item stays.</p>
        <p>Play an audio file with the button next to it. Playback stops when you leave the list or PlainDo locks.</p>
        {desktop && <p>Choosing an external file or folder that is already linked to the item shows <strong>Already linked</strong>.</p>}
      </Topic>
      <Topic title="Projects, Calendar and Weekly Review">
        <p>A <strong>Project</strong> holds the steps toward an outcome. Use <strong>Calendar</strong> for commitments that happen at a set time. Use <strong>Weekly Review</strong> to check what’s open, what’s coming up and what each active project needs next.</p>
        <p>To start a Weekly Review, {desktop ? <>open <strong>GTD Lists → Checklists</strong> and select <strong>Start Weekly Review</strong>. Home shows it when it is due or in progress.</>
          : <>select <strong>Start Weekly Review</strong> at the bottom of Home.</>}</p>
        <p>To see times as 24-hour or 12-hour, choose <strong>Settings → Appearance → Time format</strong>. Your files and calendar events keep the same times.{desktop && <> When you edit an event, type a time such as <strong>13:35</strong> or <strong>1:35 pm</strong>.</>}</p>
        {desktop && <p>To add an event for the day you are viewing, select <strong>+ Event</strong> in the Calendar pane on the right.</p>}
        {!desktop && <p>In Calendar, tap <strong>+</strong> to add an event. The icon with three lines opens <strong>Day</strong>, <strong>Week</strong>, <strong>Month</strong> and <strong>Agenda</strong>, and chooses which calendars you see. You can also tap a calendar’s name at the bottom. Swipe to move to the next or previous period. The icon with today’s date takes you back to today. To search your lists and events, tap the magnifier.</p>}
        <p>To go to another date, choose the title above the calendar, such as <strong>{desktop ? '7–13 Dec' : 'December 2026'}</strong>. In Day and Week, {desktop ? 'click' : 'tap'} an empty hour to add an event there. The red line shows the current time. When a day in Month has more events than fit, <strong>+2</strong> means two more: choose the day to see them all.</p>
        <p>Calendar opens in the view you used last, and events that are over look fainter. To start the week on another day, choose <strong>Settings → Calendar → Start of the week</strong>.</p>
        <p>To see a country’s public holidays, choose it in <strong>Settings → Calendar → Holidays</strong>. {!desktop && <>To see birthdays from your contacts, select <strong>Contact birthdays</strong> there and allow access. Names and dates stay on this phone. </>}You can’t edit these days, and PlainDo doesn’t send reminders for them.</p>
      </Topic>
      {!desktop && <Topic title="Home screen widgets">
        <p>Add PlainDo from the widgets of your home screen.</p>
        <p><strong>Write</strong> opens a new item for <strong>Inbox</strong>. {recording && <><strong>Record</strong> starts a voice note. </>}<strong>Overview</strong> shows what is in your lists. Make it taller to see projects, today’s events and your pinned views. Tap a row to open it.</p>
        <p>While Overview is on your home screen, PlainDo also syncs about every 30 minutes in the background. Without it, or if Android has closed PlainDo, changes from another device arrive when you open the app.</p>
        <p>To see your wallpaper through Overview, touch and hold it, open its settings and change <strong>Background opacity</strong>.</p>
        <p>With App Lock on, Overview shows numbers without event titles or view names.</p>
      </Topic>}
      <Topic title="Where your data lives">
        <p>Your lists are ordinary text files in the collection you chose. Calendar events stay in their own calendar. When you’re offline, you can still work with the lists already on your device.</p>
        <p>Open a saved item’s <strong>More details</strong> to see and copy its <strong>Original GTD.txt line</strong>. If the item needs review, the line appears with its diagnostics.</p>
        {storage === 'folder' && <p>To check for changes from other apps, use <strong>Settings → {desktop && 'Storage → '}Refresh from folder</strong>.</p>}
        {desktop && <p>For a full backup or to restore a saved copy, open <strong>Settings → Storage → Backup and restore</strong>.</p>}
        {!desktop && storage === 'folder' && <>
          <p>In <strong>Settings → Backup and restore</strong>, use <strong>Back up now</strong> to copy your lists, checklists and files to a folder you choose.</p>
          <p><strong>Restore</strong> creates a collection inside an empty folder. To use that copy, choose <strong>Open restored collection</strong> and select the new subfolder. On first setup, start with <strong>Restore from backup</strong>.</p>
        </>}
        {storage === 'webdav' && <p>Changes made on two devices are combined when they touch different items or different details of the same item. When both change the same detail, PlainDo asks you which one to keep.</p>}
        {storage && <p>If a list file is deleted outside PlainDo, a notice offers <strong>Restore</strong> to bring back the last copy, or <strong>Keep empty</strong>.</p>}
        {desktop && <p>If your sync app leaves a second copy of a list, such as <strong>inbox (conflicted copy).txt</strong>, PlainDo tells you its name. Copy what you need into your lists, then delete the second file.</p>}
        {storage === 'webdav' && <p>Changes sync when your WebDAV server is reachable. A locked list keeps its change pending. After the server unlocks the list, use <strong>Settings → Sync now</strong> to retry it.</p>}
        <p>To use the same choices on another device, such as theme, time format and sorting, open <strong>Settings → {desktop ? 'Setup → ' : ''}Move settings to another device</strong> and select <strong>Export</strong>. On the other device, select <strong>Import</strong> and choose that file. PlainDo shows what will change first. Accounts, passwords and lists are not in the file, so connect your accounts again there.</p>
        {desktop ? <p>PlainDo looks for a newer version once a day. When there is one, <strong>Update</strong> appears at the top right. Select it and keep working while it downloads. Then select <strong>Restart to update</strong>. PlainDo closes, installs the new version and opens again. Your lists and changes that wait to sync stay as they are. The portable version shows <strong>Download</strong> instead, which opens the download page. Your installed version is in <strong>Settings → Setup</strong>. To stop the daily check, clear <strong>Settings → Privacy → Look for new versions</strong>.</p>
          : <p>Your installed version appears at the bottom of <strong>Settings</strong>. PlainDo looks for a newer one once a day. When there is one, <strong>Settings</strong> shows a small dot, and <strong>Download</strong> opens the download page. To check yourself, select <strong>Check for updates</strong>. To stop the daily check, clear <strong>Settings → Privacy → Look for new versions</strong>.</p>}
      </Topic>
    </section>
    <section aria-labelledby="help-troubleshooting">
      <h2 id="help-troubleshooting">When something is missing</h2>
      <Topic title="I can’t find an action">
        <p>Clear active filters, then check <strong>All Actions</strong> to see whether it is waiting. For a done action, check <strong>Completed</strong> in its list or look in <strong>Archive</strong>.</p>
        {desktop && <p>To narrow Archive to one source, choose <strong>Filters → Original list</strong>.</p>}
      </Topic>
      <Topic title="I can’t see a calendar event">
        <p>Check the date and which calendars are visible.{!desktop && <> A dot on the icon with three lines means that some are hidden.</>} If a linked event says <strong>Not found in calendar</strong>, look for it in the calendar where it was created.</p>
        <p>If CalDAV asks you to wait, your saved events and changes stay available. PlainDo resumes syncing when the wait ends and the app is active.</p>
        {desktop && <p>Manage calendar alerts in <strong>Settings → Reminders</strong>. In supported builds, Windows can show reminders while PlainDo is open or minimized. Quitting PlainDo stops delivery.</p>}
      </Topic>
    </section>
    <section aria-labelledby="help-credits">
      <h2 id="help-credits">Acknowledgements</h2>
      <Topic title="Fossify Calendar">
        <p>PlainDo’s calendar is inspired by <a href="https://github.com/FossifyOrg/Calendar" target="_blank" rel="noreferrer">Fossify Calendar</a>, a free and open source calendar for Android. Its look and ideas shaped our Month, Week and Agenda views, the buttons that switch views and choose calendars on Android, the fainter past events, Holidays and Contact birthdays. Thank you to everyone who builds it.</p>
        <p>PlainDo includes no Fossify code. It is a separate project and is not affiliated with or endorsed by Fossify.</p>
      </Topic>
      <Topic title="Holiday data">
        <p>Holidays come from <a href="https://github.com/commenthol/date-holidays" target="_blank" rel="noreferrer">date-holidays</a> by commenthol and contributors, based largely on Wikipedia. The data is licensed under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">CC BY-SA 4.0</a> and was converted for use in PlainDo.</p>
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
