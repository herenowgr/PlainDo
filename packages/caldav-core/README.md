# caldav-core

PlainDo for Android and Windows uses this TypeScript package for CalDAV discovery, reading and versioned writes, iCalendar and recurrence, offline reconciliation, calendar moves and task/event transfer rules. The package is private. Stage it from a pinned PlainDo checkout for a standalone consumer. The [PolyForm Noncommercial License 1.0.0](../../LICENSE) covers the package.

## Build and verify

From the repository root:

```sh
npm ci
npm test
npm run build
npm run test:caldav-core:node
```

The last command builds both cores with declarations and runs the shared DAV fixtures against compiled ESM in an isolated temporary directory. Use `CALDAV_TEST_TEMP` to select a writable parent outside the checkout. The compiled package supports Node 20 or newer. Use the root manifest's Node requirement to build or test the app. Vite and the app tests resolve the same public exports through the `plaindo-source` condition.

Stage each package manifest and its dist directory with the runtime dependencies from the lockfile. caldav-core depends on gtdtxt-core, ical.js, saxes and timezones-ical-library. Include each dependency's licence in distributed bundles.

## Read from Node

```js
import { discoverCalendars, fetchCalendarEvents } from 'caldav-core';

const calendars = await discoverCalendars(endpoint, discoveryTransport);
const selected = calendars.find(({ url }) => url === selectedCalendarUrl);
if (selected) {
  const snapshot = await fetchCalendarEvents(eventTransport, selected.url);
  // Pass the partial result marker along so a refresh keeps the last saved copies.
  await acceptCalendarSnapshot(selected.url, snapshot, snapshot.incomplete ?? []);
}
```

In this example, the host supplies the endpoint, selected URL, transports and snapshot handler. A calendar URL discovers that calendar only. An account URL can discover several calendars with their access rights. DAV XML parsing is namespace-aware and handles per-resource statuses in 207 responses. Malformed XML and DOCTYPE are rejected.

The host can use the HTTP status on a `CalDavError` to distinguish rejected credentials and permissions from a failed version precondition. For conditional writes, keep the current server version on HTTP 412 and verify the stored result before reporting the outcome to the user. For calendar queries, retain results from readable sources when another source fails and surface the incomplete result.

- `CalendarTransport` sends PROPFIND with the requested depth and XML body. Return the HTTP status, response body and Location header. Return redirects to the discovery caller, which issues a separate request when it can follow the redirect.
- `EventTransport` supports PROPFIND, REPORT, GET, PUT and DELETE. Return status, response body and ETag. Send `If-None-Match: *` when `create` is true and `If-Match` when a request supplies an ETag. The host checks each URL before attaching credentials and owns cancellation and timeouts.
- `CalendarCacheStore` reads the last accepted snapshot and atomically updates the current snapshot, including queued writes and their receipts. Supply a serialization callback to `syncCalendarCache` when competing writers share storage. Use `CalendarWritePolicy` for provider-specific write comparison, as the app does for Android Calendar Provider receipts.
- The move coordinator syncCalendarMove takes each account's transport and cache reader plus a callback that durably stores the destination ETag. Retry with the same operation ID, event URL and recorded destination tag.
- The transfer module exposes eventDraftForRecord, listDraftForEvent, calendarFieldLoss and transferableRecord for previews and field validation. The caller owns approvals, task storage, locking and the durable operation journal. Confirm a destination task by reading the saved record before calling removeVerifiedCalendarSource. In the other direction, call confirmCalendarDestination and check the returned receipt before attempting conditional removal of the task. Revalidate the destination and current source version before writing the deletion, and retry with the same operation ID and destination URL.

Use `readCalendarEvent`, `createCalendarEvent` and `changeCalendarEvent` for targeted operations. Edits and deletions require a strong ETag. For a creation that returns 412 or loses its response, `createCalendarEvent` reads back the same resource and checks its content using the normal comparison or the supplied provider comparison. Callers that need a durable transfer receipt read back and validate the event before proceeding. When rediscovery changes only a collection's final slash, `calendarCollectionKey` preserves its identity and `withCurrentCalendarAddresses` updates cached collection addresses while keeping event resource URLs and ETags.

Windows validates the configured origin and allows HTTP for a loopback server. Android also accepts same-port HTTPS hosts under the same registrable domain for CalDAV discovery and requests. Each standalone host defines its own authorization policy. PlainDo owns credential storage, native accounts and permissions, the journal, WebDAV list storage and the UI. A standalone consumer supplies its own settings, approvals and storage.
