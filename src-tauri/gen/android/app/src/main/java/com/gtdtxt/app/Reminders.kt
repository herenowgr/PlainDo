// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import org.json.JSONArray
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

internal fun nextLocalMidnight(second: Int): Long = Calendar.getInstance().apply {
    add(Calendar.DAY_OF_YEAR, 1)
    set(Calendar.HOUR_OF_DAY, 0)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, second)
    set(Calendar.MILLISECOND, 0)
}.timeInMillis

/** Reminders with an exact time: events of CalDAV calendars, and the tasks with Remind me. */
internal enum class Exact(val id: Int, val action: String, val channel: String, val label: String,
    val data: String, val sent: String) {
    CALENDAR(3, "com.gtdtxt.app.CALENDAR_ALARM", "calendar-reminders", "Calendar reminders", "calendar", "calendarSent"),
    TASK(4, "com.gtdtxt.app.TASK_ALARM", "task-reminders", "Task reminders", "tasks", "tasksSent"),
}

internal data class ReminderEntry(val kind: String, val key: String) {
    fun address(): Uri {
        // Android compares the address, not the extras. Keep resource URLs out of the address.
        val digest = MessageDigest.getInstance("SHA-256").digest("$kind:$key".toByteArray())
        return Uri.fromParts("plaindo-reminder", Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP), null)
    }
}

internal object Reminders {
    const val SNOOZE = "com.gtdtxt.app.SNOOZE"
    private const val CHANNEL = "gtd-reminders"
    private const val DUE = 1
    private const val TICKLER = 2
    private val datePattern = Regex("\\d{4}-\\d{2}-\\d{2}")
    private val keyPattern = Regex("[0-9a-f-]{36}")

    private fun preferences(context: Context) = context.getSharedPreferences("gtd-reminders", Context.MODE_PRIVATE)
    private fun formattedDay() = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { isLenient = false }
    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun enabled(context: Context) = preferences(context).getBoolean("enabled", false)
    fun calendarEnabled(context: Context) = preferences(context).getBoolean("calendarEnabled", false)
    fun preciseAllowed(context: Context) = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
        context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    fun allowed(context: Context) = allowed(context, CHANNEL)
    fun calendarAllowed(context: Context) = allowed(context, Exact.CALENDAR.channel)
    fun itemsAllowed(context: Context) = allowed(context, Exact.TASK.channel)

