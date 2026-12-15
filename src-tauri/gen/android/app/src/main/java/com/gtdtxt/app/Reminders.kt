// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
package com.gtdtxt.app

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

internal object Reminders {
    private const val CHANNEL = "gtd-reminders"
    private const val DUE = 1
    private const val TICKLER = 2
    private const val CALENDAR = 3
    private const val CALENDAR_CHANNEL = "calendar-reminders"
    private val datePattern = Regex("\\d{4}-\\d{2}-\\d{2}")
    private val keyPattern = Regex("[0-9a-f-]{36}")

    private fun preferences(context: Context) = context.getSharedPreferences("gtd-reminders", Context.MODE_PRIVATE)
    private fun formattedDay() = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { isLenient = false }
    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun enabled(context: Context) = preferences(context).getBoolean("enabled", false)
    fun calendarEnabled(context: Context) = preferences(context).getBoolean("calendarEnabled", false)
    fun preciseCalendarEnabled(context: Context) = preferences(context).getBoolean("preciseCalendarEnabled", false)
    fun preciseCalendarAllowed(context: Context) = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
        context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    fun allowed(context: Context) = allowed(context, CHANNEL)
    fun calendarAllowed(context: Context) = allowed(context, CALENDAR_CHANNEL)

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
        if (calendar) reconcileCalendar(context) else reconcile(context)
    }

    @Synchronized
    fun setPreciseCalendarEnabled(context: Context, enabled: Boolean) {
        check(preferences(context).edit().putBoolean("preciseCalendarEnabled", enabled).commit())
        reconcileCalendar(context)
    }

    @Synchronized
    fun updateCalendar(context: Context, events: List<CalendarAlarm>) {
        val saved = preferences(context)
        val payload = JSONArray()
        for (event in events.asSequence().filter { it.key.isNotBlank() && it.at > 0 }.take(250)) {
            payload.put(JSONObject().put("key", event.key).put("at", event.at).put("title", event.title.take(200))
                .put("localStart", event.localStart).put("minutesBefore", event.minutesBefore))
        }
        val data = payload.toString()
        if (saved.getString("calendar", null) != data) check(saved.edit().putString("calendar", data).commit())
        reconcileCalendar(context)
    }

    @Synchronized
    fun reconcileCalendar(context: Context) {
        val saved = preferences(context)
        val intent = PendingIntent.getBroadcast(context, CALENDAR, Intent(context, ReminderReceiver::class.java)
            .setAction("com.gtdtxt.app.CALENDAR_ALARM"), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val alarms = context.getSystemService(AlarmManager::class.java)
        if (!calendarEnabled(context) || !calendarAllowed(context)) {
            alarms.cancel(intent)
            manager(context).cancel(CALENDAR)
            return
        }
        val data = JSONArray(saved.getString("calendar", "[]"))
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
            }.filter { (_, at) -> at >= now - 60 * 60 * 1000 }
        val sent = saved.getStringSet("calendarSent", emptySet()).orEmpty()
        val kept = events.map { (event, _) -> event.getString("key") }.toSet().intersect(sent)
        val pending = events.filterNot { (event, _) -> event.getString("key") in kept }
        val due = pending.filter { (_, at) -> at <= now }
        if (due.isNotEmpty()) {
            post(context, CALENDAR, if (due.size == 1) "Calendar reminder" else "Calendar reminders",
                due.joinToString("\n") { (event, _) -> event.getString("title") }, CALENDAR_CHANNEL)
        }
        val posted = kept + due.map { (event, _) -> event.getString("key") }
        if (posted != sent) check(saved.edit().putStringSet("calendarSent", posted).commit())

        val next = pending.map { (_, at) -> at }.filter { it > now }.minOrNull()
        if (next == null) {
            alarms.cancel(intent)
        } else {
            if (preciseCalendarEnabled(context) && preciseCalendarAllowed(context)) {
                try {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, intent)
                    return
                } catch (_: SecurityException) {
                    // Android may withdraw exact alarm access between the check and scheduling.
                }
            }
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, intent)
        }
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
        val midnight = Calendar.getInstance().apply {
            add(Calendar.DAY_OF_YEAR, 1)
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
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

    private fun post(context: Context, id: Int, title: String, message: String, channel: String = CHANNEL) {
        val notifications = manager(context)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val label = if (channel == CALENDAR_CHANNEL) "Calendar reminders" else "GTD reminders"
            notifications.createNotificationChannel(NotificationChannel(channel, label, NotificationManager.IMPORTANCE_DEFAULT))
        }
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launch ->
            PendingIntent.getActivity(context, id, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        notifications.notify(id, NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle(title).setContentText(message).setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
            .build())
    }
}
