// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.AtomicFile
import android.util.Xml
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import app.tauri.plugin.JSObject
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONArray
import org.xmlpull.v1.XmlPullParser
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.Reader
import java.io.SequenceInputStream
import java.security.MessageDigest
import java.util.UUID
import javax.net.ssl.SSLException

internal class WebDavAttachments(private val activity: Activity, private val http: OkHttpClient, private val listFiles: Set<String>) {
    data class Connection(val endpoint: HttpUrl, val request: () -> Request.Builder)
    private val checklistLocks = Array(16) { Any() }

    init {
        cleanOpenedCopies()
    }

    /** Copies made for another app to open a file are removed after a day. */
    private fun cleanOpenedCopies() {
        val root = File(activity.cacheDir, "open-attachments")
        val cutoff = System.currentTimeMillis() - OPENED_COPY_LIFETIME_MS
        root.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
    }

    fun pick(uri: Uri, args: DavArgs): JSObject {
        val resolver = activity.contentResolver
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        } ?: "attachment"
        return resolver.openInputStream(uri)?.use { stage(args, name, it) } ?: error("The selected file could not be read.")
    }

    /**
     * File operations on the collection. With [device], the collection is the folder on this device
     * and [connection] is unused; otherwise [connection] is the WebDAV collection, or null offline.
     */
    fun request(args: DavArgs, connection: Connection?, device: LocalFolder? = null): JSObject {
        val folder = args.action == "attachment_list"
        val requested = args.path.orEmpty()
        val receipt = args.action in listOf("text_read", "text_write") && WEEKLY_REVIEW_RECEIPT.matches(requested)
        val path = segments(requested, folder, receipt).joinToString("/")
        if (args.action == "attachment_version" || args.action == "attachment_delete") {
            require(path == requested && path.startsWith("files/")) { "Choose a file inside files/." }
        }
        return when (args.action) {
            "attachment_list" -> list(args, path, connection, device)
            "attachment_access" -> access(args, path, connection, device)
            "attachment_read" -> read(args, path, connection, device)
            "attachment_copy" -> {
                val (file, _) = retrieve(args, path, connection, device) ?: error("The file could not be found in the collection.")
                file.openRead().use { stage(args, path.substringAfterLast('/'), it) }
            }
            "attachment_exists" -> if (device != null) JSObject().put("exists", device.fileExists(path))
                else JSObject().put("status", attachmentStatus(requireNotNull(connection), path, args.method))
            "attachment_version" -> if (device != null) device.attachmentVersion(path)
                else attachmentProperties(requireNotNull(connection) { "Reconnect to WebDAV to check the file." }, path, args.body)
            "attachment_delete" -> {
                val etag = args.etag ?: error("Read the file version before deleting it.")
                require(STRONG_ETAG.matches(etag)) { "Read the file version before deleting it." }
                val result = if (device != null) device.deleteFile(path, etag)
                    else deleteText(requireNotNull(connection) { "Reconnect to WebDAV to delete the file." }, path, etag)
                forgetDeletedAttachment(args, path, result)
                result
            }
            "attachment_upload" -> if (device != null) uploadToDevice(args, device, path) else upload(args, requireNotNull(connection), path)
            "text_read", "text_write" -> {
                require(CHECKLIST.matches(path) || WEEKLY_REVIEW_RECEIPT.matches(path)) { "Only checklists and review receipts can be read and written as text." }
                if (device != null) {
                    if (args.action == "text_read") device.readText(path) else device.writeText(path, requireNotNull(args.body), args.etag, args.create)
                } else if (receipt) {
                    if (connection == null) return JSObject().put("status", 503).put("offline", true)
                    try {
                        if (args.action == "text_read") readText(connection, path) else writeText(connection, path, requireNotNull(args.body), args.etag, args.create)
                    } catch (failure: javax.net.ssl.SSLException) {
                        throw failure
                    } catch (_: IOException) {
                        JSObject().put("status", 503).put("offline", true)
                    }
                } else withChecklistCache(args, path) { cache ->
                    if (args.action == "text_read") readCachedChecklist(cache, connection, path)
                    else {
                        val online = connection ?: error("Reconnect to WebDAV to change this checklist.")
                        val body = requireNotNull(args.body)
                        val result = writeText(online, path, body, args.etag, args.create)
                        if (result.getInt("status") in 200..299) rememberChecklist(cache, body, result.etag())
                        result
                    }
                }
            }
            "text_delete" -> {
                require(CHECKLIST.matches(path)) { "Only checklists or templates can be deleted here." }
                val etag = args.etag ?: error("Read the file again before deleting it.")
                require(etag.length >= 2 && etag.startsWith('"') && etag.endsWith('"'))
                val result = if (device != null) device.deleteFile(path, etag) else withChecklistCache(args, path) { cache ->
                    val online = connection ?: error("Reconnect to WebDAV to delete this checklist.")
                    deleteText(online, path, etag).also {
                        if (it.getInt("status") in listOf(200, 204, 404)) cache.delete()
                    }
                }
                forgetDeletedAttachment(args, path, result)
                result
            }
            else -> error("Unknown file operation.")
        }
    }

    private fun attachmentProperties(connection: Connection, path: String, body: String?): JSObject {
        val request = properties(connection, url(connection, path), "0", requireNotNull(body))
        return http.newCall(request).execute().use { response ->
            JSObject().put("status", response.code).apply {
                if (response.code == 207) put("text", readLimited(response, 1024L * 1024, "The file properties are too large.").toString(Charsets.UTF_8))
            }
        }
    }

    private fun forgetDeletedAttachment(args: DavArgs, path: String, result: JSObject) {
        if (result.getInt("status") in listOf(200, 204, 404)) {
            local(args, "files", digest(path)).delete()
            local(args, "folders", digest(path.substringBeforeLast('/'))).delete()
        }
    }

    /** Removes the downloaded copies and folder listings of a collection; staged imports stay (BF-50). */
    fun forgetCaches(url: String, username: String) {
        val root = File(activity.filesDir, "attachment-v1/${digest(url + "\n" + username)}")
        File(root, "files").deleteRecursively()
        File(root, "folders").deleteRecursively()
        File(root, "checklist-text").deleteRecursively()
    }

    private fun <T> withChecklistCache(args: DavArgs, path: String, work: (AtomicFile) -> T): T {
        val key = digest(path)
        val lock = checklistLocks[(key.hashCode() and Int.MAX_VALUE) % checklistLocks.size]
        return synchronized(lock) { work(local(args, "checklist-text", key)) }
    }

    private fun JSObject.etag(): String? = optString("etag").takeIf { it.matches(STRONG_ETAG) }

    private fun rememberChecklist(cache: AtomicFile, text: String?, etag: String?) {
        if (text == null || etag == null) {
            cache.delete()
            return
        }
        try {
            val bytes = text.toByteArray(Charsets.UTF_8)
            if (bytes.size > TEXT_LIMIT_BYTES) {
                cache.delete()
                return
            }
            SequenceInputStream("$etag\n".byteInputStream(), bytes.inputStream()).use { write(cache, it) }
        } catch (_: IOException) {
            // A cache failure must not turn a confirmed server write into a failed operation.
            cache.delete()
        }
    }

    private fun readCachedChecklist(cache: AtomicFile, connection: Connection?, path: String): JSObject {
        if (connection != null) try {
            val result = readText(connection, path)
            if (result.getInt("status") == 404) cache.delete()
            else rememberChecklist(cache, result.optString("text").takeIf { result.has("text") }, result.etag())
            return result
        } catch (failure: IOException) {
            if (failure is SSLException) throw failure
        }
        try {
            cache.openRead().bufferedReader(Charsets.UTF_8).use { reader ->
                val etag = reader.readLine()
                if (etag?.matches(STRONG_ETAG) == true) {
                    return JSObject().put("status", 200).put("etag", etag).put("text", reader.readText()).put("cached", true)
                }
            }
        } catch (_: IOException) { /* The file may not have a readable cached copy yet. */ }
        error("Connect to WebDAV to check this file.")
    }

    fun discard(args: DavArgs): JSObject {
        staged(args, requireNotNull(args.id)).delete()
        return JSObject()
    }

    private fun segments(path: String, directory: Boolean, receipt: Boolean = false): List<String> {
        require(!path.startsWith('/') && !SCHEME.containsMatchIn(path) &&
            path.none { it == '\\' || it.code < 32 || it.code == 127 }) { "Choose a relative path inside the collection." }
        val parts = mutableListOf<String>()
        for (part in path.split('/')) when (part) {
            "", "." -> Unit
            ".." -> {
                require(parts.isNotEmpty()) { "Choose a path inside the collection." }
                parts.removeAt(parts.lastIndex)
            }
            else -> parts.add(part)
        }
        require(directory || parts.isNotEmpty()) { "Choose a file." }
        require((receipt || !parts.firstOrNull().equals(".gtd", ignoreCase = true)) &&
            !(parts.size == 1 && parts[0].lowercase() in listFiles)) { "Choose a file or folder outside the app settings and list files." }
        return parts
    }

    private fun url(connection: Connection, path: String, directory: Boolean = false, receipt: Boolean = false): HttpUrl {
        if (path.isEmpty()) return connection.endpoint
        val builder = connection.endpoint.newBuilder()
        segments(path, directory, receipt).forEach { builder.addPathSegment(it) }
        if (directory) builder.addPathSegment("")
        return builder.build()
    }

    fun collectionUrl(connection: Connection, path: String): HttpUrl = url(connection, path, directory = true)

    fun createFolder(connection: Connection, parent: String, name: String): JSObject {
        require(name.isNotBlank() && name != "." && name != ".." &&
            name.none { it == '/' || it == '\\' || it.code < 32 || it.code == 127 }) {
            "Enter a single folder name without slashes or control characters."
        }
        val path = (segments(parent, true) + name).joinToString("/")
        val request = connection.request().url(collectionUrl(connection, path))
            .header("If-None-Match", "*").method("MKCOL", null).build()
        return http.newCall(request).execute().use { response ->
            JSObject().put("status", response.code).put("path", path)
        }
    }

    fun browseFolders(connection: Connection, path: String, body: String?): JSObject {
        val location = collectionUrl(connection, path)
        return http.newCall(properties(connection, location, "1", body)).execute().use { response ->
            JSObject().put("status", response.code).apply {
                if (response.code == 207) {
                    if (body != null) {
                        // Keep large listings on the streaming parser without repeating the request.
                        val peek = response.peekBody(TEXT_LIMIT_BYTES + 1)
                        if (peek.contentLength() <= TEXT_LIMIT_BYTES) {
                            put("text", peek.string())
                            return@apply
                        }
                    }
                    val entries = response.body.charStream().use { listEntries(it, location, path) }
                    put("folders", JSONArray((0 until entries.length()).map(entries::getJSONObject)
                        .filter { it.getBoolean("directory") }.map { it.getString("path") }))
                }
            }
        }
    }

    private fun local(args: DavArgs, kind: String, key: String) = AtomicFile(File(activity.filesDir,
        "attachment-v1/${digest(args.url.orEmpty() + "\n" + args.username.orEmpty())}/$kind/$key"))

    fun stage(args: DavArgs, name: String, source: InputStream, id: String = UUID.randomUUID().toString()): JSObject {
        write(staged(args, id), source)
        return JSObject().put("file", JSObject().put("id", id).put("name", name))
    }

    private fun staged(args: DavArgs, id: String): AtomicFile {
        require(UUID_PATTERN.matches(id)) { "The local import could not be opened." }
        return local(args, "staged", id)
    }

    private fun write(file: AtomicFile, source: InputStream) {
        val target = file.startWrite()
        try {
            source.copyTo(target)
            file.finishWrite(target)
        } catch (failure: Exception) {
            file.failWrite(target)
            throw failure
        }
    }

    private fun access(args: DavArgs, path: String, connection: Connection?, device: LocalFolder?): JSObject {
        val result = if (args.id != null) Pair(staged(args, args.id!!), "pending") else retrieve(args, path, connection, device)
        if (result == null) return JSObject().put("status", "missing")
        val (file, status) = result
        check(file.baseFile.isFile) { "The local copy of this file is unavailable." }
        if (args.open) {
            cleanOpenedCopies()
            val name = path.substringAfterLast('/')
            val directory = File(activity.cacheDir, "open-attachments/${UUID.randomUUID()}")
            check(directory.mkdirs()) { "The file could not be prepared for opening." }
            val exported = File(directory, name)
            file.openRead().use { input -> exported.outputStream().use { input.copyTo(it) } }
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", exported)
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime ?: "application/octet-stream")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            } catch (_: android.content.ActivityNotFoundException) {
                error("No app can open this file on this device. The downloaded copy is available offline.")
            }
        }
        return JSObject().put("status", status)
    }

    /** One part of a file, for playback in the app. The first part refreshes the copy on this device and the rest read it. */
    private fun read(args: DavArgs, path: String, connection: Connection?, device: LocalFolder?): JSObject {
        require(args.offset >= 0)
        val (file, status) = when {
            args.id != null -> staged(args, args.id!!) to "pending"
            args.offset > 0 -> local(args, "files", digest(path)) to "cached"
            else -> retrieve(args, path, connection, device) ?: return JSObject().put("status", "missing")
        }
        if (!file.baseFile.isFile) return JSObject().put("status", "missing")
        return java.io.RandomAccessFile(file.baseFile, "r").use { source ->
            val size = source.length()
            val bytes = ByteArray(minOf(READ_CHUNK_BYTES, maxOf(0L, size - args.offset)).toInt())
            source.seek(args.offset)
            source.readFully(bytes)
            JSObject().put("status", status).put("size", size)
                .put("data", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
        }
    }

    private fun retrieve(args: DavArgs, path: String, connection: Connection?, device: LocalFolder?): Pair<AtomicFile, String>? {
        val cached = local(args, "files", digest(path))
        if (device != null) {
            // The folder is on this device: read the file itself. A copy is kept for Relink after a removal.
            val source = device.openFile(path) ?: return if (cached.baseFile.isFile) cached to "removed" else null
            source.use { write(cached, it) }
            return cached to "fresh"
        }
        if (connection == null) {
            if (cached.baseFile.isFile) return cached to "cached"
            error("Connect to download this file.")
        }
        try {
            val request = connection.request().url(url(connection, path)).get().build()
            return http.newCall(request).execute().use { response ->
                // Removed from the server: offer the copy saved on this device, and Relink.
                if (response.code == 404) return if (cached.baseFile.isFile) cached to "removed" else null
                if (response.code in 500..599 && cached.baseFile.isFile) return cached to "cached"
                requireStatus(response.code, 200)
                response.body.byteStream().use { write(cached, it) }
                cached to "fresh"
            }
        } catch (failure: IOException) {
            if (cached.baseFile.isFile) return cached to "cached"
            throw failure
        }
    }

    private fun attachmentStatus(connection: Connection, path: String, method: String?): Int {
        require(method == "HEAD" || method == "GET") { "Unsupported attachment lookup." }
        val request = connection.request().url(url(connection, path)).method(method, null).build()
        return http.newCall(request).execute().use { it.code }
    }

    /** Creates missing folders of [path] and reports whether any folder was added. */
    private fun ensureFolders(connection: Connection, path: String, receipt: Boolean = false): Boolean {
        val folders = segments(path, false, receipt).dropLast(1)
        var created = false
        for (index in folders.indices) {
            val endpoint = url(connection, folders.take(index + 1).joinToString("/"), directory = true, receipt = receipt)
            val status = http.newCall(properties(connection, endpoint, "0")).execute().use { it.code }
            if (status != 207) {
                requireStatus(status, 404, 405, 501)
                val request = connection.request().url(endpoint).method("MKCOL", null).build()
                http.newCall(request).execute().use {
                    requireStatus(it.code, 200, 201, 204, 405)
                    if (it.code != 405) created = true
                }
            }
        }
        return created
    }

    /** Copies a staged import into the device folder. An existing file is never replaced. */
    private fun uploadToDevice(args: DavArgs, device: LocalFolder, path: String): JSObject {
        val source = staged(args, requireNotNull(args.id))
        check(source.baseFile.isFile) { "The local copy of this import is unavailable." }
        val created = source.openRead().use { device.createFile(path, it) }
        if (!created) {
            // After an interrupted copy, the same bytes at the destination count as saved.
            val same = args.recovering && device.openFile(path)?.use(::digest)?.contentEquals(source.openRead().use(::digest)) == true
            if (!same) return JSObject().put("result", "collision")
        }
        val cached = local(args, "files", digest(path))
        source.openRead().use { write(cached, it) }
        return JSObject().put("result", "saved")
    }

    private fun upload(args: DavArgs, connection: Connection, path: String): JSObject {
        val source = staged(args, requireNotNull(args.id))
        check(source.baseFile.isFile) { "The local copy of this import is unavailable." }
        val endpoint = url(connection, path)
        val request = connection.request().url(endpoint).header("If-None-Match", "*")
            .put(source.baseFile.asRequestBody("application/octet-stream".toMediaType())).build()
        fun put() = http.newCall(request).execute().use { it.code }
        val firstStatus = put()
        // WebDAV requires a 409 when the parent is missing. Retry only after creating a folder.
        val status = if (firstStatus == 409 && ensureFolders(connection, path)) put() else firstStatus
        if (status == 412) {
            val same = args.recovering && http.newCall(connection.request().url(endpoint).get().build()).execute().use { response ->
                requireStatus(response.code, 200)
                val localDigest = source.openRead().use(::digest)
                response.body.byteStream().use(::digest).contentEquals(localDigest)
            }
            if (!same) return JSObject().put("result", "collision")
        } else requireStatus(status, 200, 201, 204)
        val cached = local(args, "files", digest(path))
        source.openRead().use { write(cached, it) }
        return JSObject().put("result", "saved")
    }

    /** Reads a checklist. The ETag makes the next write conditional on this content. */
    private fun readText(connection: Connection, path: String): JSObject {
        val request = connection.request().url(url(connection, path, receipt = WEEKLY_REVIEW_RECEIPT.matches(path)))
            .header("Accept-Encoding", "identity").get().build()
        return http.newCall(request).execute().use { response ->
            JSObject().apply {
                put("status", response.code)
                response.header("ETag")?.let { put("etag", it) }
                if (response.code == 200) {
                    check(response.header("ETag")?.let { it.startsWith('"') && it.endsWith('"') && it.length >= 2 } == true) {
                        "The server did not supply a strong ETag for this checklist."
                    }
                    try {
                        put("text", Charsets.UTF_8.newDecoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                            .decode(java.nio.ByteBuffer.wrap(readLimitedText(response, path))).toString())
                    } catch (_: java.nio.charset.CharacterCodingException) { put("malformed", true) }
                } else if (response.code != 404) requireStatus(response.code, 200, 404)
            }
        }
    }

    /** Writes a checklist only over the content last read ([etag]) or, with [create], only where no file exists. */
    private fun writeText(connection: Connection, path: String, body: String, etag: String?, create: Boolean): JSObject {
        val receipt = WEEKLY_REVIEW_RECEIPT.matches(path)
        if (create) ensureFolders(connection, path, receipt)
        val builder = connection.request().url(url(connection, path, receipt = receipt))
        if (create) builder.header("If-None-Match", "*")
        else {
            val expected = etag ?: error("Read the checklist again before changing it.")
            require(expected.length >= 2 && expected.startsWith('"') && expected.endsWith('"'))
            builder.header("If-Match", expected)
        }
        builder.put(body.toRequestBody("text/plain; charset=utf-8".toMediaType()))
        return http.newCall(builder.build()).execute().use { response ->
            if (response.code != 412) requireStatus(response.code, 200, 201, 204)
            JSObject().put("status", response.code).apply { response.header("ETag")?.let { put("etag", it) } }
        }
    }

    private fun deleteText(connection: Connection, path: String, etag: String): JSObject {
        val request = connection.request().url(url(connection, path)).header("If-Match", etag).delete().build()
        return http.newCall(request).execute().use { response ->
            requireStatus(response.code, 200, 204, 404, 412)
            JSObject().put("status", response.code)
        }
    }

    private fun list(args: DavArgs, folder: String, connection: Connection?, device: LocalFolder?): JSObject {
        if (device != null) {
            val entries = device.listFiles(folder).filter { (name, directory) ->
                val path = if (folder.isEmpty()) name else "$folder/$name"
                name.isNotEmpty() && name != "." && name != ".." && '/' !in name && runCatching { segments(path, directory) }.isSuccess
            }.sortedWith(compareBy({ !it.second }, { it.first.lowercase() })).map { (name, directory) ->
                JSObject().put("path", if (folder.isEmpty()) name else "$folder/$name").put("directory", directory)
            }
            return JSObject().put("entries", JSONArray(entries)).put("cached", false)
        }
        val cached = local(args, "folders", digest(folder))
        val checklistDirectory = folder == "checklists" || folder == "checklists/templates"
        if (connection != null) try {
            val location = url(connection, folder, directory = true)
            val entries = http.newCall(properties(connection, location, "1")).execute().use { response ->
                if (response.code == 404) JSONArray() else {
                    requireStatus(response.code, 207)
                    response.body.charStream().use { listEntries(it, location, folder) }
                }
            }
            entries.toString().byteInputStream().use { write(cached, it) }
            return JSObject().put("entries", entries).put("cached", false)
        } catch (failure: IOException) {
            if (checklistDirectory && failure is SSLException) throw failure
            if (!cached.baseFile.isFile && !checklistDirectory) throw failure
        }
        if (checklistDirectory && !cached.baseFile.isFile) {
            return JSObject().put("entries", JSONArray()).put("unavailable", true)
        }
        val entries = if (cached.baseFile.isFile) JSONArray(cached.readFully().toString(Charsets.UTF_8)) else JSONArray()
        return JSObject().put("entries", entries).put("cached", true)
    }

    private fun properties(connection: Connection, endpoint: HttpUrl, depth: String, body: String? = null): Request {
        val xml = body ?: """<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"""
        return connection.request().url(endpoint).header("Depth", depth)
            .method("PROPFIND", xml.toRequestBody("application/xml; charset=utf-8".toMediaType())).build()
    }

    private fun listEntries(xml: Reader, location: HttpUrl, folder: String): JSONArray {
        val parser = Xml.newPullParser()
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true)
        parser.setInput(xml)
        val children = linkedMapOf<String, Boolean>()
        val prefix = location.pathSegments.dropLastWhile { it.isEmpty() }
        while (parser.eventType != XmlPullParser.END_DOCUMENT) {
            if (parser.eventType == XmlPullParser.START_TAG && parser.namespace == "DAV:" && parser.name == "response") {
                val (href, directory) = readEntry(parser)
                val target = href?.let(location::resolve)
                if (target != null && directory != null && target.scheme == location.scheme && target.host == location.host && target.port == location.port) {
                    val parts = target.pathSegments.dropLastWhile { it.isEmpty() }
                    if (parts.size == prefix.size + 1 && parts.take(prefix.size) == prefix) {
                        val name = parts.last()
                        val path = if (folder.isEmpty()) name else "$folder/$name"
                        if (name.isNotEmpty() && name != "." && name != ".." && '/' !in name &&
                            runCatching { segments(path, directory) }.isSuccess) children[path] = directory
                    }
                }
            }
            parser.next()
        }
        return JSONArray(children.entries.sortedWith(compareBy({ !it.value }, { it.key.lowercase() })).map { (path, directory) ->
            JSObject().put("path", path).put("directory", directory)
        })
    }

    private fun readEntry(parser: XmlPullParser): Pair<String?, Boolean?> {
        val entry = parser.depth
        var href: String? = null
        var folder: Boolean? = null
        var type: Boolean? = null
        var propstat = -1
        var resource = -1
        var success = false
        while (parser.next() != XmlPullParser.END_DOCUMENT) {
            if (parser.eventType == XmlPullParser.END_TAG && parser.depth == entry) break
            if (parser.namespace != "DAV:") continue
            if (parser.eventType == XmlPullParser.START_TAG) when (parser.name) {
                "href" -> if (parser.depth == entry + 1) href = parser.nextText()
                "propstat" -> { propstat = parser.depth; success = false; type = null }
                "status" -> if (propstat > 0 && parser.depth == propstat + 1) success = STATUS_OK.containsMatchIn(parser.nextText().trim())
                "resourcetype" -> if (propstat > 0) { type = false; resource = parser.depth }
                "collection" -> if (resource > 0) type = true
            }
            if (parser.eventType == XmlPullParser.END_TAG && parser.depth == resource) resource = -1
            if (parser.eventType == XmlPullParser.END_TAG && parser.depth == propstat) {
                if (success && type != null) folder = type
                propstat = -1
            }
        }
        return href to folder
    }

    private fun requireStatus(status: Int, vararg expected: Int) {
        if (status !in expected) error(when (status) {
            401 -> "Reconnect to WebDAV to access this file."
            403 -> "This WebDAV account does not have permission for that file or folder."
            else -> "WebDAV file request returned HTTP $status."
        })
    }

    private fun digest(source: InputStream): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        while (true) {
            val read = source.read(buffer)
            if (read < 0) return digest.digest()
            digest.update(buffer, 0, read)
        }
    }

    private fun digest(value: String) = value.byteInputStream().use(::digest).joinToString("") { "%02x".format(it) }

    companion object {
        private val STRONG_ETAG = Regex("^\"[^\"\\r\\n]*\"$")

        /** Lists and checklists are plain text; a larger file is refused instead of filling the memory (BF-51). */
        const val TEXT_LIMIT_BYTES = 10L * 1024 * 1024

        fun readLimitedText(response: okhttp3.Response, name: String?): ByteArray =
            readLimited(response, TEXT_LIMIT_BYTES, "$name is larger than 10 MB, so PlainDo does not read it as a list or checklist.")

        /** Reads a response body, decoded, up to [limit] bytes; a larger or endless answer is refused, not kept in memory. */
        fun readLimited(response: okhttp3.Response, limit: Long, tooLarge: String): ByteArray {
            val declared = response.body.contentLength()
            require(declared <= limit) { tooLarge }
            val output = java.io.ByteArrayOutputStream()
            response.body.byteStream().use { input ->
                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    output.write(buffer, 0, read)
                    require(output.size() <= limit) { tooLarge }
                }
            }
            return output.toByteArray()
        }

        private const val READ_CHUNK_BYTES = 1024L * 1024

        private val UUID_PATTERN = Regex("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
        private val SCHEME = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")
        private const val OPENED_COPY_LIFETIME_MS = 24L * 60 * 60 * 1000
        private val STATUS_OK = Regex("^HTTP/\\S+\\s+200(?:\\s|$)")
        // GTD.txt checklists: files directly in checklists/ or in checklists/templates/.
        private val CHECKLIST = Regex("^checklists/(?:templates/)?[^/]+\\.txt$")
        // The shared Telegram import state follows the same rules: conditional writes and no cached copy.
        private val WEEKLY_REVIEW_RECEIPT = Regex("^\\.gtd/(?:telegram|weekly-review-(?:session|[a-z0-9]{6}|[a-f0-9]{32}))\\.json$")
    }
}
