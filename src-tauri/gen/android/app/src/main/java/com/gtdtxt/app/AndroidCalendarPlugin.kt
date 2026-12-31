// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.Manifest
import android.app.Activity
import android.app.TimePickerDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.CalendarContract
import android.provider.ContactsContract.CommonDataKinds.Event as ContactEvent
import android.provider.ContactsContract.Data as ContactData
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
    private val provider = AndroidCalendarProvider(context, { write }, generation)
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
            "canPinCalendar", "pinCalendar" -> worker.execute {
                val activity = activeActivity as? MainActivity
                val ok = try {
                    activity != null && !activity.isFinishing && !activity.isDestroyed &&
                        activity.calendarShortcut(pin = args.action == "pinCalendar")
                } catch (_: RuntimeException) {
                    false
                }
                invoke.resolve(JSObject().put("ok", ok))
            }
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
                    invoke.resolve(if (args.action == "version") version() else provider.request(args))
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
}
