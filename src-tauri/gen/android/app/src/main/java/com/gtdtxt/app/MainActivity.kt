// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnAttach
import androidx.lifecycle.Lifecycle
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
  private var appView: WebView? = null
  private var safeArea: Insets? = null
  private var imeBottom = 0
  private var darkTheme: Boolean? = null
  internal val syncView get() = appView
  internal val onScreen get() = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
  internal val appLock by lazy { AndroidAppLock(this) }
  private var appLockEventVersion = 0L
  private var appContentHidden = false
  private var webAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
  private val screenState = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      // Android can replace a cached process's pending SCREEN_OFF with SCREEN_ON.
      if (intent.action == Intent.ACTION_SCREEN_OFF || intent.action == Intent.ACTION_SCREEN_ON) {
        appLock.onDeviceSleep()
      }
    }
  }
  private val appLockCredential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    appLock.onLegacyCredentialResult(result.resultCode == Activity.RESULT_OK)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    updateRecentsPrivacy()
    super.onCreate(savedInstanceState)
    ContextCompat.registerReceiver(this, screenState, IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
      addAction(Intent.ACTION_SCREEN_ON)
    }, ContextCompat.RECEIVER_NOT_EXPORTED)
    shareWorker.execute { installShortcuts() }
    BackgroundSync.attach(this)
    if (savedInstanceState == null) openEntry(intent)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = appView
        if (appContentHidden) { leave(); return }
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
    safeArea = null
    imeBottom = 0
    // Shows the window background instead of white until the page draws.
    webView.setBackgroundColor(Color.TRANSPARENT)
    webView.settings.setSupportZoom(false)
    webView.doOnAttach {
      val content = findViewById<View>(android.R.id.content)
      ViewCompat.setOnApplyWindowInsetsListener(content) { _, windowInsets ->
        val cutoutType = WindowInsetsCompat.Type.displayCutout()
        val area = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() or cutoutType)
        val dockedIme = windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom.takeIf { it > area.bottom } ?: 0
        val bottom = if (dockedIme > 0) {
          windowInsets.getInsets(cutoutType).bottom
        } else area.bottom
        val next = Insets.of(area.left, area.top, area.right, bottom)
        if (safeArea != next || imeBottom != dockedIme) {
          safeArea = next
          imeBottom = dockedIme
          publishSafeArea()
        }
        windowInsets
      }
      webView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
        if (imeBottom > 0) publishSafeArea()
      }
      ViewCompat.requestApplyInsets(content)
    }
    webAccessibility = webView.importantForAccessibility
    if (appContentHidden) applyContentVisibility(webView)
  }

  // Keep the live editor and its unsaved text in the same WebView on a font-size change.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    appView?.let { view ->
      view.settings.textZoom = (newConfig.fontScale * 100).roundToInt()
      ViewCompat.requestApplyInsets(view)
    }
    darkTheme?.let(::setSystemBars)
  }

  internal fun setSystemBars(dark: Boolean) {
    darkTheme = dark
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !dark
    controller.isAppearanceLightNavigationBars = !dark
    publishSafeArea()
  }

  private fun publishSafeArea() {
    val view = appView ?: return
    val area = safeArea ?: return
    val density = view.resources.displayMetrics.density
    val imeHeight = if (imeBottom > 0) (visibleHeightAboveIme(view) / density).takeIf { it > 0 } else null
    view.evaluateJavascript(
      """(() => {
        const style = document.documentElement?.style;
        if (!style) return;
        style.setProperty('--app-safe-top', '${area.top / density}px');
        style.setProperty('--app-safe-right', '${area.right / density}px');
        style.setProperty('--app-safe-bottom', '${area.bottom / density}px');
        style.setProperty('--app-safe-left', '${area.left / density}px');
        const imeHeight = $imeHeight;
        if (imeHeight === null) style.removeProperty('--app-ime-available-height');
        else style.setProperty('--app-ime-available-height', imeHeight + 'px');
      })()""",
      null,
    )
  }

  // Measure from the WebView's origin so an already-resized viewport is not reduced twice.
  private fun visibleHeightAboveIme(view: View): Int {
    val origin = IntArray(2)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      view.getLocationInWindow(origin)
      return windowManager.currentWindowMetrics.bounds.height() - imeBottom - origin[1]
    }
    val visible = Rect()
    view.getWindowVisibleDisplayFrame(visible)
    view.getLocationOnScreen(origin)
    return visible.bottom - origin[1]
  }

  override fun onStart() {
    Connections.dropIdle()
    super.onStart()
  }

  override fun onResume() {
    super.onResume()
    darkTheme?.let(::setSystemBars)
    appLock.onResume()
    publishAppLock()
    if (!appLock.locked) {
      releaseShares()
      signalResume()
    }
  }

  override fun onDestroy() {
    BackgroundSync.detach(this)
    unregisterReceiver(screenState)
    appLock.onDestroy()
    super.onDestroy()
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean =
    appContentHidden || super.dispatchTouchEvent(event)

  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    (appContentHidden && event.keyCode != KeyEvent.KEYCODE_BACK) || super.dispatchKeyEvent(event)

  internal fun confirmAppLockCredential(intent: Intent) {
    appLockCredential.launch(intent)
  }

  private fun updateRecentsPrivacy() {
    val enabled = AndroidAppLock.enabled(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(!enabled)
    else if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
  }

  internal fun onAppLockChanged(hideContent: Boolean = false) {
    updateRecentsPrivacy()
    if (hideContent) appView?.let { WindowCompat.getInsetsController(window, it).hide(WindowInsetsCompat.Type.ime()) }
    appContentHidden = hideContent
    appView?.let(::applyContentVisibility)
    publishAppLock()
    if (!appLock.locked) {
      releaseShares()
      signalEntries()
      signalResume()
    }
  }

  private fun applyContentVisibility(view: WebView) {
    view.alpha = if (appContentHidden) 0f else 1f
    view.importantForAccessibility =
      if (appContentHidden) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else webAccessibility
  }

  internal fun publishAppLock() {
    val view = appView ?: return
    val version = ++appLockEventVersion
    // The WebView acknowledges after its privacy gate has replaced the collection.
    view.evaluateJavascript(
      "!window.dispatchEvent(new CustomEvent('plaindo:app-lock-changed', {detail:${appLock.status()}, cancelable:true}))",
    ) { acknowledged ->
      if (acknowledged == "true" && version == appLockEventVersion && appContentHidden) {
        // Acknowledge the DOM change first, then wait for the privacy screen's first drawable frame.
        view.postVisualStateCallback(version, object : WebView.VisualStateCallback() {
          override fun onComplete(requestId: Long) {
            if (requestId == appLockEventVersion && appContentHidden && appView === view && !isDestroyed) {
              appContentHidden = false
              applyContentVisibility(view)
            }
          }
        })
      }
    }
  }

  internal fun retryAppLockCover() {
    if (appContentHidden) publishAppLock()
  }

  private fun signalResume() {
    appView?.evaluateJavascript("window.dispatchEvent(new Event('plaindo:resumed'))", null)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER) &&
      intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
      // The launcher reused our single task. Resuming from Recents must keep the current page.
      shortcut.set("launcher")
      if (appLock.locked) publishAppLock() else signalEntries()
      return
    }
    openEntry(intent)
  }

  fun takeShortcut(): String? = if (appLock.locked) null else shortcut.getAndSet(null)
  internal fun takeReminder(): ReminderEntry? = if (appLock.locked) null else reminder.getAndSet(null)
  fun takeShareProblem(): String? = if (appLock.locked) null else shareProblem.getAndSet(null)

  private fun openEntry(intent: Intent) {
    when (intent.action) {
      Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
        setIntent(Intent(Intent.ACTION_MAIN))
        if (pendingShares.size < 32) pendingShares.addLast(intent)
        else shareProblem.set("Open or discard earlier shared items before importing another.")
        releaseShares()
        if (appLock.locked) publishAppLock()
      }
      "${packageName}.shortcut" -> {
        setIntent(Intent(Intent.ACTION_MAIN))
        intent.getStringExtra("entry")?.takeIf { it in shortcuts || it == "record" || it in widgetEntries || (it.startsWith("view:") && it.length <= 200) }?.let {
          shortcut.set(it)
          if (appLock.locked) publishAppLock() else signalEntries()
        }
      }
      "${packageName}.reminder" -> {
        setIntent(Intent(Intent.ACTION_MAIN))
        val kind = intent.getStringExtra("kind")
        val key = intent.getStringExtra("key")
        if ((kind == "task" || kind == "event") && !key.isNullOrBlank()) {
          val entry = ReminderEntry(kind, key)
          if (intent.data == entry.address()) {
            reminder.set(entry)
            if (appLock.locked) publishAppLock() else signalEntries()
          }
        }
      }
    }
  }

  private fun releaseShares() {
    if (appLock.locked || shareInFlight || pendingShares.isEmpty()) return
    val intent = pendingShares.removeFirst()
    shareInFlight = true
    shareWorker.execute {
      val deferred = appLock.locked
      if (!deferred) {
        try { ShareInbox.store(applicationContext, intent) }
        catch (error: IllegalStateException) { shareProblem.set(error.message ?: "The shared item could not be saved on this device.") }
        catch (_: Exception) { shareProblem.set("The shared item could not be saved on this device.") }
      }
      runOnUiThread {
        if (deferred) pendingShares.addFirst(intent)
        shareInFlight = false
        if (!isDestroyed) {
          signalEntries()
          releaseShares()
        }
      }
    }
  }

  private fun signalEntries() = runOnUiThread {
    if (!isDestroyed && !appLock.locked) appView?.evaluateJavascript("window.dispatchEvent(new Event('plaindo:entries'))", null)
  }

  @RequiresApi(Build.VERSION_CODES.N_MR1)
  private fun launcherShortcut(id: String): ShortcutInfo {
    val entry = if (id == CALENDAR_HOME_ID) "calendar" else id
    val icon = if (entry == "calendar") R.drawable.ic_calendar_shortcut else R.mipmap.ic_launcher
    return ShortcutInfo.Builder(this, id).setShortLabel(shortcuts.getValue(entry))
      .setIcon(Icon.createWithResource(this, icon))
      .setIntent(Intent(this, MainActivity::class.java).setAction("${packageName}.shortcut").putExtra("entry", entry))
      .build()
  }

  private fun installShortcuts() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) return
    try {
      val manager = getSystemService(ShortcutManager::class.java)
      // Pixel Launcher can retain the old app icon by ID. Keep old pins usable without publishing two menu items.
      val ids = shortcuts.keys.take(manager.maxShortcutCountPerActivity).map { if (it == "calendar") CALENDAR_HOME_ID else it }
      if (manager.isRateLimitingActive || manager.dynamicShortcuts.map { it.id }.toSet() == ids.toSet()) return
      if (manager.pinnedShortcuts.any { it.id == "calendar" }) {
        manager.updateShortcuts(listOf(launcherShortcut("calendar")))
      }
      manager.setDynamicShortcuts(ids.map(::launcherShortcut))
    } catch (_: IllegalStateException) {
      // Android can lock the user while the launcher is being updated. Retry on the next launch.
    }
  }

  internal fun calendarShortcut(pin: Boolean): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || appLock.locked) return false
    val manager = getSystemService(ShortcutManager::class.java)
    if (!manager.isRequestPinShortcutSupported) return false
    return !pin || manager.requestPinShortcut(launcherShortcut(CALENDAR_HOME_ID), null)
  }

  private companion object {
    const val CALENDAR_HOME_ID = "calendar-home"
    val shortcut = AtomicReference<String?>()
    val reminder = AtomicReference<ReminderEntry?>()
    val shareProblem = AtomicReference<String?>()
    val shareWorker = Executors.newSingleThreadExecutor()
    val pendingShares = ArrayDeque<Intent>()
    var shareInFlight = false
    val shortcuts = linkedMapOf("new" to "New Item", "next" to "Next Actions", "calendar" to "Calendar", "search" to "Search")
    val widgetEntries = setOf("write", "inbox", "overdue", "projects", "followUps", "review")
  }
}
