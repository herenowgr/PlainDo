// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The connections that WebDAV, CalDAV and Telegram keep open for the next request.
 * Android closes the sockets of an app that is off screen without telling it, and a request on such
 * a connection fails as if the server were unreachable. Drop them before the first new request.
 */
internal object Connections {
    private val pool = ConnectionPool()
    private val worker = Executors.newSingleThreadExecutor()

    fun builder() = OkHttpClient.Builder()
        .connectionPool(pool)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)

    fun dropIdle(then: () -> Unit = {}) = worker.execute {
        try { pool.evictAll() } finally { then() }
    }
}
