#!/usr/bin/env node
// Runs the watch protocol module's JVM tests WITHOUT Gradle, with what is already on this machine:
// the Kotlin compiler that ships inside Android Studio and Android Studio's JDK. No network.
//
//   node tools/watch/test-direct.mjs            compile and run every test
//   node tools/watch/test-direct.mjs --vectors  rewrite watch/vectors/packets-v1.json, then run the tests
//
// The real way to run these tests is `gradlew :protocol:test` (JUnit). This exists for a machine
// that cannot reach Maven Central. It runs the same test sources; the only thing it substitutes is
// the runner (tools/watch/direct/DirectTestRunner.kt, in place of JUnit).

import { mkdirSync, rmSync } from 'node:fs';
import { delimiter, join, relative, sep } from 'node:path';
import {
  REPO, WATCH, ToolMissing, exe, findJdk, findKotlinc, javaVersion, kotlinVersion, kotlinc, run, walk,
} from './toolchain.mjs';

function main() {
  const writeVectors = process.argv.includes('--vectors');
  const jdk = findJdk();
  const kc = findKotlinc();
  const lib = join(kc, 'lib');
  const java = join(jdk, 'bin', exe('java'));
  const vectors = join(WATCH, 'vectors', 'packets-v1.json');

  console.log('test-direct: the protocol tests, without Gradle');
  console.log(`  JDK      ${jdk}  (${javaVersion(jdk)})`);
  console.log(`  Kotlin   ${kc}  (${kotlinVersion(kc)})`);

  const out = join(WATCH, 'protocol', 'build', 'direct-test');
  rmSync(out, { recursive: true, force: true });
  const classes = join(out, 'classes');
  mkdirSync(classes, { recursive: true });

  const compileCp = [join(lib, 'kotlin-test.jar'), join(lib, 'kotlin-test-junit.jar')].join(delimiter);
  kotlinc(jdk, kc, [
    '-no-reflect', '-jvm-target', '17', '-classpath', compileCp, '-d', classes,
    join(WATCH, 'protocol', 'src', 'main', 'kotlin'),
    join(WATCH, 'protocol', 'src', 'test', 'kotlin'),
    join(REPO, 'tools', 'watch', 'direct'),
  ]);

  // kotlin-test-junit.jar is needed to compile (it names the @Test alias) and deliberately left off
  // the run: with no JUnit present, kotlin.test's own assertions are the ones that throw.
  const runCp = [classes, join(lib, 'kotlin-stdlib.jar'), join(lib, 'kotlin-test.jar')].join(delimiter);

  if (writeVectors) {
    const r = run(java, ['-cp', runCp, 'co.goob.skynet.watch.protocol.Vectors', vectors]);
    console.log(`  ${r.stdout.trim()}`);
  }

  const testRoot = join(classes, 'co', 'goob', 'skynet', 'watch', 'protocol');
  const testClasses = walk(testRoot, 'Test.class')
    .map((f) => relative(classes, f).slice(0, -'.class'.length).split(sep).join('.'))
    .filter((n) => !n.includes('$'))
    .sort();
  if (testClasses.length === 0) throw new Error(`no *Test classes were compiled into ${testRoot}`);

  const r = run(java, ['-cp', runCp, `-Dskw.vectors=${vectors}`, 'co.goob.skynet.watch.direct.DirectTestRunnerKt', ...testClasses], {
    allowFailure: true,
  });
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  if (r.status !== 0) {
    console.error('test-direct: FAILED');
    process.exit(1);
  }
  console.log('test-direct: all passed (run without Gradle or JUnit; `gradlew :protocol:test` is the full check)');
}

try {
  main();
} catch (e) {
  console.error(e instanceof ToolMissing ? `test-direct: ${e.message}` : `test-direct: ${e.message ?? e}`);
  process.exit(1);
}
