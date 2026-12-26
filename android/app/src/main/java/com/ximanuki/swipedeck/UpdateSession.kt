package com.ximanuki.swipedeck

import android.content.Context
import android.webkit.WebView

internal interface UpdateSession {
    fun resume()
    fun close()
}

internal interface UpdateProvider {
    fun startup(context: Context)
    fun attach(
        activity: MainActivity,
        view: WebView,
        server: String,
        current: () -> Boolean,
        foreground: () -> Boolean,
    ): UpdateSession?
}
