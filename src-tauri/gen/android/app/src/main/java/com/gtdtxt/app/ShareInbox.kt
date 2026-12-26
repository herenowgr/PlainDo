// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.util.UUID

internal object ShareInbox {
    private val uuid = Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    private const val MAX_TEXT = 65_536
    private const val MAX_FILES = 12
    private const val MAX_BYTES = 100L * 1024 * 1024
    private const val MAX_QUEUE_BYTES = 256L * 1024 * 1024
    private fun root(context: Context) = File(context.filesDir, "shared-capture")
    private fun directory(context: Context, id: String): File {
        require(uuid.matches(id)) { "This shared item is unavailable." }
        return File(root(context), id)
    }

    @Suppress("DEPRECATION")
    @Synchronized
    fun store(context: Context, intent: Intent) {
        val clips = intent.clipData?.let { clip -> (0 until clip.itemCount).asSequence().map(clip::getItemAt) }.orEmpty()
        val explicitText = (if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.joinToString("\n") else null)
            ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val text = explicitText ?: clips.mapNotNull { it.text?.toString() }.joinToString("\n")
        val mimeType = intent.type.orEmpty()
        val isSingleShare = intent.action == Intent.ACTION_SEND
        val isTextShare = isSingleShare && !explicitText.isNullOrBlank() && mimeType.equals("text/plain", ignoreCase = true)
        val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()?.trim().orEmpty().ifEmpty {
            if (isTextShare) intent.getCharSequenceExtra(Intent.EXTRA_TITLE)?.toString()?.trim().orEmpty() else ""
        }
        val extras = if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
        else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        val resolver = context.contentResolver
        val stream = extras.singleOrNull()
        val hasTypedNonImageStream = isSingleShare && stream != null && '/' in mimeType && '*' !in mimeType &&
            !mimeType.startsWith("image/", ignoreCase = true) && !mimeType.equals("application/octet-stream", ignoreCase = true) &&
            mimeType.equals(runCatching { resolver.getType(stream) }.getOrNull(), ignoreCase = true)
        // A clip image can be a Sharesheet thumbnail. Keep explicit streams and shares with a mixed file type.
        val clipUris = clips.mapNotNull { it.uri }.filterNot { uri ->
            (isTextShare || hasTypedNonImageStream) && uri !in extras && uri.scheme == "content" &&
                runCatching { resolver.getType(uri) }.getOrNull()?.startsWith("image/", ignoreCase = true) == true
        }
        val uris = (extras.asSequence() + clipUris).distinct().toList()
        if (text.isBlank() && subject.isBlank() && uris.isEmpty()) return

        val saved = root(context).listFiles().orEmpty().filter { it.isDirectory && uuid.matches(it.name) }
            .filter { entry -> File(entry, "draft.json").isFile || !entry.deleteRecursively() }
        check(saved.size < 32) { "Open or discard earlier shared items before importing another." }

        val id = UUID.randomUUID().toString()
        val directory = directory(context, id)
        check(directory.mkdirs()) { "The shared item could not be opened." }
        val files = JSONArray()
        var remaining = minOf(MAX_BYTES, MAX_QUEUE_BYTES - saved.sumOf { entry ->
            entry.listFiles().orEmpty().sumOf(File::length)
        }).coerceAtLeast(0)
        for (uri in uris.take(MAX_FILES)) {
            if (uri.scheme != "content" || uri.authority == "${context.packageName}.fileprovider") continue
            val fileId = UUID.randomUUID().toString()
            val file = File(directory, fileId)
            try {
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                } ?: "attachment"
                val copied = resolver.openInputStream(uri)?.use { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                        var count = 0L
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            count += read
                            check(count <= remaining) { "This shared file exceeds the import limit." }
                            output.write(buffer, 0, read)
                        }
                        count
                    }
                } ?: error("This shared file could not be read.")
                remaining -= copied
                files.put(JSONObject().put("id", fileId).put("name", name.take(255)))
            } catch (_: Exception) {
                file.delete()
            }
        }
        val title = subject.take(MAX_TEXT)
        val bodyLimit = MAX_TEXT - title.length
        val draft = JSONObject().put("id", id).put("text", text.take(bodyLimit)).put("files", files)
            .put("unavailable", uris.size - files.length()).put("textTruncated", text.length > bodyLimit || subject.length > MAX_TEXT)
            .put("subject", title).put("quickInbox", false)
        val summary = AtomicFile(File(directory, "draft.json"))
        val output = summary.startWrite()
        try {
            output.write(draft.toString().toByteArray(Charsets.UTF_8))
            summary.finishWrite(output)
        } catch (error: Exception) {
            summary.failWrite(output)
            directory.deleteRecursively()
            throw error
        }
    }

    @Synchronized
    fun list(context: Context) = JSONArray(root(context).listFiles().orEmpty().filter { it.isDirectory }
        .sortedBy { it.lastModified() }.mapNotNull { directory ->
            val summary = File(directory, "draft.json")
            if (summary.isFile) JSONObject(AtomicFile(summary).readFully().toString(Charsets.UTF_8)) else null
        })

    @Synchronized
    fun open(context: Context, id: String, fileId: String): Pair<String, InputStream> {
        require(uuid.matches(fileId)) { "This shared file is unavailable." }
        val directory = directory(context, id)
        val files = JSONObject(AtomicFile(File(directory, "draft.json")).readFully().toString(Charsets.UTF_8)).getJSONArray("files")
        val file = (0 until files.length()).map(files::getJSONObject).firstOrNull { it.getString("id") == fileId }
            ?: error("This shared file is unavailable.")
        return file.getString("name") to File(directory, fileId).inputStream()
    }

    @Synchronized
    fun remove(context: Context, id: String) {
        val draft = directory(context, id)
        check(draft.deleteRecursively()) { "The shared draft could not be removed." }
    }
}
