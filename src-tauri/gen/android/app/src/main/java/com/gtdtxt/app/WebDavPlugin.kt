// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import androidx.activity.result.ActivityResult
import androidx.annotation.Keep
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.gtdtxt.app.WebDavTransport.Companion.CONTEXTS_FILE
import com.gtdtxt.app.WebDavTransport.Companion.FILES
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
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
    private val worker = Executors.newSingleThreadExecutor()
    // File transfers run on their own thread, so list sync continues while a large file moves.
    private val transferWorker = Executors.newSingleThreadExecutor()
    private val checklistReader = Executors.newSingleThreadExecutor()
    private val refreshReaders = Executors.newFixedThreadPool(3)
    private val preferences = activity.getSharedPreferences("webdav-connection", Context.MODE_PRIVATE)
    private val http = Connections.builder()
        .retryOnConnectionFailure(false)
        .writeTimeout(30, TimeUnit.SECONDS).build()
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
    // The transfer thread can also read these credentials.
    @Volatile private var candidate: DavCredentials? = null
    @Volatile private var candidateRoot: DavCredentials? = null
    @Volatile private var active: DavCredentials? = null
    private val attachments = WebDavAttachments(activity, transferHttp, FILES + CONTEXTS_FILE)
    // A collection folder on this device answers the same requests as WebDAV.
    private val folder = LocalFolder(activity, FILES + CONTEXTS_FILE)
    private val collectionBackup = AndroidCollectionBackup(activity, FILES)
    private val pickers = WebDavPickers(activity, worker, attachments, folder, collectionBackup) { invoke, intent, callback ->
        startActivityForResult(invoke, intent, callback)
    }
    private val transport = WebDavTransport(http, readHttp)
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

    private fun info(credentials: DavCredentials?) = JSObject().apply {
        if (credentials != null) {
            put("endpoint", credentials.endpoint.toString())
            put("username", credentials.username)
        }
    }

    private val entry = EncryptedEntry(KEY_ALIAS, "value", "The saved WebDAV credentials need to be entered again.")

    private fun loadCredentials(): DavCredentials? {
        active?.let { return it }
        val encrypted = preferences.getString("connection", null) ?: return null
        try {
            val data = entry.decrypt(encrypted)
            return DavCredentials(endpoint(data.getString("endpoint"), ""), data.getString("username"), data.getString("password"))
                .also { active = it }
        } catch (_: Exception) {
            error("The saved WebDAV credentials need to be entered again.")
        }
    }

    private fun saveCredentials(credentials: DavCredentials) {
        val contents = JSONObject()
            .put("endpoint", credentials.endpoint.toString())
            .put("username", credentials.username)
            .put("password", credentials.password)
        val saved = entry.encrypt(contents)
        check(preferences.edit().putString("connection", saved).commit()) { "Could not save credentials." }
        active = credentials
        candidate = null
        candidateRoot = null
    }

    private fun attachmentConnection(args: DavArgs, snapshot: DavCredentials? = null): WebDavAttachments.Connection? {
        if (!args.online) return null
        val credentials = snapshot ?: loadCredentials() ?: return null
        require(credentials.endpoint.toString() == args.url && credentials.username == args.username) {
            "The WebDAV collection changed. Open the attachment again."
        }
        return WebDavAttachments.Connection(credentials.endpoint) { credentials.authenticatedRequest() }
    }

    @ActivityCallback
    fun attachmentPicked(invoke: Invoke, result: ActivityResult) {
        pickers.attachmentPicked(invoke, result)
    }

    @ActivityCallback
    fun folderPicked(invoke: Invoke, result: ActivityResult) {
        pickers.folderPicked(invoke, result)
    }

    @ActivityCallback
    fun backupFolderPicked(invoke: Invoke, result: ActivityResult) {
        pickers.backupFolderPicked(invoke, result, backupWorker)
    }

    private fun dispatchBackup(invoke: Invoke, args: DavArgs) {
        if (args.action in backupPickerActions) {
            pickers.pickBackup(invoke, args)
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
                                put("text", decodeUtf8(bytes))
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
                    pickers.pickAttachment(invoke)
                    return@execute
                }
                if (args.action == "folder_pick") {
                    pickers.pickFolder(invoke)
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
                        candidate = DavCredentials(endpoint(args.url.orEmpty(), args.folder.orEmpty()), username, password)
                        candidateRoot = candidate
                        info(candidate)
                    }
                    "browse_endpoint", "browse_folders", "create_folder", "select_folder" -> {
                        val root = candidateRoot ?: error("Enter the WebDAV connection details first.")
                        val connection = WebDavAttachments.Connection(root.endpoint) { root.authenticatedRequest() }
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
                    "request" -> transport.request(args, snapshot ?: if (args.candidate) candidate else loadCredentials())
                    "projectCalendarLinkRequest" -> transport.projectCalendarLinkRequest(args, ::loadCredentials)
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
                if (args.action.startsWith("folder_") || args.local) {
                    invoke.reject(error.message ?: "The folder on this device could not be opened.", "folder")
                } else {
                    invoke.reject(error.message ?: "WebDAV operation failed.", "webdav")
                }
            }
        }
    }

    private companion object {
        val backupPickerActions = setOf("backup_create", "backup_choose_source", "backup_choose_restore_destination")
        val backupOperationActions = setOf("backup_status", "backup_reset_restore", "backup_restore")
        // Same URL and limit as `app_update.rs` on Windows; `/releases/latest` never returns a prerelease.
        const val RELEASES_URL = "https://api.github.com/repos/herenowgr/PlainDo/releases?per_page=50"
        const val RELEASES_LIMIT_BYTES = 2L * 1024 * 1024
        // Kept from the NineLists name on purpose: changing it would lose saved credentials.
        const val KEY_ALIAS = "ninelists.webdav.v1"
        val TRANSFER_ACTIONS = setOf("attachment_access", "attachment_read", "attachment_copy", "attachment_upload", "attachment_pick")
    }
}
