package com.ximanuki.swipedeck

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Optional lightweight foreground service (`specialUse`) that holds an SSE connection to
 * `<serverUrl>/api/events` with exponential backoff and syncs `/api/summary` so new decision cards
 * trigger instant Android notifications and home-screen widget updates.
 *
 * Should the system refuse to let it run in the foreground, it gives up without a crash: the periodic
 * check goes on, and one check is made at once.
 */
class LiveMonitorService : Service() {

    private val lifecycleLock = Any()
    private val running = AtomicBoolean(false)
    private val workerGeneration = AtomicLong(0L)
    private val activeServerUrl = AtomicReference<String?>(null)
    private val activeConnection = AtomicReference<HttpURLConnection?>(null)
    private var workerThread: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (runCatching { promoteToForeground("サーバーへ接続中…") }.isFailure) {
            checkOnceInstead(applicationContext)
            stopSelf()
            return START_NOT_STICKY
        }

        val prefs = NotificationPrefsStore(applicationContext)
        val targetUrl = currentConfiguredNormalizedUrl()
        if (!prefs.isNotificationsEnabled() || !prefs.isLiveMonitorEnabled() || targetUrl == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        var connToDisconnect: HttpURLConnection? = null
        var threadToInterrupt: Thread? = null
        synchronized(lifecycleLock) {
            val currentThread = workerThread
            val sameUrlRunning = running.get() &&
                currentThread?.isAlive == true &&
                activeServerUrl.get() == targetUrl
            if (!sameUrlRunning) {
                connToDisconnect = activeConnection.getAndSet(null)
                threadToInterrupt = currentThread
                activeServerUrl.set(targetUrl)
                running.set(true)
                val generation = workerGeneration.incrementAndGet()
                workerThread = Thread({ runMonitorLoop(generation, targetUrl) }, "swipedeck-live-monitor").apply {
                    isDaemon = true
                    start()
                }
            }
        }
        connToDisconnect?.disconnect()
        threadToInterrupt?.interrupt()
        return START_STICKY
    }

