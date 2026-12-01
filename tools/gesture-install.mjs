#!/usr/bin/env node
/**
 * Install the gesture daemon's Python environment (docs/13-GESTURE.md § Where data lives).
 * Idempotent: run it again and it repairs what is missing.
 *
 *   npm run gesture:install             the venv, every dependency in gesture-daemon/pyproject.toml,
 *                                       and Microsoft's shader compiler for the GPU path
 *   npm run gesture:install -- --check  only report what is there; changes nothing, downloads nothing
 *   npm run gesture:install -- --no-dxc everything but the shader compiler (the model then runs on the CPU)
 *
 * Where: the gesture home. `SKYNET_GESTURE_HOME` when it is set, else %LOCALAPPDATA%/SkynetOS/gesture.
 * On William-Desktop that is Z:\SkynetOS\gesture, because C: is short. Under it:
 *
 *   venv/       the environment (Python 3.12, made by uv)
 *   uv-cache/   uv's download cache: UV_CACHE_DIR is pointed here so nothing large lands on C:
 *   python/     a uv-managed Python 3.12, ONLY when the machine has none already
 *   models/     landmark model weights. The daemon's perception package looks for them; this script
 *               makes the folder and fetches nothing into it
 *   dxc/        dxcompiler.dll and dxil.dll with their licence files (see below)
 *   state/      the daemon's own small state (the watch's sequence high-water mark)
 *
 * Outside the repo, per machine, never committed. It installs the daemon's DEPENDENCIES, not the
 * daemon: SkynetOS runs `<venv>/Scripts/python.exe -m gesture_daemon` with gesture-daemon/ as the
 * working directory. gesture-daemon/excludes.txt names the packages kept out, and says why.
 *
 * THE SHADER COMPILER. LiteRT's GPU accelerator (WebGPU on Direct3D 12) cannot start without
 * Microsoft's DirectX Shader Compiler, two DLLs the LiteRT wheel does not carry. This script
 * fetches ONE pinned release of it from the DirectXShaderCompiler project's own GitHub releases
 * (github.com/microsoft/DirectXShaderCompiler), refuses the download unless its SHA-256 is the one
 * written below, takes out the two x64 DLLs and the three licence files that came with them, and
 * checks each DLL's SHA-256 too. Nothing from that archive is ever in this repo or in a SkynetOS
 * build: each machine downloads its own copy from Microsoft, for use on Windows, which is what
 * the licence that ships in the archive (LICENSE-MS.txt, "you may install and use any number of
 * copies of the software, and solely for use on Windows") allows without question. Shipping the
 * DLLs ourselves would be redistribution, which that licence allows only for "distributable code"
 * on conditions; nobody has decided that, so it is not done. gesture-daemon/README.md has the detail.
 *
 * Downloads happen only when William runs this. Nothing in SkynetOS calls it: main starts the
 * daemon, it never installs it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PYTHON_VERSION = '3.12';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(REPO, 'gesture-daemon');
const PYPROJECT = join(PROJECT, 'pyproject.toml');
const EXCLUDES = join(PROJECT, 'excludes.txt');

const LOCAL = process.env['LOCALAPPDATA'] ?? '';
const OVERRIDE = (process.env['SKYNET_GESTURE_HOME'] ?? '').trim();
const HOME = OVERRIDE ? resolve(OVERRIDE) : (LOCAL ? join(LOCAL, 'SkynetOS', 'gesture') : '');
const VENV = join(HOME, 'venv');
const PY = join(VENV, 'Scripts', 'python.exe');
const UV_CACHE = join(HOME, 'uv-cache');
const UV_PYTHONS = join(HOME, 'python');
const DXC_DIR = join(HOME, 'dxc');
const checkOnly = process.argv.includes('--check');
const skipDxc = process.argv.includes('--no-dxc');

/**
 * The one release of the DirectX Shader Compiler this installer will fetch. To move to another,
 * change every field together: the archive's SHA-256 is the `digest` GitHub publishes for the
 * asset, and each file's SHA-256 is of the file as it sits in that archive.
 */
const DXC = {
  version: '1.9.2609',
  tag: 'v1.9.2609',
  asset: 'dxc_2026_09_29.zip',
  url: 'https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.9.2609/dxc_2026_09_29.zip',
  sha256: 'ad31b1fc8443175d204f77a611fdb3ef2ec42759bdc2f1167368de24a4a7e7f1',
  bytes: 32287592,
  /** Archive member -> the name it is kept under, and for the DLLs their SHA-256. */
  files: [
    { member: 'bin/x64/dxcompiler.dll', name: 'dxcompiler.dll', sha256: '0689e2fee0a1c9df8662a59680469f24e2a3ad7ce6bbbcc9284f7a83172bfc59' },
    { member: 'bin/x64/dxil.dll', name: 'dxil.dll', sha256: '64be2368211d257a038a7d4ea6bb3e24c878eb8d588c7b8414fccf759b69c2ac' },
    { member: 'LICENSE-MS.txt', name: 'LICENSE-MS.txt' },
    { member: 'LICENSE-LLVM.txt', name: 'LICENSE-LLVM.txt' },
    { member: 'LICENCE-MIT.txt', name: 'LICENCE-MIT.txt' },
  ],
};

