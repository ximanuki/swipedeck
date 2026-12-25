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
    const val CHANNEL_CHAT = "swipedeck_chat"

    const val NOTIF_ID_DECISION = 4101
    const val NOTIF_ID_LIVE_FOREGROUND = 4102
    const val NOTIF_ID_CHAT = 4103

    private const val REQUEST_DECISION = 101
    private const val REQUEST_CHAT_BASE = 10_000
    private const val CHAT_TAG_PREFIX = "chat:"
    private const val EXTRA_LEAD_ID = "swipedeck.leadId"

    /** The live monitor and the periodic check run on their own threads; see [checkAndNotify]. */
    private val checkLock = Any()

    /** Test seam for simulating crashes/failures during OS chat notification posting. */
    internal var chatNotifyPoster: (Context, ChatAlert) -> Boolean = ::postChatAlert

    internal fun resetTestHooks() {
        chatNotifyPoster = ::postChatAlert
    }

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

        val chatChannel = NotificationChannel(
            CHANNEL_CHAT,
            context.getString(R.string.notif_channel_chat_name),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = context.getString(R.string.notif_channel_chat_desc)
            // Launcher icon badge reflects waiting questions only.
            setShowBadge(false)
        }

        manager.createNotificationChannel(pendingChannel)
        manager.createNotificationChannel(urgentChannel)
        manager.createNotificationChannel(liveChannel)
        manager.createNotificationChannel(chatChannel)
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

    /** Tap intent for a validated deep-link target; stamps our per-device tap token for trust verification. */
    fun createOpenPendingIntent(context: Context, requestCode: Int, target: OpenTarget?): PendingIntent {
        if (target == null) return createLaunchPendingIntent(context, requestCode)
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(OpenTarget.EXTRA_OPEN_TARGET, target.toExtra())
            putExtra(OpenTarget.EXTRA_TAP_TOKEN, NotificationPrefsStore(context).getOrCreateTapToken())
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
            .setContentIntent(createOpenPendingIntent(context, REQUEST_DECISION, alert.target))
            .build()

        try {
            NotificationManagerCompat.from(context).notify(NOTIF_ID_DECISION, notification)
        } catch (_: SecurityException) {
            // Permission may be revoked concurrently; ignore cleanly.
        } catch (_: Throwable) {
            // Best-effort notification delivery.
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
            alert.leadId == shown.extras.getString(EXTRA_LEAD_ID) &&
            alert.title == shown.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() &&
            alert.body == shown.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
        if (!unchanged) postDecisionAlert(context, alert, silent = true)
    }

    fun cancelDecisionAlert(context: Context) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(NOTIF_ID_DECISION)
        }
    }

    private fun chatTag(channelKey: String): String = "$CHAT_TAG_PREFIX$channelKey"

    /** Distinct PendingIntent requestCode per channel so multiple chat notifications never overwrite each other's tap target. */
    private fun chatRequestCode(channelKey: String): Int =
        REQUEST_CHAT_BASE + (channelKey.take(7).toIntOrNull(16) ?: (channelKey.hashCode() and 0x0FFF_FFFF))

    /** Posts a per-channel reply notification (tagged by channelKey). Returns whether it was handed to the OS. */
    fun postChatAlert(context: Context, alert: ChatAlert): Boolean {
        if (!hasNotificationPermission(context)) return false
        ensureChannels(context)

        val notification = NotificationCompat.Builder(context, CHANNEL_CHAT)
            .setSmallIcon(R.drawable.ic_notification_swipedeck)
            .setColor(COLOR_SMOKED_SLATE)
            .setContentTitle(alert.title)
            .setContentText(alert.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL_CHAT)
                    .setSmallIcon(R.drawable.ic_notification_swipedeck)
                    .setColor(COLOR_SMOKED_SLATE)
                    .setContentTitle(alert.title)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .build(),
            )
            .setContentIntent(createOpenPendingIntent(context, chatRequestCode(alert.channelKey), alert.target))
            .build()

        return try {
            NotificationManagerCompat.from(context).notify(chatTag(alert.channelKey), NOTIF_ID_CHAT, notification)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Throwable) {
            false
        }
    }

    private fun cancelChatTag(context: Context, channelKey: String) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(chatTag(channelKey), NOTIF_ID_CHAT)
        }
    }

    fun cancelChatAlert(context: Context) = synchronized(checkLock) {
        val prefs = NotificationPrefsStore(context)
        val state = prefs.getChatDedupState()
        val manager = NotificationManagerCompat.from(context)
        for (channelKey in state.posted.keys) {
            runCatching { manager.cancel(chatTag(channelKey), NOTIF_ID_CHAT) }
        }
        // Also cancel any untagged chat notification left by an earlier build.
        runCatching { manager.cancel(NOTIF_ID_CHAT) }
        if (state.posted.isNotEmpty()) prefs.saveChatDedupState(state.copy(posted = emptyMap()))
    }

    /** Clears dedup baselines and active alerts when switching to a different server URL. */
    fun onServerUrlChanged(context: Context) = synchronized(checkLock) {
        cancelDecisionAlert(context)
        cancelChatAlert(context)
        val prefs = NotificationPrefsStore(context)
        prefs.clearNotifiedCardIds()
        prefs.clearChatDedupState()
        prefs.clearLastSummary()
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
        val normalized = (ServerUrlValidator.validate(serverUrl.trim()) as? ServerUrlResult.Valid)?.normalizedUrl
        val result = SummaryClient.fetch(serverUrl)
        if (result is SummaryFetchResult.Success && normalized != null) {
            val prefs = NotificationPrefsStore(context)
            val prevUrl = prefs.getLastServerUrl()
            if (prevUrl != null && prevUrl != normalized) {
                onServerUrlChanged(context)
            }
            prefs.saveLastServerUrl(normalized)
        }
        result.also { processSummaryAndNotify(context, it) }
    }

    fun processSummaryAndNotify(
        context: Context,
        result: SummaryFetchResult,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        synchronized(checkLock) {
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

            processChat(context, prefs, result.payload.chat)
        }
    }

    private fun processChat(context: Context, prefs: NotificationPrefsStore, chat: SummaryChat?) {
        val before = prefs.getChatDedupState()
        val outcome = ChatNotificationDeduper.evaluate(chat, before)
        if (outcome.cancelAll) {
            prefs.saveChatDedupState(outcome.state)
            cancelChatAlert(context)
            return
        }
        // Persist dedup state BEFORE posting so a crash/kill during notify never announces twice.
        if (outcome.state != before) {
            prefs.saveChatDedupState(outcome.state)
        }
        for (channelKey in outcome.cancelChannelKeys) {
            cancelChatTag(context, channelKey)
        }
        if (outcome.alerts.isEmpty()) return
        val nextPosted = LinkedHashMap(outcome.state.posted)
        var postedChanged = false
        for (alert in outcome.alerts) {
            if (chatNotifyPoster(context, alert)) {
                nextPosted[alert.channelKey] = alert.at
                postedChanged = true
            }
        }
        if (postedChanged) {
            prefs.saveChatDedupState(outcome.state.copy(posted = nextPosted))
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
            cancelChatAlert(appContext)
        }
    }
}
