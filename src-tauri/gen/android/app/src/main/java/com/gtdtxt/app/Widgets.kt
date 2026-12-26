// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.WallpaperManager
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.Keep
import androidx.core.graphics.ColorUtils
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** Opens PlainDo at one place, the same way as the launcher shortcuts. */
private fun openEntry(context: Context, entry: String): PendingIntent = PendingIntent.getActivity(context, 0,
    Intent(context, MainActivity::class.java).setAction("${context.packageName}.shortcut").putExtra("entry", entry)
        // Extras do not tell two pending intents apart, the address does.
        .setData(Uri.fromParts("plaindo-widget", entry, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

// @design-system FC-11669
/** One icon that opens New Item for Inbox. */
@Keep
class WriteWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.widget_write)
        views.setOnClickPendingIntent(R.id.widget_write, openEntry(context, "write"))
        manager.updateAppWidget(ids, views)
    }
}

// @design-system FC-11673
/** One icon that opens PlainDo with a voice note already recording. */
@Keep
class RecordWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = manager.updateAppWidget(ids, render(context))

    companion object {
        /** Follows Voice recording in Settings. While it is off, a tap only opens PlainDo. */
        fun refresh(context: Context) = AppWidgetManager.getInstance(context)
            .updateAppWidget(ComponentName(context, RecordWidget::class.java), render(context))

        private fun render(context: Context): RemoteViews {
            val on = VoiceRecorder.available(context)
            return RemoteViews(context.packageName, R.layout.widget_record).apply {
                setImageViewResource(R.id.widget_record_icon, if (on) R.drawable.widget_record else R.drawable.widget_record_off)
                setTextViewText(R.id.widget_record_label, context.getString(if (on) R.string.widget_record else R.string.widget_record_off))
                setOnClickPendingIntent(R.id.widget_record, openEntry(context, "record"))
            }
        }
    }
}

