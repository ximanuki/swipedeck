package com.ximanuki.swipedeck

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

/**
 * Smoked Slate home-screen App Widget displaying pending SWIPEDECK card count, Signal Red unread
 * indicator dot (only when pendingCount > 0), top card summary, last updated time, and manual refresh.
 */
class SwipedeckWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        for (appWidgetId in appWidgetIds) {
            updateSingleWidget(context, appWidgetManager, appWidgetId)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_WIDGET_REFRESH) {
            val serverUrl = ServerConfigStore(context).getEffectiveUrl()
            if (serverUrl != null) {
                PendingCheckWorker.enqueueImmediate(context)
            }
            updateAllWidgets(context)
        }
    }

    companion object {
        const val ACTION_WIDGET_REFRESH = "com.ximanuki.swipedeck.ACTION_WIDGET_REFRESH"

        fun updateAllWidgets(context: Context) {
            val appContext = context.applicationContext
            val manager = AppWidgetManager.getInstance(appContext) ?: return
            val component = ComponentName(appContext, SwipedeckWidgetProvider::class.java)
            val ids = manager.getAppWidgetIds(component)
            if (ids.isEmpty()) return
            for (id in ids) {
                updateSingleWidget(appContext, manager, id)
            }
        }

        fun buildRemoteViews(context: Context, state: WidgetDisplayState): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_swipedeck)

            views.setImageViewResource(
                R.id.widget_status_dot,
                if (state.hasPending) R.drawable.widget_dot_pending else R.drawable.widget_dot_idle,
            )
            views.setTextViewText(R.id.widget_count, state.countText)
            views.setTextViewText(R.id.widget_caption, state.statusCaption)
            views.setTextViewText(R.id.widget_headline, state.headline)
            views.setTextViewText(R.id.widget_subline, state.subline)
            views.setTextViewText(R.id.widget_updated, state.updatedLabel)

            val launchIntent = SwipedeckNotifications.createLaunchPendingIntent(
                context = context,
                requestCode = 201,
            )
            views.setOnClickPendingIntent(R.id.widget_root, launchIntent)

            val refreshIntent = Intent(context, SwipedeckWidgetProvider::class.java).apply {
                action = ACTION_WIDGET_REFRESH
            }
            val refreshPendingIntent = PendingIntent.getBroadcast(
                context,
                202,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_refresh_btn, refreshPendingIntent)

            return views
        }

        private fun updateSingleWidget(
            context: Context,
            manager: AppWidgetManager,
            appWidgetId: Int,
        ) {
            val serverUrl = ServerConfigStore(context).getEffectiveUrl()
            val prefs = NotificationPrefsStore(context)
            val state = WidgetStateFormatter.format(
                payload = prefs.getLastSummaryPayload(),
                lastUpdatedAtMs = prefs.getLastUpdatedAt(),
                hasServerConfigured = serverUrl != null,
            )
            val views = buildRemoteViews(context, state)
            manager.updateAppWidget(appWidgetId, views)
        }
    }
}
