// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.Manifest
import android.app.Activity
import android.app.TimePickerDialog
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.OperationApplicationException
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.database.Cursor
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.CalendarContract
import android.provider.ContactsContract.CommonDataKinds.Event as ContactEvent
import android.provider.ContactsContract.Data as ContactData
import android.provider.CalendarContract.Attendees as A
import android.provider.CalendarContract.Calendars as C
import android.provider.CalendarContract.Events as E
import android.provider.CalendarContract.Reminders as R
import android.provider.Settings
import androidx.annotation.Keep
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

@Keep
@InvokeArg
internal class AndroidCalendarArgs {
    lateinit var action: String
    var calendar: Long = 0
    var identity: String = ""
    var key: String = ""
    var etag: String? = null
    var event: Map<String, Any?>? = null
    var title: String = ""
    var hour: Int = 0
    var minute: Int = 0
    var twelveHour: Boolean = false
}

@Keep
@TauriPlugin(permissions = [Permission(alias = "calendar", strings = [
    Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR
]), Permission(alias = "contacts", strings = [Manifest.permission.READ_CONTACTS])])
class AndroidCalendarPlugin(activity: Activity) : Plugin(activity) {
    // Tauri keeps the plugin alive when its hosting Activity is replaced.
    private val worker = Executors.newSingleThreadExecutor()
    private val context = activity.applicationContext
    private val resolver = context.contentResolver
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var activeActivity: Activity? = activity
    private val sourceSession = UUID.randomUUID().toString()
    private val generation = AtomicLong()
    private var observing = false
    private val observer = object : ContentObserver(main) {
        override fun onChange(selfChange: Boolean) { generation.incrementAndGet() }
    }
    private val read get() = allowed(Manifest.permission.READ_CALENDAR)
    private val write get() = allowed(Manifest.permission.WRITE_CALENDAR)
    private fun allowed(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    private val contacts get() = allowed(Manifest.permission.READ_CONTACTS)
    private fun status() = JSObject().put("read", read).put("write", write)

    @Keep
    @PermissionCallback
    fun permissionResult(invoke: Invoke) {
        invoke.resolve(status())
    }

    @Keep
    @PermissionCallback
    fun contactsResult(invoke: Invoke) {
        invoke.resolve(JSObject().put("allowed", contacts))
    }

    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val args = invoke.parseArgs(AndroidCalendarArgs::class.java)
        when (args.action) {
            "status" -> invoke.resolve(status())
            "pickTime" -> withActivity(invoke) { pickTime(it, args, invoke) }
            "permission" -> withActivity(invoke) {
                if (read && write) invoke.resolve(status())
                else requestPermissionForAlias("calendar", invoke, "permissionResult")
            }
            "contactsPermission" -> withActivity(invoke) {
                if (contacts) contactsResult(invoke)
                else requestPermissionForAlias("contacts", invoke, "contactsResult")
            }
            "birthdays" -> worker.execute {
                try {
                    val allowed = contacts
                    invoke.resolve(JSObject().put("allowed", allowed).put("birthdays", if (allowed) birthdays() else JSONArray()))
                } catch (_: Exception) {
                    invoke.reject("Contact birthdays could not be read.")
                }
            }
            "settings" -> withActivity(invoke) { activity ->
                activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", context.packageName, null)))
                invoke.resolve()
            }
            else -> worker.execute {
                try {
                    if (!read) {
                        invoke.reject("Allow PlainDo to access calendars in Android Settings.")
                        return@execute
                    }
                    invoke.resolve(when (args.action) {
                        "calendars" -> JSObject().put("calendars", calendars())
                        "createCalendar" -> createCalendar()
                        "version" -> version()
                        "events" -> checkedRead(args) { JSObject().put("events", events(args.calendar)) }
                        "get" -> checkedRead(args) { get(args.calendar, args.key) }
                        "put", "delete", "patchText" -> change(args)
                        else -> throw IllegalArgumentException()
                    })
                } catch (_: SecurityException) {
                    invoke.reject("Android calendar permission is missing.")
                } catch (_: CalendarUnavailable) {
                    invoke.reject("This Android calendar is no longer available. Open Calendar and refresh its accounts.")
                } catch (_: Exception) {
                    invoke.reject("Android Calendar could not complete this operation.")
                }
            }
        }
    }

