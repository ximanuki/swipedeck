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
    private const val REQUEST_CHAT_OVERFLOW = 103
    private const val REQUEST_CHAT_BASE = 10_000
    private const val CHAT_TAG_PREFIX = "chat:"
    private const val EXTRA_LEAD_ID = "swipedeck.leadId"

    /** Serializes background [checkAndNotify] HTTP fetches; never acquired by UI-thread operations. */
    private val fetchLock = Any()

    /** Guards non-I/O dedup state and OS notification operations. Lock order is always fetchLock -> stateLock. */
    private val stateLock = Any()

    /** Monotonic epoch bumped on UI disable/re-enable/server-switch so in-flight HTTP results are discarded. */
    private var stateEpoch: Long = 0L

    /** Test seam for simulating crashes/failures during OS chat notification posting. */
    internal var chatNotifyPoster: (Context, ChatAlert) -> Boolean = ::postChatAlert

    /** Test seam for OS-level notification toggle (`NotificationManagerCompat.areNotificationsEnabled`). */
    internal var osNotificationsEnabledProvider: (Context) -> Boolean = { ctx ->
        runCatching { NotificationManagerCompat.from(ctx).areNotificationsEnabled() }.getOrDefault(true)
    }

    internal fun resetTestHooks() {
        chatNotifyPoster = ::postChatAlert
        osNotificationsEnabledProvider = { ctx ->
            runCatching { NotificationManagerCompat.from(ctx).areNotificationsEnabled() }.getOrDefault(true)
        }
        AppVisibility.resetForTests()
        DeckSnapshot.clear()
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

    fun areOsNotificationsEnabled(context: Context): Boolean = osNotificationsEnabledProvider(context)

    fun hasEffectiveNotificationPermission(context: Context): Boolean =
        hasNotificationPermission(context) && areOsNotificationsEnabled(context)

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
        if (!hasEffectiveNotificationPermission(context)) return
        ensureChannels(context)

        val isUrgent = alert.channel == NotificationChannelKind.URGENT
        val channelId = if (isUrgent) CHANNEL_URGENT else CHANNEL_PENDING
        val color = if (isUrgent) COLOR_SIGNAL_RED else COLOR_SMOKED_SLATE
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_notification_swipedeck)
            .setColor(color)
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
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, channelId)
                    .setSmallIcon(R.drawable.ic_notification_swipedeck)
                    .setColor(color)
                    .setContentTitle(alert.title)
                    .setCategory(NotificationCompat.CATEGORY_STATUS)
                    .build(),
            )
            .addExtras(Bundle().apply { putString(EXTRA_LEAD_ID, alert.leadId) })
            .setNumber(alert.pendingCount)
            .setContentIntent(createOpenPendingIntent(context, REQUEST_DECISION, alert.target ?: OpenTarget.Cards))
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
        if (channelKey == ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY) {
            REQUEST_CHAT_OVERFLOW
        } else {
            REQUEST_CHAT_BASE + (channelKey.take(7).toIntOrNull(16) ?: (channelKey.hashCode() and 0x0FFF_FFFF))
        }

    /** Posts a per-channel reply notification (tagged by channelKey). Returns whether it was handed to the OS. */
    fun postChatAlert(context: Context, alert: ChatAlert): Boolean {
        if (!hasEffectiveNotificationPermission(context)) return false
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
            .setContentIntent(createOpenPendingIntent(context, chatRequestCode(alert.channelKey), alert.target ?: OpenTarget.Chats))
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

    private fun cancelAllChatTagsLocked(context: Context, knownKeys: Collection<String>) {
        val tags = LinkedHashSet<String>(knownKeys.size + 2)
        for (channelKey in knownKeys) tags += chatTag(channelKey)
        tags += chatTag(ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY)
        val sysManager = context.getSystemService(NotificationManager::class.java)
        runCatching {
            sysManager?.activeNotifications
                ?.asSequence()
                ?.filter { it.id == NOTIF_ID_CHAT }
                ?.mapNotNull { it.tag }
                ?.forEach { tags += it }
        }
        val manager = NotificationManagerCompat.from(context)
        for (tag in tags) {
            runCatching { manager.cancel(tag, NOTIF_ID_CHAT) }
        }
        // Also cancel any untagged chat notification left by an earlier build.
        runCatching { manager.cancel(NOTIF_ID_CHAT) }
    }

    private fun cancelChatAlertLocked(context: Context, prefs: NotificationPrefsStore, sync: Boolean) {
        val state = prefs.getChatDedupState()
        cancelAllChatTagsLocked(context, state.posted.keys)
        if (state.posted.isNotEmpty()) {
            prefs.saveChatDedupState(state.copy(posted = emptyMap()), sync = sync)
        }
    }

    private fun cancelAllAlertsLocked(context: Context, prefs: NotificationPrefsStore, sync: Boolean) {
        cancelDecisionAlert(context)
        cancelChatAlertLocked(context, prefs, sync = sync)
    }

    /**
     * Tracks effective OS notification permission transitions (`!effective -> effective`) while the
     * user's in-app preference stays ON. Recovering from an OS-level block silently re-baselines
     * cards and replies so accumulated offline items never burst.
     */
    private fun syncEffectivePermissionLocked(
        context: Context,
        prefs: NotificationPrefsStore,
        sync: Boolean,
    ): Pair<Boolean, Boolean> {
        val effectiveNow = hasEffectiveNotificationPermission(context)
        val wasEffective = prefs.getLastEffectivePermission()
        var recovered = false
        if (!effectiveNow) {
            prefs.setLastEffectivePermission(false, sync = sync)
            if (prefs.isNotificationsEnabled()) {
                cancelAllAlertsLocked(context, prefs, sync = sync)
            }
        } else {
            if (wasEffective == false && prefs.isNotificationsEnabled()) {
                stateEpoch++
                prefs.clearChatDedupState(sync = sync)
                prefs.setCardsNeedRebaseline(true, sync = sync)
                recovered = true
            }
            prefs.setLastEffectivePermission(true, sync = sync)
        }
        return effectiveNow to recovered
    }

    /**
     * Called when `MainActivity` resumes or gains interactive window focus after unlock.
     * Clears shown decision and chat alerts (never touching `NOTIF_ID_LIVE_FOREGROUND = 4102`),
     * and returns true when effective OS notification permission just transitioned from OFF to ON.
     */
    fun onAppForegrounded(context: Context): Boolean {
        val appContext = context.applicationContext
        return synchronized(stateLock) {
            AppVisibility.resumed = true
            val prefs = NotificationPrefsStore(appContext)
            val (_, recovered) = syncEffectivePermissionLocked(appContext, prefs, sync = false)
            if (AppVisibility.isDeviceInteractiveAndUnlocked(appContext)) {
                cancelAllAlertsLocked(appContext, prefs, sync = false)
            }
            recovered
        }
    }

    /**
     * Called when `MainActivity` pauses. When leaving a live visible deck, commits whatever the
     * WebView had already displayed into dedup baselines so background checks do not re-announce it,
     * while arrivals landing after pause still notify normally.
     */
    fun onAppBackgrounded(context: Context, deckVisible: Boolean) {
        val appContext = context.applicationContext
        synchronized(stateLock) {
            val prefs = NotificationPrefsStore(appContext)
            if (deckVisible && prefs.isNotificationsEnabled() && hasEffectiveNotificationPermission(appContext)) {
                commitDeckSnapshotLocked(prefs)
            }
            AppVisibility.resumed = false
        }
    }

    private fun commitDeckSnapshotLocked(prefs: NotificationPrefsStore) {
        DeckSnapshot.cards?.let { seenCards ->
            val existing = prefs.getNotifiedCardIds()
            val merged = LinkedHashSet<String>(existing.size + seenCards.ids.size)
            merged.addAll(existing)
            merged.addAll(seenCards.ids)
            if (!seenCards.complete && merged.size == existing.size) return@let
            val bounded = if (merged.size > NotificationPrefsStore.MAX_NOTIFIED_IDS) {
                val keep = LinkedHashSet<String>(seenCards.ids)
                // A partial deck cannot retire IDs still listed in the last server summary.
                // Like NotificationDeduper, bound only the extras beyond the current list.
                if (!seenCards.complete) {
                    prefs.getLastSummaryPayload()?.pending?.cards?.forEach { card ->
                        if (card.id in existing) keep.add(card.id)
                    }
                }
                val extras = existing.filter { it !in keep }
                val room = (NotificationPrefsStore.MAX_NOTIFIED_IDS - keep.size).coerceAtLeast(0)
                LinkedHashSet<String>(extras.takeLast(room) + keep)
            } else {
                merged
            }
            val nextCoverAll = prefs.notifiedIdsCoverAll() ||
                (seenCards.complete && (existing.isEmpty() || prefs.isCardsNeedRebaseline()))
            prefs.saveNotifiedCardIds(bounded, nextCoverAll)
            if (seenCards.complete) {
                prefs.setCardsNeedRebaseline(false, sync = false)
            }
        }
        DeckSnapshot.replies?.let { seenReplies ->
            val state = prefs.getChatDedupState()
            val nextNotifiedSeq = LinkedHashMap(state.notifiedSeq)
            for ((key, seq) in seenReplies.replySeq) {
                nextNotifiedSeq[key] = maxOf(nextNotifiedSeq[key] ?: 0L, seq)
            }
            val nextNotifiedAt = LinkedHashMap(state.notifiedAt)
            for ((key, at) in seenReplies.replyAt) {
                nextNotifiedAt[key] = maxOf(nextNotifiedAt[key] ?: 0L, at)
            }
            val nextBaselineSeq = when {
                seenReplies.serverSeq != null -> maxOf(state.baselineSeq ?: seenReplies.serverSeq, seenReplies.serverSeq)
                else -> state.baselineSeq
            }
            val nextBaselineAt = when {
                state.baselineAt != null -> state.baselineAt
                nextBaselineSeq == null && seenReplies.replyAt.isNotEmpty() -> seenReplies.replyAt.values.max()
                else -> null
            }
            val nextState = state.copy(
                notifiedAt = nextNotifiedAt,
                baselineAt = nextBaselineAt,
                notifiedSeq = nextNotifiedSeq,
                baselineSeq = nextBaselineSeq,
            )
            if (nextState != state) {
                prefs.saveChatDedupState(nextState, sync = false)
            }
        }
    }

    private fun resetForServerUrlChangeLocked(context: Context, prefs: NotificationPrefsStore, sync: Boolean) {
        cancelAllAlertsLocked(context, prefs, sync = sync)
        DeckSnapshot.clear()
        prefs.clearNotifiedCardIds(sync = sync)
        prefs.clearChatDedupState(sync = sync)
        prefs.clearLastSummary(sync = sync)
        prefs.setCardsNeedRebaseline(true, sync = sync)
    }

    fun cancelChatAlert(context: Context) = synchronized(stateLock) {
        stateEpoch++
        cancelChatAlertLocked(context, NotificationPrefsStore(context), sync = false)
    }

    /** UI entry point for toggling notifications without blocking on in-flight HTTP fetches. */
    fun applyNotificationsEnabled(context: Context, enabled: Boolean) {
        val appContext = context.applicationContext
        synchronized(stateLock) {
            val prefs = NotificationPrefsStore(appContext)
            val wasEnabled = prefs.isNotificationsEnabled()
            if (!enabled || !wasEnabled) {
                stateEpoch++
            }
            if (!enabled) {
                cancelAllAlertsLocked(appContext, prefs, sync = false)
                DeckSnapshot.clear()
                prefs.setCardsNeedRebaseline(false, sync = false)
            } else if (!wasEnabled) {
                prefs.setCardsNeedRebaseline(true, sync = false)
            }
            prefs.setNotificationsEnabled(enabled, sync = false)
            // The permission result can arrive before onResume observes the recovery.
            syncEffectivePermissionLocked(appContext, prefs, sync = false)
        }
        syncBackgroundMonitoring(appContext, triggerImmediateCheck = enabled)
    }

    /** Clears dedup baselines and active alerts when switching to a different server URL. */
    fun onServerUrlChanged(context: Context) {
        val appContext = context.applicationContext
        val shouldRestartLive: Boolean
        synchronized(stateLock) {
            stateEpoch++
            val prefs = NotificationPrefsStore(appContext)
            resetForServerUrlChangeLocked(appContext, prefs, sync = false)
            shouldRestartLive = prefs.isLiveMonitorEnabled() &&
                ServerConfigStore(appContext).getEffectiveUrl() != null
        }
        if (shouldRestartLive) {
            LiveMonitorService.start(appContext)
        }
    }

    /** Returns true when a server URL is configured and differs from [normalizedUrl]. */
    private fun isStaleServerUrl(context: Context, normalizedUrl: String?): Boolean {
        if (normalizedUrl == null) return false
        val configured = ServerConfigStore(context).getEffectiveUrl() ?: return false
        return configured != normalizedUrl
    }

    fun buildLiveMonitorNotification(context: Context, statusText: String): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_LIVE_STATUS)
            .setSmallIcon(R.drawable.ic_notification_swipedeck)
            .setColor(COLOR_SMOKED_SLATE)
            .setContentTitle("SwipeDuck リアルタイム監視")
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
     *
     * Network I/O runs under [fetchLock] only so UI-thread operations on [stateLock] never stall.
     */
    fun checkAndNotify(context: Context, serverUrl: String): SummaryFetchResult = synchronized(fetchLock) {
        val normalized = (ServerUrlValidator.validate(serverUrl.trim()) as? ServerUrlResult.Valid)?.normalizedUrl
        if (isStaleServerUrl(context, normalized)) {
            return@synchronized SummaryFetchResult.Failure("Server URL changed")
        }
        val epochBefore = synchronized(stateLock) { stateEpoch }
        val result = SummaryClient.fetch(serverUrl)
        if (result !is SummaryFetchResult.Success) return@synchronized result
        val updated = synchronized(stateLock) {
            if (stateEpoch != epochBefore || isStaleServerUrl(context, normalized)) {
                return@synchronized false
            }
            val prefs = NotificationPrefsStore(context)
            if (normalized != null) {
                val prevUrl = prefs.getLastServerUrl()
                if (prevUrl != null && prevUrl != normalized) {
                    resetForServerUrlChangeLocked(context, prefs, sync = true)
                }
                prefs.saveLastServerUrl(normalized, sync = true)
            }
            processSummaryAndNotifyLocked(context, prefs, result, System.currentTimeMillis())
            true
        }
        if (updated) {
            SwipedeckWidgetProvider.updateAllWidgets(context)
        }
        result
    }

    fun processSummaryAndNotify(
        context: Context,
        result: SummaryFetchResult,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        if (result !is SummaryFetchResult.Success) return
        synchronized(stateLock) {
            processSummaryAndNotifyLocked(context, NotificationPrefsStore(context), result, nowMs)
        }
        SwipedeckWidgetProvider.updateAllWidgets(context)
    }

    private fun processSummaryAndNotifyLocked(
        context: Context,
        prefs: NotificationPrefsStore,
        result: SummaryFetchResult.Success,
        nowMs: Long,
    ) {
        // Read before it is written over: after an update it names the cards the old app did not keep.
        val lastList = prefs.getLastSummaryPayload()?.pending
        prefs.saveLastSummary(result.rawJson, nowMs)

        if (!prefs.isNotificationsEnabled()) return

        val (effectivePermission, _) = syncEffectivePermissionLocked(context, prefs, sync = true)
        val suppressPost = AppVisibility.isForegroundInteractive(context) || !effectivePermission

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
        val rebaseliningCards = prefs.isCardsNeedRebaseline()
        if (rebaseliningCards) {
            prefs.setCardsNeedRebaseline(false, sync = true)
            cancelDecisionAlert(context)
        } else if (outcome.shouldCancelNotifications || suppressPost) {
            cancelDecisionAlert(context)
        } else if (outcome.alert != null) {
            postDecisionAlert(context, outcome.alert)
        } else {
            refreshShownAlert(context, result.payload, nowMs)
        }

        processChatLocked(context, prefs, result.payload.chat, result.payload.serverTime, suppressPost)
    }

    private fun processChatLocked(
        context: Context,
        prefs: NotificationPrefsStore,
        chat: SummaryChat?,
        serverTime: Long,
        suppressPost: Boolean = false,
    ) {
        val before = prefs.getChatDedupState()
        val outcome = ChatNotificationDeduper.evaluate(chat, before, serverTime)
        if (outcome.cancelAll) {
            // Cancel using the pre-clear snapshot BEFORE saving empty `posted` so tags are never lost.
            cancelAllChatTagsLocked(context, before.posted.keys + outcome.cancelChannelKeys)
            if (outcome.state != before) {
                prefs.saveChatDedupState(outcome.state, sync = true)
            }
            return
        }
        for (channelKey in outcome.cancelChannelKeys) {
            cancelChatTag(context, channelKey)
        }
        if (chat?.channels != null && chat.complete) {
            val liveKeys = chat.channels.asSequence().map { it.channelKey }.toSet()
            val sysManager = context.getSystemService(NotificationManager::class.java)
            val orphans = runCatching {
                sysManager?.activeNotifications
                    ?.asSequence()
                    ?.filter { it.id == NOTIF_ID_CHAT }
                    ?.mapNotNull { it.tag }
                    ?.filter { it.startsWith(CHAT_TAG_PREFIX) }
                    ?.map { it.removePrefix(CHAT_TAG_PREFIX) }
                    ?.filter { (OpenTarget.isChannelKey(it) && it !in liveKeys) || it == ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY }
                    ?.toList()
                    .orEmpty()
            }.getOrDefault(emptyList())
            for (orphan in orphans) cancelChatTag(context, orphan)
        }
        if (suppressPost) {
            val clearedState = if (outcome.state.posted.isNotEmpty()) {
                outcome.state.copy(posted = emptyMap())
            } else {
                outcome.state
            }
            if (before.posted.isNotEmpty() || outcome.state.posted.isNotEmpty()) {
                cancelAllChatTagsLocked(context, before.posted.keys + outcome.state.posted.keys)
            }
            if (clearedState != before) {
                prefs.saveChatDedupState(clearedState, sync = true)
            }
            return
        }
        // Persist dedup state BEFORE posting so a crash/kill during notify never announces twice.
        if (outcome.state != before) {
            prefs.saveChatDedupState(outcome.state, sync = true)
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
            prefs.saveChatDedupState(outcome.state.copy(posted = nextPosted), sync = true)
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
