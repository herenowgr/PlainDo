// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
package com.gtdtxt.app

import android.app.Activity
import android.content.Context
import android.os.Build
import android.view.accessibility.AccessibilityManager
import androidx.annotation.Keep
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@Keep
@InvokeArg
internal class AppearanceArgs {
    var dark = false
}

@Keep
@InvokeArg
internal class NoticeTimeoutArgs {
    var base = 5000
    var talkBackMinimum = 10000
}

@Keep
@TauriPlugin
class AppearancePlugin(private val activity: Activity) : Plugin(activity) {
    @Keep
    @Command
    fun setSystemBars(invoke: Invoke) {
        val dark = invoke.parseArgs(AppearanceArgs::class.java).dark
        activity.runOnUiThread {
            val window = activity.window
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
            invoke.resolve()
        }
    }

    // DS-UNDO-01: Android's "Time to take action" setting lengthens the Undo notice,
    // and TalkBack (touch exploration) gets at least talkBackMinimum.
    @Keep
    @Command
    fun noticeTimeout(invoke: Invoke) {
        val args = invoke.parseArgs(NoticeTimeoutArgs::class.java)
        val manager = activity.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
        var timeout = args.base
        if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            timeout = manager.getRecommendedTimeoutMillis(
                args.base,
                AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS,
            )
        }
        if (manager?.isTouchExplorationEnabled == true) timeout = maxOf(timeout, args.talkBackMinimum)
        val result = JSObject()
        result.put("timeout", timeout)
        invoke.resolve(result)
    }
}
