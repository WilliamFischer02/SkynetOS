#!/usr/bin/env node
// Installs the watch streamer's debug APK on the connected watch and grants what adb can grant.
//
//   node tools/watch/install.mjs [--serial <serial>] [--apk <path>]
//
// The APK is the newest of the two builds: Gradle's (watch/streamer/build/outputs/apk/debug/) and
// the no-Gradle one (watch/streamer/build/direct/, from tools/watch/build-direct.mjs).

import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE, adb, parseArgs, pickDevice, runMain, stop } from './lib.mjs';

const WATCH = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'watch');
const BUILDS = [
  { label: 'Gradle build', path: join(WATCH, 'streamer', 'build', 'outputs', 'apk', 'debug', 'streamer-debug.apk') },
  { label: 'no-Gradle build (build-direct.mjs)', path: join(WATCH, 'streamer', 'build', 'direct', 'skynet-watch-debug.apk') },
];

function chooseApk(explicit) {
  if (explicit) {
    if (!existsSync(explicit)) stop(`No file at ${explicit}`);
    return { label: 'given with --apk', path: resolve(explicit) };
  }
  const have = BUILDS.filter((b) => existsSync(b.path)).sort((a, b) => statSync(b.path).mtimeMs - statSync(a.path).mtimeMs);
  if (have.length === 0) {
    stop(
      'No APK has been built yet. Build one of:\n' +
        '  node tools/watch/build-direct.mjs      (no Gradle, no network)\n' +
        '  node tools/watch/gradle.mjs :streamer:assembleDebug\n' +
        `Looked in:\n${BUILDS.map((b) => `  ${b.path}`).join('\n')}`,
    );
  }
  return have[0];
}

runMain('install', () => {
  const { flags } = parseArgs(process.argv.slice(2), ['serial', 'apk']);
  const apk = chooseApk(flags.apk);
  const device = pickDevice(flags.serial);
  const serial = device.serial;

  const characteristics = adb(['shell', 'getprop', 'ro.build.characteristics'], { serial, allowFailure: true }).stdout.trim();
  const sdk = adb(['shell', 'getprop', 'ro.build.version.sdk'], { serial, allowFailure: true }).stdout.trim();
  console.log(`Device   ${serial} ${device.model} (Android API ${sdk || '?'}${characteristics ? `, ${characteristics}` : ''})`);
  if (!/watch/.test(characteristics)) console.log('         NOTE: this device does not describe itself as a watch.');
  if (sdk && Number(sdk) < 34) stop(`The app needs Android API 34 (Wear OS 5) or newer; this device is API ${sdk}.`);
  console.log(`APK      ${apk.path}\n         ${apk.label}, ${statSync(apk.path).size} bytes, built ${statSync(apk.path).mtime.toISOString()}`);

  const r = adb(['install', '-r', apk.path], { serial, allowFailure: true, timeoutMs: 180_000 });
  const said = `${r.stdout}${r.stderr}`.trim();
  if (r.status !== 0 || !/Success/.test(said)) {
    let hint = '';
    if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(said)) {
      hint =
        '\nThe copy already on the watch was signed with a different debug key. Android will not replace it.\n' +
        `Remove it first (this also forgets the pairing on the watch; start.mjs sends it again):\n  adb -s ${serial} uninstall ${PACKAGE}`;
    } else if (/INSTALL_FAILED_OLDER_SDK/i.test(said)) hint = '\nThe watch runs an Android older than the app supports (API 34).';
    else if (/INSTALL_FAILED_INSUFFICIENT_STORAGE/i.test(said)) hint = '\nThe watch is out of storage.';
    stop(`adb install failed:\n${said}${hint}`);
  }
  console.log('Installed.');

  // Everything else the app declares is granted at install. This one is a runtime permission:
  // without it the stream still runs, but its notification (and Stop action) stays hidden.
  const grant = adb(['shell', 'pm', 'grant', PACKAGE, 'android.permission.POST_NOTIFICATIONS'], { serial, allowFailure: true });
  const grantSaid = `${grant.stdout}${grant.stderr}`.trim();
  console.log(
    grant.status === 0 && !grantSaid
      ? 'Granted  android.permission.POST_NOTIFICATIONS'
      : `Could not grant POST_NOTIFICATIONS over adb (${grantSaid || `exit ${grant.status}`}). The watch will ask once instead.`,
  );

  const dump = adb(['shell', 'dumpsys', 'package', PACKAGE], { serial, allowFailure: true }).stdout;
  const version = /versionName=(\S+)/.exec(dump)?.[1] ?? '?';
  console.log(`On the watch now: ${PACKAGE} ${version}`);
  console.log('\nNext: node tools/watch/start.mjs');
});