/** Everything uv is run with: its cache on the gesture home's drive, and no surprise downloads of Python. */
const uvEnv = { ...process.env, UV_CACHE_DIR: UV_CACHE };

/** The distributions the daemon needs, and the packages that must be absent (excludes.txt). */
const REQUIRED = ['pyorbbecsdk2', 'numpy', 'websockets', 'mediapipe', 'opencv-python-headless', 'ai-edge-litert', 'pytest'];
const FORBIDDEN = ['pynput', 'pygame', 'av', 'opencv-python', 'opencv-contrib-python'];

function run(cmd, args, label, env = uvEnv) {
  console.log(`\n> ${label}`);
  const res = spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true, env, cwd: PROJECT });
  if (res.status !== 0) {
    console.log(`\nFAILED: ${label} (exit ${res.status ?? 'signal'})`);
    process.exit(1);
  }
}

function capture(cmd, args, env = uvEnv) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, env, cwd: PROJECT });
  return { ok: res.status === 0, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * What is in <home>/dxc: 'ok' (both DLLs, each the pinned file), 'missing', or 'different' (a DLL
 * is there and is not the pinned one: left alone, reported, and not trusted to be this release).
 */
function dxcState() {
  const dlls = DXC.files.filter((f) => f.sha256);
  if (dlls.every((f) => !existsSync(join(DXC_DIR, f.name)))) return 'missing';
  for (const f of dlls) {
    const path = join(DXC_DIR, f.name);
    if (!existsSync(path)) return 'different';
    if (sha256(path) !== f.sha256) return 'different';
  }
  return 'ok';
}

function reportDxc() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    console.log(`dxc:                     not needed on ${process.platform}/${process.arch}`);
    return;
  }
  const state = dxcState();
  if (state === 'ok') {
    console.log(`dxc:                     ${DXC.version} (${DXC.tag}), both DLLs match their pinned SHA-256, in ${DXC_DIR}`);
  } else if (state === 'different') {
    console.log(`dxc:                     PRESENT BUT NOT THE PINNED RELEASE in ${DXC_DIR} (a SHA-256 differs from ${DXC.tag})`);
    console.log('                         Delete that folder and run the installer again to fetch the pinned one.');
  } else {
    console.log(`dxc:                     MISSING (${DXC_DIR}). The landmark model runs on the CPU without it;`);
    console.log('                         the daemon says "GPU path unavailable: dxcompiler.dll not found (see README)".');
  }
}

/** Fetch the pinned release, check it, and unpack the five files. Returns true when <home>/dxc is the pinned release. */
async function installDxc() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return true;
  const state = dxcState();
  if (state === 'ok') return true;
  if (state === 'different') return false;          // somebody's files: not overwritten, only reported
  console.log(`\n> DirectX Shader Compiler ${DXC.version} from ${DXC.url} (${(DXC.bytes / 1e6).toFixed(1)} MB)`);
  let data;
  try {
    const res = await fetch(DXC.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    console.log(`  could not be downloaded: ${e.message}. The model will run on the CPU. Run this again when online.`);
    return false;
  }
  const digest = createHash('sha256').update(data).digest('hex');
  if (digest !== DXC.sha256) {
    console.log(`  REFUSED: the download's SHA-256 is ${digest}`);
    console.log(`           the pinned one is        ${DXC.sha256}`);
    console.log('  Nothing was unpacked. This is not the release this installer was written for.');
    process.exit(1);
  }
  console.log(`  SHA-256 ${digest}: matches the pinned release`);
  mkdirSync(DXC_DIR, { recursive: true });
  const zip = join(DXC_DIR, DXC.asset);
  writeFileSync(zip, data);
  // Unpacked by the environment's own Python: only the named members, each to a fixed name.
  const unpack = [
    'import json, sys, zipfile, os',
    'z = zipfile.ZipFile(sys.argv[1])',
    'for f in json.loads(sys.argv[3]):',
    '    open(os.path.join(sys.argv[2], f["name"]), "wb").write(z.read(f["member"]))',
  ].join('\n');
  const res = capture(PY, ['-I', '-c', unpack, zip, DXC_DIR, JSON.stringify(DXC.files)], process.env);
  rmSync(zip, { force: true });
  if (!res.ok) {
    console.log(`  could not be unpacked: ${res.err.split('\n').pop() ?? ''}`);
    return false;
  }
  for (const f of DXC.files.filter((x) => x.sha256)) {
    const got = sha256(join(DXC_DIR, f.name));
    if (got !== f.sha256) {
      console.log(`  REFUSED: ${f.name} has SHA-256 ${got}, not the pinned ${f.sha256}`);
      rmSync(join(DXC_DIR, f.name), { force: true });
      process.exit(1);
    }
  }
  console.log(`  unpacked dxcompiler.dll, dxil.dll and their three licence files into ${DXC_DIR}`);
  return true;
}

