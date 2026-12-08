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
import java.util.concurrent.atomic.AtomicReference

/**
 * Optional lightweight foreground service (`dataSync`) that holds an SSE connection to
 * `<serverUrl>/api/events` with exponential backoff and syncs `/api/summary` so new decision cards
 * trigger instant Android notifications and home-screen widget updates.
 */
class LiveMonitorService : Service() {

    private val running = AtomicBoolean(false)
    private val activeConnection = AtomicReference<HttpURLConnection?>(null)
    private var workerThread: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        promoteToForeground("サーバーへ接続中…")

        val prefs = NotificationPrefsStore(applicationContext)
        val serverUrl = ServerConfigStore(applicationContext).getEffectiveUrl()
        if (!prefs.isNotificationsEnabled() || !prefs.isLiveMonitorEnabled() || serverUrl == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (running.compareAndSet(false, true)) {
            workerThread = Thread(::runMonitorLoop, "swipedeck-live-monitor").apply {
                isDaemon = true
                start()
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running.set(false)
        activeConnection.getAndSet(null)?.disconnect()
        workerThread?.interrupt()
        workerThread = null
        super.onDestroy()
    }

    private fun promoteToForeground(statusText: String) {
        val notification = SwipedeckNotifications.buildLiveMonitorNotification(
            applicationContext,
            statusText,
        )
        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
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

    private fun updateForegroundStatus(statusText: String) {
        if (!running.get()) return
        runCatching {
            promoteToForeground(statusText)
        }
    }

    private fun runMonitorLoop() {
        var backoffMs = INITIAL_BACKOFF_MS
        var lastSyncMs = 0L

        while (running.get()) {
            val prefs = NotificationPrefsStore(applicationContext)
            val serverUrl = ServerConfigStore(applicationContext).getEffectiveUrl()
            if (!prefs.isNotificationsEnabled() || !prefs.isLiveMonitorEnabled() || serverUrl == null) {
                stopSelf()
                return
            }

            val validated = ServerUrlValidator.validate(serverUrl)
            if (validated !is ServerUrlResult.Valid) {
                stopSelf()
                return
            }

            // Always sync summary at connect/reconnect boundary.
            syncSummaryThrottled(validated.normalizedUrl, force = true).also { syncedAt ->
                if (syncedAt > 0L) lastSyncMs = syncedAt
            }

            val connectedAt = System.currentTimeMillis()
            val cleanRun = streamEvents(validated.normalizedUrl) {
                val now = System.currentTimeMillis()
                if (now - lastSyncMs >= EVENT_SYNC_DEBOUNCE_MS) {
                    val syncedAt = syncSummaryThrottled(validated.normalizedUrl, force = false)
                    if (syncedAt > 0L) lastSyncMs = syncedAt
                }
            }

            if (!running.get()) break

            val elapsed = System.currentTimeMillis() - connectedAt
            backoffMs = if (cleanRun || elapsed >= STABLE_CONNECTION_MS) {
                INITIAL_BACKOFF_MS
            } else {
                minOf(backoffMs * 2, MAX_BACKOFF_MS)
            }

            updateForegroundStatus("再接続待機中 (${backoffMs / 1000}秒)…")
            try {
                Thread.sleep(backoffMs)
            } catch (_: InterruptedException) {
                break
            }
        }
    }

    private fun streamEvents(normalizedUrl: String, onEventReceived: () -> Unit): Boolean {
        val eventsUrl = "$normalizedUrl/api/events"
        var conn: HttpURLConnection? = null
        return try {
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
            activeConnection.set(conn)

            val code = conn.responseCode
            if (code != HttpURLConnection.HTTP_OK) {
                return false
            }

            updateForegroundStatus("接続中 — 新着カードを即時通知")

            var sawDataLine = false
            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                while (running.get()) {
                    val line = reader.readLine() ?: break
                    when {
                        line.isEmpty() -> {
                            if (sawDataLine) {
                                sawDataLine = false
                                onEventReceived()
                            }
                        }
                        line.startsWith("data:") -> {
                            sawDataLine = true
                        }
                    }
                }
            }
            true
        } catch (_: Exception) {
            false
        } finally {
            activeConnection.compareAndSet(conn, null)
            conn?.disconnect()
        }
    }

    private fun syncSummaryThrottled(normalizedUrl: String, force: Boolean): Long {
        if (!running.get() && !force) return 0L
        val result = SummaryClient.fetch(normalizedUrl)
        val now = System.currentTimeMillis()
        SwipedeckNotifications.processSummaryAndNotify(applicationContext, result, now)
        if (result is SummaryFetchResult.Success) {
            val count = result.payload.pendingCount
            val label = if (count > 0) "接続中 — 確認待ち $count 件" else "接続中 — 確認待ちなし"
            updateForegroundStatus(label)
        }
        return now
    }

    companion object {
        private const val ACTION_STOP = "com.ximanuki.swipedeck.ACTION_STOP_LIVE_MONITOR"
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 75_000
        private const val INITIAL_BACKOFF_MS = 2_000L
        private const val MAX_BACKOFF_MS = 60_000L
        private const val STABLE_CONNECTION_MS = 15_000L
        private const val EVENT_SYNC_DEBOUNCE_MS = 1_500L

        fun start(context: Context) {
            val intent = Intent(context, LiveMonitorService::class.java)
            runCatching {
                ContextCompat.startForegroundService(context, intent)
            }
        }

        fun stop(context: Context) {
            runCatching {
                context.stopService(Intent(context, LiveMonitorService::class.java))
            }
        }
    }
}
