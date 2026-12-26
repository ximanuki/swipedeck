package com.ximanuki.swipedeck

import android.content.Context
import android.content.Intent
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.content.edit
import androidx.webkit.WebViewFeature
import java.io.File
import java.util.Locale

internal object UpdateDistribution : UpdateProvider {
    fun japanese(context: Context) = ServerConfigStore(context).lastLanguage(Locale.getDefault().language) == "ja"

    fun prefs(context: Context) = context.getSharedPreferences("self-dist", Context.MODE_PRIVATE)
    fun staging(context: Context) = File(context.cacheDir, "update-staging")
    fun verified(context: Context) = File(context.cacheDir, "updates")

    fun discard(context: Context, file: File) {
        runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            context.revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        file.delete()
    }

    override fun startup(context: Context) {
        staging(context).listFiles()?.forEach { it.delete() }
        verified(context).listFiles()?.forEach { discard(context, it) }
        val state = prefs(context)
        val expected = state.getLong("expected", 0)
        if (expected > 0 && UpdateInstaller(context).version == expected) {
            state.edit { remove("expected").putLong("completed", expected) }
        }
    }

    override fun attach(
        activity: MainActivity,
        view: WebView,
        server: String,
        current: () -> Boolean,
        foreground: () -> Boolean,
    ): UpdateSession? {
        val state = prefs(activity)
        if (state.getLong("completed", 0) == BuildConfig.VERSION_CODE.toLong()) {
            state.edit { remove("completed") }
            val message = if (japanese(activity)) "更新しました" else "Updated to"
            Toast.makeText(activity, "$message v${BuildConfig.VERSION_NAME}", Toast.LENGTH_LONG).show()
        }
        val guard = UpdateUrlGuard.from(server) ?: return null
        if (!BuildConfig.SWIPEDECK_SELF_UPDATE || BuildConfig.SWIPEDECK_UPDATE_CERT_SHA256.isEmpty() ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return null
        return runCatching {
            AppUpdateManager(activity, view, guard, current, foreground).also { it.bind() }
        }.getOrNull()
    }
}
