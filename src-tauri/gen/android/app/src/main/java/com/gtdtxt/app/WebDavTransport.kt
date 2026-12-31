// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.util.Base64
import app.tauri.plugin.JSObject
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

internal data class DavCredentials(val endpoint: HttpUrl, val username: String, val password: String) {
    private fun encode(value: ByteArray) = Base64.encodeToString(value, Base64.NO_WRAP)

    fun authenticatedRequest(): Request.Builder {
        val builder = Request.Builder().header("Cache-Control", "no-cache")
        if (username.isNotEmpty()) {
            val authentication = encode("${username}:${password}".toByteArray(Charsets.UTF_8))
            builder.header("Authorization", "Basic $authentication")
        }
        return builder
    }
}

internal class WebDavTransport(private val http: OkHttpClient, private val readHttp: OkHttpClient) {
    fun request(args: DavArgs, credentials: DavCredentials?): JSObject {
        checkNotNull(credentials) { "Connect your WebDAV collection first." }
        // The lists on this device must never be synced with another collection's connection.
        if (args.expected != null) {
            require(credentials.endpoint.toString() == args.expected && credentials.username == args.expectedUser.orEmpty()) {
                "The WebDAV connection is for another collection. Connect to this collection again."
            }
        }
        val file = args.file
        val method = args.method
        val builder = credentials.authenticatedRequest()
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
            val probe = method == "PUT" && !args.candidate && !args.create && args.body == "" &&
                args.etag == "\"plaindo-outdated-version\"" &&
                file?.matches(Regex("[.]plaindo-probe-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) == true
            require(file != null && (probe || file in FILES || file == IMPORT_REPORT_FILE ||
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
                        put("text", decodeUtf8(WebDavAttachments.readLimitedText(response, file)))
                    } catch (_: java.nio.charset.CharacterCodingException) {
                        // The app reports the file by name instead of failing the whole request.
                        put("malformed", true)
                    }
                }
            }
        }
    }

    fun projectCalendarLinkRequest(args: DavArgs, loadCredentials: () -> DavCredentials?): JSObject {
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
        val builder = credentials.authenticatedRequest().url(resource.build())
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
                        put("text", decodeUtf8(bytes))
                    } catch (_: java.nio.charset.CharacterCodingException) {
                        put("malformed", true)
                    }
                }
            }
        }
    }

    companion object {
        const val CONTEXTS_FILE = "contexts.txt"
        private const val PROPFIND_LIMIT_BYTES = 1L * 1024 * 1024
        private const val PROJECT_LINK_DIRECTORY = ".gtd/project-calendar-links"
        private const val PROJECT_LINK_LIMIT = 16 * 1024
        private val PROJECT_LINK_FILE = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.json")
        // Written next to the lists when a first connection finds files to fix.
        private const val IMPORT_REPORT_FILE = "plaindo-import-errors.txt"
        val FILES = setOf("inbox.txt", "todo.txt", "projects.txt", "waitingfor.txt", "somedaymaybe.txt",
            "ticklers.txt", "reference.txt", "horizons.txt", "done.txt")
    }
}
