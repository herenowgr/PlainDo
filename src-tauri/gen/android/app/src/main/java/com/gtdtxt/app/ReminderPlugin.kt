// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.annotation.Keep
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@Keep
@InvokeArg
internal class ReminderArgs {
    lateinit var action: String
    var enabled: Boolean = false
    var due: Map<String, Int>? = null
    var activationDay: String? = null
    var activationKey: String? = null
    var activationCount: Int = 0
    var kind: String = "task"
    var events: List<ExactAlarm>? = null
    var overview: String? = null
    var minutes: Int = 0
}

@Keep
internal class ExactAlarm {
    var key: String = ""
    var at: Long = 0
    var title: String = ""
    var displayTime: String? = null
    var localStart: String? = null
    var minutesBefore: Long? = null
}

@Keep
@TauriPlugin(permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])])
class ReminderPlugin(private val activity: Activity) : Plugin(activity) {
    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ReminderArgs::class.java)
            when (args.action) {
                "takeActivation" -> {
                    val entry = (activity as MainActivity).takeReminder()
                    val result = JSObject()
                    if (entry != null) result.put("kind", entry.kind).put("key", entry.key)
                    invoke.resolve(result)
                }
                "status" -> {
                    Reminders.reconcile(activity)
                    Reminders.reconcileExact(activity)
                    invoke.resolve(status())
                }
                "enable" -> {
                    // Remind me on a task is its own switch. Only the Android permissions can be missing.
                    if (args.kind != "item") Reminders.setEnabled(activity, args.enabled, calendar = args.kind == "calendar")
                    if (args.enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                        activity.runOnUiThread { requestPermissionForAlias("notifications", invoke, "permissionResult") }
                    } else {
                        finishEnable(invoke, args)
                    }
                }
                "update" -> {
                    Reminders.update(activity, args.due.orEmpty(), args.activationDay, args.activationKey, args.activationCount)
                    invoke.resolve()
                }
                "calendar" -> {
                    Reminders.updateExact(activity, Exact.CALENDAR, args.events.orEmpty())
                    invoke.resolve()
                }
                "tasks" -> {
                    Reminders.updateExact(activity, Exact.TASK, args.events.orEmpty())
                    invoke.resolve()
                }
                "snooze" -> {
                    Reminders.setSnoozeMinutes(activity, args.minutes)
                    invoke.resolve()
                }
                "batterySettings" -> {
                    openBatterySettings()
                    invoke.resolve()
                }
                "overview" -> {
                    OverviewWidget.publish(activity, checkNotNull(args.overview))
                    invoke.resolve()
                }
                "exactAlarmSettings" -> {
                    openExactAlarmSettings()
                    invoke.resolve()
                }
                "settings" -> {
                    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
                    } else {
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
                    }
                    activity.startActivity(intent)
                    invoke.resolve()
                }
                else -> invoke.reject("Unknown reminder operation.")
            }
        } catch (_: Exception) {
            invoke.reject("Reminder settings could not be updated.")
        }
    }

    @Keep
    @PermissionCallback
    fun permissionResult(invoke: Invoke) {
        try {
            Reminders.reconcile(activity)
            Reminders.reconcileExact(activity)
            finishEnable(invoke, invoke.parseArgs(ReminderArgs::class.java))
        } catch (_: Exception) {
            invoke.reject("Reminder settings could not be updated.")
        }
    }

    private fun finishEnable(invoke: Invoke, args: ReminderArgs) {
        val allowed = when (args.kind) {
            "calendar" -> Reminders.calendarAllowed(activity)
            "item" -> Reminders.itemsAllowed(activity)
            else -> false
        }
        if (args.enabled && allowed && !Reminders.preciseAllowed(activity)) openExactAlarmSettings()
        invoke.resolve(status())
    }

    private fun status() = JSObject().put("enabled", Reminders.enabled(activity)).put("allowed", Reminders.allowed(activity))
        .put("calendarEnabled", Reminders.calendarEnabled(activity)).put("calendarAllowed", Reminders.calendarAllowed(activity))
        .put("preciseAllowed", Reminders.preciseAllowed(activity)).put("itemsAllowed", Reminders.itemsAllowed(activity))
        .put("batteryLimited", !activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName))

    /** The battery page of PlainDo where the phone has one, otherwise its app page, which leads there. */
    private fun openBatterySettings() {
        val app = Uri.fromParts("package", activity.packageName, null)
        try {
            activity.startActivity(Intent("android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL", app))
        } catch (_: RuntimeException) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
        }
    }

    private fun openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            activity.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.fromParts("package", activity.packageName, null)))
        }
    }
}

@Keep
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Exact.CALENDAR.action -> Reminders.reconcileExact(context, Exact.CALENDAR)
            Exact.TASK.action -> Reminders.reconcileExact(context, Exact.TASK)
            Reminders.SNOOZE -> Reminders.snooze(context, intent)
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> Reminders.reconcileExact(context)
            null -> Reminders.reconcile(context)
            else -> {
                Reminders.reconcile(context)
                Reminders.reconcileExact(context)
                OverviewWidget.refresh(context)
            }
        }
    }
}
