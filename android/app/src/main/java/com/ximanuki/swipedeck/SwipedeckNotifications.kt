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
    private const val REQUEST_CHAT = 103

    /** Serializes summary processing (worker + live monitor threads) against foregrounding. */
    private val notifyLock = Any()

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
            // The launcher icon number stands for waiting questions only.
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

    /** Tap intent for a validated deep-link target; without one the tap reloads the deck as before. */
    fun createOpenPendingIntent(context: Context, requestCode: Int, target: OpenTarget?): PendingIntent {
        if (target == null) return createLaunchPendingIntent(context, requestCode)
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(OpenTarget.EXTRA_OPEN_TARGET, target.toExtra())
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun postDecisionAlert(context: Context, alert: NotificationAlert) {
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
            .setOnlyAlertOnce(false)
            .setNumber(alert.pendingCount)
            .setContentIntent(createOpenPendingIntent(context, REQUEST_DECISION, alert.target))
            .build()

        runCatching {
            NotificationManagerCompat.from(context).notify(NOTIF_ID_DECISION, notification)
            NotificationPrefsStore(context).savePostedDecisionCardIds(
                alert.newCards.mapTo(LinkedHashSet()) { it.id },
            )
        }
    }

    fun cancelDecisionAlert(context: Context) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(NOTIF_ID_DECISION)
        }
        NotificationPrefsStore(context).savePostedDecisionCardIds(emptySet())
    }

    /** Posts the single (overwritten) reply notification. Returns whether it was handed to the OS. */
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
            // With "hide sensitive content" on the lock screen, only the sender is shown.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL_CHAT)
                    .setSmallIcon(R.drawable.ic_notification_swipedeck)
                    .setColor(COLOR_SMOKED_SLATE)
                    .setContentTitle(alert.title)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .build(),
            )
            .setContentIntent(createOpenPendingIntent(context, REQUEST_CHAT, alert.target))
            .build()

        return runCatching {
            NotificationManagerCompat.from(context).notify(NOTIF_ID_CHAT, notification)
        }.isSuccess
    }

    fun cancelChatAlert(context: Context) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(NOTIF_ID_CHAT)
        }
        val prefs = NotificationPrefsStore(context)
        val state = prefs.getChatDedupState()
        if (state.posted != null) prefs.saveChatDedupState(state.copy(posted = null))
    }

    /** `MainActivity.onResume`: the deck is on screen, so shown alerts are stale. */
    fun onAppForegrounded(context: Context) {
        synchronized(notifyLock) {
            AppVisibility.foreground = true
            cancelDecisionAlert(context)
            cancelChatAlert(context)
        }
    }

    /**
     * `MainActivity.onPause`. Without the live monitor nothing has checked the server while the deck
     * was on screen, so what the user just saw would be announced by the next periodic check: mark it
     * as handled. Only what the page had reported by now ([DeckSnapshot]) is marked — asking the
     * server after leaving would also silence questions and replies that arrived since. The live
     * monitor already advances the dedupe state as things arrive, except for cards behind the top of
     * the queue, so the loaded cards are remembered either way.
     *
     * Known gap: a server whose web page predates these reports never reports, so with this APK what
     * was seen there is announced once more after leaving (nothing is lost). Left as is on purpose.
     * Fetching the summary after leaving would bring back the silenced late arrivals, and the last
     * summary fetched before leaving adds nothing because [processSummaryAndNotify] already marked
     * it; closing the gap needs polling while the deck is on screen. Updating the server removes it.
     */
    fun onAppBackgrounded(context: Context, deckOnScreen: Boolean) {
        synchronized(notifyLock) {
            val prefs = NotificationPrefsStore(context)
            if (deckOnScreen && prefs.isNotificationsEnabled()) {
                DeckSnapshot.cardIds?.let { prefs.saveSeenCardIds(it) }
                if (!prefs.isLiveMonitorEnabled()) markRepliesSeen(prefs, DeckSnapshot.replies)
            }
            AppVisibility.foreground = false
        }
    }

    /**
     * Drops what the page reported and what was remembered from it: after a server or connection
     * change the ids belong to another queue, and with notifications off nothing is tracked.
     */
    fun forgetSeen(context: Context) {
        synchronized(notifyLock) {
            DeckSnapshot.clear()
            NotificationPrefsStore(context).saveSeenCardIds(emptyList())
        }
    }

    private fun markRepliesSeen(prefs: NotificationPrefsStore, replies: Map<String, Long>?) {
        if (replies == null) return
        val state = prefs.getChatDedupState()
        val notifiedAt = LinkedHashMap(state.notifiedAt)
        for ((key, at) in replies) notifiedAt[key] = maxOf(notifiedAt[key] ?: 0L, at)
        prefs.saveChatDedupState(
            state.copy(
                notifiedAt = notifiedAt,
                // Before the first check, what the page shows as waiting is the baseline.
                baselineAt = state.baselineAt ?: replies.values.maxOrNull() ?: 0L,
            ),
        )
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

    fun processSummaryAndNotify(
        context: Context,
        result: SummaryFetchResult,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        if (result !is SummaryFetchResult.Success) return
        val prefs = NotificationPrefsStore(context)
        prefs.saveLastSummary(result.rawJson, nowMs)
        SwipedeckWidgetProvider.updateAllWidgets(context)

        synchronized(notifyLock) {
            if (!prefs.isNotificationsEnabled()) return
            // While the deck is on screen the dedupe state still advances, but nothing is posted.
            val foreground = AppVisibility.foreground
            processCards(context, prefs, result.payload, nowMs, foreground)
            processChat(context, prefs, result.payload.chat, foreground)
        }
    }

    private fun processCards(
        context: Context,
        prefs: NotificationPrefsStore,
        payload: SummaryPayload,
        nowMs: Long,
        foreground: Boolean,
    ) {
        val outcome = NotificationDeduper.evaluate(
            payload = payload,
            previouslyNotifiedIds = prefs.getNotifiedCardIds(),
            nowMs = nowMs,
            seenIds = prefs.getSeenCardIds(),
        )
        prefs.saveNotifiedCardIds(outcome.updatedNotifiedIds)
        prefs.saveSeenCardIds(outcome.updatedSeenIds)
        val alert = outcome.alert
        when {
            outcome.shouldCancelNotifications -> cancelDecisionAlert(context)
            alert != null -> if (!foreground) postDecisionAlert(context, alert)
            NotificationDeduper.postedCardsResolved(payload, prefs.getPostedDecisionCardIds()) ->
                cancelDecisionAlert(context)
        }
    }

    private fun processChat(
        context: Context,
        prefs: NotificationPrefsStore,
        chat: SummaryChat?,
        foreground: Boolean,
    ) {
        val outcome = ChatNotificationDeduper.evaluate(chat, prefs.getChatDedupState())
        var next = outcome.state
        val alert = outcome.alert
        if (outcome.shouldCancel) {
            cancelChatAlert(context)
        } else if (alert != null && !foreground && postChatAlert(context, alert)) {
            next = next.copy(posted = ChatPosted(alert.channelKey, alert.at))
        }
        prefs.saveChatDedupState(next)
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
            forgetSeen(appContext)
            cancelDecisionAlert(appContext)
            cancelChatAlert(appContext)
        }
    }
}