    private fun withActivity(invoke: Invoke, action: (Activity) -> Unit) {
        main.post {
            val activity = if (invoke.isContextual) presentingActivity(invoke) else activeActivity
            if (activity == null || activity.isFinishing || activity.isDestroyed) {
                invoke.reject("Open PlainDo to continue with Android Calendar.")
                return@post
            }
            action(activity)
        }
    }

    private fun pickTime(activity: Activity, args: AndroidCalendarArgs, invoke: Invoke) {
        if (args.hour !in 0..23 || args.minute !in 0..59) {
            invoke.reject("Could not open the time picker.")
            return
        }
        val result = JSObject()
        val picker = TimePickerDialog(activity, { _, hour, minute ->
            result.put("hour", hour).put("minute", minute)
        }, args.hour, args.minute, !args.twelveHour)
        picker.setTitle(args.title)
        picker.setOnDismissListener { invoke.resolve(result) }
        picker.show()
    }

    private fun birthdays(): JSONArray {
        val result = JSONArray()
        resolver.query(ContactData.CONTENT_URI,
            arrayOf(ContactEvent.CONTACT_ID, ContactData.DISPLAY_NAME, ContactEvent.START_DATE),
            "${ContactData.MIMETYPE} = ? AND ${ContactEvent.TYPE} = ?",
            arrayOf(ContactEvent.CONTENT_ITEM_TYPE, ContactEvent.TYPE_BIRTHDAY.toString()),
            "${ContactData.DISPLAY_NAME}, ${ContactEvent.CONTACT_ID}")?.use { rows ->
            while (rows.moveToNext()) {
                val name = rows.getString(1) ?: continue
                val date = rows.getString(2) ?: continue
                result.put(JSONObject().put("id", rows.getLong(0).toString()).put("name", name).put("date", date))
            }
        }
        return result
    }

    private fun version(): JSObject {
        if (!observing && activeActivity != null) {
            resolver.registerContentObserver(CalendarContract.CONTENT_URI, true, observer)
            observing = true
        }
        // The time bucket also refreshes storage on providers that miss a change notification.
        return JSObject().put("version", "$sourceSession:${generation.get()}:${SystemClock.elapsedRealtime() / 300_000}")
    }

    override fun onResume(activity: AppCompatActivity) {
        activeActivity = activity
    }

    override fun onDestroy(activity: AppCompatActivity) {
        if (activeActivity !== activity) return
        activeActivity = null
        worker.execute {
            if (observing) {
                resolver.unregisterContentObserver(observer)
                observing = false
                generation.incrementAndGet()
            }
        }
    }

    private fun calendars(): JSONArray {
        val result = JSONArray()
        val columns = arrayOf(C._ID, C.CALENDAR_DISPLAY_NAME, C.ACCOUNT_NAME, C.ACCOUNT_TYPE,
            C.CALENDAR_COLOR, C.CALENDAR_ACCESS_LEVEL, C.VISIBLE, C.NAME, C.OWNER_ACCOUNT, C._SYNC_ID,
            C.ALLOWED_REMINDERS, C.MAX_REMINDERS)
        checkNotNull(resolver.query(C.CONTENT_URI, columns, "${C.CALENDAR_ACCESS_LEVEL} >= ?",
            arrayOf(C.CAL_ACCESS_READ.toString()), C.CALENDAR_DISPLAY_NAME)).use { rows ->
            while (rows.moveToNext()) {
                result.put(JSONObject().put("id", rows.getLong(0)).put("name", rows.getString(1))
                    .put("account", rows.getString(2)).put("type", rows.getString(3))
                    .put("identity", calendarIdentity(listOf(rows.getString(2), rows.getString(3),
                        rows.getString(7), rows.getString(8), rows.getString(9))))
                    .put("color", if (rows.isNull(4)) JSONObject.NULL else "#%06x".format(rows.getInt(4) and 0xffffff))
                    .put("writable", write && rows.getInt(5) >= C.CAL_ACCESS_CONTRIBUTOR)
                    .put("visible", rows.getInt(6) == 1)
                    .put("supportsEmailReminders", allowsEmail(rows.getString(10)))
                    .put("maxReminders", if (rows.isNull(11)) JSONObject.NULL else rows.getInt(11)))
            }
        }
        return result
    }

