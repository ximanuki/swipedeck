package com.ximanuki.swipedeck

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Manages SWIPEDECK notification channels, decision alerts, foreground monitor status notifications,
 * and background monitoring lifecycle ([PendingCheckWorker] + [LiveMonitorService]).
 */
object SwipedeckNotifications {

    const val CHANNEL_PENDING = "swipedeck_pending"
    const val CHANNEL_URGENT = "swipedeck_urgent"
    const val CHANNEL_LIVE_STATUS = "swipedeck_live_status"

    const val NOTIF_ID_DECISION = 4101
    const val NOTIF_ID_LIVE_FOREGROUND = 4102

    private const val EXTRA_LEAD_ID = "swipedeck.leadId"

    /** The live monitor and the periodic check run on their own threads; see [checkAndNotify]. */
    private val checkLock = Any()

    private const val COLOR_SMOKED_SLATE = 0xFF14161B.toInt()
    private const val COLOR_SIGNAL_RED = 0xFFD63626.toInt()

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return

        val pendingChannel = NotificationChannel(
            CHANNEL_PENDING,
            context.getString(R.string.notif_channel_pending_name),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = context.getString(R.string.notif_channel_pending_desc)
        }

        val urgentChannel = NotificationChannel(
            CHANNEL_URGENT,
            context.getString(R.string.notif_channel_urgent_name),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = context.getString(R.string.notif_channel_urgent_desc)
            enableVibration(true)
        }

        val liveChannel = NotificationChannel(
            CHANNEL_LIVE_STATUS,
            context.getString(R.string.notif_channel_live_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.notif_channel_live_desc)
            setShowBadge(false)
        }

        manager.createNotificationChannel(pendingChannel)
        manager.createNotificationChannel(urgentChannel)
        manager.createNotificationChannel(liveChannel)
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun createLaunchPendingIntent(context: Context, requestCode: Int = 100): PendingIntent {
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, true)
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** `silent` changes the text of the notification that is showing without sound or vibration. */
    fun postDecisionAlert(context: Context, alert: NotificationAlert, silent: Boolean = false) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)

        val isUrgent = alert.channel == NotificationChannelKind.URGENT
        val channelId = if (isUrgent) CHANNEL_URGENT else CHANNEL_PENDING
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_notification_swipedeck)
            .setColor(if (isUrgent) COLOR_SIGNAL_RED else COLOR_SMOKED_SLATE)
            .setContentTitle(alert.title)
            .setContentText(alert.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
            .setPriority(
                if (isUrgent) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT,
            )
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setAutoCancel(true)
            .setOnlyAlertOnce(silent)
            .setSilent(silent)
            .addExtras(Bundle().apply { putString(EXTRA_LEAD_ID, alert.leadId) })
            .setNumber(alert.pendingCount)
            .setContentIntent(createLaunchPendingIntent(context, requestCode = 101))
            .build()

        runCatching {
            NotificationManagerCompat.from(context).notify(NOTIF_ID_DECISION, notification)
        }
    }

    /**
     * Answered cards leave the notification that is still showing with an old count and perhaps an
     * answered card. One the user has swiped away, or opened, does not come back for that.
     */
    private fun refreshShownAlert(context: Context, payload: SummaryPayload, nowMs: Long) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val shown = runCatching { manager.activeNotifications.firstOrNull { it.id == NOTIF_ID_DECISION } }
            .getOrNull()?.notification ?: return
        val channel = if (shown.channelId == CHANNEL_URGENT) NotificationChannelKind.URGENT else NotificationChannelKind.PENDING
        val alert = NotificationDeduper.refresh(payload, shown.extras.getString(EXTRA_LEAD_ID), channel, nowMs) ?: return
        val unchanged = alert.channel == channel &&
            alert.title == shown.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() &&
            alert.body == shown.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
        if (!unchanged) postDecisionAlert(context, alert, silent = true)
    }

    fun cancelDecisionAlert(context: Context) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(NOTIF_ID_DECISION)
        }
    }

    fun buildLiveMonitorNotification(context: Context, statusText: String): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_LIVE_STATUS)
            .setSmallIcon(R.drawable.ic_notification_swipedeck)
            .setColor(COLOR_SMOKED_SLATE)
            .setContentTitle("SWIPEDECK リアルタイム監視")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(createLaunchPendingIntent(context, requestCode = 102))
            .build()
    }

    /**
     * The one check behind the live monitor, the periodic worker and the widget's refresh button. One at
     * a time, request included: two at once would announce a card twice, and an older answer handled
     * last would make a card that was already announced look new at the next check.
     */
    fun checkAndNotify(context: Context, serverUrl: String): SummaryFetchResult = synchronized(checkLock) {
        SummaryClient.fetch(serverUrl).also { processSummaryAndNotify(context, it) }
    }

    fun processSummaryAndNotify(
        context: Context,
        result: SummaryFetchResult,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        if (result !is SummaryFetchResult.Success) return
        val prefs = NotificationPrefsStore(context)
        // Read before it is written over: after an update it names the cards the old app did not keep.
        val lastList = prefs.getLastSummaryPayload()?.pending
        prefs.saveLastSummary(result.rawJson, nowMs)
        SwipedeckWidgetProvider.updateAllWidgets(context)

        if (!prefs.isNotificationsEnabled()) return

        val notifiedIds = prefs.getNotifiedCardIds()
        val coverAll = prefs.notifiedIdsCoverAll()
        val withLastList = NotificationDeduper.idsFromLastList(notifiedIds, coverAll, lastList)
        val outcome = NotificationDeduper.evaluate(
            payload = result.payload,
            previouslyNotifiedIds = withLastList ?: notifiedIds,
            nowMs = nowMs,
            previousIdsCoverAll = coverAll || withLastList != null,
        )
        prefs.saveNotifiedCardIds(outcome.updatedNotifiedIds, outcome.idsCoverAll)
        if (outcome.shouldCancelNotifications) {
            cancelDecisionAlert(context)
        } else if (outcome.alert != null) {
            postDecisionAlert(context, outcome.alert)
        } else {
            refreshShownAlert(context, result.payload, nowMs)
        }
    }

    fun syncBackgroundMonitoring(context: Context, triggerImmediateCheck: Boolean = false) {
        val appContext = context.applicationContext
        val serverUrl = ServerConfigStore(appContext).getEffectiveUrl()
        val prefs = NotificationPrefsStore(appContext)
        val notificationsEnabled = prefs.isNotificationsEnabled()
        val liveEnabled = prefs.isLiveMonitorEnabled()

        if (serverUrl != null && notificationsEnabled) {
            ensureChannels(appContext)
            PendingCheckWorker.schedulePeriodic(appContext)
            if (triggerImmediateCheck) {
                PendingCheckWorker.enqueueImmediate(appContext)
            }
            if (liveEnabled) {
                LiveMonitorService.start(appContext)
            } else {
                LiveMonitorService.stop(appContext)
            }
        } else {
            PendingCheckWorker.cancelPeriodic(appContext)
            LiveMonitorService.stop(appContext)
            cancelDecisionAlert(appContext)
        }
    }
}