/** The status rows of Home on Windows, from the counts PlainDo saved the last time it ran. */
@Keep
class OverviewWidget : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == REFRESH) refresh(context) else super.onReceive(context, intent)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        refresh(context)
        BackgroundSync.follow(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        manager.updateAppWidget(id, render(context, manager, id))

    override fun onDeleted(context: Context, ids: IntArray) {
        preferences(context).edit().apply { ids.forEach { remove("opacity-$it") } }.apply()
    }

    override fun onDisabled(context: Context) {
        context.getSystemService(AlarmManager::class.java).cancel(refreshIntent(context))
        BackgroundSync.follow(context)
    }

    internal class Palette(val surface: Int, val text: Int, val muted: Int, val icon: Int, val due: Int, val attention: Int, val link: Int)
    private class Row(val icon: Int?, val title: String, val status: String, val entry: String,
        val titleColor: (Palette) -> Int = { it.text }, val statusColor: (Palette) -> Int = { it.muted })
    private class Event(val title: String, val time: String, val color: String, val mailLabel: String?)

    companion object {
        private const val REFRESH = "com.gtdtxt.app.WIDGET_REFRESH"

        // Heights in dp.
        private const val ROW = 48
        private const val TALL_ROW = 72
        private const val HEADER = 28
        private const val EVENT = 48

        // Old snapshots can still contain the capture link in the title until PlainDo republishes them.
        private val legacyMailSuffix = Regex(""" — (?:Open in|Άνοιγμα στο) (Thunderbird|MailCraft) \(mid: ?(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+@(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+\)\z""")

        // The theme tokens of docs/design-system/design-system.md.
        private val light = Palette(0xFFFFFFFF.toInt(), 0xFF20232B.toInt(), 0xFF555D6D.toInt(), 0xFF596577.toInt(),
            0xFFA92532.toInt(), 0xFF825200.toInt(), 0xFF245CAA.toInt())
        private val dark = Palette(0xFF1D1D21.toInt(), 0xFFF2F2F4.toInt(), 0xFFB2B2BC.toInt(), 0xFFA8B1BF.toInt(),
            0xFFFF8795.toInt(), 0xFFFFC15D.toInt(), 0xFFA9C5FF.toInt())
        private val black = Palette(0xFF121216.toInt(), dark.text, dark.muted, dark.icon, dark.due, dark.attention, dark.link)

        internal fun eventTextColor(fill: Int) =
            if (ColorUtils.calculateContrast(Color.BLACK, fill) >= 4.5) Color.BLACK else Color.WHITE

        private fun preferences(context: Context) = context.getSharedPreferences("overview-widget", Context.MODE_PRIVATE)

        /** Whether at least one Overview widget is on the home screen. */
        fun placed(context: Context) = AppWidgetManager.getInstance(context)
            ?.getAppWidgetIds(ComponentName(context, OverviewWidget::class.java))?.isNotEmpty() == true

        fun opacity(context: Context, id: Int) = preferences(context).getInt("opacity-$id", 100).coerceIn(0, 100)

        fun setOpacity(context: Context, id: Int, opacity: Int) {
            preferences(context).edit().putInt("opacity-$id", opacity).apply()
            val manager = AppWidgetManager.getInstance(context)
            manager.updateAppWidget(id, render(context, manager, id))
        }

        /** Saves the days PlainDo worked out and shows them. */
        fun publish(context: Context, overview: String) {
            JSONObject(overview).getJSONArray("days")
            check(preferences(context).edit().putString("overview", overview).commit())
            refresh(context)
        }

        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, OverviewWidget::class.java))
            if (ids.isEmpty()) return
            for (id in ids) manager.updateAppWidget(id, render(context, manager, id))
            scheduleRefresh(context)
        }

        private fun saved(context: Context) = try {
            preferences(context).getString("overview", null)?.let(::JSONObject)
        } catch (_: JSONException) {
            null
        }

        /** The saved day for today. After a week without PlainDo, the last one it knew, without its events. */
        private fun day(overview: JSONObject): JSONObject? {
            val days = overview.optJSONArray("days") ?: return null
            val all = (0 until days.length()).map { days.getJSONObject(it) }
            val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
            return all.find { it.optString("date") == today }
                ?: all.lastOrNull()?.let { JSONObject(it.toString()).apply { remove("events"); remove("eventCount") } }
        }

        private fun upcoming(day: JSONObject): List<JSONObject> {
            val events = day.optJSONArray("events") ?: return emptyList()
            val now = System.currentTimeMillis()
            return (0 until events.length()).map { events.getJSONObject(it) }.filter { it.optLong("end") > now }
        }

        private fun refreshIntent(context: Context) = PendingIntent.getBroadcast(context, 0,
            Intent(context, OverviewWidget::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

        /** The next midnight or the end of an event. The alarm waits until the phone is awake, so it never wakes it. */
        private fun scheduleRefresh(context: Context) {
            val midnight = Calendar.getInstance().apply {
                add(Calendar.DAY_OF_YEAR, 1)
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 1)
                set(Calendar.MILLISECOND, 0)
            }.timeInMillis
            val next = saved(context)?.let(::day)?.let(::upcoming).orEmpty().map { it.optLong("end") }.plus(midnight).min()
            context.getSystemService(AlarmManager::class.java).set(AlarmManager.RTC, next, refreshIntent(context))
        }

        private fun render(context: Context, manager: AppWidgetManager, id: Int): RemoteViews {
            val options = manager.getAppWidgetOptions(id)
            val opacity = opacity(context, id)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                @Suppress("DEPRECATION")
                val sizes = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES).orEmpty().distinct().take(16)
                if (sizes.isNotEmpty()) return RemoteViews(sizes.associateWith { build(context, it.width, it.height.toInt(), opacity) })
            }
            val portrait = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT).takeIf { it > 0 } ?: 204
            val landscape = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT).takeIf { it > 0 } ?: portrait
            val portraitWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
            val landscapeWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
            return RemoteViews(
                build(context, landscapeWidth.toFloat(), landscape, opacity),
                build(context, portraitWidth.toFloat(), portrait, opacity),
            )
        }

        private fun night(context: Context) =
            context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

        private fun palette(context: Context, appearance: String?) = when (appearance) {
            "light" -> light
            "amoled" -> black
            "system" -> if (night(context)) dark else light
            else -> dark
        }

        /** The main colors behind the widget. Unknown ones can be anything from black to white. */
        private fun wallpaper(context: Context): List<Int> {
            val colors = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) null
            else try { WallpaperManager.getInstance(context).getWallpaperColors(WallpaperManager.FLAG_SYSTEM) } catch (_: RuntimeException) { null }
            return if (colors == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) listOf(Color.BLACK, Color.WHITE)
            else listOfNotNull(colors.primaryColor, colors.secondaryColor, colors.tertiaryColor).map { ColorUtils.setAlphaComponent(it.toArgb(), 255) }
        }

        /** Colors for the settings panel, in the theme chosen in PlainDo. */
        internal fun panelColors(context: Context) = palette(context, saved(context)?.optString("appearance"))

        /** The widget at one height in dp: two rows of the home screen show the least, five show everything. */
        fun build(context: Context, width: Float, height: Int, opacity: Int): RemoteViews {
            val overview = saved(context)
            val appearance = overview?.optString("appearance")
            val wallpaper = if (opacity == 100) emptyList() else wallpaper(context)
            fun contrast(color: Int, surface: Int) =
                wallpaper.minOfOrNull { ColorUtils.calculateContrast(color, ColorUtils.blendARGB(it, surface, opacity / 100f)) } ?: 21.0
            // With little background left, the wallpaper decides between light and dark, so the text stays readable.
            val follows = opacity < 65
            val chosen = palette(context, appearance)
            val palette = if (follows) listOf(chosen, if (chosen === light) dark else light).maxBy { contrast(it.text, it.surface) } else chosen
            val system = !follows && appearance == "system"
            val locked = AndroidAppLock.enabled(context)
            val day = overview?.let(::day)

            // With the System theme the launcher picks the color, so the widget follows a change at once.
            fun RemoteViews.color(view: Int, method: String, pick: (Palette) -> Int) {
                if (system && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setColorInt(view, method, pick(light), pick(dark))
                else setInt(view, method, pick(palette))
            }
            fun themed(systemLayout: Int, lightLayout: Int, darkLayout: Int, blackLayout: Int) = when {
                system && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> systemLayout
                palette === light -> lightLayout
                palette === dark -> darkLayout
                else -> blackLayout
            }
            // Secondary colors lose their contrast first when the wallpaper shows through. Then the text color takes over.
            fun legible(pick: (Palette) -> Int): (Palette) -> Int =
                { colors -> pick(colors).takeIf { contrast(it, colors.surface) >= 4.5 } ?: colors.text }

            val first = mutableListOf<Row>()
            val second = mutableListOf<Row>()
            val last = mutableListOf<Row>()
            var events = emptyList<Event>()
            if (day == null) {
                first += Row(null, "Your lists will appear here.", "", "home")
            } else {
                first += Row(R.drawable.ic_widget_inbox, "Inbox", "${day.optInt("inbox")} to process", "inbox")
                first += Row(R.drawable.ic_widget_next, "Next Actions", "${day.optInt("next")} available", "next")
                val overdue = day.optInt("overdue")
                if (overdue > 0) first += Row(null, "$overdue overdue", "", "overdue", { it.due })
                val projects = day.optInt("projects")
                if (projects > 0) second += Row(R.drawable.ic_widget_projects, "Projects",
                    "$projects ${if (projects == 1) "needs" else "need"} a next step", "projects", statusColor = { it.attention })
                val followUps = day.optInt("followUps")
                if (followUps > 0) second += Row(R.drawable.ic_widget_waiting, "Waiting For",
                    "$followUps ${if (followUps == 1) "follow-up" else "follow-ups"} today", "followUps")
                if (!locked) events = upcoming(day).map {
                    val title = it.optString("title")
                    val legacy = if (it.has("mailClient")) null else legacyMailSuffix.find(title)?.takeIf { match -> match.range.first > 0 }
                    val mailClient = legacy?.groupValues?.get(1) ?: it.optString("mailClient")
                    Event(if (legacy == null) title else title.substring(0, legacy.range.first), it.optString("time"), it.optString("color"),
                        mailClient.takeIf { client -> client == "Thunderbird" || client == "MailCraft" }
                            ?.let { client -> context.getString(R.string.widget_email_client, client) })
                }
                // App Lock keeps names off the home screen, as it does for notifications.
                else if (day.optInt("eventCount") > 0) last += Row(R.drawable.ic_widget_calendar, "Calendar", "${day.optInt("eventCount")} today", "calendar")
                day.optString("review").takeIf(String::isNotEmpty)?.let { last += Row(R.drawable.ic_widget_review, "Weekly Review", it, "review") }
                val pinned = day.optJSONArray("views")
                if (!locked && pinned != null) for (index in 0 until pinned.length()) {
                    val view = pinned.getJSONObject(index)
                    last += Row(R.drawable.ic_widget_view, view.optString("name"), view.optInt("count").toString(), "view:${view.optString("id")}")
                }
            }

            // Larger system text needs taller rows.
            val scale = context.resources.configuration.fontScale.coerceAtLeast(1f)
            val stackStatus = width > 0 && width < 280 * scale
            val room = height - 16
            val step = if (height < 270) 2 else if (height < 375) 3 else if (height < 480) 4 else 5
            val base = first + (if (step >= 3) second else emptyList())
            val eventRoom = ((room - (HEADER + ROW * base.size) * scale) / (EVENT * scale)).toInt().coerceAtLeast(0)
            val shownEvents = if (step < 4) emptyList() else events.take(minOf(if (step == 4) 2 else 3, eventRoom))
            val listRoom = if (shownEvents.isEmpty()) room.toFloat() else room - scale * (HEADER + EVENT * shownEvents.size)
            // Without events at four rows, the rest moves up into their place.
            val rows = (if (step == 5 || (step == 4 && shownEvents.isEmpty())) base + last else base)
                .take((listRoom / (ROW * scale)).toInt().coerceAtLeast(1))

            val views = RemoteViews(context.packageName, R.layout.widget_overview)
            views.color(R.id.widget_background, "setColorFilter") { it.surface }
            views.setInt(R.id.widget_background, "setImageAlpha", opacity * 255 / 100)
            views.setOnClickPendingIntent(android.R.id.background, openEntry(context, "home"))
            views.removeAllViews(R.id.widget_rows)
            // A short list keeps its rows together at the top.
            views.setFloat(R.id.widget_rows, "setWeightSum", maxOf(rows.size.toFloat(), listRoom / (TALL_ROW * scale)))

            val rowLayout = themed(R.layout.widget_row, R.layout.widget_row_light, R.layout.widget_row_dark, R.layout.widget_row_black)
            for (row in rows) views.addView(R.id.widget_rows, RemoteViews(context.packageName, rowLayout).apply {
                if (row.icon == null) {
                    setViewVisibility(R.id.widget_row_icon, if (day == null) View.GONE else View.INVISIBLE)
                } else {
                    setImageViewResource(R.id.widget_row_icon, row.icon)
                    color(R.id.widget_row_icon, "setColorFilter", legible { it.icon })
                }
                setTextViewText(R.id.widget_row_title, row.title)
                color(R.id.widget_row_title, "setTextColor", legible(row.titleColor))
                val status = if (stackStatus) R.id.widget_row_status_below else R.id.widget_row_status
                if (stackStatus) {
                    setViewVisibility(R.id.widget_row_status, View.GONE)
                    if (row.status.isNotEmpty()) setViewVisibility(status, View.VISIBLE)
                }
                setTextViewText(status, row.status)
                color(status, "setTextColor", legible(row.statusColor))
                setOnClickPendingIntent(R.id.widget_row, openEntry(context, row.entry))
            })

            if (shownEvents.isNotEmpty()) {
                val layout = themed(R.layout.widget_today, R.layout.widget_today_light, R.layout.widget_today_dark, R.layout.widget_today_black)
                views.addView(R.id.widget_rows, RemoteViews(context.packageName, layout).apply { color(R.id.widget_today, "setTextColor", legible { it.muted }) })
            }
            for (event in shownEvents) {
                val calendar = try { ColorUtils.setAlphaComponent(Color.parseColor(event.color), 255) } catch (_: RuntimeException) { null }
                val fill: (Palette) -> Int = { calendar ?: it.link }
                val ink: (Palette) -> Int = { eventTextColor(fill(it)) }
                views.addView(R.id.widget_rows, RemoteViews(context.packageName, R.layout.widget_event).apply {
                    color(R.id.widget_event_background, "setColorFilter", fill)
                    setTextViewText(R.id.widget_event_time, event.time)
                    color(R.id.widget_event_time, "setTextColor", ink)
                    setTextViewText(R.id.widget_event_title, event.title)
                    color(R.id.widget_event_title, "setTextColor", ink)
                    if (event.mailLabel != null) {
                        setViewVisibility(R.id.widget_event_mail, View.VISIBLE)
                        setTextViewText(R.id.widget_event_mail, event.mailLabel)
                        color(R.id.widget_event_mail, "setTextColor", ink)
                    }
                    setOnClickPendingIntent(R.id.widget_event, openEntry(context, "calendar"))
                })
            }
            return views
        }
    }
}
