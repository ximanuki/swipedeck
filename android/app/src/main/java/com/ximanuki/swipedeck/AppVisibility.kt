package com.ximanuki.swipedeck

import android.app.KeyguardManager
import android.content.Context
import android.os.PowerManager

/**
 * Tracks whether `MainActivity` is actively resumed on an interactive, unlocked screen.
 *
 * Process-local by design: a cold background process launched by WorkManager or BootReceiver has
 * no visible activity and starts with `resumed == false`.
 */
object AppVisibility {

    internal data class ScreenState(
        val interactive: Boolean,
        val keyguardLocked: Boolean,
    )

    @Volatile
    var resumed: Boolean = false

    /** Test seam for deterministic screen-off and lock-screen states. */
    internal var screenStateOverride: ((Context) -> ScreenState)? = null

    internal fun resetForTests() {
        resumed = false
        screenStateOverride = null
    }

    fun isScreenInteractive(context: Context): Boolean {
        screenStateOverride?.let { return it(context).interactive }
        val power = context.getSystemService(PowerManager::class.java) ?: return true
        return runCatching { power.isInteractive }.getOrDefault(true)
    }

    fun isKeyguardLocked(context: Context): Boolean {
        screenStateOverride?.let { return it(context).keyguardLocked }
        val keyguard = context.getSystemService(KeyguardManager::class.java) ?: return false
        return runCatching { keyguard.isKeyguardLocked }.getOrDefault(false)
    }

    fun isDeviceInteractiveAndUnlocked(context: Context): Boolean =
        isScreenInteractive(context) && !isKeyguardLocked(context)

    fun isForegroundInteractive(context: Context): Boolean =
        resumed && isDeviceInteractiveAndUnlocked(context)
}
