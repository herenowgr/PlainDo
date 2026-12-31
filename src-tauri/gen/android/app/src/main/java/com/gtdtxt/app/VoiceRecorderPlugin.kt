// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.view.WindowManager
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import okhttp3.OkHttpClient
import org.json.JSONArray
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID

@Keep
@InvokeArg
internal class VoiceRecorderArgs {
    lateinit var action: String
    var enabled: Boolean = true
    var offset: Long = 0
    /** The recording, as `<start in milliseconds>_<UUID>`. */
    var name: String? = null
    /** The collection whose private storage receives the recording. */
    var url: String? = null
    var account: String? = null
}

/**
 * Records one voice note at a time as Ogg Opus. The file grows in private storage while recording and stays
 * there until the Inbox item is saved, so closing PlainDo does not lose what was already recorded.
 */
internal object VoiceRecorder {
    private const val PREFERENCES = "voice-recording"
    private val NAME = Regex("[0-9]{1,15}_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    private var recorder: MediaRecorder? = null
    private var focus: AudioFocusRequest? = null

    /** Android writes Ogg Opus since version 10. */
    fun supported() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** Whether a control that starts a recording should be offered: Settings → Appearance → Voice recording. */
    fun available(context: Context) = supported() &&
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getBoolean("enabled", true)

    fun setEnabled(context: Context, enabled: Boolean) {
        check(context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putBoolean("enabled", enabled).commit())
        RecordWidget.refresh(context)
    }

    private fun directory(context: Context) = File(context.filesDir, "voice-recordings").apply { mkdirs() }

    fun file(context: Context, name: String): File {
        require(NAME.matches(name))
        return File(directory(context), "$name.ogg")
    }

    fun names(context: Context) = directory(context).listFiles().orEmpty().map { it.name.removeSuffix(".ogg") }
        .filter { NAME.matches(it) }.sorted()

    @RequiresApi(Build.VERSION_CODES.Q)
    @Synchronized
    fun start(context: Context): String {
        stop(context)
        val name = "${System.currentTimeMillis()}_${UUID.randomUUID()}"
        val file = file(context, name)
        @Suppress("DEPRECATION")
        val next = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else MediaRecorder()
        try {
            next.setAudioSource(MediaRecorder.AudioSource.MIC)
            next.setOutputFormat(MediaRecorder.OutputFormat.OGG)
            next.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
            next.setAudioChannels(1)
            next.setAudioSamplingRate(48_000)
            next.setAudioEncodingBitRate(32_000)
            next.setOutputFile(file)
            // A full disk or a lost microphone ends the recording and keeps what was written.
            next.setOnErrorListener { failed, _, _ -> if (recorder === failed) stop(context) }
            next.prepare()
            next.start()
        } catch (failure: Exception) {
            next.release()
            file.delete()
            throw failure
        }
        recorder = next
        // During a phone call Android records silence for other apps, so the note ends there.
        next.registerAudioRecordingCallback(context.mainExecutor, object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                if (recorder === next && configs.any { it.isClientSilenced }) stop(context)
            }
        })
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .build().also { context.getSystemService(AudioManager::class.java).requestAudioFocus(it) }
        return name
    }

    /** The loudest sound since the last call, from 0 to 1, or null when nothing is being recorded. */
    @Synchronized
    fun level(): Double? = recorder?.let { it.maxAmplitude / 32767.0 }

    @Synchronized
    fun stop(context: Context) {
        val ending = recorder ?: return
        recorder = null
        // stop() fails when no sound was captured yet. The file then has no audio, which saving detects.
        try { ending.stop() } catch (_: RuntimeException) { /* nothing recorded */ }
        ending.release()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focus?.let { context.getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }
        }
        focus = null
    }
}

@Keep
@TauriPlugin(permissions = [Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO])])
class VoiceRecorderPlugin(private val activity: Activity) : Plugin(activity) {
    private val context = activity.applicationContext
    private var recordingName: String? = null
    private val attachments by lazy { WebDavAttachments(activity, OkHttpClient(), emptySet()) }

