// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.webkit.MimeTypeMap
import app.tauri.plugin.JSObject
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/** Portable backup format v1. All public files are accessed through the system picker grants. */
internal class AndroidCollectionBackup(context: Context, private val lists: Set<String>) {
    private val resolver = context.contentResolver
    private val preferences = context.getSharedPreferences("collection-backup", Context.MODE_PRIVATE)
    private var selectedBackup: Backup? = null
    private var restoreParent: Tree? = null

    private data class Node(val uri: Uri, val name: String, val mime: String) {
        val directory get() = mime == Document.MIME_TYPE_DIR
        val id get() = DocumentsContract.getDocumentId(uri)
    }

    private data class Entry(val path: String, val bytes: Long, val sha256: String) {
        fun json() = JSONObject().put("path", path).put("bytes", bytes).put("sha256", sha256)
    }

    private data class Manifest(val scope: String, val date: Long, val entries: List<Entry>, val calendar: Entry?) {
        fun json() = JSONObject().put("version", 1).put("scope", scope).put("createdAt", date)
            .put("entries", JSONArray(entries.map { it.json() })).put("recoveryPoint", false)

        fun summary(name: String) = JSObject().apply {
            put("name", name)
            put("scope", scope)
            put("createdAt", date)
            put("files", entries.size)
            put("bytes", entries.fold(0L) { total, entry -> Math.addExact(total, entry.bytes) })
            put("localCalendar", calendar != null)
        }
    }

    private data class Snapshot(val files: Map<String, Node>, val ids: Set<String>)
    private data class Backup(val tree: Tree, val manifest: Manifest, val snapshot: Snapshot)

    private inner class Tree(val grant: Uri) {
        val root = document(DocumentsContract.buildDocumentUriUsingTree(grant, DocumentsContract.getTreeDocumentId(grant)))
        init { check(root.directory) { "Choose a folder." } }

        private fun document(uri: Uri): Node = resolver.query(uri, documentColumns, null, null, null)?.use { cursor ->
            check(cursor.moveToFirst()) { "The folder provider did not return this file." }
            Node(uri, cursor.getString(1), cursor.getString(2))
        } ?: error("The folder cannot be read.")

        fun children(folder: Node): List<Node> {
            check(folder.directory) { "A folder in the backup is unavailable." }
            val uri = DocumentsContract.buildChildDocumentsUriUsingTree(grant, folder.id)
            return resolver.query(uri, documentColumns, null, null, null)?.use { cursor ->
                val children = mutableListOf<Node>()
                val names = mutableSetOf<String>()
                while (cursor.moveToNext()) {
                    check(children.size < maxEntries) { "The folder contains too many files to back up safely." }
                    val name = cursor.getString(1)
                    check(names.add(name)) { "The folder contains more than one file with the same name." }
                    val child = DocumentsContract.buildDocumentUriUsingTree(grant, cursor.getString(0))
                    children += Node(child, name, cursor.getString(2))
                }
                check(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING) &&
                    !cursor.extras.containsKey(DocumentsContract.EXTRA_ERROR)) { "The folder listing is incomplete. Try again." }
                children
            } ?: error("The folder cannot be read.")
        }

        fun create(folder: Node, name: String, mime: String): Node {
            val uri = DocumentsContract.createDocument(resolver, folder.uri, mime, name)
                ?: error("The folder provider could not create $name.")
            try {
                val node = document(uri)
                check(node.name == name && node.directory == (mime == Document.MIME_TYPE_DIR)) {
                    "The folder provider changed a filename. Choose another folder."
                }
                return node
            } catch (failure: Exception) {
                remove(uri)
                throw failure
            }
        }

        fun rename(node: Node, name: String): Node {
            val uri = DocumentsContract.renameDocument(resolver, node.uri, name)
                ?: error("This folder provider cannot publish the finished copy. Choose another folder.")
            return document(uri)
        }

        fun isInside(other: Tree, snapshot: Snapshot): Boolean =
            grant.authority == other.grant.authority && root.id in snapshot.ids

