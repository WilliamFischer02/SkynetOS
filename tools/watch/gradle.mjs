#!/usr/bin/env node
// Runs the watch project's Gradle wrapper with the JDK and Android SDK already on this machine.
//
//   node tools/watch/gradle.mjs :protocol:test :streamer:assembleDebug
//
// Sets JAVA_HOME (Android Studio's jbr unless JAVA_HOME already points at a JDK) and ANDROID_HOME
// (unless set), then runs watch/gradlew with the arguments given. GRADLE_USER_HOME is passed through
// untouched: set it first if Gradle's caches should not go to the default ~/.gradle (about 1 GB on
// the first build). The first run downloads Gradle 9.6.0, the Android Gradle plugin and Kotlin from
// services.gradle.org, dl.google.com and repo.maven.apache.org.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { WATCH, ToolMissing, findJdk, findSdk } from './toolchain.mjs';

try {
  const env = { ...process.env, JAVA_HOME: findJdk(), ANDROID_HOME: process.env.ANDROID_HOME || findSdk() };
  console.log(`JAVA_HOME         ${env.JAVA_HOME}`);
  console.log(`ANDROID_HOME      ${env.ANDROID_HOME}`);
  console.log(`GRADLE_USER_HOME  ${env.GRADLE_USER_HOME ?? '(not set: Gradle uses ~/.gradle)'}`);
  const args = process.argv.slice(2);
  const r =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/c', join(WATCH, 'gradlew.bat'), ...args], { cwd: WATCH, env, stdio: 'inherit' })
      : spawnSync(join(WATCH, 'gradlew'), args, { cwd: WATCH, env, stdio: 'inherit' });
  if (r.error) throw r.error;
  process.exit(r.status ?? 1);
} catch (e) {
  console.error(e instanceof ToolMissing ? `gradle: ${e.message}` : `gradle: ${e.message ?? e}`);
  process.exit(1);
}
