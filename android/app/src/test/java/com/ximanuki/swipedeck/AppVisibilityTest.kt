package com.ximanuki.swipedeck

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Truth-table verification of foreground interactive visibility across resumed, screen, and keyguard states. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppVisibilityTest {

    private lateinit var app: Application

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        AppVisibility.resetForTests()
    }

    @After
    fun tearDown() {
        AppVisibility.resetForTests()
    }

    @Test
    fun evaluatesAllEightCombinationsOfResumedInteractiveAndKeyguardStates() {
        for (resumed in listOf(false, true)) {
            for (interactive in listOf(false, true)) {
                for (locked in listOf(false, true)) {
                    AppVisibility.resumed = resumed
                    AppVisibility.screenStateOverride = {
                        AppVisibility.ScreenState(interactive = interactive, keyguardLocked = locked)
                    }
                    val expectedDevice = interactive && !locked
                    val expectedForeground = resumed && interactive && !locked
                    assertEquals(
                        "device(interactive=$interactive, locked=$locked)",
                        expectedDevice,
                        AppVisibility.isDeviceInteractiveAndUnlocked(app),
                    )
                    assertEquals(
                        "foreground(resumed=$resumed, interactive=$interactive, locked=$locked)",
                        expectedForeground,
                        AppVisibility.isForegroundInteractive(app),
                    )
                }
            }
        }
    }
}
