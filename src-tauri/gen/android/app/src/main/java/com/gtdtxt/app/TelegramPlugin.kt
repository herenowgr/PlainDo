// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Base64
import androidx.annotation.Keep
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.security.KeyStore
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Keep
@InvokeArg
internal class TelegramArgs {
    lateinit var action: String
    var token: String? = null
    var candidate: Boolean = false
    var code: String? = null
    var bot: Long = 0
    var username: String? = null
    var owner: Long = 0
    var method: String? = null
    var body: String? = null
    var file: String? = null
    var id: String? = null
    /** The collection whose private storage receives the file. */
    var url: String? = null
    var account: String? = null
}

/**
 * Telegram Bot API requests for the user's own bot. Telegram puts the token inside the address, so
 * addresses never leave this class: network errors are reported as status 0, without their message.
 */
@Keep
@TauriPlugin
class TelegramPlugin(private val activity: Activity) : Plugin(activity) {
    private data class Connection(val token: String, val bot: Long, val username: String, val owner: Long)
    private class TooLarge : IOException()
    /** A problem with a message written here, so it is safe to show. */
    private class Problem(message: String) : Exception(message)

    private val worker = Executors.newSingleThreadExecutor()
    private val preferences = activity.getSharedPreferences("telegram-connection", Context.MODE_PRIVATE)
    private val http = OkHttpClient.Builder().connectionPool(Connections.pool).followRedirects(false).followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS).build()
    private val attachments by lazy { WebDavAttachments(activity, http, emptySet()) }
    private var candidate: String? = null

    /** Debug builds can use a fake server for tests. Release builds always use Telegram. */
    private val api: String by lazy {
        val debug = activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val test = File(activity.filesDir, "telegram-test-api")
        if (debug && test.isFile) test.readText().trim().takeIf { TEST_API.matches(it) } ?: API else API
    }

    private fun key(generate: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        check(generate)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
        }.generateKey()
    }

    private fun savedData(name: String): JSONObject? {
        val stored = preferences.getString(name, null) ?: return null
        try {
            val entry = JSONObject(stored)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(entry.getString("iv"), Base64.NO_WRAP)))
            return JSONObject(cipher.doFinal(Base64.decode(entry.getString("data"), Base64.NO_WRAP)).toString(Charsets.UTF_8))
        } catch (_: Exception) {
            throw Problem("The saved Telegram connection could not be opened. Connect the bot again.")
        }
    }

    private fun saved(): Connection? = savedData("connection")?.let { data ->
        Connection(data.getString("token"), data.getLong("bot"), data.getString("username"), data.getLong("owner"))
    }

    private fun encrypted(data: JSONObject): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val entry = JSONObject().put("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .put("data", Base64.encodeToString(cipher.doFinal(data.toString().toByteArray(Charsets.UTF_8)), Base64.NO_WRAP))
        return entry.toString()
    }

    private fun saveSetup(setup: JSONObject) {
        if (!preferences.edit().putString("setup", encrypted(setup)).commit()) throw Problem("Could not save the Telegram setup.")
    }

    private fun currentSetup(args: TelegramArgs): JSONObject {
        val setup = savedData("setup")
        if (setup == null || setup.getString("id") != args.id) throw Problem("The Telegram setup changed. Try again.")
        return setup
    }

    private fun publicSetup(setup: JSONObject?) = JSObject().apply {
        setup?.let {
            put("id", it.getString("id"))
            if (it.has("bot")) {
                put("bot", it.getLong("bot"))
                put("username", it.getString("username"))
                put("code", it.getString("code"))
            }
        }
    }

    private fun token(args: TelegramArgs): String {
        if (args.candidate) {
            val setup = currentSetup(args)
            return if (setup.has("token")) setup.getString("token") else candidate ?: throw Problem("Enter the bot token again.")
        }
        val connection = saved() ?: throw Problem("Connect a Telegram bot first.")
        // A request for a bot that was replaced meanwhile must not use the new bot's token.
        if (connection.bot != args.bot) throw Problem("The Telegram connection changed. Try again.")
        return connection.token
    }

    private fun status(code: Int) = JSObject().put("status", code)

    private fun call(token: String, method: String, body: String): JSObject = try {
        val request = Request.Builder().url("$api/bot$token/$method").post(body.toRequestBody("application/json".toMediaType())).build()
        http.newCall(request).execute().use { response ->
            status(response.code).put("text", WebDavAttachments.readLimited(response, REPLY_LIMIT, "too large").toString(Charsets.UTF_8))
        }
    } catch (_: IOException) { status(0) }

    private fun download(args: TelegramArgs): JSObject {
        val token = token(args)
        val reply = call(token, "getFile", JSONObject().put("file_id", requireNotNull(args.file)).toString())
        if (reply.getInt("status") != 200) return reply
        val path = try { JSONObject(reply.getString("text")).getJSONObject("result").getString("file_path") } catch (_: JSONException) { "" }
        if (!FILE_PATH.matches(path) || path.split('/').any { it == "." || it == ".." }) return status(400)
        return try {
            http.newCall(Request.Builder().url("$api/file/bot$token/$path").get().build()).execute().use { response ->
                when (response.code) {
                    200 -> {
                        val target = DavArgs().apply { url = args.url; username = args.account }
                        attachments.stage(target, "file", Limited(response.body.byteStream()), requireNotNull(args.id))
                        status(200)
                    }
                    404 -> status(400)
                    else -> status(response.code)
                }
            }
        } catch (_: TooLarge) {
            status(400)
        } catch (failure: IOException) {
            val cause = failure.cause
            if (cause is ErrnoException && cause.errno == OsConstants.ENOSPC) {
                throw Problem("There is not enough space on this device to save the file.")
            }
            status(0)
        }
    }

    private class Limited(source: InputStream) : FilterInputStream(source) {
        private var total = 0L

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            val read = super.read(buffer, offset, length)
            if (read > 0) total += read
            if (total > DOWNLOAD_LIMIT) throw TooLarge()
            return read
        }
    }

    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val args = try { invoke.parseArgs(TelegramArgs::class.java) } catch (_: Exception) {
            invoke.reject(FAILED, "telegram")
            return
        }
        worker.execute {
            try {
                invoke.resolve(when (args.action) {
                    "account" -> JSObject().apply {
                        saved()?.let { put("bot", it.bot); put("username", it.username); put("owner", it.owner) }
                    }
                    "setup" -> publicSetup(savedData("setup"))
                    "begin" -> {
                        val setup = savedData("setup") ?: JSONObject().put("id", requireNotNull(args.id)).also(::saveSetup)
                        publicSetup(setup)
                    }
                    "prepare" -> {
                        if (currentSetup(args).has("bot")) throw Problem("This Telegram setup is already waiting for Start.")
                        val token = args.token.orEmpty().trim()
                        if (!TOKEN.matches(token)) throw Problem("This does not look like a bot token. Copy it again from @BotFather.")
                        candidate = token
                        JSObject()
                    }
                    "stage" -> {
                        val setup = currentSetup(args)
                        if (!setup.has("bot")) {
                            require(args.bot > 0)
                            setup.put("token", candidate ?: throw Problem("Enter the bot token again."))
                                .put("bot", args.bot).put("username", requireNotNull(args.username)).put("code", requireNotNull(args.code))
                            saveSetup(setup)
                            candidate = null
                        }
                        publicSetup(setup)
                    }
                    "cancel" -> {
                        currentSetup(args)
                        if (!preferences.edit().remove("setup").commit()) throw Problem("Could not cancel the Telegram setup.")
                        candidate = null
                        JSObject()
                    }
                    "save" -> {
                        require(args.owner > 0)
                        val setup = currentSetup(args)
                        if (!setup.has("bot")) throw Problem("Check the bot token first.")
                        val data = JSONObject().put("token", setup.getString("token")).put("bot", setup.getLong("bot"))
                            .put("username", setup.getString("username")).put("owner", args.owner)
                        if (!preferences.edit().putString("connection", encrypted(data)).remove("setup").commit()) {
                            throw Problem("Could not save the Telegram connection.")
                        }
                        candidate = null
                        JSObject()
                    }
                    "disconnect" -> {
                        if (!preferences.edit().remove("connection").remove("setup").commit()) throw Problem("Could not disconnect.")
                        candidate = null
                        JSObject()
                    }
                    "call" -> {
                        val method = requireNotNull(args.method)
                        require(method in METHODS)
                        call(token(args), method, args.body ?: "{}")
                    }
                    "download" -> download(args)
                    else -> throw Problem(FAILED)
                })
            } catch (problem: Problem) {
                invoke.reject(problem.message ?: FAILED, "telegram")
            } catch (_: Exception) {
                // Other messages could repeat an address, and with it the token.
                invoke.reject(FAILED, "telegram")
            }
        }
    }

    private companion object {
        const val API = "https://api.telegram.org"
        const val KEY_ALIAS = "plaindo.telegram.v1"
        const val FAILED = "The Telegram operation failed. Try again."
        const val REPLY_LIMIT = 8L * 1024 * 1024
        /** The Bot API does not let a bot download more. */
        const val DOWNLOAD_LIMIT = 20L * 1024 * 1024
        val METHODS = setOf("getMe", "getWebhookInfo", "getUpdates")
        val TOKEN = Regex("[0-9]{1,20}:[A-Za-z0-9_-]{20,128}")
        val FILE_PATH = Regex("[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*")
        val TEST_API = Regex("http://(?:10\\.0\\.2\\.2|127\\.0\\.0\\.1):[0-9]{2,5}")
    }
}
