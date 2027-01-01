plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

fun escapeBuildConfigString(value: String): String {
    val escaped = value
        .replace("\\", "\\\\")
        .replace("\"", "\\\"")
        .replace("\r", "")
        .replace("\n", "")
    return "\"$escaped\""
}

val selfUpdate = providers.gradleProperty("swipedeckSelfUpdate").orNull == "true"
val updatePin = providers.gradleProperty("swipedeckUpdateCertSha256").orNull.orEmpty()
require(!selfUpdate || updatePin.isNotEmpty()) {
    "swipedeckSelfUpdate=true requires -PswipedeckUpdateCertSha256=<64 lowercase hex characters>"
}
require(updatePin.isEmpty() || updatePin.matches(Regex("[0-9a-f]{64}"))) {
    "swipedeckUpdateCertSha256 must be lowercase SHA-256 hex"
}

android {
    sourceSets {
        getByName("main").kotlin.directories.add(if (selfUpdate) "src/selfDist/java" else "src/oss/java")
        // Exercise the same policy tests in OSS without packaging updater code there.
        getByName(if (selfUpdate) "main" else "test").kotlin.directories.add("src/updateCore/java")
        if (selfUpdate) {
            getByName("test").kotlin.directories.add("src/selfDistTest/java")
            // Overlay main's paths resource without changing variant names.
            listOf("debug", "release").forEach { name ->
                getByName(name) {
                    manifest.srcFile("src/selfDist/AndroidManifest.xml")
                    res.directories.add("src/selfDist/res")
                }
            }
        }
    }

    namespace = "com.ximanuki.swipedeck"
    compileSdk {
        version = release(36) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "com.ximanuki.swipedeck"
        minSdk = 26
        targetSdk = 36
        versionCode = providers.gradleProperty("versionCode").orNull?.toIntOrNull()?.takeIf { it > 0 } ?: 10
        versionName = providers.gradleProperty("versionName").orNull?.takeIf { it.isNotBlank() } ?: "0.6.4"

        buildConfigField("boolean", "SWIPEDECK_SELF_UPDATE", selfUpdate.toString())
        buildConfigField("String", "SWIPEDECK_UPDATE_CERT_SHA256", escapeBuildConfigString(if (selfUpdate) updatePin else ""))

        val defaultUrl = providers.gradleProperty("swipedeckDefaultUrl").orNull?.trim().orEmpty()
        buildConfigField("String", "DEFAULT_SERVER_URL", escapeBuildConfigString(defaultUrl))
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                test.systemProperty(
                    "shots.dir",
                    rootProject.layout.projectDirectory.dir("../.jade/android-shots").asFile.absolutePath,
                )
                test.systemProperty(
                    "shots.next.dir",
                    rootProject.layout.projectDirectory.dir("../.jade/android-next-shots").asFile.absolutePath,
                )
                test.systemProperty("robolectric.graphicsMode", "NATIVE")
                test.systemProperty("roborazzi.test.record", "true")
                test.maxHeapSize = "3g"
                test.testLogging {
                    events("passed", "failed", "skipped")
                    exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
                }
            }
        }
    }
}

dependencies {
    if (selfUpdate) implementation("androidx.webkit:webkit:1.14.0")
    implementation(platform(libs.compose.bom))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing.core)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)

    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.junit4)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
}
