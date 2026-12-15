// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
package com.gtdtxt.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import app.tauri.plugin.JSObject
import android.webkit.MimeTypeMap
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

/**
 * A collection folder chosen by the user on this device (Storage Access Framework).
 *
 * The folder answers the same requests as a WebDAV collection, so the app syncs it with the
 * same journal, merge and conflict rules. Before replacing a document, stage the new contents
 * and retain the original under a recovery name. The provider has no atomic compare-and-replace.
 */
internal class LocalFolder(private val context: Context, private val files: Set<String>) {
    private val preferences = context.getSharedPreferences("local-folder", Context.MODE_PRIVATE)
    private var candidate: Uri? = null

    fun saved(): Uri? = preferences.getString("tree", null)?.let(Uri::parse)

    fun info(tree: Uri? = saved()) = JSObject().apply {
        if (tree != null) {
            put("endpoint", tree.toString())
            put("username", "")
            put("name", displayName(tree))
        }
    }

    /** Allows inspection of the picked folder while keeping the saved collection active. */
    fun grant(tree: Uri): JSObject {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        context.contentResolver.takePersistableUriPermission(tree, flags)
        val current = saved()
        candidate?.takeIf { it != tree && it != current }?.let(::release)
        candidate = tree
        return info(tree)
    }

    fun save(endpoint: String): JSObject {
        val tree = Uri.parse(endpoint)
        check(tree == candidate && granted(tree)) { "Choose the folder again to allow access." }
        val previous = saved()
        check(preferences.edit().putString("tree", tree.toString()).commit()) { "Could not save the folder." }
        candidate = null
        if (previous != null && previous != tree) release(previous)
        return info(tree)
    }

    fun forget(): JSObject {
        val previous = saved()
        check(preferences.edit().remove("tree").commit()) { "Could not forget the folder." }
        previous?.let(::release)
        candidate?.takeIf { it != previous }?.let(::release)
        candidate = null
        return JSObject()
    }

