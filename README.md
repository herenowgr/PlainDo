<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/plaindo-horizontal-dark.png">
    <img src="assets/readme/plaindo-horizontal-light.png" alt="PlainDo" width="316">
  </picture>
</p>

<h1 align="center">Know what to do next. Keep your lists as plain text.</h1>

<p align="center">
  A free, open-source Getting Things Done app for <strong>Android</strong> and <strong>Windows</strong>.<br>
  No account. No subscription. No tracking.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#your-lists-are-text-files">Your files</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="https://plaindo.eu/docs">User guide</a> ·
  <a href="#technical-details">Technical details</a>
</p>

<p align="center">
  <img src="assets/readme/hero.webp" alt="Three PlainDo screens on Android: a project with available and blocked actions, Home, and Next Actions" width="640">
</p>

You write down what is on your mind. PlainDo helps you decide what it means, and then shows only what you can do **now**. A task that waits for a date, a person or another task stays out of the way until its time comes.

Everything is saved in ordinary text files, in a folder you choose. You can open them with any editor, copy them, and take them with you if you ever stop using PlainDo.

## Install

**PlainDo is an alpha.** It works, and it still changes. Keep a backup of lists that matter to you.

Download the file for your device from [**Releases**](https://github.com/herenowgr/PlainDo/releases):

| Your device | File | How |
| --- | --- | --- |
| **Android phone or tablet**, 7.0 or later | `PlainDo-arm64.apk` | Open the file on your device and allow the installation if Android asks. Google Play services are not needed. |
| Android on x86-64, such as an emulator | `PlainDo-x86_64.apk` | The same |
| **Windows 10 or 11**, x64 | `PlainDo_…_x64-setup.exe` | Open it and follow the steps |
| Windows, without installing | `PlainDo_…_x64-portable.exe` | Open it. It needs Microsoft Edge WebView2, which most computers already have. |

The Windows files are not signed yet, so Windows may show a SmartScreen warning. You can compare the file with `SHA256SUMS.txt` in the same release before you open it. PlainDo is tested on Windows 10, and not yet on Windows 11.

**First start:** choose the folder for your lists, or an empty folder to begin. You can also connect a calendar now or later. The [user guide](https://plaindo.eu/docs) helps with each step.

**Update:** on Windows, select **Update** at the top right when it appears, then **Restart to update**. PlainDo installs only updates signed with its own key. On Android, and with the portable Windows file, download the new version and open it. Your lists stay where they are.

**Uninstall:** remove PlainDo like any other app. Your lists stay in their folder.

## What you can do

### Capture, decide, do

<p align="center">
  <img src="assets/readme/flow.webp" alt="New Item with Plan the trip to Tokyo going to Inbox, and Move to with all the lists" width="460">
</p>

1. **Capture.** Tap **New Item**, write, save. It goes to your Inbox. On Windows, press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> in any app while PlainDo is running. Hold **New Item** to record a voice note, on Windows or Android 10 and later. On Android, share text, a link or a file to PlainDo. On Android, the **Write** and **Record** widgets start a new item or a voice note from your home screen, and **Overview** shows what is in your lists.
2. **Decide.** Choose **Move to** and send it to the right list.
3. **Do.** Open **Next Actions** and pick something you can do now.

### All of GTD in one place

| Part | What it does |
| --- | --- |
| **Next Actions** | Only what is available now. **All Actions** shows the rest, with the reason each one waits. |
| **Projects** | Available and blocked actions, waiting items and linked events on one page |
| **Subtasks and prerequisites** | "Book the hotel" waits until "Compare flights" is done |
| **Waiting For** | What you expect from other people |
| **Ticklers** | Items that come back to your Inbox on their date |
| **Someday / Maybe, Reference, Horizons** | Ideas, notes and the bigger picture |
| **Repeating actions** | Every few days, weeks, months or years, from the schedule or from the day you finish |
| **Archive** | Everything you finished, with **Restore** |
| **Undo** | For completing, moving, deleting and other changes |

### Find the right task

<p align="center">
  <img src="assets/readme/filters.webp" alt="Next Actions filtered to 15 minutes or less and @computer" width="300">
</p>

- **Filter by what you have:** time, energy, place or tool.
- **Remind me:** set a date and time for any open task. The reminder stays on your device.
- **Save a view** with its own color and icon, and pin it to Home.
- **Search** all your lists and your calendar, even offline.

### See your calendar next to your tasks

<p align="center">
  <img src="assets/readme/windows-home.webp" alt="PlainDo on Windows: Home, with today's calendar on the right" width="760">
</p>

- **Day, Week, Month and Agenda** views.
- **Android:** calendars already on your phone, a calendar only on the device, or CalDAV.
- **Windows:** a local calendar or CalDAV accounts, such as Nextcloud.
- **Turn a task into an event** and back. The original stays until the copy is confirmed.
- **Repeating events, reminders and drag to reschedule.**
- **Public holidays** for the country you choose and, on Android, **birthdays from your contacts**.

The calendar is inspired by [Fossify Calendar](https://github.com/FossifyOrg/Calendar), a free and open source calendar for Android. [Read more](#fossify-calendar).

### Checklists and Weekly Review

<p align="center">
  <img src="assets/readme/checklists.webp" alt="A packing checklist and the Weekly Review checklist" width="460">
</p>

- **Checklists** for things you do again and again, with templates. **Uncheck all** when you start over.
- **Weekly Review** guides you through your lists step by step, and remembers where you stopped.

### And more

- Link files, folders and web addresses to a task.
- **Voice notes:** hold **New Item**, press <kbd>Shift</kbd> + <kbd>Enter</kbd> on it, or tap the **Record** widget on Android. The recording goes to your Inbox and plays inside PlainDo. To turn this off, choose **Settings → Appearance → Voice recording**.
- Play other linked audio files inside PlainDo.
- Optional: send text, voice messages and photos to your Inbox from Telegram, with your own bot.
- Reminders for due actions, ticklers and events, with **Snooze**.
- Backup and restore.
- Move your settings to another device with a file.
- Light, dark and true black themes.
- Works offline.

## Your lists are text files

One task is one line:

```text
2026-12-11 Compare flights +tokyo @computer est:15m id:t1
2026-12-11 Book the hotel +tokyo @computer after:t1
2026-12-08 Call the dentist @phone due:2026-12-18
```

This is the open [GTD.txt](https://github.com/herenowgr/GTD.txt) format. It builds on todo.txt, so you can also start from a `todo.txt` you already have. You do not need to learn it: PlainDo has forms for everything.

**Where the files live:**

- **Windows:** a folder on your computer. To share it with your phone, let a sync app such as Nextcloud keep the folder in sync.
- **Android:** a folder on your device, or your own WebDAV server over HTTPS.

**If you edit in two places,** PlainDo combines the changes that do not touch the same task. When both sides changed the same one, it shows you both and asks. Lines and fields it does not know are kept as they are.

## Privacy

- **Your lists go only where you choose:** a folder or your own server. There is no PlainDo server for them.
- **No analytics or tracking** in the app.
- **Once a day PlainDo asks GitHub** for its latest version. It sends nothing about you or your lists. Turn it off in Settings → Privacy.
- **The microphone is used only while you record** a voice note. Turn recording off in Settings → Appearance.
- **Telegram is off** until you connect your own bot. PlainDo then talks to Telegram directly, and Telegram can read what you send to the bot.
- **MailCraft is off** until you connect it on Windows. Its control channel lets other programs on the same computer read and move your email.
- **Contact birthdays are off** until you select them. Names and dates stay on your phone.
- **Passwords are protected** by the Android Keystore, or by the protected storage of Windows.

## Works well with

| Project | What it adds |
| --- | --- |
| [**PlainDo Add-ons**](https://github.com/herenowgr/PlainDo-addons) | Save web pages and emails to your Inbox, and colors for GTD.txt in your text editor |
| [**PlainDo-MCP**](https://github.com/herenowgr/PlainDo-MCP) | Ask an AI assistant about your lists and calendar |
| [**GTD.txt**](https://github.com/herenowgr/GTD.txt) | The format of the files |
| [**PlainDo Core**](https://github.com/herenowgr/PlainDo-core) | The libraries behind PlainDo, for developers |

## Technical details

- **App:** React 19, TypeScript and Vite, packaged with [Tauri 2](https://tauri.app/).
- **Rules and sync:** [PlainDo Core v0.1.8](https://github.com/herenowgr/PlainDo-core/releases/tag/v0.1.8) for GTD.txt, WebDAV and CalDAV.
- **Safe saves:** every change is first written to a local journal, a Rust crate in `src-tauri/journal`, so an interrupted save can continue.
- **Android:** Kotlin plugins connect to servers and read the device folder and calendars. Servers need HTTPS with a certificate that Android trusts.
- **Windows:** WebView2. Quick Capture and calendar alerts work while PlainDo is running.
- **Still being tested:** WebDAV and CalDAV with different providers on the released Android package. Try them first with a copy of your lists.

A collection is one folder:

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

```text
src/core/          GTD.txt rules used by the App
src/application/   operations such as move, complete and repeat
src/repository/    text files, cache and change journal
src/sync/          WebDAV sync
src/calendar/      calendar engine
src/features/      screens
src-tauri/         Tauri shell, Rust journal crate, Android project
tests/             test suites
```

### Build from source

Use Node.js 26 LTS and run these from the repository root:

```sh
npm ci
npm run dev        # browser preview with demo data
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml -p plaindo-journal
```

### Build for Android

Use JDK 21, the Android SDK platform 37.0, build-tools 37.0.0, NDK 28.2.13676358, and Rust 1.100.1 with the `aarch64-linux-android` and `x86_64-linux-android` targets. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`, and put Java, Cargo and the Android tools on your `PATH`. For the Linux build dependencies, see the [GitHub Actions workflow](.github/workflows/android-release.yml).

```sh
npm run tauri -- android build --ci --apk --target aarch64 x86_64 --split-per-abi
```

The Android signing workflow generates both APKs, `PlainDo-Android-notices.zip` and `SHA256SUMS.txt`. The checksum file covers both APKs and the notices ZIP.

## Acknowledgements

### Fossify Calendar

PlainDo's calendar is inspired by [Fossify Calendar](https://github.com/FossifyOrg/Calendar), a free and open source calendar for Android. Its look and ideas shaped our Month, Week and Agenda views, the buttons that switch views and choose calendars on Android, the fainter past events, Holidays and Contact birthdays. Thank you to everyone who builds it.

PlainDo includes no Fossify code. It is a separate project and is not affiliated with or endorsed by Fossify.

### Holiday data

Holidays come from [date-holidays](https://github.com/commenthol/date-holidays) by commenthol and contributors, based largely on Wikipedia. The data is licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and was converted for use in PlainDo.

## License

The current PlainDo source code is open source under the [MIT License](LICENSE). You can use, study, modify, and share it for personal, educational, or commercial purposes. Include the copyright and license notices when you share copies or substantial portions of the code. The app has no subscription fees or in-app telemetry.

Third-party components retain their own licenses. The bundled Manrope font is distributed under the [SIL Open Font License 1.1](brand/fonts/manrope-OFL.txt).

Voice recording on Windows uses [Mediabunny](https://github.com/Vanilagy/mediabunny), unmodified, under the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/).

The holiday data in `src/calendar/holidays.json` is licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), separately from the MIT License.

GTD® and Getting Things Done® are registered trademarks of the David Allen Company. PlainDo is not affiliated with or endorsed by the David Allen Company.
