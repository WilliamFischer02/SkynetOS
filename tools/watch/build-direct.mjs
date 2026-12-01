#!/usr/bin/env node
// Builds the watch streamer's debug APK WITHOUT Gradle, from what is already on this machine: the
// Kotlin compiler that ships inside Android Studio, Android Studio's JDK, and the Android SDK's
// build-tools (aapt2, d8, zipalign, apksigner). No network, nothing downloaded.
//
//   node tools/watch/build-direct.mjs
//
// The supported build is `gradlew :streamer:assembleDebug` in watch/. This exists because that
// needs Maven Central and Google's Maven repository, and a machine or a session without them can
// still produce a real, installable APK this way. The app uses no library beyond the Android
// framework and the Kotlin standard library, which is what makes this possible.
//
// What comes out: watch/streamer/build/direct/skynet-watch-debug.apk, signed with a debug key that
// lives OUTSIDE the repo (see keystorePath). An APK signed with that key can only be updated by
// another APK signed with the same key; Android refuses any other as an update.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import {
  WATCH, ToolMissing, exe, findBuildTools, findJdk, findKotlinc, findPlatformJar, findSdk, javaVersion,
  kotlinVersion, kotlinc, run, walk, watchProperties,
} from './toolchain.mjs';

export const DIRECT_APK = join(WATCH, 'streamer', 'build', 'direct', 'skynet-watch-debug.apk');

/**
 * The debug keystore. SKYNET_WATCH_KEYSTORE if set; otherwise one fixed place outside the repo,
 * beside SkynetOS's other local data. watch/streamer/build.gradle.kts signs debug builds with the
 * same file when it exists, so an APK from either build can update an APK from the other.
 */
export function keystorePath() {
  if (process.env.SKYNET_WATCH_KEYSTORE) return process.env.SKYNET_WATCH_KEYSTORE;
  const local = process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return join(local, 'SkynetOS', 'android', 'debug.keystore');
}

const KS_PASS = 'android'; // The standard Android debug password: this key protects nothing.
const KS_ALIAS = 'androiddebugkey';

