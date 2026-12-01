// Finds the build tools already on this machine, for the two scripts that build without Gradle
// (build-direct.mjs, test-direct.mjs). Nothing is downloaded and nothing is installed: every path
// either exists or the script stops and says which one it could not find and where it looked.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WATCH = join(REPO, 'watch');
const EXE = process.platform === 'win32' ? '.exe' : '';

export class ToolMissing extends Error {}

function firstExisting(label, candidates, probe) {
  const tried = [];
  for (const c of candidates) {
    if (!c) continue;
    tried.push(c);
    if (existsSync(probe(c))) return c;
  }
  throw new ToolMissing(`${label} not found. Looked in:\n${tried.map((t) => `  ${t}`).join('\n') || '  (nowhere: no candidate location is set)'}`);
}

/** Android Studio's install folder: it carries a JDK (jbr) and a Kotlin compiler. */
export function findStudio() {
  return firstExisting(
    'Android Studio',
    [
      process.env.ANDROID_STUDIO_HOME,
      process.env.STUDIO_HOME,
      process.env.ProgramFiles && join(process.env.ProgramFiles, 'Android', 'Android Studio'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Android Studio'),
      '/Applications/Android Studio.app/Contents',
      '/opt/android-studio',
    ],
    (d) => join(d, 'jbr'),
  );
}

/** A JDK with java, javac, jar and keytool: JAVA_HOME if it has them, else Android Studio's. */
export function findJdk() {
  const candidates = [process.env.JAVA_HOME];
  try {
    candidates.push(join(findStudio(), 'jbr'));
  } catch {
    // No Android Studio: JAVA_HOME alone must do.
  }
  return firstExisting('A JDK (JAVA_HOME, or Android Studio\'s jbr)', candidates, (d) => join(d, 'bin', `javac${EXE}`));
}

/** The folder holding lib/kotlin-compiler.jar: KOTLINC_HOME, else the one inside Android Studio. */
export function findKotlinc() {
  const candidates = [process.env.KOTLINC_HOME];
  try {
    candidates.push(join(findStudio(), 'plugins', 'Kotlin', 'kotlinc'));
  } catch {
    // KOTLINC_HOME alone must do.
  }
  return firstExisting('A Kotlin compiler (KOTLINC_HOME, or Android Studio\'s plugins/Kotlin/kotlinc)', candidates, (d) =>
    join(d, 'lib', 'kotlin-compiler.jar'),
  );
}

export function sdkCandidates() {
  return [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ];
}

export function findSdk() {
  return firstExisting('The Android SDK (ANDROID_HOME, ANDROID_SDK_ROOT, or %LOCALAPPDATA%\\Android\\Sdk)', sdkCandidates(), (d) =>
    join(d, 'platforms'),
  );
}

/** watch/gradle.properties: the one place version numbers live for both builds. */
export function watchProperties() {
  const out = {};
  for (const line of readFileSync(join(WATCH, 'gradle.properties'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_.]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2];
  }
  return out;
}

export function findBuildTools(sdk, wanted) {
  const root = join(sdk, 'build-tools');
  const exact = join(root, wanted);
  if (existsSync(join(exact, `aapt2${EXE}`))) return exact;
  const have = existsSync(root) ? readdirSync(root).filter((d) => existsSync(join(root, d, `aapt2${EXE}`))) : [];
  throw new ToolMissing(
    `Android build-tools ${wanted} not found in ${root}. Installed: ${have.join(', ') || 'none'}. ` +
      'Set skw.buildTools in watch/gradle.properties to an installed version, or install that one with sdkmanager.',
  );
}

export function findPlatformJar(sdk, api) {
  const jar = join(sdk, 'platforms', `android-${api}`, 'android.jar');
  if (!existsSync(jar)) throw new ToolMissing(`Android platform ${api} not found: ${jar} does not exist.`);
  return jar;
}

/** Runs a tool and returns its stdout. A non-zero exit stops the script with the tool's own words. */
export function run(file, args, options = {}) {
  const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...options });
  if (r.error) throw new Error(`could not run ${file}: ${r.error.message}`);
  if (r.status !== 0 && !options.allowFailure) {
    const said = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    throw new Error(`${file} exited ${r.status}\n  args: ${args.join(' ')}\n${said}`);
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** The Kotlin compiler as a plain java invocation (kotlinc.bat needs a shell; this does not). */
export function kotlinc(jdk, kotlincHome, args) {
  const lib = join(kotlincHome, 'lib');
  return run(join(jdk, 'bin', `java${EXE}`), [
    '-cp',
    join(lib, 'kotlin-preloader.jar'),
    'org.jetbrains.kotlin.preloading.Preloader',
    '-cp',
    join(lib, 'kotlin-compiler.jar'),
    'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
    ...args,
  ]);
}

export function kotlinVersion(kotlincHome) {
  try {
    return readFileSync(join(kotlincHome, 'build.txt'), 'utf8').trim();
  } catch {
    return 'unknown';
  }
}

export function javaVersion(jdk) {
  const r = run(join(jdk, 'bin', `java${EXE}`), ['-version'], { allowFailure: true });
  return (r.stderr || r.stdout).split(/\r?\n/)[0].trim();
}

/** Every file under `dir` whose name ends with `suffix`. */
export function walk(dir, suffix) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, suffix));
    else if (entry.name.endsWith(suffix)) out.push(p);
  }
  return out;
}

export const exe = (name) => `${name}${EXE}`;
