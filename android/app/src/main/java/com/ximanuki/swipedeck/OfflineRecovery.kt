package com.ximanuki.swipedeck

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import java.net.HttpURLConnection
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicReference

/** Main-thread owner of a failed page. Network changes can wake a sleeping retry. */
internal class OfflineRecovery(
    private val connectivity: ConnectivityManager?,
    private val recovered: () -> Unit,
    private val failed: (LoadFailure) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private val plan = RecoveryPlan()
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var task: Future<*>? = null
    private var connection = AtomicReference<HttpURLConnection?>()
    private var server: String? = null
    private val retry = Runnable { probe() }

    fun start(url: String, immediate: Boolean) {
        if (plan.running && url == server) return
        stop()
        server = url
        plan.start()
        val listener = object : ConnectivityManager.NetworkCallback() {
            // Registration itself reports the current network. Do not defeat backoff on each 5xx.
            private var known: Network? = runCatching { connectivity?.activeNetwork }.getOrNull()
            private var capabilities: NetworkCapabilities? = null
            override fun onAvailable(network: Network) {
                if (callback === this && network != known) probe()
                known = network
            }
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                if (callback === this && capabilities != null && caps != capabilities) probe()
                capabilities = caps
            }
            override fun onLost(network: Network) {
                if (callback === this && known == network) {
                    known = null
                    capabilities = null
                }
            }
        }
        callback = listener
        runCatching { connectivity?.registerDefaultNetworkCallback(listener, main) }
        if (immediate) probe() else schedule()
    }

    private fun schedule() {
        main.removeCallbacks(retry)
        main.postDelayed(retry, plan.nextDelay())
    }

    private fun probe() {
        val url = server ?: return
        val ticket = plan.begin() ?: return
        main.removeCallbacks(retry)
        val slot = AtomicReference<HttpURLConnection?>()
        connection = slot
        task = executor.submit {
            val result = HealthChecker.check(url) {
                slot.set(it)
                if (Thread.interrupted()) throw InterruptedException()
            }
            slot.set(null)
            main.post {
                if (!plan.complete(ticket)) return@post
                when {
                    result is HealthCheckResult.Healthy -> {
                        stop()
                        recovered()
                    }
                    result is HealthCheckResult.Unhealthy && !result.failure.transient -> {
                        stop()
                        failed(result.failure)
                    }
                    else -> schedule()
                }
            }
        }
    }

    fun stop(reset: Boolean = false) {
        plan.stop(reset)
        main.removeCallbacks(retry)
        callback?.let { runCatching { connectivity?.unregisterNetworkCallback(it) } }
        callback = null
        server = null
        task?.cancel(true)
        task = null
        connection.getAndSet(null)?.let { runCatching { it.disconnect() } }
    }

    fun destroy() {
        stop()
        executor.shutdownNow()
    }
}
