// Runs the protocol module's tests without JUnit: every public method marked @Test, on a fresh
// instance of each class named on the command line. Used ONLY by tools/watch/test-direct.mjs; see
// JunitTestStub.kt for why it exists. Exit code 0 only when every test passed.
package co.goob.skynet.watch.direct

import java.lang.reflect.InvocationTargetException
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    var passed = 0
    val failures = ArrayList<String>()
    for (name in args) {
        val cls = Class.forName(name)
        val tests = cls.declaredMethods
            .filter { it.isAnnotationPresent(org.junit.Test::class.java) && it.parameterCount == 0 }
            .sortedBy { it.name }
        if (tests.isEmpty()) failures.add("$name: no @Test methods found")
        for (m in tests) {
            val id = "${cls.simpleName}.${m.name}"
            try {
                m.invoke(cls.getDeclaredConstructor().newInstance())
                passed++
                println("  ok    $id")
            } catch (e: InvocationTargetException) {
                val cause = e.targetException
                failures.add("$id: $cause")
                println("  FAIL  $id")
                cause.printStackTrace(System.out)
            }
        }
    }
    println("tests: ${passed + failures.size}, passed: $passed, failed: ${failures.size}, classes: ${args.size}")
    for (f in failures) println("FAILED $f")
    exitProcess(if (failures.isEmpty() && passed > 0) 0 else 1)
}
