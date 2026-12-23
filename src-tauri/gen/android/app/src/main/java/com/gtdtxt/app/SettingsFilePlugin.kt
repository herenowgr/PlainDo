// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import androidx.annotation.Keep
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread

@Keep
@InvokeArg
internal class SettingsFileArgs {
    lateinit var action: String
    var name: String? = null
    var text: String? = null
}

/** Saves and opens the settings file through the Android file picker. It needs no storage permission. */
@Keep
@TauriPlugin
class SettingsFilePlugin(private val activity: Activity) : Plugin(activity) {
    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val args = invoke.parseArgs(SettingsFileArgs::class.java)
        activity.runOnUiThread {
            try {
                when (args.action) {
                    "save" -> startActivityForResult(invoke, Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("application/json")
                        .putExtra(Intent.EXTRA_TITLE, requireNotNull(args.name)), "destinationPicked")
                    // File apps often report JSON under another type, so every file can be chosen. The app checks it.
                    "open" -> startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), "sourcePicked")
                    else -> error("Unknown settings file action.")
                }
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The file picker could not be opened.")
            }
        }
    }

    @ActivityCallback
    fun destinationPicked(invoke: Invoke, result: ActivityResult) = finish(invoke, result) { uri ->
        val text = requireNotNull(invoke.parseArgs(SettingsFileArgs::class.java).text)
        requireNotNull(activity.contentResolver.openOutputStream(uri, "wt")).use { it.write(text.toByteArray()) }
        JSObject().put("saved", true)
    }

    /** A file that is too large to be a settings file reads as empty, so the app rejects it. */
    @ActivityCallback
    fun sourcePicked(invoke: Invoke, result: ActivityResult) = finish(invoke, result) { uri ->
        val bytes = requireNotNull(activity.contentResolver.openInputStream(uri)).use { input ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (output.size() <= MAX_BYTES) {
                val count = input.read(buffer)
                if (count < 0) break
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        }
        JSObject().put("text", if (bytes.size > MAX_BYTES) "" else String(bytes))
    }

    private fun finish(invoke: Invoke, result: ActivityResult, action: (android.net.Uri) -> JSObject) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        thread {
            try { invoke.resolve(action(uri)) }
            catch (error: Exception) { invoke.reject(error.message ?: "The settings file is unavailable.") }
        }
    }

    private companion object {
        const val MAX_BYTES = 256 * 1024
    }
}