    private val identityColumns = arrayOf(C.ACCOUNT_NAME, C.ACCOUNT_TYPE, C.NAME, C.OWNER_ACCOUNT, C._SYNC_ID)
    private data class CalendarVersion(val identityFields: List<String?>, val access: Int,
        val allowedReminders: String?, val maxReminders: Int?)
    private class CalendarUnavailable : Exception()

    private fun allowsEmail(methods: String?) =
        methods.orEmpty().split(',').any { it.trim().toIntOrNull() == R.METHOD_EMAIL }

    private fun calendarIdentity(fields: List<String?>): String =
        MessageDigest.getInstance("SHA-256").digest(JSONArray(fields).toString().toByteArray())
            .take(16).joinToString("") { "%02x".format(it) }

    private fun requireCalendar(args: AndroidCalendarArgs): CalendarVersion {
        val uri = ContentUris.withAppendedId(C.CONTENT_URI, args.calendar)
        val current = resolver.query(uri, arrayOf(*identityColumns, C.CALENDAR_ACCESS_LEVEL, C.ALLOWED_REMINDERS, C.MAX_REMINDERS),
            null, null, null)?.use { rows ->
            val access = identityColumns.size
            if (rows.moveToFirst()) CalendarVersion(identityColumns.indices.map { rows.getString(it) }, rows.getInt(access),
                rows.getString(access + 1), if (rows.isNull(access + 2)) null else rows.getInt(access + 2))
            else null
        } ?: throw CalendarUnavailable()
        if (current.access < C.CAL_ACCESS_READ || calendarIdentity(current.identityFields) != args.identity) throw CalendarUnavailable()
        return current
    }

    private fun checkedRead(args: AndroidCalendarArgs, read: () -> JSObject): JSObject {
        requireCalendar(args)
        val result = read()
        requireCalendar(args)
        return result
    }

    private fun createCalendar(): JSObject {
        if (!write) throw SecurityException()
        val name = "PlainDo"
        val local = CalendarContract.ACCOUNT_TYPE_LOCAL
        val selection = "${C.ACCOUNT_NAME} = ? AND ${C.ACCOUNT_TYPE} = ? AND ${C.NAME} = ?"
        val existing = resolver.query(C.CONTENT_URI, arrayOf(C._ID), selection, arrayOf(name, local, name), null)
            ?.use { if (it.moveToFirst()) it.getLong(0) else null }
        val id = existing ?: ContentUris.parseId(checkNotNull(resolver.insert(C.CONTENT_URI.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(C.ACCOUNT_NAME, name)
            .appendQueryParameter(C.ACCOUNT_TYPE, local).build(), ContentValues().apply {
            put(C.ACCOUNT_NAME, name)
            put(C.ACCOUNT_TYPE, local)
            put(C.NAME, name)
            put(C._SYNC_ID, "plaindo-${UUID.randomUUID()}")
            put(C.CALENDAR_DISPLAY_NAME, name)
            put(C.CALENDAR_COLOR, 0xff3867a8.toInt())
            put(C.CALENDAR_ACCESS_LEVEL, C.CAL_ACCESS_OWNER)
            put(C.OWNER_ACCOUNT, name)
            put(C.CALENDAR_TIME_ZONE, TimeZone.getDefault().id)
            put(C.VISIBLE, 1)
            put(C.SYNC_EVENTS, 1)
        })))
        return JSObject().put("id", id)
    }

