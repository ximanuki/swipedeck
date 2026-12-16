package com.ximanuki.swipedeck

import android.content.Context
import android.os.SystemClock
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.workDataOf
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Battery-friendly WorkManager worker that polls `<serverUrl>/api/summary` every 15 minutes
 * (or on demand for widget/manual refresh), deduplicates alerts, posts notifications, and updates
 * the home-screen App Widget.
 */
class PendingCheckWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : Worker(appContext, workerParams) {

    override fun doWork(): Result {
        val serverUrl = ServerConfigStore(applicationContext).getEffectiveUrl()
            ?: return Result.success()

        val result = SummaryClient.fetch(serverUrl)
        val pausedAt = inputData.getLong(KEY_PAUSED_AT, NOT_MARK_SEEN)
        if (pausedAt == NOT_MARK_SEEN) {
            SwipedeckNotifications.processSummaryAndNotify(applicationContext, result)
        } else if (isMarkSeenFresh(pausedAt, SystemClock.elapsedRealtime())) {
            SwipedeckNotifications.processSummaryAndNotify(applicationContext, result, markSeenOnly = true)
        }
        return Result.success()
    }

    companion object {
        const val UNIQUE_MARK_SEEN_WORK = "swipedeck_pending_check_mark_seen"
        private const val KEY_PAUSED_AT = "markSeenPausedAt"
        private const val NOT_MARK_SEEN = -1L

        /**
         * A summary only stands for "what was on screen" right after leaving the deck. The fetch may
         * take [SummaryClient]'s connect + read timeouts (6 s + 6 s), plus a little for WorkManager to
         * start. A later result is dropped, otherwise it would silence questions that arrived since.
         */
        const val MARK_SEEN_MAX_AGE_MS = 15_000L

        fun isMarkSeenFresh(pausedAtMs: Long, nowMs: Long): Boolean =
            nowMs - pausedAtMs in 0L..MARK_SEEN_MAX_AGE_MS

        /** No network constraint: offline it must fail now instead of running much later. */
        fun enqueueMarkSeen(context: Context) {
            val request = OneTimeWorkRequestBuilder<PendingCheckWorker>()
                .setInputData(workDataOf(KEY_PAUSED_AT to SystemClock.elapsedRealtime()))
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                UNIQUE_MARK_SEEN_WORK,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        const val UNIQUE_PERIODIC_WORK = "swipedeck_pending_check_periodic"
        const val UNIQUE_IMMEDIATE_WORK = "swipedeck_pending_check_now"

        private val networkConstraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        fun schedulePeriodic(context: Context) {
            val request = PeriodicWorkRequestBuilder<PendingCheckWorker>(15, TimeUnit.MINUTES)
                .setConstraints(networkConstraints)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
                UNIQUE_PERIODIC_WORK,
                ExistingPeriodicWorkPolicy.UPDATE,
                request,
            )
        }

        fun enqueueImmediate(context: Context) {
            val request = OneTimeWorkRequestBuilder<PendingCheckWorker>()
                .setConstraints(networkConstraints)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                UNIQUE_IMMEDIATE_WORK,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        fun cancelPeriodic(context: Context) {
            WorkManager.getInstance(context.applicationContext)
                .cancelUniqueWork(UNIQUE_PERIODIC_WORK)
        }
    }
}