/** One Python call that reads every version and tries the imports that load native code. */
const PROBE = `
import importlib.metadata as m, json, sys
out = {"python": sys.version.split()[0], "have": {}, "forbidden": [], "imports": {}}
for name in ${JSON.stringify(REQUIRED)}:
    try: out["have"][name] = m.version(name)
    except m.PackageNotFoundError: out["have"][name] = None
for name in ${JSON.stringify(FORBIDDEN)}:
    try: m.version(name); out["forbidden"].append(name)
    except m.PackageNotFoundError: pass
for mod in ("pyorbbecsdk", "cv2", "websockets", "numpy"):
    try:
        __import__(mod); out["imports"][mod] = "ok"
    except Exception as e:
        out["imports"][mod] = type(e).__name__ + ": " + str(e)[:160]
print(json.dumps(out))
`;

function report() {
  console.log(`home:  ${HOME}${OVERRIDE ? '  (SKYNET_GESTURE_HOME)' : '  (default)'}`);
  if (!existsSync(PY)) { console.log(`venv:  MISSING (${VENV})`); reportDxc(); return false; }
  console.log(`venv:  ${VENV}`);
  const res = capture(PY, ['-I', '-c', PROBE], process.env);
  if (!res.ok) { console.log(`probe: FAILED ${res.err.split('\n').pop() ?? ''}`); return false; }
  let info;
  try { info = JSON.parse(res.out.split('\n').pop() ?? ''); } catch { console.log('probe: unreadable output'); return false; }
  console.log(`python: ${info.python}`);
  let ok = info.python.startsWith(`${PYTHON_VERSION}.`);
  if (!ok) console.log(`        WRONG: the daemon needs Python ${PYTHON_VERSION}`);
  for (const name of REQUIRED) {
    const v = info.have[name];
    console.log(`${`${name}:`.padEnd(24)} ${v ?? 'MISSING'}`);
    if (!v) ok = false;
  }
  for (const [mod, state] of Object.entries(info.imports)) {
    if (state !== 'ok') { console.log(`import ${mod}: ${state}`); ok = false; }
  }
  if (info.forbidden.length > 0) {
    console.log(`present but excluded (gesture-daemon/excludes.txt): ${info.forbidden.join(', ')}`);
    ok = false;
  }
  // The shader compiler is reported, not required: without it the model runs on the CPU and says so.
  reportDxc();
  return ok;
}

if (!HOME) { console.log('Neither SKYNET_GESTURE_HOME nor LOCALAPPDATA is set; nowhere to install.'); process.exit(1); }
console.log(`Gesture daemon environment at ${HOME}`);
if (checkOnly) { process.exit(report() ? 0 : 1); }

const uv = capture('uv', ['--version'], process.env);
if (!uv.ok) {
  console.log('uv is not installed (https://docs.astral.sh/uv/). Install it, then run this again.');
  process.exit(1);
}
console.log(uv.out);
if (!existsSync(PYPROJECT)) { console.log(`Missing ${PYPROJECT}`); process.exit(1); }

mkdirSync(HOME, { recursive: true });
mkdirSync(UV_CACHE, { recursive: true });
mkdirSync(join(HOME, 'models'), { recursive: true });
mkdirSync(join(HOME, 'state'), { recursive: true });

if (!existsSync(PY)) {
  // Use a Python 3.12 the machine already has. Only when there is none does uv fetch one, and then
  // into the gesture home, not into %APPDATA% on C:.
  const found = capture('uv', ['python', 'find', PYTHON_VERSION]);
  if (found.ok) {
    console.log(`Python ${PYTHON_VERSION}: ${found.out}`);
  } else {
    uvEnv['UV_PYTHON_INSTALL_DIR'] = UV_PYTHONS;
    run('uv', ['python', 'install', PYTHON_VERSION], `fetch Python ${PYTHON_VERSION} into ${UV_PYTHONS}`);
  }
  run('uv', ['venv', VENV, '--python', PYTHON_VERSION], 'create the venv');
}
run('uv', [
  'pip', 'install',
  '--python', PY,
  '--requirements', PYPROJECT,
  '--extra', 'dev',
  '--excludes', EXCLUDES,
], 'dependencies from gesture-daemon/pyproject.toml (about 420 MB on disk)');

if (skipDxc) {
  console.log('\n--no-dxc: the shader compiler was not fetched.');
} else {
  await installDxc();
}

const ok = report();
console.log(ok
  ? `\nReady. Try: "${PY}" -m gesture_daemon models   (run from ${PROJECT})`
  : '\nSomething is still missing; read the lines above.');
process.exit(ok ? 0 : 1);
