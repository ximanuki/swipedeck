package com.ximanuki.swipedeck

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.content.pm.Signature
import android.content.pm.SigningInfo
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

@Suppress("DEPRECATION")
internal class InstallerFixture(val context: Context) {
    private val certificate = Signature(byteArrayOf(1, 2, 3))
    val installer = UpdateInstaller(context, ApkVerifier.digest(certificate.toByteArray()))
    val pm = shadowOf(context.packageManager)
    val id = context.packageName

    fun signer(cert: Signature = certificate) = SigningInfo().also {
        shadowOf(it).setSignatures(arrayOf(cert))
    }

    init {
        pm.getInternalMutablePackageInfo(id).apply {
            signatures = arrayOf(certificate)
            signingInfo = signer()
        }
        pm.setCanRequestPackageInstalls(true)
    }

    fun addSystemInstaller() {
        val target = "test.installer"
        val app = ApplicationInfo().apply {
            packageName = target
            flags = ApplicationInfo.FLAG_SYSTEM
            enabled = true
        }
        pm.installPackage(PackageInfo().apply {
            packageName = target
            applicationInfo = app
            requestedPermissions = arrayOf(android.Manifest.permission.INSTALL_PACKAGES)
            requestedPermissionsFlags = intArrayOf(PackageInfo.REQUESTED_PERMISSION_GRANTED)
        })
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse("content://$id.fileprovider/candidate.apk"), APK_MIME)
        pm.addResolveInfoForIntent(intent, ResolveInfo().apply {
            isDefault = true
            activityInfo = ActivityInfo().apply {
                name = "Installer"
                packageName = target
                applicationInfo = app
                enabled = true
                exported = true
            }
        })
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@Suppress("DEPRECATION")
class UpdateInstallerTest {
    @Test fun typedFlagsOnApi33AndLaterStillRejectAnUnreadableArchive() {
        val f = InstallerFixture(ApplicationProvider.getApplicationContext())
        assertEquals(PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES, f.installer.flags)
        val release = Release(f.installer.version + 1, "0.7", 8, "a".repeat(64), "", "/api/android/apk/8")
        assertThrows(IllegalArgumentException::class.java) {
            f.installer.verify(File(f.context.cacheDir, "missing.apk"), release)
        }
    }

    // Robolectric's setPackageArchiveInfo models the Int overload used on API 28–32.
    @Test @Config(sdk = [28, 29])
    fun archiveRequiresBothFlagsAndModernSigner() {
        val f = InstallerFixture(ApplicationProvider.getApplicationContext())
        val flags = PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
        assertEquals(flags, f.installer.flags)
        val file = File(f.context.cacheDir, "candidate.apk")
        val release = Release(f.installer.version + 1, "0.7", 8, "a".repeat(64), "", "/api/android/apk/8")
        val apk = PackageInfo().apply {
            packageName = f.id
            versionName = release.name
            longVersionCode = release.code
            applicationInfo = ApplicationInfo(f.context.applicationInfo)
            signingInfo = f.signer()
            signatures = arrayOf(Signature(byteArrayOf(1, 2, 3)))
        }
        f.pm.setPackageArchiveInfo(file.absolutePath, apk)
        f.installer.verify(file, release)
        apk.splitNames = arrayOf("split")
        assertThrows(IllegalArgumentException::class.java) { f.installer.verify(file, release) }
        apk.splitNames = emptyArray()
        apk.signingInfo = null
        assertThrows(IllegalArgumentException::class.java) { f.installer.verify(file, release) }
        apk.signingInfo = f.signer(Signature(byteArrayOf(4)))
        assertThrows(IllegalArgumentException::class.java) { f.installer.verify(file, release) }
    }

    @Test fun supportRequiresInstalledPinAndSystemInstaller() {
        val f = InstallerFixture(ApplicationProvider.getApplicationContext())
        assertFalse(f.installer.supported())
        f.addSystemInstaller()
        assertTrue(f.installer.supported())
        assertFalse(UpdateInstaller(f.context, "0".repeat(64)).supported())
    }
}