    private val eventColumns = arrayOf(E._ID, E.TITLE, E.DESCRIPTION, E.EVENT_LOCATION, E.DTSTART, E.DTEND,
        E.ALL_DAY, E.EVENT_TIMEZONE, E.EVENT_END_TIMEZONE, E.DURATION, E.RRULE, E.RDATE, E.EXRULE, E.EXDATE,
        E.ORIGINAL_ID, E.ORIGINAL_SYNC_ID, E.ORIGINAL_INSTANCE_TIME, E.STATUS, E.HAS_ALARM, E.HAS_ATTENDEE_DATA,
        E.CUSTOM_APP_PACKAGE, E.CUSTOM_APP_URI, E.UID_2445, E._SYNC_ID, E.HAS_EXTENDED_PROPERTIES,
        E.ORGANIZER, E.ACCESS_LEVEL, E.AVAILABILITY, E.EVENT_COLOR, E.OWNER_ACCOUNT)
    private val eventSelection = "${E.CALENDAR_ID} = ? AND ${E.DELETED} = 0"
    private val marker = "plaindo-calendar:"

    private fun <T> relatedRows(
        uri: Uri, eventId: String, columns: Array<String>, ids: List<String>, order: String?,
        value: (Cursor) -> T
    ): Map<String, List<T>> {
        val result = mutableMapOf<String, MutableList<T>>()
        for (batch in ids.chunked(500)) {
            val placeholders = batch.joinToString(",") { "?" }
            checkNotNull(resolver.query(uri, arrayOf(eventId, *columns), "$eventId IN ($placeholders)",
                batch.toTypedArray(), order)).use { rows ->
                while (rows.moveToNext()) result.getOrPut(rows.getString(0)) { mutableListOf() }.add(value(rows))
            }
        }
        return result
    }

    private fun events(calendar: Long, extra: String = "", args: List<String> = emptyList()): JSONArray {
        val events = mutableListOf<JSONObject>()
        checkNotNull(resolver.query(E.CONTENT_URI, eventColumns, eventSelection + extra,
            (listOf(calendar.toString()) + args).toTypedArray(), E._ID)).use { rows ->
            while (rows.moveToNext()) {
                val event = JSONObject()
                for ((index, column) in eventColumns.withIndex()) {
                    event.put(column, rows.getString(index) ?: JSONObject.NULL)
                }
                val owned = event.optString(E.CUSTOM_APP_PACKAGE) == context.packageName &&
                    event.optString(E.CUSTOM_APP_URI).startsWith(marker)
                event.put("key", if (owned) event.getString(E.CUSTOM_APP_URI).removePrefix(marker) else "android-${rows.getLong(0)}")
                events.add(event)
            }
        }
        val reminders = relatedRows(R.CONTENT_URI, R.EVENT_ID, arrayOf(R.MINUTES, R.METHOD),
            events.filter { it.optString(E.HAS_ALARM) == "1" }.map { it.getString(E._ID) }, "${R.METHOD}, ${R.MINUTES}") {
            JSONObject().put("minutes", it.getInt(1)).put("method", it.getInt(2))
        }
        val attendees = relatedRows(A.CONTENT_URI, A.EVENT_ID, arrayOf(A.ATTENDEE_EMAIL),
            events.filter { it.optString(E.HAS_ATTENDEE_DATA) == "1" }.map { it.getString(E._ID) }, null) { it.getString(1) ?: "" }
        val result = JSONArray()
        val digest = MessageDigest.getInstance("SHA-256")
        for (event in events) {
            val id = event.getString(E._ID)
            event.put("reminders", JSONArray(reminders[id].orEmpty()))
            event.put("invitation", if (isInvitation(event, attendees[id].orEmpty())) "1" else "0")
            val hash = digest.digest(event.toString().toByteArray())
            event.put("etag", "\"" + hash.joinToString("") { "%02x".format(it) } + "\"")
            result.put(event)
        }
        return result
    }

    private fun isInvitation(event: JSONObject, attendees: List<String>): Boolean {
        val organizer = if (event.isNull(E.ORGANIZER)) null else event.getString(E.ORGANIZER)
        val owner = if (event.isNull(E.OWNER_ACCOUNT)) null else event.getString(E.OWNER_ACCOUNT)
        return (organizer != null && owner != null && !organizer.equals(owner, true)) ||
            attendees.any { it.isEmpty() || (!it.equals(organizer, true) && !it.equals(owner, true)) }
    }

