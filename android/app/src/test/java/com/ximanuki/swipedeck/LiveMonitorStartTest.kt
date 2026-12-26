package com.ximanuki.swipedeck

import android.app.Application
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowService
import java.io.File

/**
 * #542: Android 15 crashes an app whose data sync service is started at boot, or runs for more than
 * 6 hours a day. The live monitor is a `specialUse` service, and one that may not run gives up quietly.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LiveMonitorStartTest {

    private lateinit var app: Application

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        runCatching { WorkManager.initialize(app, Configuration.Builder().setExecutor { it.run() }.build()) }
        WorkManager.getInstance(app).cancelAllWork().result.get()
        WorkManager.getInstance(app).pruneWork().result.get()
    }

    private fun checksAtOnce() =
        WorkManager.getInstance(app).getWorkInfosForUniqueWork(PendingCheckWorker.UNIQUE_IMMEDIATE_WORK).get().size

    @Test
    fun theServiceIsDeclaredForSpecialUse() {
        val component = ComponentName(app, LiveMonitorService::class.java)
        val declared = app.packageManager.getServiceInfo(component, 0).foregroundServiceType
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, declared)

        val permissions = app.packageManager
            .getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions!!.toList()
        assertTrue("android.permission.FOREGROUND_SERVICE_SPECIAL_USE" in permissions)
        assertFalse("android.permission.FOREGROUND_SERVICE_DATA_SYNC" in permissions)

        // Robolectric does not read `<property>`, so the manifest itself is read.
        val service = File("src/main/AndroidManifest.xml").readText()
            .substringAfter("android:name=\".LiveMonitorService\"").substringBefore("</service>")
        assertTrue(service, "android:name=\"android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE\"" in service)
        assertTrue("it says what the use is", "the user's own server" in service)
    }

    @Test
    fun theTypeAskedForAtRunTimeIsSpecialUseFromAndroid14() {
        val service = Robolectric.buildService(LiveMonitorService::class.java).create().get()
        service.onStartCommand(Intent(), 0, 1)
        val type = ShadowService::class.java.getDeclaredField("foregroundServiceType")
            .apply { isAccessible = true }.getInt(shadowOf(service))
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, type)
    }

    @Test
    fun aRefusedForegroundStartEndsTheMonitorWithoutACrashAndChecksOnce() {
        val service = Robolectric.buildService(LiveMonitorService::class.java).create().get()
        shadowOf(service).setThrowInStartForeground(IllegalStateException("not allowed to start"))

        assertEquals(Service.START_NOT_STICKY, service.onStartCommand(Intent(), 0, 1))
        assertTrue(shadowOf(service).isStoppedBySelf)
        assertEquals(1, checksAtOnce())
    }

    @Test
    fun aRefusedStartOfTheServiceChecksOnceToo() {
        val refusing = object : ContextWrapper(app) {
            override fun startForegroundService(service: Intent): ComponentName =
                throw IllegalStateException("not allowed to start")
        }
        LiveMonitorService.start(refusing as Context)
        assertEquals(1, checksAtOnce())
    }

    @Test
    @Config(sdk = [35])
    fun theSystemsTimeLimitStopsTheService() {
        val service = Robolectric.buildService(LiveMonitorService::class.java).create().get()
        service.onTimeout(1, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        assertTrue(shadowOf(service).isStoppedBySelf)
    }

    @Test
    fun noDataSyncIsLeftInTheAppsCode() {
        val left = File("src/main").walk().filter { it.isFile && it.extension in setOf("kt", "xml") }
            .filter { file -> file.readText().let { "dataSync" in it || "DATA_SYNC" in it } }
            .map { it.name }.toList()
        assertEquals(emptyList<String>(), left)
    }
}