function main() {
  const props = watchProperties();
  const appId = props['skw.applicationId'];
  const jdk = findJdk();
  const kc = findKotlinc();
  const sdk = findSdk();
  const bt = findBuildTools(sdk, props['skw.buildTools']);
  const androidJar = findPlatformJar(sdk, props['skw.compileSdk']);
  const java = join(jdk, 'bin', exe('java'));
  const aapt2 = join(bt, exe('aapt2'));
  const d8Jar = join(bt, 'lib', 'd8.jar');
  const apksignerJar = join(bt, 'lib', 'apksigner.jar');
  const stdlib = join(kc, 'lib', 'kotlin-stdlib.jar');

  console.log('build-direct: the watch streamer debug APK, built WITHOUT Gradle');
  console.log(`  JDK          ${jdk}  (${javaVersion(jdk)})`);
  console.log(`  Kotlin       ${kc}  (${kotlinVersion(kc)})`);
  console.log(`  Android SDK  ${sdk}`);
  console.log(`  build-tools  ${bt}  (${props['skw.buildTools']})`);
  console.log(`  platform     ${androidJar}  (compileSdk ${props['skw.compileSdk']})`);
  console.log(`  aapt2        ${run(aapt2, ['version'], { allowFailure: true }).stderr.trim() || run(aapt2, ['version'], { allowFailure: true }).stdout.trim()}`);
  console.log(`  d8           ${run(java, ['-cp', d8Jar, 'com.android.tools.r8.D8', '--version']).stdout.trim().split(/\r?\n/)[0]}`);
  console.log(`  app          ${appId} ${props['skw.versionName']} (${props['skw.versionCode']}), minSdk ${props['skw.minSdk']}, targetSdk ${props['skw.targetSdk']}`);

  const out = dirname(DIRECT_APK);
  rmSync(out, { recursive: true, force: true });
  const classes = join(out, 'classes');
  const gen = join(out, 'gen');
  const dex = join(out, 'dex');
  for (const d of [classes, gen, dex]) mkdirSync(d, { recursive: true });

  // 1. The manifest. Gradle supplies the package name from `namespace`; here it is written in.
  const source = readFileSync(join(WATCH, 'streamer', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  if (/<manifest[^>]*\spackage=/.test(source)) throw new Error('AndroidManifest.xml must not carry a package attribute (Gradle refuses it)');
  const manifest = join(out, 'AndroidManifest.xml');
  writeFileSync(manifest, source.replace(/<manifest\b/, `<manifest package="${appId}"`));

  // 2. Resources: compile, then link against the platform. --debug-mode marks the APK debuggable,
  //    as Gradle's debug build type does.
  const resZip = join(out, 'res.zip');
  run(aapt2, ['compile', '--dir', join(WATCH, 'streamer', 'src', 'main', 'res'), '-o', resZip]);
  const base = join(out, 'base.apk');
  run(aapt2, [
    'link', '-o', base, '-I', androidJar, '--manifest', manifest, '--java', gen,
    '--min-sdk-version', props['skw.minSdk'], '--target-sdk-version', props['skw.targetSdk'],
    '--version-code', props['skw.versionCode'], '--version-name', props['skw.versionName'],
    '--debug-mode', resZip,
  ]);

  // 3. R.java (what aapt2 generated), then the Kotlin: the protocol module and the app together,
  //    against android.jar only (-no-jdk: nothing from a desktop JDK can slip in).
  run(join(jdk, 'bin', exe('javac')), ['-nowarn', '--release', '17', '-d', classes, ...walk(gen, '.java')]);
  const compiled = kotlinc(jdk, kc, [
    '-no-jdk', '-no-reflect', '-jvm-target', '17',
    '-classpath', [androidJar, classes].join(delimiter),
    '-d', classes,
    join(WATCH, 'protocol', 'src', 'main', 'kotlin'),
    join(WATCH, 'streamer', 'src', 'main', 'kotlin'),
  ]);
  const warnings = `${compiled.stdout}${compiled.stderr}`.trim();
  console.log(warnings ? `  kotlinc said:\n${warnings.replace(/^/gm, '    ')}` : '  kotlinc      compiled with no warnings');

  // 4. Dex: our classes and the Kotlin standard library.
  const classesJar = join(out, 'classes.jar');
  run(join(jdk, 'bin', exe('jar')), ['--create', '--file', classesJar, '-C', classes, '.']);
  run(java, [
    '-cp', d8Jar, 'com.android.tools.r8.D8', '--debug', '--min-api', props['skw.minSdk'],
    '--lib', androidJar, '--output', dex, classesJar, stdlib,
  ]);

  // 5. Package: classes.dex into the linked APK, align, sign.
  const unaligned = join(out, 'unaligned.apk');
  copyFileSync(base, unaligned);
  run(join(bt, exe('aapt')), ['add', unaligned, 'classes.dex'], { cwd: dex });
  const aligned = join(out, 'aligned.apk');
  run(join(bt, exe('zipalign')), ['-f', '-p', '4', unaligned, aligned]);

  const ks = keystorePath();
  if (!existsSync(ks)) {
    mkdirSync(dirname(ks), { recursive: true });
    run(join(jdk, 'bin', exe('keytool')), [
      '-genkeypair', '-keystore', ks, '-storetype', 'PKCS12', '-storepass', KS_PASS, '-keypass', KS_PASS,
      '-alias', KS_ALIAS, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10950',
      '-dname', 'CN=Android Debug,O=Android,C=US',
    ]);
    console.log(`  keystore     created ${ks} (a debug key; keep it if you want to update the installed app without uninstalling)`);
  } else {
    console.log(`  keystore     ${ks}`);
  }
  run(java, [
    '-jar', apksignerJar, 'sign', '--ks', ks, '--ks-key-alias', KS_ALIAS,
    '--ks-pass', `pass:${KS_PASS}`, '--key-pass', `pass:${KS_PASS}`, '--out', DIRECT_APK, aligned,
  ]);

  // 6. Look at what was made, as far as a PC can: the manifest as Android will read it, the
  //    signature, and that the dex holds the three classes the manifest names.
  console.log('\n-- aapt2 dump badging');
  const badging = run(aapt2, ['dump', 'badging', DIRECT_APK]).stdout.split(/\r?\n/);
  for (const line of badging) {
    if (/^(package:|sdkVersion|minSdkVersion|targetSdkVersion|uses-permission|application-label:|launchable-activity|uses-feature|application-debuggable)/.test(line)) console.log(`  ${line}`);
  }
  console.log('\n-- the activity, the service and the control receiver, from aapt2 dump xmltree');
  console.log('   (foregroundServiceType 0x100 is "health"; the receiver\'s permission is what a sender must hold)');
  const tree = run(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', DIRECT_APK]).stdout.split(/\r?\n/);
  let wanted = false;
  for (const line of tree) {
    if (/^\s*E: /.test(line)) wanted = /E: (activity|service|receiver)\b/.test(line);
    if (wanted && /E: |:(name|exported|permission|foregroundServiceType|launchMode)\(/.test(line)) {
      console.log(`  ${line.trim().replace('http://schemas.android.com/apk/res/android:', 'android:')}`);
    }
  }

  console.log('\n-- apksigner verify');
  const verify = run(java, ['-jar', apksignerJar, 'verify', '--verbose', '--print-certs', DIRECT_APK]).stdout.split(/\r?\n/);
  for (const line of verify) {
    if (/^(Verifies|Verified using|Signer #1 certificate (DN|SHA-256))/.test(line)) console.log(`  ${line}`);
  }

  console.log('\n-- classes in the dex');
  const dump = run(join(bt, exe('dexdump')), [join(dex, 'classes.dex')]).stdout;
  const prefix = `L${appId.replaceAll('.', '/')}/`;
  const ours = [...dump.matchAll(/Class descriptor\s*:\s*'([^']+)'/g)].map((m) => m[1]).filter((c) => c.startsWith(prefix));
  for (const needed of ['MainActivity', 'StreamService', 'ControlReceiver']) {
    const descriptor = `${prefix}${needed};`;
    if (!ours.includes(descriptor)) throw new Error(`the dex does not contain ${descriptor}`);
    console.log(`  ${descriptor}  present`);
  }
  console.log(`  ${ours.length} classes under ${prefix} in all`);

  const bytes = readFileSync(DIRECT_APK);
  console.log('\nbuild-direct: done');
  console.log(`  APK      ${DIRECT_APK}`);
  console.log(`  size     ${statSync(DIRECT_APK).size} bytes`);
  console.log(`  SHA-256  ${createHash('sha256').update(bytes).digest('hex')}`);
  console.log('  Built without Gradle, with the Kotlin compiler bundled in Android Studio and the SDK build-tools named above.');
  console.log('  Never installed on a watch by this script: tools/watch/install.mjs does that.');
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop())) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof ToolMissing ? `build-direct: ${e.message}` : `build-direct: ${e.message ?? e}`);
    process.exit(1);
  }
}