        fun contains(other: Tree): Boolean {
            if (grant.authority != other.grant.authority) return false
            val folders = ArrayDeque<Node>()
            val seen = mutableSetOf<String>()
            folders.add(root)
            while (folders.isNotEmpty()) {
                val next = folders.removeLast()
                check(seen.add(next.id) && seen.size <= maxEntries) { "The folder could not be checked for overlap." }
                if (next.id == other.root.id) return true
                for (child in children(next)) if (child.directory) folders.add(child)
            }
            return false
        }
    }

    fun status(source: Uri?) = JSObject().apply {
        source?.let { preferences.getString(receiptKey(it), null) }?.let { put("lastBackup", JSONObject(it)) }
    }

    fun resetRestore(): JSObject {
        selectedBackup = null
        restoreParent = null
        return JSObject()
    }

    fun cancelDestination(): JSObject {
        restoreParent = null
        return JSObject()
    }

    fun chooseSource(uri: Uri): JSObject {
        resetRestore()
        val backup = verifyBackup(Tree(uri))
        selectedBackup = backup
        return JSObject().put("backup", backup.manifest.summary(backup.tree.root.name))
    }

    fun chooseDestination(uri: Uri, active: Uri?): JSObject {
        restoreParent = null
        val backup = selectedBackup ?: error("Choose a backup first.")
        val parent = Tree(uri)
        checkDestination(parent, backup, active)
        restoreParent = parent
        return JSObject().put("destination", parent.root.name)
    }

    fun create(sourceUri: Uri, parentUri: Uri, stillActive: () -> Boolean): JSObject {
        check(stillActive()) { "The active collection changed. Open Backup and restore again." }
        val source = Tree(sourceUri)
        val parent = Tree(parentUri)
        val initial = snapshot(source, source.root)
        check(initial.files.keys.containsAll(lists)) { "One or more lists are missing from the active folder." }
        check(!parent.isInside(source, initial)) { "Choose a backup folder outside your collection." }
        val date = System.currentTimeMillis()
        val name = "PlainDo-backup-$date-${UUID.randomUUID()}"
        val verified = publish(parent, name) { stage ->
            val destination = parent.create(stage, collectionFolder, Document.MIME_TYPE_DIR)
            val entries = copyFiles(initial.files, parent, destination)
            check(stillActive() && entriesMatch(snapshot(source, source.root), entries)) {
                "The collection changed during backup. Try again."
            }
            check(entriesMatch(snapshot(parent, destination), entries)) { "The backup copy could not be verified." }
            val manifest = Manifest("full", date, entries, null)
            val index = parent.create(stage, manifestName, "application/json")
            output(index).use { it.write(manifest.json().toString().toByteArray(Charsets.UTF_8)) }
            check(readManifest(index) == manifest) { "The backup manifest could not be verified." }
            val verify: (Node) -> JSObject = { published ->
                val collection = child(parent, published, collectionFolder, directory = true)
                val index = child(parent, published, manifestName, directory = false)
                check(readManifest(index) == manifest && entriesMatch(snapshot(parent, collection), entries)) {
                    "The finished backup could not be verified."
                }
                manifest.summary(published.name)
            }
            verify
        }
        check(preferences.edit().putString(receiptKey(sourceUri), verified.toString()).commit()) {
            "The backup was created, but its receipt could not be saved."
        }
        return JSObject().put("backup", verified)
    }

    fun restore(active: Uri?): JSObject {
        val selected = selectedBackup ?: error("Choose a backup first.")
        val parent = restoreParent ?: error("Choose an empty destination folder first.")
        val backup = verifyBackup(selected.tree)
        check(backup.manifest == selected.manifest) { "The backup changed. Review it again before restoring." }
        checkDestination(parent, backup, active)
        val name = "PlainDo collection-${UUID.randomUUID().toString().take(8)}"
        val destination = publish(parent, name) { stage ->
            check(copyFiles(backup.snapshot.files, parent, stage) == backup.manifest.entries) {
                "The backup changed during restore. Review it again."
            }
            check(entriesMatch(snapshot(parent, stage), backup.manifest.entries)) { "The restored files could not be verified." }
            val verify: (Node) -> String = { published ->
                check(entriesMatch(snapshot(parent, published), backup.manifest.entries)) {
                    "The finished collection could not be verified."
                }
                "${parent.root.name}/${published.name}"
            }
            verify
        }
        resetRestore()
        return JSObject().put("destination", destination).put("collectionName", name)
    }

    private fun checkDestination(parent: Tree, backup: Backup, active: Uri?) {
        check(parent.children(parent.root).isEmpty()) { "Choose an empty folder. Your existing collection was not changed." }
        check(!backup.tree.contains(parent)) { "Choose a destination outside the backup folder." }
        check(active == null || active.authority != parent.grant.authority || !Tree(active).contains(parent)) {
            "Choose a destination outside your active collection."
        }
    }

    private fun <T> publish(parent: Tree, name: String, write: (Node) -> (Node) -> T): T {
        var stage = parent.create(parent.root, ".plaindo-incomplete-${UUID.randomUUID()}", Document.MIME_TYPE_DIR)
        try {
            val verify = write(stage)
            stage = parent.rename(stage, name)
            check(stage.name == name && stage.directory) { "The folder provider changed the destination name." }
            return verify(stage)
        } catch (failure: Exception) {
            remove(stage.uri)
            throw failure
        }
    }

    private fun verifyBackup(tree: Tree): Backup {
        check(!tree.root.name.startsWith(".plaindo-incomplete-")) { "This backup did not finish. Choose a finished copy." }
        val index = child(tree, tree.root, manifestName, directory = false)
        val manifest = readManifest(index)
        val collection = child(tree, tree.root, collectionFolder, directory = true)
        val files = snapshot(tree, collection)
        check(entriesMatch(files, manifest.entries)) { "A file is missing from this backup or its contents changed." }
        manifest.calendar?.let { entry ->
            check(digest(entry.path, child(tree, tree.root, entry.path, directory = false)) == entry) {
                "The Local calendar backup is missing or damaged."
            }
        }
        return Backup(tree, manifest, files)
    }

    private fun child(tree: Tree, folder: Node, name: String, directory: Boolean): Node =
        tree.children(folder).find { it.name == name && it.directory == directory }
            ?: error("The backup does not contain $name.")

    private fun snapshot(tree: Tree, root: Node): Snapshot {
        val files = sortedMapOf<String, Node>()
        val ids = mutableSetOf(root.id)
        val pending = ArrayDeque<Pair<String, Node>>()
        pending.add("" to root)
        while (pending.isNotEmpty()) {
            val (path, folder) = pending.removeLast()
            for (node in tree.children(folder)) {
                check(ids.add(node.id) && ids.size <= maxEntries) { "The folder is too large or contains repeated files." }
                check('/' !in node.name) { "A document has an unsupported filename." }
                check(!node.name.startsWith(".plaindo-stage-") && !node.name.startsWith(".plaindo-backup-") &&
                    !node.name.startsWith(".plaindo-incomplete-")) {
                    "A collection write is incomplete. Refresh your collection and try again."
                }
                val name = if (path.isEmpty()) node.name else "$path/${node.name}"
                validatePath(name)
                if (node.directory) pending.add(name to node) else files[name] = node
            }
        }
        checkNamespace(files.keys)
        return Snapshot(files, ids)
    }

    private fun copyFiles(files: Map<String, Node>, tree: Tree, root: Node): List<Entry> {
        val directories = mutableMapOf("" to root)
        return files.map { (path, source) ->
            var folder = root
            var parent = ""
            val parts = path.split('/')
            for (part in parts.dropLast(1)) {
                parent = if (parent.isEmpty()) part else "$parent/$part"
                folder = directories.getOrPut(parent) { tree.create(folder, part, Document.MIME_TYPE_DIR) }
            }
            val name = parts.last()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase(Locale.ROOT))
                ?: "application/octet-stream"
            val target = tree.create(folder, name, mime)
            output(target).use { digest(path, source, it) }
        }
    }

    private fun entriesMatch(snapshot: Snapshot, entries: List<Entry>): Boolean =
        snapshot.files.keys == entries.mapTo(mutableSetOf()) { it.path } && entries.all { entry ->
            digest(entry.path, snapshot.files.getValue(entry.path)) == entry
        }

    private fun digest(path: String, file: Node, target: OutputStream? = null): Entry {
        val hash = MessageDigest.getInstance("SHA-256")
        var bytes = 0L
        input(file).use { source ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = source.read(buffer)
                if (count < 0) break
                hash.update(buffer, 0, count)
                target?.write(buffer, 0, count)
                bytes = Math.addExact(bytes, count.toLong())
            }
        }
        return Entry(path, bytes, hex(hash.digest()))
    }

    private fun receiptKey(source: Uri): String = "last-" + hex(MessageDigest.getInstance("SHA-256")
        .digest(source.toString().toByteArray(Charsets.UTF_8)))

    private fun hex(bytes: ByteArray): String = bytes.joinToString("") { byte ->
        (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }

    private fun input(node: Node) = resolver.openInputStream(node.uri) ?: error("${node.name} could not be read.")
    private fun output(node: Node) = resolver.openOutputStream(node.uri, "w") ?: error("${node.name} could not be written.")
    private fun remove(uri: Uri) { runCatching { DocumentsContract.deleteDocument(resolver, uri) } }

    private fun readManifest(file: Node): Manifest {
        val buffer = ByteArrayOutputStream()
        input(file).use { stream ->
            val bytes = ByteArray(16 * 1024)
            while (true) {
                val read = stream.read(bytes)
                if (read < 0) break
                check(buffer.size() + read <= limitManifestBytes) { "The backup manifest is too large." }
                buffer.write(bytes, 0, read)
            }
        }
        val text = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(buffer.toByteArray())).toString()
        val json = JSONObject(text)
        check(json.wholeNumber("version") == 1L) { "This backup was made with an unsupported version." }
        val scope = json.getString("scope")
        check(scope == "full" || scope == "lists") { "This backup has an unsupported scope." }
        val entries = json.getJSONArray("entries")
        check(entries.length() in 1..maxEntries) { "The backup has no files or contains too many files." }
        val files = List(entries.length()) { index -> readEntry(entries.getJSONObject(index)) }.sortedBy { it.path }
        checkNamespace(files.map { it.path })
        check(files.any { it.path in lists } && (scope != "lists" || files.all { it.path in lists })) {
            "This backup does not contain a valid set of PlainDo lists."
        }
        val calendar = json.optJSONObject("calendar")?.let(::readEntry)
        check(json.isNull("calendar") || scope == "full" && calendar?.path == "local-calendar.json") {
            "This backup has an invalid Local calendar entry."
        }
        val date = json.wholeNumber("createdAt")
        return Manifest(scope, date, files, calendar)
    }

    private fun JSONObject.wholeNumber(key: String): Long {
        val number = get(key)
        check(number is Int || number is Long) { "The backup manifest contains an invalid number." }
        return (number as Number).toLong().also { check(it >= 0) { "The backup manifest contains an invalid number." } }
    }

    private fun readEntry(json: JSONObject): Entry {
        val path = json.getString("path")
        validatePath(path)
        val digest = json.getString("sha256")
        check(digest.matches(sha256Pattern)) { "The backup manifest contains an invalid checksum." }
        return Entry(path, json.wholeNumber("bytes"), digest)
    }

    private fun validatePath(path: String) {
        val parts = path.split('/')
        check(parts.size <= 128) { "A folder in the backup is nested too deeply." }
        for (part in parts) {
            val stem = part.substringBefore('.').uppercase(Locale.ROOT)
            check(part.isNotEmpty() && !part.startsWith(' ') && !part.endsWith(' ') && !part.endsWith('.') &&
                part.none { it.isISOControl() || it in "<>:\"\\|?*" } && stem !in windowsDevices && !stem.matches(numberedDevice)) {
                "A backup contains a path that cannot be restored safely."
            }
        }
    }

    private fun checkNamespace(paths: Iterable<String>) {
        val names = mutableSetOf<String>()
        val folders = mutableMapOf<String, String>()
        for (path in paths) {
            val key = path.uppercase(Locale.ROOT)
            check(key !in folders && names.add(key)) { "Collection paths collide on Windows." }
            for (index in path.indices) if (path[index] == '/') {
                val folder = path.substring(0, index)
                val canonical = folder.uppercase(Locale.ROOT)
                val previous = folders.put(canonical, folder)
                check(canonical !in names && (previous == null || previous == folder)) { "Collection paths collide on Windows." }
            }
        }
    }

    private companion object {
        const val collectionFolder = "collection"
        const val manifestName = "plaindo-backup.json"
        const val maxEntries = 100_000
        const val limitManifestBytes = 16 * 1024 * 1024
        val documentColumns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val sha256Pattern = Regex("[a-f0-9]{64}")
        val windowsDevices = setOf("CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$")
        val numberedDevice = Regex("(?:COM|LPT)[1-9¹²³]")
    }
}
