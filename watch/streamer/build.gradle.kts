// The Wear OS app. Kotlin comes from AGP 9's built-in support: no kotlin-android plugin, and the
// Kotlin JVM target follows compileOptions.targetCompatibility below.
//
// It depends on nothing but :protocol and the Android framework: no AndroidX, no Compose, no Play
// services. That is deliberate. It keeps the APK small and is what lets
// tools/watch/build-direct.mjs build the same sources with no Gradle and no network.

plugins {
    id("com.android.application")
}

fun prop(name: String): String = providers.gradleProperty(name).get()

// The debug key tools/watch/build-direct.mjs creates and signs with, outside the repo. When it
// exists this build signs with it too, so an APK from either build can update an APK from the
// other. When it does not, AGP's own debug key (~/.android/debug.keystore) is used as usual.
val sharedDebugKeystore: File? =
    (System.getenv("SKYNET_WATCH_KEYSTORE") ?: System.getenv("LOCALAPPDATA")?.let { "$it/SkynetOS/android/debug.keystore" })
        ?.let { File(it) }
        ?.takeIf { it.isFile }

android {
    namespace = prop("skw.applicationId")
    compileSdk = prop("skw.compileSdk").toInt()
    // The build-tools already installed on the build machine; AGP would otherwise fetch its own default.
    buildToolsVersion = prop("skw.buildTools")

    defaultConfig {
        applicationId = prop("skw.applicationId")
        minSdk = prop("skw.minSdk").toInt()
        targetSdk = prop("skw.targetSdk").toInt()
        versionCode = prop("skw.versionCode").toInt()
        versionName = prop("skw.versionName")
    }

    signingConfigs {
        getByName("debug") {
            if (sharedDebugKeystore != null) {
                storeFile = sharedDebugKeystore
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        // Only the debug build is used: the app is sideloaded over adb, never published.
        release {
            isMinifyEnabled = false
        }
    }
}

dependencies {
    implementation(project(":protocol"))
}
