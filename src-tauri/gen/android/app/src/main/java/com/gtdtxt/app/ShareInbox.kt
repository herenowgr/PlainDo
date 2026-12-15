// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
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
        val clips = intent.clipData?.let { clip -> (0 until minOf(clip.itemCount, MAX_FILES + 1)).map(clip::getItemAt) }.orEmpty()
        val text = (if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.joinToString("\n")
        else intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
            ?: clips.mapNotNull { it.text?.toString() }.joinToString("\n")
        val extras = if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
        else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        val uris = (extras + clips.mapNotNull { it.uri }).distinct()
        if (text.isBlank() && uris.isEmpty()) return

        val saved = root(context).listFiles().orEmpty().filter { it.isDirectory && uuid.matches(it.name) }
            .filter { entry -> File(entry, "draft.json").isFile || !entry.deleteRecursively() }
        check(saved.size < 32) { "Open or discard earlier shared items before importing another." }

        val id = UUID.randomUUID().toString()
        val directory = directory(context, id)
        check(directory.mkdirs()) { "The shared item could not be opened." }
        val files = JSONArray()
        val resolver = context.contentResolver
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
        val draft = JSONObject().put("id", id).put("text", text.take(65_536)).put("files", files)
            .put("unavailable", uris.size - files.length()).put("textTruncated", text.length > 65_536)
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