    private fun lookup(calendar: Long, key: String): JSONObject? {
        val row = key.removePrefix("android-").toLongOrNull()?.takeIf { key.startsWith("android-") }
        val matches = if (row != null) events(calendar, " AND ${E._ID} = ?", listOf(row.toString()))
            else events(calendar, " AND ${E.CUSTOM_APP_PACKAGE} = ? AND ${E.CUSTOM_APP_URI} = ? AND ${E.ORIGINAL_INSTANCE_TIME} IS NULL",
                listOf(context.packageName, marker + key))
        check(matches.length() <= 1)
        return matches.optJSONObject(0)?.takeIf { it.getString("key") == key }
    }

    private data class EventSeries(val master: JSONObject, val exceptions: List<JSONObject>) {
        val etag: String
            get() {
                if (exceptions.isEmpty()) return master.getString("etag")
                val tags = listOf(master.getString("etag")) + exceptions.map { it.getString("etag") }.sorted()
                return tags.joinToString(":", prefix = "\"", postfix = "\"") { it.trim('"') }
            }

        fun result(status: Int) = JSObject().put("status", status).put("event", master)
            .put("exceptions", JSONArray(exceptions)).put("etag", etag)
    }

    private fun exceptionSelection(master: JSONObject): Pair<String, List<String>> =
        if (master.isNull(E._SYNC_ID)) "${E.ORIGINAL_ID} = ?" to listOf(master.getString(E._ID))
        else "(${E.ORIGINAL_ID} = ? OR ${E.ORIGINAL_SYNC_ID} = ?)" to
            listOf(master.getString(E._ID), master.getString(E._SYNC_ID))

    private fun series(calendar: Long, key: String): EventSeries? {
        val master = lookup(calendar, key)?.takeIf { it.isNull(E.ORIGINAL_INSTANCE_TIME) } ?: return null
        val (selection, args) = exceptionSelection(master)
        val related = events(calendar, " AND $selection", args)
        return EventSeries(master, (0 until related.length()).map { related.getJSONObject(it) })
    }

    private fun get(calendar: Long, key: String): JSObject =
        series(calendar, key)?.result(200) ?: JSObject().put("status", 404)

    private fun savedAlarms(event: JSONObject?): List<Pair<Int, Int>> {
        val values = event?.getJSONArray("reminders") ?: return emptyList()
        return (0 until values.length()).map { index ->
            val alarm = values.getJSONObject(index)
            alarm.getInt("minutes") to alarm.getInt("method")
        }
    }

    private fun assertEvent(operations: MutableList<ContentProviderOperation>, event: JSONObject, calendar: Long) {
        val row = event.getLong(E._ID)
        val assertion = ContentProviderOperation.newAssertQuery(ContentUris.withAppendedId(E.CONTENT_URI, row))
            .withSelection(eventSelection, arrayOf(calendar.toString())).withExpectedCount(1)
        for (column in eventColumns) {
            assertion.withValue(column, if (event.isNull(column)) null else event.getString(column))
        }
        operations.add(assertion.build())
        val alarms = savedAlarms(event)
        operations.add(ContentProviderOperation.newAssertQuery(R.CONTENT_URI)
            .withSelection("${R.EVENT_ID} = ?", arrayOf(row.toString())).withExpectedCount(alarms.size).build())
        for ((alarm, count) in alarms.groupingBy { it }.eachCount()) {
            operations.add(ContentProviderOperation.newAssertQuery(R.CONTENT_URI)
                .withSelection("${R.EVENT_ID} = ? AND ${R.MINUTES} = ? AND ${R.METHOD} = ?",
                    arrayOf(row.toString(), alarm.first.toString(), alarm.second.toString()))
                .withExpectedCount(count).build())
        }
    }