    init {
        // Android gives no microphone to an app in the background, so leaving PlainDo ends the note.
        activity.runOnUiThread {
            (activity as? LifecycleOwner)?.lifecycle?.addObserver(object : DefaultLifecycleObserver {
                override fun onStop(owner: LifecycleOwner) {
                    VoiceRecorder.stop(context)
                    keepScreenOn(false)
                }
            })
        }
    }

    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(VoiceRecorderArgs::class.java)
            when (args.action) {
                "support" -> invoke.resolve(JSObject().put("supported", VoiceRecorder.supported()))
                "enable" -> {
                    VoiceRecorder.setEnabled(context, args.enabled)
                    invoke.resolve(JSObject())
                }
                "start" -> {
                    check(VoiceRecorder.available(context))
                    if (allowed()) start(invoke)
                    else activity.runOnUiThread { requestPermissionForAlias("microphone", invoke, "permissionResult") }
                }
                "level" -> {
                    val level = VoiceRecorder.level()
                    invoke.resolve(JSObject().put("ended", level == null).put("level", level ?: 0.0))
                }
                "stop" -> {
                    stop()
                    invoke.resolve(JSObject())
                }
                "list" -> {
                    stop()
                    invoke.resolve(JSObject().put("names", JSONArray(VoiceRecorder.names(context))))
                }
                "discard" -> {
                    stop()
                    val file = VoiceRecorder.file(context, requireNotNull(args.name))
                    check(file.delete() || !file.exists())
                    invoke.resolve(JSObject())
                }
                "preview" -> {
                    check(!(activity as MainActivity).appLock.locked)
                    val name = requireNotNull(args.name)
                    check(name == recordingName && VoiceRecorder.level() == null)
                    RandomAccessFile(VoiceRecorder.file(context, name), "r").use { source ->
                        val size = source.length()
                        require(args.offset in 0L..size)
                        val chunk = ByteArray(minOf(1024L * 1024, size - args.offset).toInt())
                        source.seek(args.offset)
                        source.readFully(chunk)
                        invoke.resolve(JSObject().put("size", size).put("data", Base64.encodeToString(chunk, Base64.NO_WRAP)))
                    }
                }
                "stage" -> invoke.resolve(stage(args))
                "settings" -> {
                    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", activity.packageName, null)))
                    invoke.resolve(JSObject())
                }
                else -> invoke.reject(FAILED)
            }
        } catch (_: Exception) {
            invoke.reject(FAILED)
        }
    }

    @Keep
    @PermissionCallback
    fun permissionResult(invoke: Invoke) {
        if (allowed()) start(invoke) else invoke.resolve(JSObject().put("denied", true))
    }

    private fun allowed() = activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun start(invoke: Invoke) {
        try {
            check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            val name = VoiceRecorder.start(context)
            recordingName = name
            keepScreenOn(true)
            invoke.resolve(JSObject().put("name", name))
        } catch (_: Exception) {
            invoke.reject("Recording could not start. Another app may be using the microphone.")
        }
    }

    private fun stop() {
        VoiceRecorder.stop(context)
        keepScreenOn(false)
    }

    private fun keepScreenOn(on: Boolean) = activity.runOnUiThread {
        if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /** Copies a finished recording to the files waiting for the collection. The end of the file tells its length. */
    private fun stage(args: VoiceRecorderArgs): JSObject {
        val name = requireNotNull(args.name)
        val file = VoiceRecorder.file(context, name)
        if (!file.isFile) return JSObject().put("tail", "")
        val target = DavArgs().apply { url = args.url; username = args.account }
        file.inputStream().use { attachments.stage(target, "audio", it, name.substringAfter('_')) }
        val tail = RandomAccessFile(file, "r").use { source ->
            ByteArray(minOf(source.length(), TAIL).toInt()).also {
                source.seek(source.length() - it.size)
                source.readFully(it)
            }
        }
        return JSObject().put("tail", Base64.encodeToString(tail, Base64.NO_WRAP))
    }

    private companion object {
        const val FAILED = "The recording operation failed. Try again."
        /** Two of the largest Ogg pages. */
        const val TAIL = 128L * 1024
    }
}
