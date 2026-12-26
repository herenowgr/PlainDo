// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import okhttp3.ConnectionPool
import java.util.concurrent.Executors

/**
 * The connections that WebDAV, CalDAV and Telegram keep open for the next request.
 * Android closes the sockets of an app that is off screen without telling it, and a request on such
 * a connection fails as if the server were unreachable. Drop them before the first new request.
 */
internal object Connections {
    val pool = ConnectionPool()
    private val worker = Executors.newSingleThreadExecutor()

    fun dropIdle(then: () -> Unit = {}) = worker.execute {
        try { pool.evictAll() } finally { then() }
    }
}