    private fun assertPatchAttendees(operations: MutableList<ContentProviderOperation>, event: JSONObject): Boolean {
        val id = event.getString(E._ID)
        val attendees = relatedRows(A.CONTENT_URI, A.EVENT_ID, arrayOf(A.ATTENDEE_EMAIL), listOf(id), null) {
            it.getString(1) ?: ""
        }[id].orEmpty()
        if (isInvitation(event, attendees)) return false
        // A provider can add an attendee while HAS_ATTENDEE_DATA is already set.
        operations.add(ContentProviderOperation.newAssertQuery(A.CONTENT_URI)
            .withSelection("${A.EVENT_ID} = ?", arrayOf(id)).withExpectedCount(attendees.size).build())
        for ((email, count) in attendees.groupingBy { it }.eachCount()) {
            operations.add(ContentProviderOperation.newAssertQuery(A.CONTENT_URI)
                .withSelection("${A.EVENT_ID} = ? AND ${A.ATTENDEE_EMAIL} = ?", arrayOf(id, email))
                .withExpectedCount(count).build())
        }
        return true
    }

    private fun eventValues(event: Map<*, *>) = ContentValues().apply {
        put(E.TITLE, event["title"] as String)
        put(E.DESCRIPTION, event["notes"] as? String)
        put(E.EVENT_LOCATION, event["location"] as? String)
        put(E.DTSTART, (event["start"] as Number).toLong())
        val recurring = event["repeat"] != null || event["recurrenceDates"] != null
        put(E.DTEND, if (recurring) null else (event["end"] as Number).toLong())
        put(E.DURATION, event["duration"] as? String)
        put(E.ALL_DAY, if (event["allDay"] == true) 1 else 0)
        put(E.EVENT_TIMEZONE, event["zone"] as String)
        put(E.EVENT_END_TIMEZONE, event["endZone"] as String)
        put(E.RRULE, event["repeat"] as? String)
        put(E.RDATE, event["recurrenceDates"] as? String)
        put(E.EXRULE, event["exclusionRule"] as? String)
        put(E.EXDATE, event["exclusionDates"] as? String)
        if (event["cancelled"] == true) put(E.STATUS, E.STATUS_CANCELED)
    }

    private fun writeAlarms(
        operations: MutableList<ContentProviderOperation>, event: Map<*, *>, current: JSONObject?,
        insertAt: Int, destination: CalendarVersion, inherited: Boolean = false
    ) {
        fun requested(key: String, method: Int) =
            (event[key] as? List<*>).orEmpty().map { (it as Number).toInt() to method }
        fun normalized(alarm: Pair<Int, Int>) =
            if (alarm.second == R.METHOD_DEFAULT) alarm.first to R.METHOD_ALERT else alarm
        val wanted = requested("reminders", R.METHOD_ALERT) + requested("emailReminders", R.METHOD_EMAIL)
        require(wanted.all { it.first >= 0 })
        val saved = savedAlarms(current)
        val (editable, provider) = saved.partition { (minute, method) ->
            minute >= 0 && method in setOf(R.METHOD_DEFAULT, R.METHOD_ALERT, R.METHOD_EMAIL)
        }
        val requestedProvider = (event["providerReminders"] as? List<*>)?.map { it as String }?.sorted().orEmpty()
        require(requestedProvider == provider.map { (minute, method) -> "$minute:$method" }.sorted())
        val before = editable.groupBy(::normalized)
        val after = wanted.groupingBy { it }.eachCount()
        if (provider.isNotEmpty()) {
            require(!inherited && event["repeat"] == null && event["recurrenceDates"] == null &&
                after == before.mapValues { it.value.size })
            return
        }
        if (!inherited && after == before.mapValues { it.value.size }) return
        require(destination.maxReminders?.let { it < 0 || wanted.size <= it || wanted.size <= saved.size } != false)
        require(allowsEmail(destination.allowedReminders) || wanted.filter { it.second == R.METHOD_EMAIL }.all { it in before })
        val row = current?.getLong(E._ID)
        if (inherited) {
            val delete = ContentProviderOperation.newDelete(R.CONTENT_URI)
                .withSelection("${R.EVENT_ID} = ?", arrayOf("0")).withSelectionBackReference(0, insertAt)
            operations.add(delete.build())
        }
        for ((minute, method) in before.keys + after.keys) {
            val original = before[minute to method].orEmpty()
            val count = after[minute to method] ?: 0
            if (original.size == count) continue
            for ((oldMinute, oldMethod) in original.distinct()) {
                operations.add(ContentProviderOperation.newDelete(R.CONTENT_URI)
                    .withSelection("${R.EVENT_ID} = ? AND ${R.MINUTES} = ? AND ${R.METHOD} = ?",
                        arrayOf(checkNotNull(row).toString(), oldMinute.toString(), oldMethod.toString())).build())
            }
            repeat(count) {
                val alarm = ContentProviderOperation.newInsert(R.CONTENT_URI)
                    .withValue(R.MINUTES, minute).withValue(R.METHOD, method)
                if (row == null) alarm.withValueBackReference(R.EVENT_ID, insertAt) else alarm.withValue(R.EVENT_ID, row)
                operations.add(alarm.build())
            }
        }
    }