    /** The system's time limit for the service is over: unless it stops itself, the app crashes. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
    }

    override fun onDestroy() {
        val oldConn: HttpURLConnection?
        val oldThread: Thread?
        synchronized(lifecycleLock) {
            running.set(false)
            workerGeneration.incrementAndGet()
            activeServerUrl.set(null)
            oldConn = activeConnection.getAndSet(null)
            oldThread = workerThread
            workerThread = null
        }
        oldConn?.disconnect()
        oldThread?.interrupt()
        super.onDestroy()
    }

    private fun currentConfiguredNormalizedUrl(): String? {
        val raw = ServerConfigStore(applicationContext).getEffectiveUrl() ?: return null
        return (ServerUrlValidator.validate(raw) as? ServerUrlResult.Valid)?.normalizedUrl
    }

    private fun isActiveGeneration(generation: Long, expectedUrl: String): Boolean {
        if (!running.get() || workerGeneration.get() != generation) return false
        return activeServerUrl.get() == expectedUrl && currentConfiguredNormalizedUrl() == expectedUrl
    }

    private fun promoteToForeground(statusText: String) {
        val notification = SwipedeckNotifications.buildLiveMonitorNotification(
            applicationContext,
            statusText,
        )
        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(
            this,
            SwipedeckNotifications.NOTIF_ID_LIVE_FOREGROUND,
            notification,
            serviceType,
        )
    }

    private fun updateForegroundStatus(generation: Long, expectedUrl: String, statusText: String) {
        if (!isActiveGeneration(generation, expectedUrl)) return
        runCatching {
            promoteToForeground(statusText)
        }
    }

    private data class StreamAttemptResult(
        val connected: Boolean,
        val openDurationMs: Long,
    )

    private fun runMonitorLoop(generation: Long, expectedUrl: String) {
        var backoffMs = 0L
        var lastSyncMs = 0L

        while (running.get() && workerGeneration.get() == generation) {
            val prefs = NotificationPrefsStore(applicationContext)
            val configuredUrl = currentConfiguredNormalizedUrl()
            if (!prefs.isNotificationsEnabled() || !prefs.isLiveMonitorEnabled() || configuredUrl == null) {
                if (workerGeneration.get() == generation) stopSelf()
                return
            }
            if (activeServerUrl.get() != expectedUrl || configuredUrl != expectedUrl) {
                return
            }

            // Always sync summary at connect/reconnect boundary.
            syncSummaryThrottled(generation, expectedUrl, force = true).also { syncedAt ->
                if (syncedAt > 0L) lastSyncMs = syncedAt
            }
            if (!isActiveGeneration(generation, expectedUrl)) return

            val attempt = streamEvents(generation, expectedUrl) {
                // Too soon after the last check means later, not never: the event may be a new card.
                val sinceLast = System.currentTimeMillis() - lastSyncMs
                if (sinceLast in 0 until EVENT_SYNC_DEBOUNCE_MS) Thread.sleep(EVENT_SYNC_DEBOUNCE_MS - sinceLast)
                if (!isActiveGeneration(generation, expectedUrl)) return@streamEvents
                val syncedAt = syncSummaryThrottled(generation, expectedUrl, force = false)
                if (syncedAt > 0L) lastSyncMs = syncedAt
            }

            if (!isActiveGeneration(generation, expectedUrl)) return

            backoffMs = computeNextBackoffMs(
                currentBackoffMs = backoffMs,
                openDurationMs = attempt.openDurationMs,
                connected = attempt.connected,
            )

            updateForegroundStatus(generation, expectedUrl, "再接続待機中 (${backoffMs / 1000}秒)…")
            try {
                Thread.sleep(backoffMs)
            } catch (_: InterruptedException) {
                return
            }
        }
    }

    private fun streamEvents(
        generation: Long,
        normalizedUrl: String,
        onEventReceived: () -> Unit,
    ): StreamAttemptResult {
        val eventsUrl = "$normalizedUrl/api/events"
        var conn: HttpURLConnection? = null
        var openedAtNs = 0L
        return try {
            if (!isActiveGeneration(generation, normalizedUrl)) {
                return StreamAttemptResult(connected = false, openDurationMs = 0L)
            }
            conn = (URL(eventsUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "text/event-stream")
                setRequestProperty("Cache-Control", "no-cache")
                setRequestProperty("User-Agent", "SWIPEDECK-Android/${BuildConfig.VERSION_NAME}")
            }
            val registered = synchronized(lifecycleLock) {
                if (isActiveGeneration(generation, normalizedUrl)) {
                    activeConnection.set(conn)
                    true
                } else {
                    false
                }
            }
            if (!registered) {
                return StreamAttemptResult(connected = false, openDurationMs = 0L)
            }

            val code = conn.responseCode
            if (code != HttpURLConnection.HTTP_OK || !isActiveGeneration(generation, normalizedUrl)) {
                return StreamAttemptResult(connected = false, openDurationMs = 0L)
            }

            openedAtNs = System.nanoTime()
            updateForegroundStatus(generation, normalizedUrl, "接続中 — 新着カードを即時通知")

            var sawDataLine = false
            var checkDue = false
            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                while (isActiveGeneration(generation, normalizedUrl)) {
                    val line = reader.readLine() ?: break
                    if (!isActiveGeneration(generation, normalizedUrl)) break
                    when {
                        line.isEmpty() -> {
                            checkDue = checkDue || sawDataLine
                            sawDataLine = false
                        }
                        line.startsWith("data:") -> {
                            sawDataLine = true
                        }
                    }
                    // One check covers every event that has already arrived.
                    if (checkDue && !reader.ready()) {
                        checkDue = false
                        if (!isActiveGeneration(generation, normalizedUrl)) break
                        onEventReceived()
                    }
                }
            }
            val openDurationMs = (System.nanoTime() - openedAtNs) / 1_000_000L
            StreamAttemptResult(connected = true, openDurationMs = maxOf(0L, openDurationMs))
        } catch (_: Exception) {
            val openDurationMs = if (openedAtNs > 0L) {
                maxOf(0L, (System.nanoTime() - openedAtNs) / 1_000_000L)
            } else {
                0L
            }
            StreamAttemptResult(connected = openedAtNs > 0L, openDurationMs = openDurationMs)
        } finally {
            activeConnection.compareAndSet(conn, null)
            conn?.disconnect()
        }
    }

    private fun syncSummaryThrottled(generation: Long, normalizedUrl: String, force: Boolean): Long {
        if (!isActiveGeneration(generation, normalizedUrl)) return 0L
        if (!running.get() && !force) return 0L
        val result = SwipedeckNotifications.checkAndNotify(applicationContext, normalizedUrl)
        if (!isActiveGeneration(generation, normalizedUrl)) return 0L
        val now = System.currentTimeMillis()
        if (result is SummaryFetchResult.Success) {
            val count = result.payload.pendingCount
            val label = if (count > 0) "接続中 — 確認待ち $count 件" else "接続中 — 確認待ちなし"
            updateForegroundStatus(generation, normalizedUrl, label)
        }
        return now
    }

    companion object {
        private const val ACTION_STOP = "com.ximanuki.swipedeck.ACTION_STOP_LIVE_MONITOR"
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 75_000
        internal const val INITIAL_BACKOFF_MS = 2_000L
        internal const val MAX_BACKOFF_MS = 60_000L
        internal const val STABLE_CONNECTION_MS = 30_000L
        private const val EVENT_SYNC_DEBOUNCE_MS = 1_500L

        /**
         * Pure reconnect backoff calculation for SSE streams.
         * Resets to [initialBackoffMs] only when a connection stayed open and healthy for at least
         * [stableConnectionMs] (30 s). Short-lived connections—including immediate EOF—back off
         * exponentially up to [maxBackoffMs].
         */
        internal fun computeNextBackoffMs(
            currentBackoffMs: Long,
            openDurationMs: Long,
            connected: Boolean = true,
            initialBackoffMs: Long = INITIAL_BACKOFF_MS,
            maxBackoffMs: Long = MAX_BACKOFF_MS,
            stableConnectionMs: Long = STABLE_CONNECTION_MS,
        ): Long {
            if (connected && openDurationMs >= stableConnectionMs) {
                return initialBackoffMs
            }
            if (currentBackoffMs <= 0L) {
                return initialBackoffMs
            }
            return minOf(maxOf(currentBackoffMs, initialBackoffMs) * 2L, maxBackoffMs)
        }

        fun start(context: Context) {
            val intent = Intent(context, LiveMonitorService::class.java)
            runCatching {
                ContextCompat.startForegroundService(context, intent)
            }.onFailure { checkOnceInstead(context) }
        }

        /** For a monitor that may not run: what it would have announced now is checked once. */
        private fun checkOnceInstead(context: Context) {
            runCatching { PendingCheckWorker.enqueueImmediate(context) }
        }

        fun stop(context: Context) {
            runCatching {
                context.stopService(Intent(context, LiveMonitorService::class.java))
            }
        }
    }
}
