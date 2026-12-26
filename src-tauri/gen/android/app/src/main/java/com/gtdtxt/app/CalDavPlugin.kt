// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.annotation.Keep
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLException

@Keep
@InvokeArg
internal class CalendarArgs {
    lateinit var action: String
    var url: String? = null
    var username: String? = null
    var password: String? = null
    var candidate: String? = null
    var revision: String? = null
    var id: String? = null
    var depth: Int = 0
    var reportDepth: String? = null
    var body: String? = null
    var settings: String? = null
    var method: String? = null
    var calendar: String? = null
    var etag: String? = null
    var create: Boolean = false
}

@Keep
@TauriPlugin
class CalDavPlugin(private val activity: Activity) : Plugin(activity) {
    private data class Account(val endpoint: HttpUrl, val username: String, val password: String)
    private data class Saved(val id: String, val account: Account, val revision: String, val settings: JSONObject)
    private data class Candidate(val token: String, val account: Account)

    private val worker = Executors.newSingleThreadExecutor()
    // A large REPORT must not block other calendars' checks, discovery or a write's readback.
    // Download one large REPORT at a time and leave event writes ordered with settings changes.
    private val reports = Executors.newSingleThreadExecutor()
    private val reader = Executors.newFixedThreadPool(2)
    private val preferences = activity.getSharedPreferences("caldav-connection", Context.MODE_PRIVATE)
    private val client = OkHttpClient.Builder().connectionPool(Connections.pool).followRedirects(false).followSslRedirects(false)
        // A calendar REPORT returns every event; allow slow progress but fail a stalled connection.
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS).build()
    // A full calendar download (REPORT) can be several MB: no limit on the whole call while data keeps arriving (BF-44).
    private val reportClient = client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
    @Volatile private var candidate: Candidate? = null

    private fun endpoint(value: String): HttpUrl {
        val url = value.trim().toHttpUrlOrNull() ?: error("Enter a valid CalDAV URL.")
        val debug = activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        require(url.isHttps || (debug && url.host in setOf("10.0.2.2", "127.0.0.1", "localhost"))) { "Use HTTPS for CalDAV." }
        require(url.encodedUsername.isEmpty() && url.encodedPassword.isEmpty() && url.query == null && url.fragment == null) {
            "Enter the CalDAV URL without credentials, a query or a fragment."
        }
        return url
    }

    private fun key(generate: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        check(generate) { "Reconnect the calendar account." }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
        }.generateKey()
    }

    // Each account is one encrypted entry; "accounts" keeps their order. Writes change all keys in one commit.
    private fun ids(): List<String> {
        val legacy = preferences.getString(LEGACY_KEY, null)
        if (legacy != null && !preferences.contains(ACCOUNTS_KEY)) {
            // Move the single-account connection (before multiple accounts) unchanged, so nothing is decrypted or lost.
            val id = UUID.randomUUID().toString()
            check(preferences.edit().putString(ENTRY_PREFIX + id, legacy).putString(ACCOUNTS_KEY, JSONArray().put(id).toString())
                .remove(LEGACY_KEY).commit()) { "Could not update CalDAV settings." }
        }
        val list = JSONArray(preferences.getString(ACCOUNTS_KEY, null) ?: return emptyList())
        return (0 until list.length()).map(list::getString)
    }

    private fun load(id: String): Saved? {
        val encrypted = preferences.getString(ENTRY_PREFIX + id, null) ?: return null
        try {
            val stored = JSONObject(encrypted)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(stored.getString("iv"), Base64.NO_WRAP)))
            val data = JSONObject(cipher.doFinal(Base64.decode(stored.getString("data"), Base64.NO_WRAP)).toString(Charsets.UTF_8))
            return Saved(id, Account(endpoint(data.getString("endpoint")), data.getString("username"), data.getString("password")),
                data.getString("revision"), data.getJSONObject("settings"))
        } catch (_: Exception) {
            error("A saved CalDAV connection could not be opened.")
        }
    }

    /** An entry that cannot be opened (for example after its key was lost) must not block the other accounts. */
    private fun readable(id: String): Saved? = try { load(id) } catch (_: Exception) { null }

    private fun isBroken(id: String) = preferences.contains(ENTRY_PREFIX + id) && readable(id) == null

    private fun current(args: CalendarArgs): Saved =
        args.id?.let(::load)?.takeIf { it.revision == args.revision } ?: error("The saved calendar account changed. Open it again.")

    private fun store(id: String, account: Account, settings: JSONObject): JSObject {
        val others = ids().filter { it != id }.mapNotNull(::readable)
        require(others.none { it.account.endpoint == account.endpoint && it.account.username == account.username }) {
            "This CalDAV account is already connected."
        }
        val revision = UUID.randomUUID().toString()
        val data = JSONObject().put("endpoint", account.endpoint.toString()).put("username", account.username)
            .put("password", account.password).put("revision", revision).put("settings", settings)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val encrypted = JSONObject().put("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .put("data", Base64.encodeToString(cipher.doFinal(data.toString().toByteArray(Charsets.UTF_8)), Base64.NO_WRAP))
        val order = ids().let { if (id in it) it else it + id }
        check(preferences.edit().putString(ENTRY_PREFIX + id, encrypted.toString())
            .putString(ACCOUNTS_KEY, JSONArray(order).toString()).commit()) { "Could not save CalDAV settings." }
        return publicAccount(Saved(id, account, revision, settings))
    }

    private fun publicAccount(saved: Saved) = JSObject().apply {
        put("id", saved.id)
        put("endpoint", saved.account.endpoint.toString())
        put("username", saved.account.username)
        put("revision", saved.revision)
        put("settings", saved.settings)
    }

    private fun account(args: CalendarArgs): Account = if (args.candidate != null) {
        candidate?.takeIf { it.token == args.candidate }?.account ?: error("Open the CalDAV connection again.")
    } else current(args).account

    private fun authorizedRequest(account: Account, args: CalendarArgs): Pair<Request.Builder, HttpUrl> {
        val target = endpoint(requireNotNull(args.url))
        val origin = account.endpoint
        val sameOrigin = target.scheme == origin.scheme && target.host == origin.host && target.port == origin.port
        // Another host of the same registrable domain (public suffix list), only over HTTPS: e.g. iCloud.
        val sameSite = target.isHttps && origin.isHttps && target.port == origin.port &&
            target.topPrivateDomain()?.let { it == origin.topPrivateDomain() } == true
        require(sameOrigin || sameSite) {
            "Use the final CalDAV URL supplied by your calendar provider."
        }
        val builder = Request.Builder().url(target)
        if (account.username.isNotEmpty()) builder.header("Authorization", Credentials.basic(account.username, account.password, Charsets.UTF_8))
        return builder to target
    }

    private fun davResponse(builder: Request.Builder, http: OkHttpClient = client, limit: Long = RESPONSE_LIMIT_BYTES): JSObject {
        return http.newCall(builder.build()).execute().use { response ->
            JSObject().put("status", response.code).apply {
                response.header("Location")?.let { put("location", it) }
                response.header("ETag")?.let { put("etag", it) }
                response.header("Retry-After")?.let { put("retryAfter", it) }
                if (response.code == 207 || (response.code == 200 && response.request.method == "GET")) {
                    // Decoded size is limited: a huge or endless answer fails this request and the last saved copy stays.
                    val bytes = WebDavAttachments.readLimited(response, limit, "The CalDAV server sent more data than PlainDo can read at once.")
                    put("text", String(bytes, response.body.contentType()?.charset(Charsets.UTF_8) ?: Charsets.UTF_8))
                }
            }
        }
    }

    private fun propfind(args: CalendarArgs): JSObject {
        require(args.depth in 0..1)
        val (builder) = authorizedRequest(account(args), args)
        return davResponse(builder.header("Depth", args.depth.toString())
            .method("PROPFIND", requireNotNull(args.body).toRequestBody("application/xml; charset=utf-8".toMediaType())))
    }

    private fun eventRequest(args: CalendarArgs): JSObject {
        val saved = current(args)
        val (builder, target) = authorizedRequest(saved.account, args)
        val collection = endpoint(requireNotNull(args.calendar))
        val calendars = saved.settings.getJSONArray("calendars")
        // Any saved calendar of this account: changes made before a calendar was hidden must still be sent.
        val chosen = (0 until calendars.length()).map(calendars::getJSONObject).find { calendar ->
            calendar.optString("url").toHttpUrlOrNull() == collection
        } ?: error("Choose a calendar of this account.")
        require(collection.scheme == target.scheme && collection.host == target.host && collection.port == target.port)
        if (args.method == "PROPFIND") {
            require(target == collection)
            return davResponse(builder.header("Depth", "0").method("PROPFIND",
                requireNotNull(args.body).toRequestBody("application/xml; charset=utf-8".toMediaType())))
        }
        if (args.method == "REPORT") {
            require(target == collection)
            when (args.reportDepth) {
                "0" -> builder.header("Depth", "0")
                "omit" -> Unit
                else -> builder.header("Depth", "1")
            }
            return davResponse(builder.method("REPORT",
                requireNotNull(args.body).toRequestBody("application/xml; charset=utf-8".toMediaType())), reportClient, REPORT_LIMIT_BYTES)
        }
        val prefix = collection.pathSegments.dropLastWhile { it.isEmpty() }
        require(target.pathSegments.size == prefix.size + 1 && target.pathSegments.take(prefix.size) == prefix &&
            target.pathSegments.last().isNotEmpty() && target.pathSegments.last().none { it == '/' || it == '\\' })
        if (args.method == "GET") return davResponse(builder.get())
        require(chosen.optString("access") == "writable" && chosen.optString("mode") != "read-only") {
          "Choose a writable calendar."
        }
        if (args.method == "PUT" && args.create) builder.header("If-None-Match", "*")
        else {
            val etag = args.etag ?: error("Refresh the calendar before changing the event.")
            require(STRONG_ETAG.matches(etag)) { "Refresh the calendar before changing the event." }
            builder.header("If-Match", etag)
        }
        return when (args.method) {
            "PUT" -> davResponse(builder.put(requireNotNull(args.body).toRequestBody("text/calendar; charset=utf-8".toMediaType())))
            "DELETE" -> davResponse(builder.delete())
            else -> error("Unknown CalDAV event operation.")
        }
    }

    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(CalendarArgs::class.java)
        } catch (error: Exception) {
            invoke.reject(error.message ?: "CalDAV operation failed.", "caldav")
            return
        }
        val executor = when {
            args.action == "event-request" && args.method == "REPORT" -> reports
            args.action == "propfind" || (args.action == "event-request" && args.method in setOf("GET", "PROPFIND")) -> reader
            else -> worker
        }
        executor.execute {
            try {
                val result = when (args.action) {
                    "list" -> {
                        val saved = ids().map { id -> readable(id)?.let(::publicAccount) ?: JSObject().put("id", id).put("broken", true) }
                        JSObject().put("accounts", JSONArray(saved))
                    }
                    "prepare" -> {
                        val username = args.username.orEmpty().trim()
                        val password = args.password.orEmpty()
                        require(':' !in username && (username.isNotEmpty() || password.isEmpty())) { "Enter a valid CalDAV username." }
                        val account = Account(endpoint(args.url.orEmpty()), username, password)
                        val token = UUID.randomUUID().toString()
                        candidate = Candidate(token, account)
                        JSObject().put("endpoint", account.endpoint.toString()).put("candidate", token)
                    }
                    "propfind" -> propfind(args)
                    "event-request" -> eventRequest(args)
                    "save" -> {
                        // Without an id the candidate becomes a new account; with one it updates that account only.
                        val id = args.id?.also { current(args) } ?: UUID.randomUUID().toString()
                        require(args.id != null || args.candidate != null) { "Open the CalDAV connection again." }
                        store(id, account(args), JSONObject(requireNotNull(args.settings))).also { if (args.candidate != null) candidate = null }
                    }
                    "cancel" -> {
                        if (candidate?.token == args.candidate) candidate = null
                        JSObject()
                    }
                    "disconnect" -> {
                        // A saved entry that cannot be opened can be removed without its revision.
                        val id = args.id?.takeIf(::isBroken) ?: current(args).id
                        check(preferences.edit().remove(ENTRY_PREFIX + id)
                            .putString(ACCOUNTS_KEY, JSONArray(ids() - id).toString()).commit()) { "Could not disconnect CalDAV." }
                        candidate = null
                        JSObject()
                    }
                    else -> error("Unknown CalDAV operation.")
                }
                invoke.resolve(result)
            } catch (_: SSLException) {
                invoke.reject("The CalDAV server certificate could not be verified.", "tls")
            } catch (_: IOException) {
                invoke.reject("The CalDAV server is unreachable.", "offline")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "CalDAV operation failed.", "caldav")
            }
        }
    }

    private companion object {
        const val KEY_ALIAS = "ninelists.caldav.v1"
        const val LEGACY_KEY = "connection"
        const val ACCOUNTS_KEY = "accounts"
        const val ENTRY_PREFIX = "account."
        val STRONG_ETAG = Regex("\"[^\"\\r\\n]*\"")
        // Discovery, one event or a collection version: a few MB at most.
        const val RESPONSE_LIMIT_BYTES = 5L * 1024 * 1024
        // A whole calendar in one REPORT: years of events stay well below this.
        const val REPORT_LIMIT_BYTES = 50L * 1024 * 1024
    }
}