    private fun writeExceptions(
        operations: MutableList<ContentProviderOperation>, series: EventSeries, requested: List<Map<*, *>>, destination: CalendarVersion
    ) {
        val existing = series.exceptions.associateBy { it.getLong(E.ORIGINAL_INSTANCE_TIME) }
        val wanted = requested.associateBy { (it["originalStart"] as Number).toLong() }
        require(existing.size == series.exceptions.size && wanted.size == requested.size)
        for ((time, old) in existing) {
            if (time !in wanted) operations.add(ContentProviderOperation.newDelete(
                ContentUris.withAppendedId(E.CONTENT_URI, old.getLong(E._ID))).withExpectedCount(1).build())
        }
        for ((time, next) in wanted) {
            val old = existing[time]
            val values = eventValues(next)
            if (old == null) {
                values.put(E.ORIGINAL_INSTANCE_TIME, time)
                values.remove(E.DTEND)
                val elapsed = (next["end"] as Number).toLong() - (next["start"] as Number).toLong()
                values.put(E.DURATION, if (next["allDay"] == true) "P${elapsed / 86_400_000}D" else "PT${elapsed / 1000}S")
                val insertAt = operations.size
                operations.add(ContentProviderOperation.newInsert(
                    ContentUris.withAppendedId(E.CONTENT_EXCEPTION_URI, series.master.getLong(E._ID)))
                    .withValues(values).build())
                writeAlarms(operations, next, null, insertAt, destination, inherited = true)
            } else {
                if (values.keySet().any { column ->
                    values.getAsString(column) != if (old.isNull(column)) null else old.getString(column)
                }) {
                    operations.add(ContentProviderOperation.newUpdate(ContentUris.withAppendedId(E.CONTENT_URI, old.getLong(E._ID)))
                        .withValues(values).withExpectedCount(1).build())
                }
                writeAlarms(operations, next, old, operations.size, destination)
            }
        }
    }

