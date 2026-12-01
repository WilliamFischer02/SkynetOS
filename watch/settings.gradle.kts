// The watch streamer: a Wear OS app (:streamer) and the wire format it speaks (:protocol, plain
// Kotlin with no Android in it, so its tests run on a desk).
//
// UNVERIFIED AS A GRADLE BUILD when this was written (2026-11-29): the session that wrote it could
// not reach Maven Central or Google's Maven repository. See watch/README.md, "What is verified".

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "skynet-watch"
include(":protocol")
include(":streamer")
