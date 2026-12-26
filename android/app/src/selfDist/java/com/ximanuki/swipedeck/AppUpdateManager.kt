package com.ximanuki.swipedeck

import android.app.AlertDialog
import android.webkit.WebView
import androidx.core.content.edit
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/** One session per configured deck connection. Only native dialogs can start a download. */
internal class AppUpdateManager(
    private val activity: MainActivity,
    private val view: WebView,
    private val guard: UpdateUrlGuard,
    private val current: () -> Boolean,
    private val foreground: () -> Boolean,
) : UpdateSession {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val installer = UpdateInstaller(activity)
    private val client = UpdateClient(guard)
    private val prefs = UpdateDistribution.prefs(activity)
    private val store = UpdateStore(prefs, guard.origin, BuildConfig.VERSION_CODE.toLong())
    private val bridge = "SwipedeckUpdate"
    private var reply: JavaScriptReplyProxy? = null
    private var release: Release? = null
    private var phase = "current"
    private var percent = 0
    private var job: Job? = null
    private var daily: Job? = null
    private var dialog: AlertDialog? = null
    private var pendingPermission: File? = null
    private var handedOff: File? = null

    fun bind() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(view, bridge, setOf(guard.origin)) { owner, message, source, main, proxy ->
            if (!main || owner !== view || !current() || !guard.accepts(source.toString()) ||
                message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            reply = proxy
            when (message.data) {
                "state" -> {
                    publish()
                    automatic()
                }
                "settings" -> if (release == null) check(false) else publish()
                "check" -> check(true)
                "confirm", "confirmLater", "confirmCancel" -> confirm(message.data!!)
            }
        }
    }

    private fun publish() {
        if (!current()) return
        val state = JSONObject().put("supported", release != null)
        release?.let {
            state.put("current", BuildConfig.VERSION_NAME).put("name", it.name)
                .put("size", it.size).put("notes", it.notes).put("phase", phase).put("percent", percent)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            runCatching { reply?.postMessage(state.toString()) }
        }
    }

    private fun automatic() {
        if (reply != null && foreground() && store.due(System.currentTimeMillis())) check(false)
    }

    private fun check(manual: Boolean) {
        if (!current() || !foreground() || job?.isActive == true || pendingPermission != null ||
            handedOff != null || dialog != null) return
        if (manual) {
            phase = "checking"
            publish()
        }
        job = scope.launch {
            try {
                val supported = withContext(Dispatchers.IO) { installer.supported() }
                if (!supported) {
                    release = null
                    return@launch
                }
                val remote = client.release()
                if (!current()) return@launch
                store.checked(System.currentTimeMillis(), true)
                daily?.cancel()
                daily = scope.launch {
                    delay(java.util.concurrent.TimeUnit.DAYS.toMillis(1))
                    automatic()
                }
                release = remote
                phase = when {
                    !remote.newerThan(installer.version) -> if (manual) "current" else "idle"
                    !manual && store.dismissed(remote.code) -> "idle"
                    else -> "available"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                release = null
                store.checked(System.currentTimeMillis(), false)
            } finally {
                publish()
            }
        }
    }

    private fun confirm(action: String) {
        val remote = release ?: return
        if (!foreground() || dialog != null) return
        if (job?.isActive == true && action != "confirmCancel") return
        val builder = AlertDialog.Builder(activity)
            .setTitle("SwipeDeck v${remote.name}")
            .setNegativeButton("戻る", null)
            .setOnDismissListener { dialog = null }
        when (action) {
            "confirmCancel" -> {
                if (phase != "downloading") return
                builder.setMessage("ダウンロードを中止しますか？").setPositiveButton("中止") { _, _ ->
                    if (current() && phase == "downloading") {
                        job?.cancel()
                        client.abort()
                    }
                }
            }
            "confirmLater" -> {
                if (phase !in actionable) return
                builder.setMessage("この版の更新案内を非表示にしますか？").setPositiveButton("あとで") { _, _ ->
                    if (current() && foreground()) {
                        store.dismiss(remote.code)
                        phase = "idle"
                        publish()
                    }
                }
            }
            else -> {
                if (phase !in actionable) return
                builder.setMessage("${guard.origin}\n${remote.size} bytes\n\n${remote.notes}")
                    .setPositiveButton("更新する") { _, _ ->
                        dialog = null
                        if (current() && foreground() && job?.isActive != true) install(remote)
                    }
            }
        }
        dialog = builder.show()
    }

    private suspend fun safeToLeave(): Boolean {
        if (!current() || !foreground() || dialog != null) return false
        val safe = withTimeoutOrNull(2_000) {
            suspendCancellableCoroutine { continuation ->
                view.evaluateJavascript("window.__swipedeckHasUnsavedInput?.()") { value ->
                    if (continuation.isActive) continuation.resume(value == "false")
                }
            }
        }
        return safe == true && current() && foreground() && dialog == null
    }

    private fun install(remote: Release, returning: File? = null) {
        phase = "downloading"
        percent = if (returning == null) 0 else 100
        publish()
        job = scope.launch {
            var temp: File? = null
            var verified = returning
            try {
                if (!safeToLeave()) {
                    phase = "deferred"
                    return@launch
                }
                require(remote == client.release() && remote.newerThan(installer.version))
                if (returning == null) {
                    val dir = UpdateDistribution.staging(activity).apply { mkdirs() }
                    val part = File.createTempFile("candidate", ".apk", dir)
                    temp = part
                    client.download(remote, part) { progress ->
                        scope.launch {
                            if (phase == "downloading") {
                                percent = progress
                                publish()
                            }
                        }
                    }
                    withContext(Dispatchers.IO) { installer.verify(part, remote) }
                    val destination = File(UpdateDistribution.verified(activity).apply { mkdirs() }, part.name)
                    Files.move(part.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE)
                    verified = destination
                } else {
                    withContext(Dispatchers.IO) {
                        returning.inputStream().use { ApkVerifier.copyVerified(it, sink, remote) {} }
                        installer.verify(returning, remote)
                    }
                }
                require(remote == client.release() && installer.supported())
                if (!safeToLeave()) {
                    phase = "deferred"
                    return@launch
                }
                if (!installer.permitted) {
                    require(returning == null)
                    installer.requestPermission()
                    pendingPermission = verified
                    phase = "permission"
                } else {
                    require(remote.newerThan(installer.version))
                    prefs.edit { putLong("expected", remote.code) }
                    installer.launch(requireNotNull(verified))
                    handedOff = verified
                    phase = "installing"
                }
            } catch (e: CancellationException) {
                phase = "available"
                throw e
            } catch (e: Exception) {
                if (e is UpdateClient.Status && e.code == 404) release = null
                prefs.edit { remove("expected") }
                phase = "failed"
            } finally {
                temp?.delete()
                verified?.takeUnless { it == pendingPermission || it == handedOff }?.let {
                    UpdateDistribution.discard(activity, it)
                }
                publish()
            }
        }
    }

    override fun resume() {
        handedOff?.let {
            handedOff = null
            UpdateDistribution.discard(activity, it)
            val installed = installer.version
            if (release?.code != installed) prefs.edit { remove("expected") }
            phase = if (release?.newerThan(installed) == true) "available" else "idle"
            publish()
            return
        }
        pendingPermission?.let { file ->
            pendingPermission = null
            val remote = release
            if (current() && foreground() && installer.permitted && remote != null) install(remote, file)
            else {
                UpdateDistribution.discard(activity, file)
                phase = "available"
                publish()
            }
            return
        }
        automatic()
    }

    override fun close() {
        scope.cancel()
        client.abort()
        dialog?.dismiss()
        pendingPermission?.let { UpdateDistribution.discard(activity, it) }
        reply = null
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(view, bridge)
        }
    }

    private companion object {
        val actionable = setOf("available", "deferred", "failed")
        val sink = object : OutputStream() {
            override fun write(b: Int) = Unit
            override fun write(b: ByteArray, off: Int, len: Int) = Unit
        }
    }
}
