package com.ximanuki.swipedeck

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UpdatePolicyTest {
    private val guard = UpdateUrlGuard.from("https://deck.test:9443/")!!
    private val bytes = byteArrayOf(0x50, 0x4b, 3, 4, 5, 6, 7)
    private val pin = ApkVerifier.digest(bytes)
    private fun json() = JSONObject().put("versionCode", 8).put("versionName", "0.7")
        .put("applicationId", BuildConfig.APPLICATION_ID).put("sizeBytes", bytes.size)
        .put("sha256", pin).put("releaseNotes", "One\nTwo").put("apkUrl", "/api/android/apk/8")

    @Test fun exactHttpsOriginsAndCanonicalPathOnly() {
        assertTrue(guard.accepts("https://DECK.test:9443/"))
        assertTrue(UpdateUrlGuard.from("https://deck.test/")!!.accepts("https://deck.test:443"))
        for (invalid in listOf("http://localhost", "https://a@deck.test", "https://deck.test/sub",
            "https://deck.test?x", "https://deck.test/#fragment", "file:///tmp/a")) {
            assertNull(UpdateUrlGuard.from(invalid))
        }
        for (other in listOf("https://deck.test", "https://other:9443", "https://x@deck.test:9443", "http://deck.test:9443")) {
            assertFalse(guard.accepts(other))
        }
        val path = "/api/android/apk/8"
        assertEquals("https://deck.test:9443$path", guard.apk(8, path).toString())
        for (bad in listOf("https://deck.test:9443$path", "//other$path", "$path?", "$path#",
            "$path/../8", "$path%2f", "${path}0", "/api/android/apk/08")) {
            assertThrows(IllegalArgumentException::class.java) { guard.apk(8, bad) }
        }
    }

    @Test fun onlySingleSessionCookie() {
        assertEquals("swipedeck_session=a_B-2", UpdateUrlGuard.session("other=x; swipedeck_session=a_B-2; more=y"))
        for (value in listOf(null, "a=1", "swipedeck_session=bad\nX", "swipedeck_session=a; swipedeck_session=b")) {
            assertNull(UpdateUrlGuard.session(value))
        }
    }

    @Test fun strictMetadataAndVersionFloor() {
        val release = ApkVerifier.metadata(json(), guard)
        assertTrue(release.newerThan(7, 6))
        assertFalse(release.newerThan(8, 6))
        assertFalse(release.newerThan(6, 8))
        for ((field, bad) in listOf("versionCode" to 0, "versionCode" to 1.5, "versionCode" to "8",
            "sizeBytes" to -1, "versionName" to "", "releaseNotes" to 7, "sha256" to pin.uppercase(),
            "sha256" to "0", "applicationId" to "other", "apkUrl" to "/api/android/apk/7")) {
            assertThrows(Exception::class.java) { ApkVerifier.metadata(json().put(field, bad), guard) }
        }
    }

    @Test fun lengthMagicAndStreamingDigest() {
        val release = ApkVerifier.metadata(json(), guard)
        val out = ByteArrayOutputStream()
        ApkVerifier.copyVerified(bytes.inputStream(), out, release) {}
        assertArrayEquals(bytes, out.toByteArray())
        for (bad in listOf(bytes + 1, bytes.copyOf(5), bytes.reversedArray(), bytes.clone().apply { this[6] = 0 })) {
            val sink = ByteArrayOutputStream()
            assertThrows(IllegalArgumentException::class.java) {
                val expected = if (bad[0] != bytes[0]) release.copy(hash = ApkVerifier.digest(bad)) else release
                ApkVerifier.copyVerified(bad.inputStream(), sink, expected) {}
            }
            assertTrue(sink.size() <= release.size)
        }
    }

    @Test fun singlePinnedSignerRequiredOnBothSides() {
        val expected = listOf(pin)
        ApkVerifier.checkSigners(expected, expected, pin)
        for (invalid in listOf(emptyList(), listOf("0".repeat(64)), expected + pin)) {
            assertThrows(IllegalArgumentException::class.java) { ApkVerifier.checkSigners(expected, invalid, pin) }
            assertThrows(IllegalArgumentException::class.java) { ApkVerifier.checkSigners(invalid, expected, pin) }
        }
        assertThrows(IllegalArgumentException::class.java) { ApkVerifier.checkSigners(expected, expected, "") }
    }

    @Test fun dismissalAndBackoffArePerOriginAndInstalledVersion() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("store-test", Context.MODE_PRIVATE)
        val store = UpdateStore(prefs, guard.origin, 7)
        store.dismiss(8)
        assertTrue(UpdateStore(prefs, guard.origin, 7).dismissed(8))
        assertFalse(store.dismissed(9))
        assertFalse(UpdateStore(prefs, guard.origin, 8).dismissed(8))
        assertFalse(UpdateStore(prefs, "https://other", 7).dismissed(8))
        assertTrue(store.due(0))
        store.checked(0, false)
        assertFalse(store.due(59_999))
        assertTrue(store.due(60_000))
        store.checked(60_000, false)
        assertFalse(store.due(179_999))
        store.checked(180_000, true)
        assertFalse(store.due(180_000 + TimeUnit.DAYS.toMillis(1) - 1))
        assertTrue(store.due(180_000 + TimeUnit.DAYS.toMillis(1)))
    }

    @Test fun installPermissionAndPathsFollowBuildGate() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val permissions = context.packageManager.getPackageInfo(context.packageName,
            android.content.pm.PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        val xml = context.resources.getXml(R.xml.file_paths)
        val paths = mutableListOf<String>()
        xml.use {
            while (it.next() != org.xmlpull.v1.XmlPullParser.END_DOCUMENT) {
                if (it.eventType == org.xmlpull.v1.XmlPullParser.START_TAG && it.name == "cache-path")
                    paths += it.getAttributeValue(null, "path")
            }
        }
        assertTrue("shared_media/" in paths)
        assertEquals(BuildConfig.SWIPEDECK_SELF_UPDATE, "updates/" in paths)
        assertEquals(BuildConfig.SWIPEDECK_SELF_UPDATE, "android.permission.REQUEST_INSTALL_PACKAGES" in permissions)
        val pin = BuildConfig.SWIPEDECK_UPDATE_CERT_SHA256
        if (BuildConfig.SWIPEDECK_SELF_UPDATE) assertTrue(pin.matches(Regex("[0-9a-f]{64}")))
        else assertTrue(pin.isEmpty())
    }
}
