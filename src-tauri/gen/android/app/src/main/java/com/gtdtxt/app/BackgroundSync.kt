// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import java.lang.ref.WeakReference

/**
 * Syncs about every 30 minutes while an Overview widget is on the home screen and PlainDo is in memory but not on screen.
 *
 * It asks the open WebView to run its usual sync, so the collection keeps a single writer and the
 * same conflict checks. Without that WebView the job does nothing and stops repeating until
 * PlainDo opens again.
 */
class BackgroundSync : JobService() {
    private val main = Handler(Looper.getMainLooper())
    private var run = 0
    private var awake: WeakReference<MainActivity>? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val activity = activity?.get()
        if (activity == null || !OverviewWidget.placed(this)) {
            getSystemService(JobScheduler::class.java).cancel(JOB)
            return false
        }
        // An open PlainDo already syncs by itself.
        if (activity.onScreen) return false
        val current = ++run
        val deadline = SystemClock.elapsedRealtime() + LIMIT
        fun finish() {
            if (current != run) return
            run++
            rest()
            jobFinished(params, false)
        }
        // Two quiet checks in a row leave time for the widget and the next reminder to follow the lists.
        fun poll(start: Boolean, quiet: Int) {
            if (current != run) return
            val view = Companion.activity?.get()?.syncView
            if (view == null || SystemClock.elapsedRealtime() > deadline) { finish(); return }
            view.evaluateJavascript("window.plainDoBackgroundSync?.($start) === true") { running ->
                val idle = if (running == "true") 0 else quiet + 1
                if (idle > 2) finish() else main.postDelayed({ poll(false, idle) }, POLL)
            }
        }
        // A WebView that stopped answering must not hold the job.
        main.postDelayed({ finish() }, LIMIT + POLL)
        wake(activity)
        Connections.dropIdle { main.post { poll(true, 0) } }
        return true
    }

    /**
     * The WebView freezes a page that has been hidden for five minutes, and a sync in it would stop
     * halfway. The page counts as visible while the job runs. Nothing is drawn and App Lock stays as it was.
     */
    private fun wake(owner: MainActivity) {
        val view = owner.syncView ?: return
        awake = WeakReference(owner)
        view.onResume()
        view.dispatchWindowVisibilityChanged(View.VISIBLE)
    }

    private fun rest() {
        val owner = awake?.get()
        awake = null
        // PlainDo may have opened in the meantime, and then its window decides.
        if (owner == null || owner.onScreen || owner.isDestroyed) return
        val view = owner.syncView ?: return
        view.dispatchWindowVisibilityChanged(View.GONE)
        view.onPause()
    }

    override fun onStopJob(params: JobParameters): Boolean {
        run++
        rest()
        return false
    }

    override fun onDestroy() {
        run++
        rest()
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    companion object {
        private const val JOB = 7300
        private const val PERIOD = 30 * 60_000L
        private const val POLL = 2_000L
        private const val LIMIT = 120_000L
        private var activity: WeakReference<MainActivity>? = null

        fun attach(owner: MainActivity) {
            activity = WeakReference(owner)
            follow(owner)
        }

        /** Starts with the first Overview widget and stops with the last one. */
        fun follow(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (!OverviewWidget.placed(context)) { scheduler.cancel(JOB); return }
            // Without PlainDo in memory there is nothing to run. Its next opening comes back here.
            if (activity?.get() == null || scheduler.allPendingJobs.any { it.id == JOB }) return
            scheduler.schedule(JobInfo.Builder(JOB, ComponentName(context, BackgroundSync::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(PERIOD)
                .build())
        }

        fun detach(owner: MainActivity) {
            if (activity?.get() === owner) activity = null
        }
    }
}
