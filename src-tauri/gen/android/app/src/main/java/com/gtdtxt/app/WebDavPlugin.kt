// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.annotation.Keep
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyStore
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLException

@Keep
@InvokeArg
internal class DavArgs {
    lateinit var action: String
    var url: String? = null
    var folder: String? = null
    var username: String? = null
    var password: String? = null
    var candidate: Boolean = false
    var method: String? = null
    var file: String? = null
    var body: String? = null
    var etag: String? = null
    var create: Boolean = false
    var parallelRead: Boolean = false
    var path: String? = null
    var id: String? = null
    var text: String? = null
    var shareId: String? = null
    var online: Boolean = false
    var open: Boolean = false
    var recovering: Boolean = false
    var offset: Long = 0
    /** The file operation is for the collection folder on this device, not WebDAV. */
    var local: Boolean = false
    /** The collection the saved lists belong to: a list request for another collection is refused. */
    var expected: String? = null
    var expectedUser: String? = null
}

@Keep
@TauriPlugin
class WebDavPlugin(private val activity: Activity) : Plugin(activity) {
    private data class Credentials(val endpoint: HttpUrl, val username: String, val password: String)

    private val worker = Executors.newSingleThreadExecutor()
    // File transfers run on their own thread, so list sync continues while a large file moves.
    private val transferWorker = Executors.newSingleThreadExecutor()
    private val checklistReader = Executors.newSingleThreadExecutor()
    private val refreshReaders = Executors.newFixedThreadPool(3)
    private val preferences = activity.getSharedPreferences("webdav-connection", Context.MODE_PRIVATE)
    private val http = OkHttpClient.Builder().connectionPool(Connections.pool)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        // A large list on a slow mobile network may take longer than a stalled one: limit silence, not progress.
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)
        .build()
    // A server may close an idle connection. Reading again on a new one is safe, writing again is not.
    private val readHttp = http.newBuilder().retryOnConnectionFailure(true).build()
    // Attachments have no limit on the whole call: a transfer continues as long as data keeps moving.
    private val transferHttp = http.newBuilder()
        .callTimeout(0, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    // Check for updates reads one fixed public URL: no cookies, cache, credentials or redirects, and a short limit.
    private val updateHttp by lazy {
        http.newBuilder()
            .cookieJar(okhttp3.CookieJar.NO_COOKIES)
            .cache(null)
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .build()
    }
    // Its own thread, so an update check never waits behind or delays WebDAV sync.
    private val updateChecker by lazy { Executors.newSingleThreadExecutor() }
    // Read by the transfer thread too (BF-50).
    @Volatile private var candidate: Credentials? = null
    @Volatile private var candidateRoot: Credentials? = null
    @Volatile private var active: Credentials? = null
    private val attachments = WebDavAttachments(activity, transferHttp, FILES + CONTEXTS_FILE)
    // A collection folder on this device answers the same requests as WebDAV.
    private val folder = LocalFolder(activity, FILES + CONTEXTS_FILE)
    private val collectionBackup = AndroidCollectionBackup(activity, FILES)
    private val backupWorker by lazy { Executors.newSingleThreadExecutor() }

    private fun endpoint(url: String, folder: String): HttpUrl {
        val parsed = url.trim().toHttpUrlOrNull() ?: error("Enter a valid WebDAV URL.")
        val debug = activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val localTest = debug && parsed.host in setOf("10.0.2.2", "127.0.0.1", "localhost")
        require(parsed.isHttps || localTest) { "Use HTTPS for the WebDAV collection." }
        require(parsed.encodedUsername.isEmpty() && parsed.encodedPassword.isEmpty() &&
            parsed.query == null && parsed.fragment == null) { "Enter the server URL without credentials, a query or a fragment." }
        val segments = folder.trim().trim('/').split('/').filter { it.isNotEmpty() }
        require(segments.none { it == "." || it == ".." || it.contains('\\') }) { "Enter a collection folder." }
        val route = parsed.newBuilder().encodedPath(parsed.encodedPath.trimEnd('/').ifEmpty { "/" })
        segments.forEach { route.addPathSegment(it) }
        val result = route.build()
        return result.newBuilder().encodedPath(result.encodedPath.trimEnd('/') + "/").build()
    }

    private fun info(credentials: Credentials?) = JSObject().apply {
        if (credentials != null) {
            put("endpoint", credentials.endpoint.toString())
            put("username", credentials.username)
        }
    }

    private fun key(generate: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        check(generate) { "The saved WebDAV credentials need to be entered again." }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
        }.generateKey()
    }

    private fun loadCredentials(): Credentials? {
        active?.let { return it }
        val encrypted = preferences.getString("connection", null) ?: return null
        try {
            val saved = JSONObject(encrypted)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, decode(saved.getString("iv"))))
            val data = JSONObject(String(cipher.doFinal(decode(saved.getString("value"))), Charsets.UTF_8))
            return Credentials(endpoint(data.getString("endpoint"), ""), data.getString("username"), data.getString("password"))
                .also { active = it }
        } catch (_: Exception) {
            error("The saved WebDAV credentials need to be entered again.")
        }
    }

    private fun saveCredentials(credentials: Credentials) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val contents = JSONObject()
            .put("endpoint", credentials.endpoint.toString())
            .put("username", credentials.username)
            .put("password", credentials.password)
        val saved = JSONObject().put("iv", encode(cipher.iv))
            .put("value", encode(cipher.doFinal(contents.toString().toByteArray(Charsets.UTF_8))))
        check(preferences.edit().putString("connection", saved.toString()).commit()) { "Could not save credentials." }
        active = credentials
        candidate = null
        candidateRoot = null
    }

    private fun encode(value: ByteArray) = Base64.encodeToString(value, Base64.NO_WRAP)
    private fun decode(value: String) = Base64.decode(value, Base64.NO_WRAP)

    private fun authenticatedRequest(credentials: Credentials): Request.Builder {
        val builder = Request.Builder().header("Cache-Control", "no-cache")
        if (credentials.username.isNotEmpty()) {
            val authentication = encode("${credentials.username}:${credentials.password}".toByteArray(Charsets.UTF_8))
            builder.header("Authorization", "Basic $authentication")
        }
        return builder
    }

    private fun attachmentConnection(args: DavArgs, snapshot: Credentials? = null): WebDavAttachments.Connection? {
        if (!args.online) return null
        val credentials = snapshot ?: loadCredentials() ?: return null
        require(credentials.endpoint.toString() == args.url && credentials.username == args.username) {
            "The WebDAV collection changed. Open the attachment again."
        }
        return WebDavAttachments.Connection(credentials.endpoint) { authenticatedRequest(credentials) }
    }

    @ActivityCallback
    fun attachmentPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        worker.execute {
            try { invoke.resolve(attachments.pick(uri, invoke.parseArgs(DavArgs::class.java))) }
            catch (error: Exception) { invoke.reject(error.message ?: "The selected file could not be copied.", "attachment") }
        }
    }

    @ActivityCallback
    fun folderPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        worker.execute {
            try { invoke.resolve(folder.grant(uri)) }
            catch (error: Exception) { invoke.reject(error.message ?: "The folder could not be opened.", "folder") }
        }
    }

    @ActivityCallback
    fun backupFolderPicked(invoke: Invoke, result: ActivityResult) {
        backupWorker.execute {
            try {
                val args = invoke.parseArgs(DavArgs::class.java)
                val uri = result.data?.data?.takeIf { result.resultCode == Activity.RESULT_OK }
                val output = when (args.action) {
                    "backup_create" -> if (uri == null) JSObject() else {
                        val source = folder.saved()?.takeIf { it.toString() == args.expected }
                            ?: error("The active collection changed. Open Backup and restore again.")
                        collectionBackup.create(source, uri) { folder.saved() == source }
                    }
                    "backup_choose_source" -> if (uri == null) collectionBackup.resetRestore() else collectionBackup.chooseSource(uri)
                    "backup_choose_restore_destination" -> if (uri == null) collectionBackup.cancelDestination()
                        else collectionBackup.chooseDestination(uri, folder.saved())
                    else -> error("Unknown backup folder picker.")
                }
                invoke.resolve(output)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The backup folder could not be opened.", "backup")
            }
        }
    }

    private fun dispatchBackup(invoke: Invoke, args: DavArgs) {
        if (args.action in backupPickerActions) {
            activity.runOnUiThread {
                try {
                    val readOnly = args.action == "backup_choose_source"
                    val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or (if (readOnly) 0 else Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    // This grant belongs to the backup dialog. It never replaces the saved collection grant.
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags)
                    startActivityForResult(invoke, intent, "backupFolderPicked")
                } catch (error: Exception) {
                    invoke.reject(error.message ?: "The folder picker could not be opened.", "backup")
                }
            }
            return
        }
        backupWorker.execute {
            try {
                val result = when (args.action) {
                    "backup_status" -> collectionBackup.status(folder.saved())
                    "backup_reset_restore" -> collectionBackup.resetRestore()
                    "backup_restore" -> collectionBackup.restore(folder.saved())
                    else -> error("Unsupported backup operation.")
                }
                invoke.resolve(result)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The backup operation failed.", "backup")
            }
        }
    }

    private fun request(args: DavArgs, snapshot: Credentials? = null): JSObject {
        val credentials = (snapshot ?: if (args.candidate) candidate else loadCredentials())
            ?: error("Connect your WebDAV collection first.")
        // The lists on this device must never be synced with another collection's connection.
        if (args.expected != null) {
            require(credentials.endpoint.toString() == args.expected && credentials.username == args.expectedUser.orEmpty()) {
                "The WebDAV connection is for another collection. Connect to this collection again."
            }
        }
        val file = args.file
        val method = args.method
        val builder = authenticatedRequest(credentials)
        if (method == "PROPFIND") {
            require(file == null)
            builder.url(credentials.endpoint).header("Depth", "0").method("PROPFIND",
                requireNotNull(args.body).toRequestBody("application/xml; charset=utf-8".toMediaType()))
        } else if (method == "MKCOL") {
            require(file == ".gtd" && !args.candidate)
            builder.url(credentials.endpoint.newBuilder().addPathSegment(".gtd").addPathSegment("").build())
                .method("MKCOL", null)
        } else {
            val settingsFile = file == ".gtd/views.json"
            require(file != null && (file in FILES || file == IMPORT_REPORT_FILE ||
                ((settingsFile || file == CONTEXTS_FILE) && !args.candidate)))
            val resource = credentials.endpoint.newBuilder()
            if (settingsFile) resource.addPathSegment(".gtd").addPathSegment(file.substringAfter('/'))
            else resource.addPathSegment(file)
            builder.url(resource.build())
            when (method) {
                "GET" -> {
                    builder.header("Accept-Encoding", "identity")
                    if (args.etag != null) builder.header("If-None-Match", args.etag!!)
                    builder.get()
                }
                "PUT" -> {
                    if (args.create) builder.header("If-None-Match", "*")
                    else {
                        val etag = args.etag ?: error("The server did not supply a strong ETag.")
                        require(etag.length >= 2 && etag.startsWith('"') && etag.endsWith('"'))
                        builder.header("If-Match", etag)
                    }
                    val contentType = if (file == ".gtd/views.json") "application/json; charset=utf-8" else "text/plain; charset=utf-8"
                    builder.put(requireNotNull(args.body).toRequestBody(contentType.toMediaType()))
                }
                else -> error("Unsupported WebDAV request.")
            }
        }
        val client = if (method == "GET" || method == "PROPFIND") readHttp else http
        return client.newCall(builder.build()).execute().use { response ->
            JSObject().apply {
                put("status", response.code)
                response.header("ETag")?.let { put("etag", it) }
                if (method == "PROPFIND" && response.code == 207) {
                    // A depth-0 answer about one folder is small; refuse a huge one instead of filling the memory.
                    val xml = WebDavAttachments.readLimited(response, PROPFIND_LIMIT_BYTES, "The WebDAV server sent a folder description that is too large.")
                    put("text", String(xml, Charsets.UTF_8))
                }
                if (method == "GET" && response.code == 200) {
                    try {
                        put("text", Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                            .onUnmappableCharacter(CodingErrorAction.REPORT)
                            .decode(ByteBuffer.wrap(WebDavAttachments.readLimitedText(response, file))).toString())
                    } catch (_: java.nio.charset.CharacterCodingException) {
                        // The app reports the file by name instead of failing the whole request.
                        put("malformed", true)
                    }
                }
            }
        }
    }

    private fun projectCalendarLinkRequest(args: DavArgs): JSObject {
        require(!args.local && !args.candidate && args.expected != null) { "Select the saved WebDAV collection first." }
        val credentials = loadCredentials() ?: error("Connect your WebDAV collection first.")
        require(credentials.endpoint.toString() == args.expected && credentials.username == args.expectedUser.orEmpty()) {
            "The WebDAV connection is for another collection. Try again."
        }

        val method = args.method
        val file = requireNotNull(args.file)
        val resource = credentials.endpoint.newBuilder()
        when (method) {
            "MKCOL" -> require(file == ".gtd" || file == PROJECT_LINK_DIRECTORY)
            "PROPFIND" -> require(file == PROJECT_LINK_DIRECTORY)
            "GET", "PUT" -> require(file.startsWith("$PROJECT_LINK_DIRECTORY/") &&
                PROJECT_LINK_FILE.matches(file.removePrefix("$PROJECT_LINK_DIRECTORY/")))
            else -> error("Unsupported project calendar link request.")
        }
        file.split('/').forEach { resource.addPathSegment(it) }
        if (method == "MKCOL" || method == "PROPFIND") resource.addPathSegment("")
        val builder = authenticatedRequest(credentials).url(resource.build())
        when (method) {
            "PROPFIND" -> {
                val body = requireNotNull(args.body)
                require(body.toByteArray(Charsets.UTF_8).size <= 4096)
                builder.header("Depth", "1").method("PROPFIND", body.toRequestBody("application/xml; charset=utf-8".toMediaType()))
            }
            "MKCOL" -> builder.method("MKCOL", null)
            "GET" -> builder.header("Accept-Encoding", "identity").get()
            "PUT" -> {
                val body = requireNotNull(args.body).toByteArray(Charsets.UTF_8)
                require(args.create && body.size in 1..PROJECT_LINK_LIMIT)
                builder.header("If-None-Match", "*").put(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
            }
        }
        val client = if (method == "GET" || method == "PROPFIND") readHttp else http
        return client.newCall(builder.build()).execute().use { response ->
            JSObject().apply {
                put("status", response.code)
                response.header("ETag")?.let { put("etag", it) }
                if (method == "PROPFIND" && response.code == 207 || method == "GET" && response.code == 200) {
                    val limit = if (method == "PROPFIND") PROPFIND_LIMIT_BYTES else PROJECT_LINK_LIMIT.toLong()
                    val bytes = WebDavAttachments.readLimited(response, limit, "The project calendar link response is too large.")
                    try {
                        put("text", Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString())
                    } catch (_: java.nio.charset.CharacterCodingException) {
                        put("malformed", true)
                    }
                }
            }
        }
    }

    /**
     * Check for updates: returns the HTTP status and, for 200, the GitHub Releases JSON.
     * Rust (`app_update.rs`) chooses the version, the same way as on Windows. Separate from WebDAV sync.
     */
    @Keep
    @Command
    fun checkAppUpdate(invoke: Invoke) {
        updateChecker.execute {
            try {
                val request = Request.Builder().url(RELEASES_URL)
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .header("User-Agent", "PlainDo")
                    .get()
                    .build()
                val result = updateHttp.newCall(request).execute().use { response ->
                    JSObject().apply {
                        put("status", response.code)
                        if (response.code == 200) {
                            // A body that is too large or not UTF-8 is sent without text; Rust reports it as unreadable.
                            try {
                                val bytes = WebDavAttachments.readLimited(response, RELEASES_LIMIT_BYTES, "too large")
                                put("text", Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString())
                            } catch (_: java.nio.charset.CharacterCodingException) {
                            } catch (_: IllegalArgumentException) {
                            }
                        }
                    }
                }
                invoke.resolve(result)
            } catch (_: Exception) {
                // TLS, offline and timeouts alike: no network detail leaves this method.
                invoke.reject("PlainDo could not reach GitHub to check for updates.", "offline")
            }
        }
    }

    @Keep
    @Command
    fun dispatch(invoke: Invoke) {
        val args = try { invoke.parseArgs(DavArgs::class.java) } catch (_: Exception) {
            invoke.reject("WebDAV operation failed.", "webdav")
            return
        }
        if (args.action in backupPickerActions || args.action in backupOperationActions) {
            dispatchBackup(invoke, args)
            return
        }
        val path = args.path.orEmpty()
        val readingChecklist = args.action == "text_read" && path.startsWith("checklists/") ||
            args.action == "attachment_list" && (path == "checklists" || path == "checklists/templates")
        val readingList = args.action == "request" && args.parallelRead &&
            args.method == "GET" && args.file in FILES
        fun currentCredentials() = if (args.candidate) candidate else active
        val snapshot = currentCredentials().takeIf { readingList || (args.online && !args.local && readingChecklist) }
        // These small reads must not wait behind a sync: the saved copy of a checklist and the Weekly Review state.
        val readingSaved = !args.online && !args.local && readingChecklist
        val readingReview = args.action == "text_read" && !args.local && path.startsWith(".gtd/weekly-review-")
        val executor = when {
            snapshot != null && readingList -> refreshReaders
            snapshot != null || readingSaved || readingReview -> checklistReader
            args.action in TRANSFER_ACTIONS -> transferWorker
            else -> worker
        }
        executor.execute {
            try {
                if (snapshot != null) check(snapshot === currentCredentials()) { "The WebDAV collection changed. Try again." }
                if (args.action == "attachment_pick") {
                    activity.runOnUiThread {
                        try {
                            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE)
                            startActivityForResult(invoke, intent, "attachmentPicked")
                        } catch (error: Exception) {
                            invoke.reject(error.message ?: "The file picker could not be opened.", "attachment")
                        }
                    }
                    return@execute
                }
                if (args.action == "folder_pick") {
                    activity.runOnUiThread {
                        try {
                            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                            )
                            startActivityForResult(invoke, intent, "folderPicked")
                        } catch (error: Exception) {
                            invoke.reject(error.message ?: "The folder picker could not be opened.", "folder")
                        }
                    }
                    return@execute
                }
                val result = when (args.action) {
                    "folder_account" -> folder.info()
                    "folder_save" -> folder.save(args.url.orEmpty())
                    "folder_forget" -> folder.forget()
                    "folder_request" -> {
                        if (args.url == null && args.expected != null) {
                            require(folder.saved()?.toString() == args.expected) { "The saved folder is another collection. Choose this folder again." }
                        }
                        folder.request(args.method, args.file, args.etag, args.create, args.body, args.url)
                    }
                    "account" -> info(loadCredentials())
                    "prepare" -> {
                        val username = args.username.orEmpty().trim()
                        val password = args.password.orEmpty()
                        require(!username.contains(':') && (username.isNotEmpty() || password.isEmpty())) {
                            "Enter a valid WebDAV username."
                        }
                        candidate = Credentials(endpoint(args.url.orEmpty(), args.folder.orEmpty()), username, password)
                        candidateRoot = candidate
                        info(candidate)
                    }
                    "browse_endpoint", "browse_folders", "create_folder", "select_folder" -> {
                        val root = candidateRoot ?: error("Enter the WebDAV connection details first.")
                        val connection = WebDavAttachments.Connection(root.endpoint) { authenticatedRequest(root) }
                        val path = args.path.orEmpty()
                        when (args.action) {
                            "browse_endpoint" -> info(root.copy(endpoint = attachments.collectionUrl(connection, path)))
                            "browse_folders" -> {
                                require(attachments.collectionUrl(connection, path).toString() == args.expected &&
                                    root.username == args.expectedUser.orEmpty()) {
                                    "The WebDAV connection is for another collection. Connect to this collection again."
                                }
                                attachments.browseFolders(connection, path, args.body)
                            }
                            "create_folder" -> {
                                require(attachments.collectionUrl(connection, path).toString() == args.expected &&
                                    root.username == args.expectedUser.orEmpty()) {
                                    "The WebDAV connection is for another collection. Connect to this collection again."
                                }
                                require(args.method == "MKCOL" && args.create)
                                attachments.createFolder(connection, path, args.folder.orEmpty())
                            }
                            else -> {
                                candidate = root.copy(endpoint = attachments.collectionUrl(connection, path))
                                info(candidate)
                            }
                        }
                    }
                    "save" -> {
                        val connection = candidate ?: error("Check the collection first.")
                        saveCredentials(connection)
                        info(connection)
                    }
                    "disconnect" -> {
                        val previous = try { loadCredentials() } catch (_: Exception) { null }
                        check(preferences.edit().remove("connection").commit()) { "Could not disconnect." }
                        // Downloaded copies of the old collection's files are removed; files waiting to upload stay (BF-50).
                        previous?.let { attachments.forgetCaches(it.endpoint.toString(), it.username) }
                        active = null
                        candidate = null
                        candidateRoot = null
                        JSObject()
                    }
                    "request" -> request(args, snapshot)
                    "projectCalendarLinkRequest" -> projectCalendarLinkRequest(args)
                    "share_entries" -> {
                        val main = activity as MainActivity
                        if (main.appLock.locked) JSObject().put("drafts", org.json.JSONArray())
                        else JSObject().put("drafts", ShareInbox.list(main))
                            .put("shortcut", main.takeShortcut()).put("problem", main.takeShareProblem())
                    }
                    "share_remove" -> {
                        check(!(activity as MainActivity).appLock.locked) { "Unlock PlainDo to open shared items." }
                        ShareInbox.remove(activity, requireNotNull(args.shareId))
                        JSObject()
                    }
                    "share_stage" -> {
                        check(!(activity as MainActivity).appLock.locked) { "Unlock PlainDo to open shared items." }
                        val id = requireNotNull(args.id)
                        val (name, source) = ShareInbox.open(activity, requireNotNull(args.shareId), id)
                        source.use { attachments.stage(args, name, it, id) }
                    }
                    "open_external" -> {
                        // Links open in the system browser, never inside the app's WebView.
                        val uri = android.net.Uri.parse(args.url.orEmpty())
                        require(uri.scheme?.lowercase() in setOf("http", "https", "mailto")) { "This link cannot be opened." }
                        activity.runOnUiThread {
                            try {
                                activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                            } catch (_: android.content.ActivityNotFoundException) {
                                invoke.reject("No app can open this link on this device.", "link")
                                return@runOnUiThread
                            }
                            invoke.resolve(JSObject())
                        }
                        return@execute
                    }
                    "attachment_discard" -> attachments.discard(args)
                    "listProjectCalendarLinkOperations", "readProjectCalendarLinkOperation", "createProjectCalendarLinkOperation" -> {
                        require(args.local && args.url != null && folder.saved()?.toString() == args.url) {
                            "The folder changed. Choose the active collection again."
                        }
                        when (args.action) {
                            "listProjectCalendarLinkOperations" -> folder.listProjectCalendarLinkOperations()
                            "readProjectCalendarLinkOperation" -> folder.readProjectCalendarLinkOperation(args.id)
                            else -> folder.createProjectCalendarLinkOperation(args.id, args.text)
                        }
                    }
                    "attachment_list", "attachment_access", "attachment_read", "attachment_copy", "attachment_exists", "attachment_upload",
                    "attachment_version", "attachment_delete",
                    "text_read", "text_write", "text_delete" ->
                        if (args.local) {
                            require(folder.saved()?.toString() == args.url) { "The folder changed. Open the file again." }
                            attachments.request(args, null, folder)
                        } else attachments.request(args, attachmentConnection(args, snapshot))
                    else -> error("Unsupported WebDAV operation.")
                }
                if (snapshot != null) check(snapshot === currentCredentials()) { "The WebDAV collection changed. Try again." }
                invoke.resolve(result)
            } catch (_: SSLException) {
                invoke.reject("The WebDAV server certificate could not be verified.", "tls")
            } catch (_: java.nio.charset.CharacterCodingException) {
                invoke.reject("The server returned a file that is not valid UTF-8.", "data")
            } catch (_: java.io.IOException) {
                invoke.reject("The WebDAV server is unreachable.", "offline")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "WebDAV operation failed.", "webdav")
            }
        }
    }

    private companion object {
        val backupPickerActions = setOf("backup_create", "backup_choose_source", "backup_choose_restore_destination")
        val backupOperationActions = setOf("backup_status", "backup_reset_restore", "backup_restore")
        const val CONTEXTS_FILE = "contexts.txt"
        const val PROPFIND_LIMIT_BYTES = 1L * 1024 * 1024
        // Same URL and limit as `app_update.rs` on Windows; `/releases/latest` never returns a prerelease.
        const val RELEASES_URL = "https://api.github.com/repos/herenowgr/PlainDo/releases?per_page=50"
        const val RELEASES_LIMIT_BYTES = 2L * 1024 * 1024
        const val PROJECT_LINK_DIRECTORY = ".gtd/project-calendar-links"
        const val PROJECT_LINK_LIMIT = 16 * 1024
        val PROJECT_LINK_FILE = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.json")
        // Written next to the lists when a first connection finds files to fix.
        const val IMPORT_REPORT_FILE = "plaindo-import-errors.txt"
        // Kept from the NineLists name on purpose: changing it would lose saved credentials.
        const val KEY_ALIAS = "ninelists.webdav.v1"
        val TRANSFER_ACTIONS = setOf("attachment_access", "attachment_read", "attachment_copy", "attachment_upload", "attachment_pick")
        val FILES = setOf("inbox.txt", "todo.txt", "projects.txt", "waitingfor.txt", "somedaymaybe.txt",
            "ticklers.txt", "reference.txt", "horizons.txt", "done.txt")
    }
}
