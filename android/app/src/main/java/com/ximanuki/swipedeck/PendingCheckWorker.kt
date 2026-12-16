package com.ximanuki.swipedeck

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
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
        SwipedeckNotifications.processSummaryAndNotify(applicationContext, result)
        return Result.success()
    }

    companion object {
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
