# caldav-core

The PlainDo app and the PlainDo MCP can use this TypeScript package for CalDAV discovery, reading and versioned writes, iCalendar and recurrence, offline reconciliation, calendar moves and task/event transfer rules. The package is private and can be staged from a PlainDo App checkout without publishing to npm. The licence is PolyForm Noncommercial 1.0.0, in the app repository's LICENSE.

## Build and verify

From the repository root:

```sh
npm ci
npm test
npm run build
npm run test:caldav-core:node
```

The last command builds both cores with declarations and runs the same DAV fixtures against compiled JavaScript in a temporary directory outside the checkout. Use CALDAV_TEST_TEMP to select a writable parent for the temporary directory. The package targets Node 20 or newer. The application uses the same public exports with the internal plaindo-source condition during Vite builds and source tests. Standalone consumers use the default compiled ESM exports.

Stage each package manifest and its dist directory with the runtime dependencies from the lockfile. caldav-core depends on gtdtxt-core, ical.js, saxes and timezones-ical-library. Include each dependency's licence in distributed bundles.

## Read from Node

```js
import { discoverCalendars, fetchCalendarEvents } from 'caldav-core';

const calendars = await discoverCalendars(endpoint, discoveryTransport);
const events = calendars.length
  ? await fetchCalendarEvents(eventTransport, calendars[0].url)
  : [];
```

The adapters supply the two transport functions:

- CalendarTransport sends PROPFIND with the requested depth and XML body. Return the HTTP status, response body and Location header from a redirect.
- EventTransport supports PROPFIND, REPORT, GET, PUT and DELETE. Return status, response body and ETag. Send If-None-Match: * when create is true and If-Match when a request provides an ETag. Check every request URL against the account's trusted origin before attaching credentials. The discovery URL checks guide traversal and never authorize credential forwarding. The caller implements cancellation and timeouts at the network layer.
- CalendarCacheStore reads the last accepted snapshot and atomically applies changes to the current snapshot, including queued writes and their receipts. Supply a serialization callback to syncCalendarCache when competing writers share storage. CalendarWritePolicy is optional for provider-specific write comparison. The app supplies this hook for Android Calendar Provider receipts.
- The move coordinator syncCalendarMove takes each account's transport and cache reader plus a callback that durably stores the destination ETag. Retry with the same operation ID, event URL and recorded destination tag.
- The transfer module exposes eventDraftForRecord, listDraftForEvent, calendarFieldLoss and transferableRecord for previews and field validation. The caller owns approvals, task storage, locking and the durable operation journal. Confirm a destination task by reading the saved record before calling removeVerifiedCalendarSource. In the other direction, call confirmCalendarDestination and check the returned receipt before attempting conditional removal of the task. Revalidate the destination and current source version before writing the deletion, and retry with the same operation ID and destination URL.

Use readCalendarEvent, createCalendarEvent and changeCalendarEvent for targeted operations. fetchCalendarEvents can return incomplete event addresses so callers can retain prior copies and retry. The event editor functions operate on iCalendar text, keeping supported event times, recurrence and alarms in the shared representation. The host chooses how to present errors, ask for approvals and store settings and credentials.

PlainDo continues to use its existing storage formats and adapters for the journal, native calendar accounts, permissions, WebDAV lists and the UI on Windows and Android. The MCP can provide its own adapters without changing GTD.txt or accessing the application's private data.
