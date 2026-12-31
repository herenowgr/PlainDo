// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal object OverviewWidgetSnapshot {
    const val REFRESH = "com.gtdtxt.app.WIDGET_REFRESH"

    private fun preferences(context: Context) = context.getSharedPreferences("overview-widget", Context.MODE_PRIVATE)

    fun removeOpacity(context: Context, ids: IntArray) {
        preferences(context).edit().apply { ids.forEach { remove("opacity-$it") } }.apply()
    }

    fun opacity(context: Context, id: Int) = preferences(context).getInt("opacity-$id", 100).coerceIn(0, 100)

    fun setOpacity(context: Context, id: Int, opacity: Int) {
        preferences(context).edit().putInt("opacity-$id", opacity).apply()
    }

    fun save(context: Context, overview: String) {
        JSONObject(overview).getJSONArray("days")
        check(preferences(context).edit().putString("overview", overview).commit())
    }

    fun saved(context: Context) = try {
        preferences(context).getString("overview", null)?.let(::JSONObject)
    } catch (_: JSONException) {
        null
    }

    // Old list counts can still help, but showing expired calendar events would be misleading.
    fun day(overview: JSONObject): JSONObject? {
        val days = overview.optJSONArray("days") ?: return null
        val all = (0 until days.length()).map { days.getJSONObject(it) }
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        return all.find { it.optString("date") == today }
            ?: all.lastOrNull()?.let { JSONObject(it.toString()).apply { remove("events"); remove("eventCount") } }
    }

    fun upcoming(day: JSONObject): List<JSONObject> {
        val events = day.optJSONArray("events") ?: return emptyList()
        val now = System.currentTimeMillis()
        return (0 until events.length()).map { events.getJSONObject(it) }.filter { it.optLong("end") > now }
    }

    private fun refreshIntent(context: Context) = PendingIntent.getBroadcast(context, 0,
        Intent(context, OverviewWidget::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** The next midnight or the end of an event. The alarm waits until the phone is awake, so it never wakes it. */
    fun scheduleRefresh(context: Context) {
        val midnight = nextLocalMidnight(second = 1)
        val next = saved(context)?.let(::day)?.let(::upcoming).orEmpty().map { it.optLong("end") }.plus(midnight).min()
        context.getSystemService(AlarmManager::class.java).set(AlarmManager.RTC, next, refreshIntent(context))
    }

    fun cancelRefresh(context: Context) {
        context.getSystemService(AlarmManager::class.java).cancel(refreshIntent(context))
    }
}
