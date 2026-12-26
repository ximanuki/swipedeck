package com.ximanuki.swipedeck

import android.content.Context
import android.webkit.WebView

internal object UpdateDistribution : UpdateProvider {
    override fun startup(context: Context) = Unit
    override fun attach(
        activity: MainActivity,
        view: WebView,
        server: String,
        current: () -> Boolean,
        foreground: () -> Boolean,
    ): UpdateSession? = null
}
