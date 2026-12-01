import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Watch packet v1 (docs/13-GESTURE.md, Contract B) as plain Kotlin on the JVM: no Android here.

plugins {
    id("org.jetbrains.kotlin.jvm")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    // kotlin.test on JUnit 4. The tests use only kotlin.test, so the runner is this one line.
    testImplementation(kotlin("test-junit"))
}

val vectorsFile = rootProject.layout.projectDirectory.file("vectors/packets-v1.json")

tasks.test {
    useJUnit()
    // VectorsTest compares the file on disk with what the generator prints, byte for byte.
    systemProperty("skw.vectors", vectorsFile.asFile.absolutePath)
    inputs.file(vectorsFile)
    testLogging {
        events("passed", "failed", "skipped")
    }
}

tasks.register<JavaExec>("generateVectors") {
    group = "verification"
    description = "Rewrites watch/vectors/packets-v1.json from the codec. The Python daemon's tests read that file."
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("co.goob.skynet.watch.protocol.Vectors")
    args(vectorsFile.asFile.absolutePath)
}
