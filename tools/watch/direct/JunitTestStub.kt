// A stand-in for JUnit 4's @Test, used ONLY by tools/watch/test-direct.mjs.
//
// The protocol tests are ordinary kotlin.test tests and run under JUnit through Gradle. The direct
// path exists for a machine that cannot reach Maven Central: it has the Kotlin compiler that ships
// inside Android Studio (and with it kotlin-test.jar) but no JUnit jar. kotlin-test-junit.jar
// declares `kotlin.test.Test` as an alias of `org.junit.Test`, so this one annotation is all the
// compiler needs, and DirectTestRunner.kt looks for it by reflection.
//
// This file is never on the Gradle build's source path.
package org.junit

@Retention(AnnotationRetention.RUNTIME)
@Target(AnnotationTarget.FUNCTION)
annotation class Test
