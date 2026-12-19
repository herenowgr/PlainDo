<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/plaindo-horizontal-dark.png">
    <img src="assets/readme/plaindo-horizontal-light.png" alt="PlainDo" width="316">
  </picture>
</p>

<p align="center">
  <strong>Your GTD, made simple. Your lists, in your own plain-text files.</strong><br>
  An open-source Getting Things Done app for Android.
</p>

<p align="center">
  <a href="https://plaindo.eu">Website</a> ·
  <a href="#install">Download</a> ·
  <a href="#features">Features</a> ·
  <a href="#where-your-lists-live">Storage</a> ·
  <a href="https://github.com/herenowgr/GTD.txt">GTD.txt format</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#develop">Develop</a>
</p>

<p align="center">
  <img src="assets/readme/hero.webp" alt="Three PlainDo screens: a project with available and blocked actions and Add waiting item, Home with three events today, and Next Actions with seven actions" width="640">
</p>

---

Capture what's on your mind, decide what it means, and open **Next Actions** to see what you can do right now. PlainDo keeps your projects, checklists and calendar in one app, and keeps your lists in ordinary `.txt` files that you own.

- **Plain text.** Every list is a text file in the open [GTD.txt](https://github.com/herenowgr/GTD.txt) format, built on todo.txt. Open it in any editor; it stays usable without PlainDo.
- **Your storage.** A folder on your phone, or a WebDAV server you choose. There is no PlainDo account and no PlainDo server between you and your lists.
- **Offline.** PlainDo keeps working without a connection and syncs your changes when you're back online.
- **Open source** under the MIT License.

More about PlainDo, GTD and the GTD.txt format at **[plaindo.eu](https://plaindo.eu)**.

## Features

### From Inbox to Next Actions

<p align="center">
  <img src="assets/readme/flow.webp" alt="Two screens: New Item with Plan the trip to Lisbon going to Inbox, and Move to with all the lists" width="460">
</p>

1. **Capture.** Tap **New Item**, type, save. It lands in your Inbox.
2. **Clarify.** Move each item to where it belongs: an action, a project, Waiting For, or later.
3. **Do.** Next Actions leaves out what's blocked, waiting on another step, or not due to start yet.

### All of GTD, built in

- **All nine lists:** Inbox, Actions, Projects, Waiting For, Someday / Maybe, Ticklers, Reference, Horizons of Focus (H2 to H5) and the Archive.
- **Projects** show available actions, blocked actions and waiting items. Use **Without next action or waiting item** to find active projects with neither an available action nor an open Waiting For item. Add an action or a waiting item directly from a project. Move a project to Someday / Maybe to defer it while keeping its linked items.
- **Subtasks and dependencies:** break an action into steps, or let "Book the hotel" wait until "Compare flights" is done.
- **Ticklers** come back to your Inbox on their date.
- **Repeats** every few days, weeks, months or years. If several rules apply, choose one or complete without repeating.
- **Archive** shows the original list, priority and available dates. Restore names the destination and supports Undo.
- **Contexts, priorities, start and due dates, time estimates and energy**, all through forms, so you never type `key:value` by hand. You can still edit a record as plain text.
- **Undo** for completing, moving, deleting and other changes. The Undo notice stays for five seconds (longer with TalkBack or Android's "Time to take action" setting), and the same action repeated while it is visible, such as deleting three items, is undone in one tap.

### When your lists grow

<p align="center">
  <img src="assets/readme/filters.webp" alt="Next Actions filtered to 15 minutes or less and @computer: 2 of 7 actions fit, with a Clear button" width="300">
</p>

- **Quick filters** on Next Actions: tap the time you have (5, 15, 30 minutes, 1 hour), your energy or a context. Next Actions shows how many actions fit and which filters are on, and **Clear** turns them all off.
- **Saved views:** save any filter, give it a color and an icon, and pin it to Home with a live count.
- **Search** across all your lists and your calendar, also offline. Search and saved views show the same reasons and prerequisite warnings as the action list, including prerequisites that could not be confirmed after a failed list read.
- **Linked files:** attach tickets, PDFs and photos to an item. They are stored in your collection's `files/` folder.
- **Share to PlainDo** from other apps: text, links and files go to your Inbox.
- **App shortcuts** for New Item, Next Actions, Calendar and Search.
- **Reminders** for actions due today, ticklers back in your Inbox, and calendar events.
- **Light, dark and true black** themes.
- **Help** under Settings explains how each part of the app works.

### Calendar

Open **Calendar → Connect calendar** and choose **Android calendars** or **CalDAV**. Show calendars already available to Android, including Google Calendar when it syncs to your device, or create a device-only calendar. Android calendars and calendars from one or more CalDAV accounts appear together. Open **Calendars** to choose what to show, set a writable **Default calendar**, or use **Add calendar**.

Connect CalDAV with an account URL to discover its calendars, or enter a specific calendar URL to connect just that calendar. Sync starts when you confirm your selection. To refresh calendars, pull down from the top of the Calendar view and release, or choose **Settings → Calendar → Sync now**.

The Android event editor uses 24-hour time. Use **More details → Repeat** to choose weekly days or a monthly pattern, and **Ends** to stop on a date or after a number of events. When editing or deleting a series, choose **This event** or **All events**.

Under **More details → Reminders**, set up to three reminders. In Android calendars that support email reminders, **Type** offers **Notification** and **Email**. Your calendar provider handles email delivery.

If a CalDAV refresh is incomplete, PlainDo keeps previously saved events it could not verify and retries on the next sync.

To move a standalone event to another calendar, choose a writable calendar in **Edit event** and save. To turn an event into a task, use **Move to list** and confirm any fields that will be left behind. **Copy to list** keeps the original event in Calendar.

For CalDAV reminders at the scheduled time, turn on **Settings → Notifications → Calendar reminders** and grant **Alarms & reminders** access if Android asks.

Use Day, Week, Month or Agenda. Home shows how many events you have today. You can move a compatible list item to the calendar, or move a single editable event back to a list. PlainDo keeps the source until it confirms the save at the destination. A transfer already underway can finish while its calendar is hidden.

Drag a standalone event in Day, Week or Month to reschedule it. On Android, touch and hold first. Drop on a date to keep its time or on the hour grid to change it, then use **Undo** if needed.

<p align="center">
  <img src="assets/readme/calendar.webp" alt="Calendar Day timeline and Week grid with all-day and timed events" width="460">
</p>

### Checklists

Reusable checklists, such as packing for a trip, are text files too, in `checklists/`, with templates in `checklists/templates/`.

With WebDAV, checklists you have opened stay available offline. Pending edits and new checklists sync when you reconnect.

<p align="center">
  <img src="assets/readme/checklists.webp" alt="A packing checklist with 3 of 6 checked, and the Weekly Review checklist with its 11 steps" width="460">
</p>

- Create a checklist from a template, or start a blank one.
- Use **Link checklist** in an item’s editor to link a saved checklist, start a blank one or make a copy from a template.
- **Uncheck all** when you start again.
- Start the **Weekly Review** from Home or select a weekday under **Settings → Weekly Review → Repeat every**. Open the scheduled action in **Next Actions**. When another review is open, choose whether to continue it or start fresh. The built-in review saves its checks in `checklists/weekly-review.txt`. **Continue Weekly Review** returns to the last step you opened on this device. On Windows, open it from Home or Checklists and keep the guide beside Calendar or the active step at desktop width.

## Your lists are plain text

A PlainDo collection is one folder:

```text
my-lists/
├── inbox.txt
├── todo.txt
├── projects.txt
├── waitingfor.txt
├── somedaymaybe.txt
├── ticklers.txt
├── reference.txt
├── horizons.txt
├── done.txt
├── contexts.txt
├── files/
└── checklists/
```

That's the nine lists, plus the optional `contexts.txt` with the contexts you reuse, `files/` for linked files and notes, and `checklists/` with its `templates/`.

One item is one line, in todo.txt syntax with a few extra fields:

```text
2026-12-11 Compare flights +lisbon @computer est:15m id:flights
2026-12-11 Book the hotel +lisbon @computer after:flights
2026-12-08 Call the dentist @phone due:2026-12-18
```

PlainDo preserves unfamiliar fields and records you didn't change. When it detects edits from another app or device, it combines independent changes and asks you to review conflicts. If one list file is deleted elsewhere, PlainDo tells you and creates an empty one. If several are missing or the folder itself is gone, PlainDo stops until you restore them or choose another folder. The [GTD.txt repository](https://github.com/herenowgr/GTD.txt) specifies the format.

## Where your lists live

On first launch PlainDo asks where to keep your lists. You can switch later in **Settings → Storage**; switching never deletes anything.

- **A folder on this device.** Choose a writable folder in the Android folder picker. Other apps can read and edit the list files there. If PlainDo keeps two versions after an interrupted save, it names the recovery copy so you can compare them.
- **A WebDAV server.** Enter your HTTPS WebDAV address, browse to an existing GTD.txt folder or create a new one. PlainDo creates any missing list files after you confirm. While the app is open it syncs every minute; pull down on Home or a list to sync now. The server needs a certificate that Android trusts; self-signed certificates are not supported.
- **Collection diagnostics.** A readable WebDAV collection can be opened with invalid dates or duplicate IDs. On Home, open **Collection diagnostics** and choose **Review line** to correct an open item. If a list cannot be read, fix the named file or restore access and retry.
- **Record diagnostics.** When a list row says **Record details need review**, open the item to see the issue and the original GTD.txt line. Choose **Edit original line** and save to apply a correction. **Merge prerequisite fields** can combine several valid fields into one while keeping all prerequisites. **Due date is before the start date** is a separate note. The action follows the usual availability rules.
- **Invalid creation or closure dates.** The list row shows the value from the GTD.txt file and identifies the affected date.
- **Conflicting IDs.** Diagnostics show the IDs involved and the file and line of related records. For a closed item, expand **Record details need review** in the list.
- **Horizon links.** In an editor’s **More details**, choose **Area** for a project or **Parent horizon** for a horizon.
- **Project membership.** An action can link to one project and a Waiting For item can link to several. Imported tags stay in the file until explicitly changed.
- **Web links.** Open saved URLs from Actions, Projects and Reference, or edit them in **More details → URLs**.
- **External locations.** In an Action, Project or Reference item on Windows, use **Files and checklists → Link a file or folder** to keep a target in its existing location or attach a copy to the collection. Android displays stored external paths.
- **Windows Help.** Open the full PlainDo guide in your browser or choose **Try Quick Capture** to open the Inbox capture window from Help. Help and Settings show the active Quick Capture shortcut.
- **Plain-text creation.** For a destination outside Inbox, choose **Continue** in New Item and open **More details → Edit as plain text** before saving.

The calendar is optional and separate from your lists. Android handles synchronization for its calendar accounts. PlainDo handles direct CalDAV connections.

**Need a server?** [Nextcloud](https://nextcloud.com/) provides both WebDAV for your lists and CalDAV for your calendar, and you can run it yourself or use a hosted one. [Hetzner Storage Share](https://www.hetzner.com/storage/storage-share) is a managed Nextcloud. [mailbox.org](https://mailbox.org/) offers inexpensive CalDAV calendars and WebDAV storage (its Drive, from the Standard plan).

> PlainDo is independent. It is not endorsed by, sponsored by or affiliated with Nextcloud, Hetzner or mailbox.org, and these are examples, not recommendations.

## Install

PlainDo is in public beta and runs on **Android 7.0 or later**. It runs without Google Play services. APKs are available on GitHub.

### Download the APK

1. Open the [latest release](https://github.com/herenowgr/PlainDo/releases/latest). Under **Assets**, download `PlainDo-arm64.apk` for most Android phones, or `PlainDo-x86_64.apk` for an x86-64 device or emulator.
2. Open the APK on your device. If Android asks for permission, allow the browser or file manager that opened it to install apps from that source.
3. Open PlainDo, choose where to keep your lists, and tap **New Item** to capture your first thought.

### With Obtainium

<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fadd%2Fhttps%3A%2F%2Fgithub.com%2Fherenowgr%2FPlainDo">
  <img src="assets/readme/obtainium-badge.png" alt="Get PlainDo on Obtainium" width="185">
</a>

On Android with Obtainium installed, tap the badge, then tap **Add** and **Install** in Obtainium. Obtainium checks GitHub Releases for updates to PlainDo.

## Privacy

- No PlainDo account and no PlainDo server. Your lists go only to the folder or servers you choose.
- No analytics or tracking. The app's content security policy allows no outside network connections from its interface; WebDAV and CalDAV requests are made by the native Android layer to the addresses you enter.
- Your WebDAV and CalDAV passwords are encrypted with a key held in the Android Keystore. Android calendar access is requested when you choose that source.

## Develop

PlainDo is built with React 19, TypeScript and Vite, packaged for Android with [Tauri 2](https://tauri.app/). The local change journal is a Rust crate (`src-tauri/journal`). The App pins [PlainDo Core v0.1.1](https://github.com/herenowgr/plaindo-core/releases/tag/v0.1.1) for GTD.txt rules, CalDAV discovery and sync, iCalendar, and task ↔ event conversion. Native Kotlin plugins provide WebDAV and CalDAV transport, Android Calendar Provider access and device folder access on Android.

```text
src/core/          GTD.txt parser, serializer and rules (pure TypeScript)
src/application/   operations such as move, complete and repeat
src/repository/    text files, cache and change journal
src/sync/          WebDAV sync
src/calendar/      calendar engine
src/features/      screens
src-tauri/         Tauri shell, Rust journal crate, Android project
tests/             Node test runner suites
```

Use Node.js 26 LTS and run these commands from the repository root:

```sh
npm ci
npm run dev        # browser preview with demo data
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml -p plaindo-journal
```

The browser preview uses demo data. The Android app connects to a device folder or a WebDAV server.

### Build for Android

Use JDK 21, the Android SDK platform 37.0, build-tools 37.0.0, NDK 28.2.13676358, and Rust 1.100.1 with the `aarch64-linux-android` and `x86_64-linux-android` targets. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`, and put Java, Cargo and the Android tools on your `PATH`. For the Linux build dependencies, see the [GitHub Actions workflow](.github/workflows/android-release.yml).

```sh
npm run tauri -- android build --ci --apk --target aarch64 x86_64 --split-per-abi
```

The release workflow builds and verifies the reviewed commit. With signing enabled, it uploads both signed APKs and their SHA-256 checksums as a run artifact for publication to GitHub Releases.

## License

PlainDo is open source under the [MIT License](LICENSE). You can use, study, modify, and share it for personal, educational, or commercial purposes. Include the copyright and license notices when you share copies or substantial portions of the code. The app has no subscription fees or in-app telemetry.

Third-party components retain their own licenses. The bundled Manrope font is distributed under the [SIL Open Font License 1.1](brand/fonts/manrope-OFL.txt).

The screenshots show the app with sample data.

GTD® and Getting Things Done® are registered trademarks of the David Allen Company. PlainDo is not affiliated with or endorsed by the David Allen Company.
