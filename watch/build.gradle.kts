// Versions, chosen 2026-11-29:
// - Android Gradle plugin 9.5.1: the current stable line (9.5.0, October 2026, with its 9.5.1 patch).
//   Its minimum and default Gradle is 9.6.0, which is what gradle/wrapper pins. Needs JDK 17+; this
//   project is built with JDK 21 (Android Studio's jbr).
// - Kotlin 2.4.21: the current stable. :streamer uses AGP's built-in Kotlin (no kotlin-android
//   plugin, which AGP 9 refuses); declaring the JVM plugin here is what sets the Kotlin version for
//   both modules.
plugins {
    id("com.android.application") version "9.5.1" apply false
    id("org.jetbrains.kotlin.jvm") version "2.4.21" apply false
}