    private fun release(tree: Uri) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        try { context.contentResolver.releasePersistableUriPermission(tree, flags) } catch (_: SecurityException) { }
    }

    private fun granted(tree: Uri) = context.contentResolver.persistedUriPermissions.any {
        it.uri == tree && it.isReadPermission && it.isWritePermission
    }

    private fun displayName(tree: Uri): String = try {
        val document = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        context.contentResolver.query(document, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: tree.lastPathSegment.orEmpty()
    } catch (_: Exception) { tree.lastPathSegment.orEmpty() }

    private data class Child(val uri: Uri, val directory: Boolean)

    private fun child(tree: Uri, parentId: String, name: String): Child? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
        val columns = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
        )
        context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
            var found: Child? = null
            while (cursor.moveToNext()) {
                if (cursor.getString(1) != name) continue
                // Two files with the same name are ambiguous: refuse rather than guess.
                check(found == null) { "The folder has more than one file named $name." }
                found = Child(
                    DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0)),
                    cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR,
                )
            }
            return found
        }
        error("The folder could not be read.")
    }

    private fun rootId(tree: Uri) = DocumentsContract.getTreeDocumentId(tree)

    private fun settingsDirectory(tree: Uri, create: Boolean): Child? {
        val existing = child(tree, rootId(tree), ".gtd")
        if (existing != null || !create) return existing
        val root = DocumentsContract.buildDocumentUriUsingTree(tree, rootId(tree))
        val uri = DocumentsContract.createDocument(context.contentResolver, root, DocumentsContract.Document.MIME_TYPE_DIR, ".gtd")
            ?: error("The settings folder could not be created.")
        return Child(uri, true)
    }

    /** The parent document id and the name of a collection file inside the folder. */
    private fun location(tree: Uri, file: String): Pair<String, String>? {
        if (file == SETTINGS_FILE) {
            val directory = settingsDirectory(tree, false) ?: return null
            check(directory.directory) { "The .gtd entry in the folder is not a folder." }
            return DocumentsContract.getDocumentId(directory.uri) to file.substringAfter('/')
        }
        return rootId(tree) to file
    }

    private fun etag(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return "\"sha256-" + digest.joinToString("") { "%02x".format(it) } + "\""
    }

    private fun read(uri: Uri): ByteArray =
        context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: error("A file in the folder could not be read.")

    private fun rename(tree: Uri, parent: String, uri: Uri, name: String): Uri {
        val renamed = DocumentsContract.renameDocument(context.contentResolver, uri, name)
            ?: error("The folder provider could not rename $name.")
        check(child(tree, parent, name)?.uri == renamed) {
            "The folder changed while saving $name. Check the original and recovery files in the folder."
        }
        return renamed
    }

    private fun remove(uri: Uri) {
        check(DocumentsContract.deleteDocument(context.contentResolver, uri)) {
            "A temporary file in the folder could not be removed."
        }
    }

    private fun pendingKey(tree: Uri) = "pending-" + etag(tree.toString().toByteArray(Charsets.UTF_8))

    /** Recover before looking up list files so a rename interrupted halfway never looks like a deletion. */
    private fun recoverWrite(tree: Uri) {
        val key = pendingKey(tree)
        val pending = preferences.getString(key, null)?.let(::JSONObject) ?: return
        val parent = pending.getString("parent")
        val name = pending.getString("name")
        val backupName = pending.getString("backup")
        val backup = child(tree, parent, backupName)
        val target = child(tree, parent, name)
        var preserved = false
        if (backup != null) {
            if (target == null) {
                rename(tree, parent, backup.uri, name)
            } else if (pending.optString("publishedTag") == etag(read(target.uri)) &&
                pending.optString("expectedTag") == etag(read(backup.uri))) {
                remove(backup.uri)
            } else {
                // Both names exist, but at least one changed during publication. Keep both versions.
                preserved = true
            }
        }
        child(tree, parent, pending.getString("stage"))?.let { remove(it.uri) }
        check(preferences.edit().remove(key).commit()) { "Could not finish recovering the folder write." }
        check(!preserved) { "$name changed while saving. The previous version is in $backupName." }
    }

    private fun publish(
        tree: Uri, parent: String, name: String, mime: String, expectedTag: String?, publishedTag: String?,
        writeBody: ((OutputStream) -> Unit)?,
    ): Int {
        val resolver = context.contentResolver
        val key = pendingKey(tree)
        val id = UUID.randomUUID()
        val suffix = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)?.let { ".$it" }.orEmpty()
        val stageName = ".plaindo-stage-$id$suffix"
        val backupName = ".plaindo-backup-$id$suffix"
        val prepared = JSONObject().put("parent", parent).put("name", name)
            .put("stage", stageName).put("backup", backupName)
            .put("expectedTag", expectedTag).put("publishedTag", publishedTag)
        check(preferences.edit().putString(key, prepared.toString()).commit()) { "Could not prepare the folder write." }
        try {
            val stage = writeBody?.let { stageFile(tree, parent, stageName, mime, it) }
            if (publishedTag != null) {
                check(etag(read(requireNotNull(stage))) == publishedTag) { "Could not verify the new copy of $name." }
            }

            val current = child(tree, parent, name)
            if (expectedTag == null) {
                if (current != null) return 412
            } else {
                if (current == null || current.directory || etag(read(current.uri)) != expectedTag) return 412
                val backup = rename(tree, parent, current.uri, backupName)
                if (etag(read(backup)) != expectedTag || child(tree, parent, name) != null) return 412
                if (stage == null) {
                    remove(backup)
                    return 204
                }
            }
            val published = DocumentsContract.renameDocument(resolver, requireNotNull(stage), name)
                ?: error("The folder provider could not save $name.")
            val saved = child(tree, parent, name)
            if (saved?.uri != published) {
                // A provider can give our staged copy another name if another app won the name.
                remove(published)
                check(saved != null) { "The folder provider could not save the requested name $name." }
                return 412
            }
            return if (expectedTag == null) 201 else 204
        } finally {
            recoverWrite(tree)
        }
    }

    private fun stageFile(tree: Uri, parent: String, name: String, mime: String, writeBody: (OutputStream) -> Unit): Uri {
        val resolver = context.contentResolver
        val directory = DocumentsContract.buildDocumentUriUsingTree(tree, parent)
        val stage = DocumentsContract.createDocument(resolver, directory, mime, name)
            ?: error("A temporary file could not be created.")
        if (child(tree, parent, name)?.uri != stage) {
            remove(stage)
            error("The folder provider could not create a temporary file safely.")
        }
        val descriptor = resolver.openFileDescriptor(stage, "rwt") ?: error("The temporary file could not be written.")
        ParcelFileDescriptor.AutoCloseOutputStream(descriptor).use { stream ->
            writeBody(stream)
            stream.flush()
            stream.fd.sync()
        }
        return stage
    }

    @Synchronized
    fun request(method: String?, file: String?, etag: String?, create: Boolean, body: String?, candidate: String?): JSObject =
        try { answer(method, file, etag, create, body, candidate) }
        catch (_: SecurityException) { JSObject().put("status", 403) }
        catch (error: java.nio.charset.CharacterCodingException) { throw IllegalStateException("$file in the folder is not valid UTF-8 text.") }
        catch (error: java.io.IOException) { throw IllegalStateException("The folder could not be read or written. Check that it is still available.") }

    private fun answer(method: String?, file: String?, etag: String?, create: Boolean, body: String?, candidate: String?): JSObject {
        val tree = (candidate?.let(Uri::parse) ?: saved()) ?: error("Choose the folder of your collection first.")
        if (!granted(tree)) return JSObject().put("status", 403)
        recoverWrite(tree)
        val response = JSObject()
        when (method) {
            "PROPFIND" -> {
                require(file == null)
                child(tree, rootId(tree), "inbox.txt") // Proves that the folder can be listed.
                response.put("status", 207).put("collection", true)
            }
            "MKCOL" -> {
                require(file == ".gtd")
                val existing = settingsDirectory(tree, false)
                if (existing != null) response.put("status", 405)
                else { settingsDirectory(tree, true); response.put("status", 201) }
            }
            "GET", "PUT" -> {
                require(file != null && (file in files || file == SETTINGS_FILE || file == IMPORT_REPORT_FILE))
                val place = location(tree, file)
                val existing = place?.let { (parent, name) -> child(tree, parent, name) }
                check(existing?.directory != true) { "$file in the folder is a folder, not a file." }
                if (method == "GET") {
                    if (existing == null) return response.put("status", 404)
                    val bytes = read(existing.uri)
                    val current = etag(bytes)
                    if (etag != null && etag == current) return response.put("status", 304).put("etag", current)
                    val text = try {
                        Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
                    } catch (_: java.nio.charset.CharacterCodingException) {
                        return response.put("status", 200).put("etag", current).put("malformed", true)
                    }
                    return response.put("status", 200).put("etag", current).put("text", text)
                }
                if (create && existing != null || !create && (existing == null || etag == null)) return response.put("status", 412)
                val (parent, name) = place ?: (DocumentsContract.getDocumentId(settingsDirectory(tree, true)!!.uri) to "views.json")
                val mime = if (name.endsWith(".json")) "application/json" else "text/plain"
                return publishText(tree, parent, name, mime, if (create) null else etag, requireNotNull(body))
            }
            else -> error("Unsupported folder request.")
        }
        return response
    }

    // Files linked from records (files/) and checklists (checklists/). Paths are collection-relative
    // and already checked by WebDavAttachments.segments, so they hold no "..", "\\" or leading "/".

    /** The saved folder, if this app may still read and write it. */
    private fun activeTree(): Uri {
        val tree = saved() ?: error("Choose the folder of your lists first.")
        if (!granted(tree)) throw SecurityException("No folder access")
        recoverWrite(tree)
        return tree
    }

    /** Parent document id and name of [path], creating missing folders when [create] is set. */
    private fun place(tree: Uri, path: String, create: Boolean): Pair<String, String>? {
        val parts = path.split('/').filter { it.isNotEmpty() }
        require(parts.isNotEmpty()) { "Choose a file." }
        var parent = rootId(tree)
        for (folder in parts.dropLast(1)) {
            val existing = child(tree, parent, folder)
            parent = when {
                existing != null -> {
                    check(existing.directory) { "$folder in the folder is a file, not a folder." }
                    DocumentsContract.getDocumentId(existing.uri)
                }
                create -> {
                    val parentUri = DocumentsContract.buildDocumentUriUsingTree(tree, parent)
                    val made = DocumentsContract.createDocument(context.contentResolver, parentUri, DocumentsContract.Document.MIME_TYPE_DIR, folder)
                        ?: error("The folder $folder could not be created.")
                    DocumentsContract.getDocumentId(made)
                }
                else -> return null
            }
        }
        return parent to parts.last()
    }

    private fun existingFile(tree: Uri, path: String): Child? {
        val (parent, name) = place(tree, path, false) ?: return null
        val found = child(tree, parent, name) ?: return null
        check(!found.directory) { "$path in the folder is a folder, not a file." }
        return found
    }

    private inline fun <T> files(block: () -> T): T =
        try { block() }
        catch (_: SecurityException) { throw IllegalStateException("PlainDo no longer has access to the folder. Choose it again in Settings.") }
        catch (error: java.io.IOException) { throw IllegalStateException("The folder could not be read or written. Check that it is still available.") }

    /** Names and folder flags of the entries in [path]; empty when the folder does not exist. */
    @Synchronized
    fun listFiles(path: String): List<Pair<String, Boolean>> = files {
        val tree = activeTree()
        var parent = rootId(tree)
        for (folder in path.split('/').filter { it.isNotEmpty() }) {
            val existing = child(tree, parent, folder) ?: return@files emptyList()
            if (!existing.directory) return@files emptyList()
            parent = DocumentsContract.getDocumentId(existing.uri)
        }
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE)
        context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
            buildList { while (cursor.moveToNext()) add(cursor.getString(0) to (cursor.getString(1) == DocumentsContract.Document.MIME_TYPE_DIR)) }
        } ?: error("The folder could not be read.")
    }

    @Synchronized
    fun fileExists(path: String): Boolean = files { existingFile(activeTree(), path) != null }

    /** The content of [path], or null when there is no such file. The caller closes the stream. */
    @Synchronized
    fun openFile(path: String): InputStream? = files {
        val found = existingFile(activeTree(), path) ?: return@files null
        context.contentResolver.openInputStream(found.uri) ?: error("$path in the folder could not be read.")
    }

    /** Creates [path] with the bytes of [source]. Returns false, and writes nothing, if it already exists. */
    @Synchronized
    fun createFile(path: String, source: InputStream): Boolean = files {
        val tree = activeTree()
        val (parent, name) = place(tree, path, true)!!
        if (child(tree, parent, name) != null) return@files false
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        publish(tree, parent, name, mime, null, null) { source.copyTo(it) } == 201
    }

    /** Reads a checklist with the same answer as a WebDAV GET: status, ETag and text. */
    @Synchronized
    fun readText(path: String): JSObject = files {
        val found = existingFile(activeTree(), path) ?: return@files JSObject().put("status", 404)
        val bytes = read(found.uri)
        val response = JSObject().put("status", 200).put("etag", etag(bytes))
        try {
            response.put("text", Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString())
        } catch (_: java.nio.charset.CharacterCodingException) { response.put("malformed", true) }
    }

    /** Writes a checklist over the content with [etag], or with [create] only where no file exists (412 otherwise). */
    @Synchronized
    fun writeText(path: String, body: String, etag: String?, create: Boolean): JSObject = files {
        val tree = activeTree()
        val (parent, name) = place(tree, path, create) ?: return@files JSObject().put("status", 412)
        if (!create && etag == null) return@files JSObject().put("status", 412)
        publishText(tree, parent, name, "text/plain", if (create) null else etag, body)
    }

    private fun publishText(tree: Uri, parent: String, name: String, mime: String, expectedTag: String?, body: String): JSObject {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val tag = etag(bytes)
        val status = publish(tree, parent, name, mime, expectedTag, tag) { it.write(bytes) }
        return JSObject().put("status", status).apply { if (status != 412) put("etag", tag) }
    }

    /** Checks the version again before asking the document provider to delete the file. */
    @Synchronized
    fun deleteText(path: String, expected: String): JSObject = files {
        val tree = activeTree()
        val (parent, name) = place(tree, path, false) ?: return@files JSObject().put("status", 404)
        if (child(tree, parent, name) == null) return@files JSObject().put("status", 404)
        JSObject().put("status", publish(tree, parent, name, "text/plain", expected, null, null))
    }

    private companion object {
        const val SETTINGS_FILE = ".gtd/views.json"
        const val IMPORT_REPORT_FILE = "plaindo-import-errors.txt"
    }
}