    private fun change(args: AndroidCalendarArgs): JSObject {
        fun result(code: Int) = JSObject().put("status", code)
        if (!write) throw SecurityException()
        val destination = requireCalendar(args)
        if (destination.access < C.CAL_ACCESS_CONTRIBUTOR) return result(403)
        val before = series(args.calendar, args.key)
        val current = before?.master
        val patchText = args.action == "patchText"
        if (current == null && (args.action == "delete" || patchText)) return result(404)
        if (before?.etag != args.etag) return result(412)
        // Existing master rows are updated in place without touching their extended
        // properties. Series edits can remove exception rows and their properties.
        if (current?.optString("invitation") == "1" || before?.exceptions?.any {
            it.optString("invitation") == "1" || it.optString(E.HAS_EXTENDED_PROPERTIES) == "1"
        } == true) return result(403)

        val patchValues = if (patchText) {
            val event = checkNotNull(current)
            if (checkNotNull(before).exceptions.isNotEmpty() ||
                listOf(E.RRULE, E.RDATE, E.EXRULE, E.EXDATE, E.ORIGINAL_ID, E.ORIGINAL_SYNC_ID).any {
                    !event.isNull(it) && event.getString(it).isNotBlank()
                } || event.optInt(E.STATUS) == E.STATUS_CANCELED) return result(403)
            val patch = args.event ?: return result(400)
            if (patch.isEmpty() || patch.any { (key, value) ->
                    value !is String || (key != "title" && key != "location") || (key == "title" && value.isBlank())
                }) return result(400)
            ContentValues().apply {
                for ((key, value) in patch) {
                    val column = if (key == "title") E.TITLE else E.EVENT_LOCATION
                    if (event.isNull(column) || event.getString(column) != value) put(column, value as String)
                }
            }
        } else null

        val operations = arrayListOf<ContentProviderOperation>()
        val calendarAssertion = ContentProviderOperation.newAssertQuery(ContentUris.withAppendedId(C.CONTENT_URI, args.calendar))
            .withValue(C.CALENDAR_ACCESS_LEVEL, destination.access).withExpectedCount(1)
        for ((index, field) in identityColumns.withIndex()) calendarAssertion.withValue(field, destination.identityFields[index])
        calendarAssertion.withValue(C.ALLOWED_REMINDERS, destination.allowedReminders)
        calendarAssertion.withValue(C.MAX_REMINDERS, destination.maxReminders)
        operations.add(calendarAssertion.build())
        val row = current?.getLong(E._ID)
        val uri = row?.let { ContentUris.withAppendedId(E.CONTENT_URI, it) }
        if (before != null) {
            assertEvent(operations, before.master, args.calendar)
            val (selection, params) = exceptionSelection(before.master)
            operations.add(ContentProviderOperation.newAssertQuery(E.CONTENT_URI)
                .withSelection("$eventSelection AND $selection", (listOf(args.calendar.toString()) + params).toTypedArray())
                .withExpectedCount(before.exceptions.size).build())
            for (exception in before.exceptions) assertEvent(operations, exception, args.calendar)
        }
        if (patchValues != null) {
            if (!assertPatchAttendees(operations, checkNotNull(current))) return result(403)
            if (patchValues.size() > 0) {
                operations.add(ContentProviderOperation.newUpdate(checkNotNull(uri))
                    .withValues(patchValues).withExpectedCount(1).build())
            }
        } else if (args.action == "delete" && uri != null) {
            operations.add(ContentProviderOperation.newDelete(uri).withExpectedCount(1).build())
        } else {
            val event = requireNotNull(args.event)
            val values = eventValues(event).apply {
                if (uri == null) {
                    require(args.key.matches(Regex("[a-zA-Z0-9._-]{1,128}")) && !args.key.startsWith("android-"))
                    put(E.CALENDAR_ID, args.calendar)
                    put(E.UID_2445, event["uid"] as String)
                    put(E.CUSTOM_APP_PACKAGE, context.packageName)
                    put(E.CUSTOM_APP_URI, marker + args.key)
                }
            }
            val eventOperation = operations.size
            if (uri == null) operations.add(ContentProviderOperation.newInsert(E.CONTENT_URI).withValues(values).build())
            else if (values.keySet().any { column ->
                values.getAsString(column) != if (current.isNull(column)) null else current.getString(column)
            }) operations.add(ContentProviderOperation.newUpdate(uri).withValues(values).withExpectedCount(1).build())
            writeAlarms(operations, event, current, eventOperation, destination)
            val requested = (event["exceptions"] as List<*>).map { it as Map<*, *> }
            if (before == null) require(requested.isEmpty()) else writeExceptions(operations, before, requested, destination)
        }
        try {
            resolver.applyBatch(CalendarContract.AUTHORITY, operations)
        } catch (_: OperationApplicationException) {
            if (series(args.calendar, args.key)?.etag != args.etag) return result(412)
            throw IllegalStateException()
        }
        generation.incrementAndGet()
        if (args.action == "delete") return result(204)
        requireCalendar(args)
        return checkNotNull(series(args.calendar, args.key)).result(if (uri == null) 201 else 200)
    }
}
