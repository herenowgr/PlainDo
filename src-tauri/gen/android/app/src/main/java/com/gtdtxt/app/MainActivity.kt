// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
package com.gtdtxt.app

import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

class MainActivity : TauriActivity() {
  private var appView: WebView? = null
  private val shortcut = AtomicReference<String?>()
  private val shareProblem = AtomicReference<String?>()

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    installShortcuts()
    if (savedInstanceState == null) openEntry(intent)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = appView
        if (view != null && ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
          WindowCompat.getInsetsController(window, view).hide(WindowInsetsCompat.Type.ime())
          return
        }
        if (view == null) { leave(); return }
        view.evaluateJavascript("window.plainDoBack?.() === true") { handled ->
          if (handled != "true" && !isFinishing) leave()
        }
      }

      private fun leave() {
        isEnabled = false
        onBackPressedDispatcher.onBackPressed()
        isEnabled = true
      }
    })
  }

  override fun onWebViewCreate(webView: WebView) {
    appView = webView
  }

  override fun onResume() {
    super.onResume()
    appView?.evaluateJavascript("window.dispatchEvent(new Event('plaindo:resumed'))", null)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    openEntry(intent)
  }

  fun takeShortcut(): String? = shortcut.getAndSet(null)
  fun takeShareProblem(): String? = shareProblem.getAndSet(null)

  private fun openEntry(intent: Intent) {
    when (intent.action) {
      Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
        setIntent(Intent(Intent.ACTION_MAIN))
        shareWorker.execute {
          try { ShareInbox.store(applicationContext, intent) }
          catch (error: IllegalStateException) { shareProblem.set(error.message ?: "The shared item could not be saved on this device.") }
          catch (_: Exception) { shareProblem.set("The shared item could not be saved on this device.") }
          signalEntries()
        }
      }
      "${packageName}.shortcut" -> {
        setIntent(Intent(Intent.ACTION_MAIN))
        intent.getStringExtra("entry")?.takeIf(shortcuts::containsKey)?.let {
          shortcut.set(it)
          signalEntries()
        }
      }
    }
  }

  private fun signalEntries() = runOnUiThread {
    if (!isDestroyed) appView?.evaluateJavascript("window.dispatchEvent(new Event('plaindo:entries'))", null)
  }

  private fun installShortcuts() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) return
    val manager = getSystemService(ShortcutManager::class.java)
    if (manager.isRateLimitingActive || manager.dynamicShortcuts.map { it.id }.toSet() == shortcuts.keys) return
    manager.dynamicShortcuts = shortcuts.entries.take(manager.maxShortcutCountPerActivity).map { (id, label) ->
      ShortcutInfo.Builder(this, id).setShortLabel(label)
        .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
        .setIntent(Intent(this, MainActivity::class.java).setAction("${packageName}.shortcut").putExtra("entry", id))
        .build()
    }
  }

  private companion object {
    val shareWorker = Executors.newSingleThreadExecutor()
    val shortcuts = linkedMapOf("new" to "New Item", "next" to "Next Actions", "calendar" to "Calendar", "search" to "Search")
  }
}