    private fun allowed(context: Context, channel: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            manager(context).getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    @Synchronized
    fun setEnabled(context: Context, enabled: Boolean, calendar: Boolean) {
        val saved = preferences(context)
        check(saved.edit().putBoolean(if (calendar) "calendarEnabled" else "enabled", enabled).commit())
        if (calendar) reconcileExact(context, Exact.CALENDAR) else reconcile(context)
    }

    fun snoozeMinutes(context: Context) = preferences(context).getInt("snoozeMinutes", 10)

    fun setSnoozeMinutes(context: Context, minutes: Int) {
        require(minutes in 1..1440)
        check(preferences(context).edit().putInt("snoozeMinutes", minutes).commit())
    }

    /** Replaces the saved reminders of one kind. A task reminder that is gone also takes back its notification and snooze. */
    @Synchronized
    fun updateExact(context: Context, kind: Exact, events: List<ExactAlarm>) {
        val saved = preferences(context)
        val payload = JSONArray()
        for (event in events.asSequence().filter { it.key.isNotBlank() && it.at > 0 }.take(250)) {
            payload.put(JSONObject().put("key", event.key).put("at", event.at).put("title", event.title.take(200))
                .put("displayTime", event.displayTime?.take(72))
                .put("localStart", event.localStart).put("minutesBefore", event.minutesBefore))
        }
        val data = payload.toString()
        if (saved.getString(kind.data, null) != data) check(saved.edit().putString(kind.data, data).commit())
        if (kind == Exact.TASK) {
            val keys = events.map { it.key }.toSet()
            val snoozed = snoozed(saved)
            val kept = snoozed.filter { it.getString("kind") != kind.name || it.getString("key") in keys }
            if (kept.size != snoozed.size) saveSnoozed(saved, kept)
            cancelExact(manager(context), kind) { it !in keys }
        }
        reconcileExact(context, kind)
    }

    fun reconcileExact(context: Context) = Exact.entries.forEach { reconcileExact(context, it) }

    @Synchronized
    fun reconcileExact(context: Context, kind: Exact) {
        val saved = preferences(context)
        val intent = PendingIntent.getBroadcast(context, kind.id, Intent(context, ReminderReceiver::class.java)
            .setAction(kind.action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val alarms = context.getSystemService(AlarmManager::class.java)
        val calendar = kind == Exact.CALENDAR
        val precise = preciseAllowed(context)
        if (!allowed(context, kind.channel) || (calendar && (!calendarEnabled(context) || !precise))) {
            alarms.cancel(intent)
            cancelExact(manager(context), kind)
            return
        }
        val data = JSONArray(saved.getString(kind.data, "[]"))
        val now = System.currentTimeMillis()
        val localFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
        val events = (0 until data.length()).map { data.getJSONObject(it) }
            .map { event ->
                val localStart = event.optString("localStart")
                val minutes = event.optLong("minutesBefore")
                val start = if (localStart.isNotEmpty() && event.has("minutesBefore") && minutes >= 0) {
                    runCatching { localFormat.parse(localStart)?.time }.getOrNull()
                } else null
                event to (start?.minus(minutes * 60_000L) ?: event.getLong("at"))
            // A missed task reminder still arrives when the phone is on again. An event is soon over.
            }.filter { (_, at) -> !calendar || at >= now - 60 * 60 * 1000 }
        val sent = saved.getStringSet(kind.sent, emptySet()).orEmpty()
        val kept = events.map { (event, _) -> event.getString("key") }.toSet().intersect(sent)
        val pending = events.filterNot { (event, _) -> event.getString("key") in kept }
        val due = pending.filter { (_, at) -> at <= now }.map { (event, _) -> event }
        val snoozed = snoozed(saved)
        val awake = snoozed.filter { it.getString("kind") == kind.name && it.getLong("at") <= now }
        // A notification of its own for each reminder, so a new one sounds while an earlier one is still showing.
        // Android 16 groups separate notifications of an app by itself and then mutes the newest, so they share a group.
        if (due.isNotEmpty() || awake.isNotEmpty()) post(context, kind.id, kind.label, "", kind.channel)
        for (event in due + awake) {
            post(context, kind.id, event.getString("title"), event.optString("displayTime"), kind.channel, event.getString("key"))
        }
        val posted = kept + due.map { it.getString("key") }
        if (posted != sent) check(saved.edit().putStringSet(kind.sent, posted).commit())
        val asleep = snoozed - awake.toSet()
        if (awake.isNotEmpty()) saveSnoozed(saved, asleep)

        val next = (pending.map { (_, at) -> at }.filter { it > now } +
            asleep.filter { it.getString("kind") == kind.name }.map { it.getLong("at") }).minOrNull()
        if (next == null) {
            alarms.cancel(intent)
        } else {
            try {
                if (precise) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, intent)
                else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, intent)
            } catch (_: SecurityException) {
                // Android may withdraw access between the check and scheduling.
                alarms.cancel(intent)
            }
        }
    }

    private fun snoozed(saved: SharedPreferences): List<JSONObject> {
        val data = JSONArray(saved.getString("snoozed", "[]"))
        return (0 until data.length()).map { data.getJSONObject(it) }
    }

    private fun saveSnoozed(saved: SharedPreferences, entries: List<JSONObject>) =
        check(saved.edit().putString("snoozed", JSONArray(entries).toString()).commit())

    /** The Snooze button of a notification: the same reminder comes back after the time chosen in Settings. */
    @Synchronized
    fun snooze(context: Context, intent: Intent) {
        val kind = Exact.entries.find { it.name == intent.getStringExtra("kind") } ?: return
        val key = intent.getStringExtra("key") ?: return
        val minutes = intent.getIntExtra("minutes", snoozeMinutes(context))
        val saved = preferences(context)
        saveSnoozed(saved, snoozed(saved).filterNot { it.getString("kind") == kind.name && it.getString("key") == key } +
            JSONObject().put("kind", kind.name).put("key", key).put("title", intent.getStringExtra("title").orEmpty())
                .put("displayTime", intent.getStringExtra("displayTime")?.take(72))
                .put("at", System.currentTimeMillis() + minutes * 60_000L))
        cancelExact(manager(context), kind) { it == key }
        reconcileExact(context, kind)
    }

    @Synchronized
    fun update(context: Context, due: Map<String, Int>, activationDay: String?, activationKey: String?, activationCount: Int) {
        val saved = preferences(context)
        val valid = due.filter { (day, count) -> day.matches(datePattern) && count > 0 }
        val counts = JSONObject(valid).toString()
        if (saved.getString("due", null) != counts) check(saved.edit().putString("due", counts).commit())
        reconcile(context)
        val today = formattedDay().format(Date())
        if (activationDay != today || activationKey == null || !activationKey.matches(keyPattern) || activationCount <= 0 ||
            !enabled(context) || !allowed(context)) return
        val previous = if (saved.getString("ticklerDay", null) == today) saved.getStringSet("ticklerKeys", emptySet()).orEmpty() else emptySet()
        if (activationKey in previous) return
        post(context, TICKLER, "Reminders in Inbox",
            if (activationCount == 1) "One reminder moved to Inbox." else "$activationCount reminders moved to Inbox.")
        check(saved.edit().putString("ticklerDay", today).putStringSet("ticklerKeys", previous + activationKey).commit())
    }

    @Synchronized
    fun reconcile(context: Context) {
        val saved = preferences(context)
        val intent = PendingIntent.getBroadcast(context, DUE, Intent(context, ReminderReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val alarms = context.getSystemService(AlarmManager::class.java)
        alarms.cancel(intent)
        val notifications = manager(context)
        if (!enabled(context) || !allowed(context)) {
            notifications.cancel(DUE)
            notifications.cancel(TICKLER)
            return
        }

        val format = formattedDay()
        val now = Date()
        val today = format.format(now)
        val counts = JSONObject(saved.getString("due", "{}") ?: "{}")
        val count = counts.optInt(today)
        val posted = saved.getString("lastDue", null) == today
        if (count == 0 || !posted) notifications.cancel(DUE)
        val morning = checkNotNull(atNine(format, today))
        if (count > 0 && !posted && now.time >= morning) {
            post(context, DUE, "Due today",
                if (count == 1) "One action or waiting item is due today." else "$count actions and waiting items are due today.")
            check(saved.edit().putString("lastDue", today).commit())
        }
        val nextDue = if (count > 0 && !posted && now.time < morning) morning
          else counts.keys().asSequence().filter { it > today }.sorted().mapNotNull { atNine(format, it) }.firstOrNull()
        val midnight = nextLocalMidnight(second = 0)
        val next = if (count > 0 && now.time >= morning) minOf(nextDue ?: midnight, midnight) else nextDue
        if (next != null) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, intent)
    }

    private fun atNine(format: SimpleDateFormat, day: String): Long? = try {
        format.parse(day)?.let { date ->
            Calendar.getInstance().apply {
                time = date
                set(Calendar.HOUR_OF_DAY, 9)
            }.timeInMillis
        }
    } catch (_: java.text.ParseException) {
        null
    }

    @Synchronized
    fun withdrawPostedReminders(context: Context) {
        val notifications = manager(context)
        try {
            for (id in listOf(DUE, TICKLER)) notifications.cancel(id)
            for (kind in Exact.entries) cancelExact(notifications, kind)
        } catch (_: SecurityException) {
            // Some devices may withdraw notification access while settings change.
        }
    }

    /** Takes back shown reminders. The group line goes with the last of them. */
    private fun cancelExact(notifications: NotificationManager, kind: Exact, matches: (String) -> Boolean = { true }) {
        val shown = notifications.activeNotifications.filter { it.id == kind.id }
        val (removed, left) = shown.filter { it.tag != null }.partition { matches(it.tag) }
        for (posted in removed) notifications.cancel(posted.tag, kind.id)
        if (left.isEmpty()) notifications.cancel(kind.id)
    }

    // @design-system FC-3257
    private fun post(context: Context, id: Int, title: String, message: String, channel: String = CHANNEL, tag: String? = null) {
        val notifications = manager(context)
        val exact = Exact.entries.find { it.id == id }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            notifications.createNotificationChannel(NotificationChannel(channel, exact?.label ?: "GTD reminders", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val launch = if (exact != null && tag != null) {
            val entry = ReminderEntry(if (exact == Exact.TASK) "task" else "event", tag)
            Intent(context, MainActivity::class.java).setAction("${context.packageName}.reminder")
                .setData(entry.address()).putExtra("kind", entry.kind).putExtra("key", entry.key)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        } else context.packageManager.getLaunchIntentForPackage(context.packageName)
        val open = launch?.let {
            PendingIntent.getActivity(context, id, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val redact = AndroidAppLock.enabled(context)
        val visibleTitle = if (redact) context.getString(R.string.app_lock_reminder_title) else title
        val visibleMessage = if (redact) context.getString(R.string.app_lock_reminder_body) else message
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle(visibleTitle).setContentText(visibleMessage)
            .setStyle(NotificationCompat.BigTextStyle().bigText(visibleMessage))
            .setCategory(if (exact == Exact.CALENDAR) NotificationCompat.CATEGORY_EVENT else NotificationCompat.CATEGORY_REMINDER)
            .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
        if (exact != null) {
            notification.setGroup(channel).setGroupSummary(tag == null)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
        }
        if (exact != null && tag != null) {
            val minutes = snoozeMinutes(context)
            val snooze = Intent(context, ReminderReceiver::class.java).setAction(SNOOZE)
                // The address tells the buttons of different reminders apart.
                .setData(Uri.fromParts("plaindo-snooze", "${exact.name}:$tag", null))
                .putExtra("kind", exact.name).putExtra("key", tag).putExtra("title", title)
                .putExtra("displayTime", message).putExtra("minutes", minutes)
            notification.addAction(0, if (minutes % 60 == 0) "Snooze ${minutes / 60} h" else "Snooze $minutes min",
                PendingIntent.getBroadcast(context, exact.id, snooze, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        notifications.notify(tag, id, notification.build())
    }
}
