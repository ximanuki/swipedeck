package com.ximanuki.swipedeck

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import org.xmlpull.v1.XmlPullParser
import java.io.File

internal const val APK_MIME = "application/vnd.android.package-archive"

@Suppress("DEPRECATION")
internal class UpdateInstaller(
    private val context: Context,
    private val pin: String = BuildConfig.SWIPEDECK_UPDATE_CERT_SHA256,
) {
    private val pm = context.packageManager
    private val id = BuildConfig.APPLICATION_ID
    // Some framework releases collect archive certificates only for the legacy flag.
    // Still require SigningInfo for verification on every API that supports it.
    internal val flags = if (Build.VERSION.SDK_INT >= 28) {
        PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
    } else PackageManager.GET_SIGNATURES

    private val installed get() = if (Build.VERSION.SDK_INT >= 33) {
        pm.getPackageInfo(id, PackageManager.PackageInfoFlags.of(flags.toLong()))
    } else pm.getPackageInfo(id, flags)
    val version get() = installed.code()
    val permitted get() = runCatching { pm.canRequestPackageInstalls() }.getOrDefault(false)
    val permissionIntent get() = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:$id".toUri())

    private fun PackageInfo.code() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

    private fun PackageInfo.certificates(): List<String> {
        val current = if (Build.VERSION.SDK_INT >= 28) {
            val info = requireNotNull(signingInfo)
            require(!info.hasMultipleSigners() && !info.hasPastSigningCertificates())
            info.apkContentsSigners
        } else signatures
        return requireNotNull(current).map { ApkVerifier.digest(it.toByteArray()) }
    }

    private fun view(uri: Uri) = Intent(Intent.ACTION_VIEW).setDataAndType(uri, APK_MIME)

    private fun systemHandler(intent: Intent): String? {
        val matches = pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY or PackageManager.MATCH_SYSTEM_ONLY)
        return matches.map { it.activityInfo.packageName }.firstOrNull {
            intent.action != Intent.ACTION_VIEW ||
                pm.checkPermission(android.Manifest.permission.INSTALL_PACKAGES, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    fun supported(): Boolean = runCatching {
        val users = context.getSystemService(UserManager::class.java)
        if (users.hasUserRestriction(UserManager.DISALLOW_INSTALL_APPS) ||
            users.hasUserRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES) ||
            (Build.VERSION.SDK_INT >= 29 && users.hasUserRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY))
        ) return false
        val certs = installed.certificates()
        ApkVerifier.checkSigners(certs, certs, pin)
        systemHandler(view("content://$id.fileprovider/candidate.apk".toUri())) != null &&
            (permitted || systemHandler(permissionIntent) != null)
    }.getOrDefault(false)

    fun verify(file: File, release: Release) {
        val apk = requireNotNull(
            if (Build.VERSION.SDK_INT >= 33)
                pm.getPackageArchiveInfo(file.absolutePath, PackageManager.PackageInfoFlags.of(flags.toLong()))
            else pm.getPackageArchiveInfo(file.absolutePath, flags),
        )
        val local = installed
        require(apk.packageName == id && apk.code() == release.code && apk.versionName == release.name)
        require(release.newerThan(local.code()) && apk.splitNames.isNullOrEmpty())
        ApkVerifier.checkSigners(local.certificates(), apk.certificates(), pin)
        val app = requireNotNull(apk.applicationInfo)
        require(app.minSdkVersion <= Build.VERSION.SDK_INT && app.splitSourceDirs.isNullOrEmpty())
        // A base archive can require splits even if PackageInfo lists none in the single file.
        app.sourceDir = file.absolutePath
        app.publicSourceDir = file.absolutePath
        pm.getResourcesForApplication(app).assets.openXmlResourceParser("AndroidManifest.xml").use { xml ->
            val android = "http://schemas.android.com/apk/res/android"
            while (xml.next() != XmlPullParser.END_DOCUMENT) {
                if (xml.eventType != XmlPullParser.START_TAG) continue
                when (xml.name) {
                    "manifest" -> {
                        require(xml.getAttributeValue(null, "split").isNullOrEmpty())
                        require(xml.getAttributeValue(android, "requiredSplitTypes").isNullOrEmpty())
                    }
                    "application" -> require(!xml.getAttributeBooleanValue(android, "isSplitRequired", false))
                    "uses-split" -> error("Split package")
                }
            }
        }
    }

    fun requestPermission() {
        context.startActivity(permissionIntent.setPackage(requireNotNull(systemHandler(permissionIntent))))
    }

    fun launch(file: File) {
        require(supported() && permitted)
        val uri = FileProvider.getUriForFile(context, "$id.fileprovider", file)
        val intent = view(uri)
        intent.setPackage(requireNotNull(systemHandler(intent)))
        intent.clipData = ClipData.newRawUri("APK", uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(intent)
    }
}
