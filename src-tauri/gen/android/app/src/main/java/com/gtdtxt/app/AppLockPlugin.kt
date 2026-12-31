// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.PowerManager
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@Keep
@InvokeArg
internal class AppLockArgs {
    var action = ""
}

@Keep
@TauriPlugin
class AppLockPlugin(private val activity: Activity) : Plugin(activity) {
    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val action = invoke.parseArgs(AppLockArgs::class.java).action
        activity.runOnUiThread { (activity as MainActivity).appLock.dispatch(action, invoke) }
    }
}

internal class AndroidAppLock(private val activity: MainActivity) {
    private val keyguard = activity.getSystemService(KeyguardManager::class.java)
    private val power = activity.getSystemService(PowerManager::class.java)
    private var lockGeneration = 0L
    private var pending: Verification? = null

    @Volatile
    var locked = enabled(activity)
        private set

    private class Verification(val action: String, val invoke: Invoke, val generation: Long) {
        val cancellation = CancellationSignal()
    }

    fun status() = JSObject().put("supported", supported()).put("enabled", enabled(activity)).put("locked", locked)

    fun dispatch(action: String, invoke: Invoke) {
        val enabled = enabled(activity)
        when (action) {
            "status" -> {
                if (enabled && !eligibleToShowContent()) lock()
                activity.retryAppLockCover()
                invoke.resolve(status())
            }
            "lock" -> {
                if (enabled) onDeviceSleep()
                invoke.resolve(status())
            }
            "enable" -> if (enabled) invoke.resolve(status()) else verify(action, invoke)
            "unlock" -> if (locked) verify(action, invoke) else invoke.resolve(status())
            "disable" -> if (enabled) verify(action, invoke) else invoke.resolve(status())
            else -> invoke.reject("Unknown App Lock action.")
        }
    }

    fun onDeviceSleep() {
        lockGeneration++
        if (enabled(activity)) lock()
        pending?.cancellation?.cancel()
    }

    fun onResume() {
        if (enabled(activity) && (!eligibleToShowContent() || !supported())) lock()
    }

    fun onDestroy() {
        val verification = pending ?: return
        pending = null
        verification.cancellation.cancel()
        verification.invoke.reject("System verification was interrupted.")
    }

    private fun lock() {
        if (locked) return
        locked = true
        activity.onAppLockChanged(hideContent = true)
    }

    private fun eligibleToShowContent() = power?.isInteractive == true && keyguard?.isDeviceLocked == false

    private fun supported(): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        modernAuthenticationAvailable()
    } else {
        keyguard?.isDeviceSecure == true
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun modernAuthenticationAvailable(): Boolean =
        activity.getSystemService(BiometricManager::class.java)?.canAuthenticate(authenticators) ==
            BiometricManager.BIOMETRIC_SUCCESS

    private fun verify(action: String, invoke: Invoke) {
        if (pending != null) {
            invoke.reject("System verification is already in progress.")
            return
        }
        if (!supported() || !eligibleToShowContent()) {
            invoke.reject("Set up or unlock your Android device to use App Lock.")
            return
        }
        val verification = Verification(action, invoke, lockGeneration)
        pending = verification
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                verifyModern(verification)
            } else {
                verifyLegacy()
            }
        } catch (_: RuntimeException) {
            finish(verification, false, "Android could not open system verification.")
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun verifyModern(verification: Verification) {
        BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(R.string.app_lock_verify))
            .setAllowedAuthenticators(authenticators)
            .build()
            .authenticate(verification.cancellation, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    finish(verification, true)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED) cancelled(verification)
                    else finish(verification, false)
                }
            })
    }

    @Suppress("DEPRECATION")
    private fun verifyLegacy() {
        val intent: Intent = checkNotNull(keyguard?.createConfirmDeviceCredentialIntent(
            activity.getString(R.string.app_lock_verify), null,
        ))
        activity.confirmAppLockCredential(intent)
    }

    fun onLegacyCredentialResult(verified: Boolean) {
        pending?.let { if (verified) finish(it, true) else cancelled(it) }
    }

    /** Closing the system screen changes nothing. The reply says whether PlainDo is still locked. */
    private fun cancelled(verification: Verification) {
        if (verification !== pending) return
        pending = null
        verification.invoke.resolve(status())
    }

    private fun finish(verification: Verification, verified: Boolean, problem: String = "System verification did not complete.") {
        if (verification !== pending) return
        pending = null
        if (!verified || verification.generation != lockGeneration ||
            !eligibleToShowContent() || !supported()) {
            verification.invoke.reject(problem)
            return
        }
        if (verification.action == "enable" || verification.action == "disable") {
            val enable = verification.action == "enable"
            val settings = preferences(activity)
            if (!settings.edit().putBoolean("enabled", enable).commit()) {
                // SharedPreferences may still have changed its in-memory value.
                settings.edit().putBoolean("enabled", !enable).apply()
                verification.invoke.reject("PlainDo could not save the App Lock setting.")
                return
            }
            if (enable) Reminders.withdrawPostedReminders(activity)
            OverviewWidget.refresh(activity)
        }
        locked = false
        activity.onAppLockChanged()
        verification.invoke.resolve(status())
    }

    companion object {
        private const val authenticators =
            BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL

        private fun preferences(context: Context) = context.getSharedPreferences("app-lock", Context.MODE_PRIVATE)
        fun enabled(context: Context) = preferences(context).getBoolean("enabled", false)
    }
}
