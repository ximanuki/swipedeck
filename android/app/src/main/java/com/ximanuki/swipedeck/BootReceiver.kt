package com.ximanuki.swipedeck

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Restores periodic WorkManager checks, optional foreground live monitoring, and home-screen
 * widget state after device reboot or app update.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) {
            return
        }
        if (action == Intent.ACTION_MY_PACKAGE_REPLACED) UpdateDistribution.startup(context)
        SwipedeckNotifications.syncBackgroundMonitoring(context, triggerImmediateCheck = false)
        SwipedeckWidgetProvider.updateAllWidgets(context)
    }
}
