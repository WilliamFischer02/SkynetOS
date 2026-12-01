// Shared by the PC-side watch scripts: finding adb, choosing the device, the pairing file in
// SkynetOS's userData, the PC's LAN addresses, and Watch packet v1 (docs/13-GESTURE.md, Contract B)
// in JavaScript. No dependencies beyond Node itself.

import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces, platform } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const PACKAGE = 'co.goob.skynet.watch';
export const ACTIVITY = `${PACKAGE}/.MainActivity`;
/** Pairing, start and stop go to this receiver, which the manifest guards with android.permission.DUMP. */
export const RECEIVER = `${PACKAGE}/.ControlReceiver`;
export const START_ACTION = `${PACKAGE}.START`;
export const STOP_ACTION = `${PACKAGE}.STOP`;
export const DEFAULT_PORT = 7422;
const EXE = platform() === 'win32' ? '.exe' : '';

export class Stop extends Error {}

/** Stops the script with a message meant for a person, not a stack trace. */
export function stop(message) {
  throw new Stop(message);
}

export function runMain(name, main) {
  Promise.resolve()
    .then(main)
    .catch((e) => {
      console.error(e instanceof Stop ? `${name}: ${e.message}` : `${name}: ${e?.stack ?? e}`);
      process.exit(1);
    });
}

/** `--name value` and `--flag` out of argv; everything else is positional. */
export function parseArgs(argv, valueFlags = []) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (valueFlags.includes(name)) {
        if (i + 1 >= argv.length) stop(`--${name} needs a value`);
        flags[name] = argv[++i];
      } else flags[name] = true;
    } else positional.push(a);
  }
  return { flags, positional };
}

// ───────────────────────────── adb ─────────────────────────────

/**
 * Where adb is looked for, in order: ANDROID_HOME, ANDROID_SDK_ROOT, %LOCALAPPDATA%\Android\Sdk,
 * then every folder on PATH.
 */
export function adbCandidates() {
  const sdks = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);
  const fromSdks = sdks.map((s) => join(s, 'platform-tools', `adb${EXE}`));
  const fromPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, `adb${EXE}`));
  return [...fromSdks, ...fromPath];
}

export function findAdb() {
  const candidates = adbCandidates();
  const found = candidates.find((c) => existsSync(c));
  if (found) return found;
  const sdkPlaces = candidates.slice(0, 5).filter((c) => c.includes('platform-tools'));
  stop(
    'adb was not found.\n' +
      'It is part of the Android SDK "platform-tools". Looked for it in:\n' +
      sdkPlaces.map((c) => `  ${c}`).join('\n') +
      '\n  and in every folder on PATH.\n' +
      'If the SDK is somewhere else, set ANDROID_HOME to that folder and run this again.',
  );
}

/** Runs adb. Arguments go as an array, never through a shell. */
export function adb(args, { serial, allowFailure = false, timeoutMs = 60_000 } = {}) {
  const full = serial ? ['-s', serial, ...args] : args;
  const r = spawnSync(findAdb(), full, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
  if (r.error) stop(`adb could not be run: ${r.error.message}`);
  const out = { status: r.status, stdout: (r.stdout ?? '').replace(/\r/g, ''), stderr: (r.stderr ?? '').replace(/\r/g, '') };
  if (r.status !== 0 && !allowFailure) {
    stop(`adb ${redact(full).join(' ')} failed (exit ${r.status}):\n${`${out.stdout}${out.stderr}`.trim()}`);
  }
  return out;
}

/** The pairing key never reaches a terminal or an error message. */
function redact(args) {
  const out = [...args];
  for (let i = 0; i < out.length - 2; i++) {
    if (out[i] === '--es' && out[i + 1] === 'key') out[i + 2] = '<hidden>';
  }
  return out;
}

export function devices() {
  const out = adb(['devices', '-l']).stdout;
  const list = [];
  for (const line of out.split('\n').slice(1)) {
    const m = /^(\S+)\s+(\S+)(.*)$/.exec(line.trim());
    if (!m) continue;
    const model = /model:(\S+)/.exec(m[3])?.[1] ?? '';
    list.push({ serial: m[1], state: m[2], model });
  }
  return list;
}

/**
 * The one device every command in a script will name with `-s`. With `wanted` it must be that
 * one; without, there must be exactly one device connected, so nothing lands on a phone or an
 * emulator that happens to be attached.
 */
export function pickDevice(wanted) {
  const all = devices();
  if (wanted) {
    const hit = all.find((d) => d.serial === wanted);
    if (!hit) stop(`No device with serial ${wanted}. adb sees: ${all.map((d) => `${d.serial} (${d.state})`).join(', ') || 'nothing'}`);
    if (hit.state !== 'device') stop(`${wanted} is "${hit.state}", not ready. ${hintForState(hit.state)}`);
    return hit;
  }
  const ready = all.filter((d) => d.state === 'device');
  if (ready.length === 1) return ready[0];
  if (ready.length === 0) {
    const others = all.map((d) => `${d.serial} (${d.state})`).join(', ');
    stop(
      'No watch is connected to adb.' +
        (others ? `\nadb sees: ${others}. ${hintForState(all[0].state)}` : '') +
        '\nOn the watch: Settings > Developer options > Wireless debugging, and read the IP address and port on that screen.' +
        '\nThen: node tools/watch/pair.mjs --connect <ip:port>     (the first time on this PC: node tools/watch/pair.mjs, with no arguments, explains pairing)',
    );
  }
  stop(`More than one device is connected: ${ready.map((d) => `${d.serial} ${d.model}`).join(', ')}.\nSay which with --serial <serial>.`);
}

function hintForState(state) {
  if (state === 'unauthorized') return 'Accept the "Allow debugging?" prompt on the watch.';
  if (state === 'offline') return 'Turn Wireless debugging off and on again on the watch, then connect again.';
  return '';
}

/**
 * What `am broadcast` printed: `Broadcast completed: result=1, data="STARTED"`. The app sets the
 * code (1 done, 2 refused, 3 start deferred); 0 with no data means no receiver took the broadcast.
 * `code` is null when the line is missing altogether.
 */
export function broadcastResult(said) {
  const m = /Broadcast completed: result=(-?\d+)(?:, data="([^"]*)")?/.exec(said);
  return m ? { code: Number(m[1]), data: m[2] ?? '' } : { code: null, data: '' };
}

/** True while the app's stream service exists, by the watch's own account. */
export function serviceRunning(serial) {
  const out = adb(['shell', 'dumpsys', 'activity', 'services', PACKAGE], { serial, allowFailure: true }).stdout;
  return /ServiceRecord\{[^}]*StreamService/.test(out);
}

export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The watch's own Wi-Fi address, asked of the watch. Null when it has none. */
export function deviceWifiAddress(serial) {
  const out = adb(['shell', 'ip', '-4', '-o', 'addr', 'show'], { serial, allowFailure: true }).stdout;
  const found = [];
  for (const line of out.split('\n')) {
    const m = /^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)\/(\d+)/.exec(line.trim());
    if (m && m[1] !== 'lo') found.push({ iface: m[1], address: m[2], prefix: Number(m[3]) });
  }
  return found.find((f) => f.iface.startsWith('wlan')) ?? found.find((f) => isPrivateIpv4(f.address)) ?? null;
}

// ───────────────────────────── addresses ─────────────────────────────

export function parseIpv4(text) {
  if (typeof text !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return null;
  const parts = text.split('.');
  if (parts.some((p) => (p.length > 1 && p[0] === '0') || Number(p) > 255)) return null;
  return parts.map(Number);
}

/** RFC 1918 only: the same rule the watch app and the daemon apply. */
export function isPrivateIpv4(text) {
  const o = parseIpv4(text);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

function toInt(text) {
  const o = parseIpv4(text);
  return o ? ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0 : null;
}

/** This PC's private IPv4 addresses, with the interface each belongs to. */
export function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && isPrivateIpv4(a.address)) out.push({ name, address: a.address, netmask: a.netmask });
    }
  }
  return out;
}

/** The PC address that shares a subnet with the watch: the one the watch can reach directly. */
export function hostFor(watchAddress, candidates = lanAddresses()) {
  const w = toInt(watchAddress);
  if (w === null) return null;
  return candidates.find((c) => {
    const mask = toInt(c.netmask);
    const mine = toInt(c.address);
    return mask !== null && mine !== null && ((w & mask) >>> 0) === ((mine & mask) >>> 0);
  }) ?? null;
}

// ───────────────────────────── the pairing file ─────────────────────────────

/**
 * SkynetOS's userData: what Electron's app.getPath('userData') is for a productName of SkynetOS,
 * in the installed program and under `npm run dev` alike (src/main/services/settings.ts and
 * tools/skynet-mcp.mjs resolve it the same way). Never inside the repo.
 */
export function userDataDir() {
  const name = 'SkynetOS';
  if (platform() === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), name);
  if (platform() === 'darwin') return join(homedir(), 'Library', 'Application Support', name);
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), name);
}

/** `userData/gesture-watch.json` (docs/13 § Where data lives). SKYNET_WATCH_FILE points a test elsewhere. */
export function pairingFile() {
  return process.env.SKYNET_WATCH_FILE || join(userDataDir(), 'gesture-watch.json');
}

export function loadPairing() {
  const file = pairingFile();
  if (!existsSync(file)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    stop(`${file} is not valid JSON (${e.message}). Fix or delete it; deleting it means pairing the watch again with start.mjs.`);
  }
  if (typeof parsed?.key !== 'string' || !/^[0-9a-f]{32}$/.test(parsed.key)) {
    stop(`${file} has no usable "key" (32 lower-case hex digits). Fix or delete it; deleting it means the watch gets a new key at the next start.mjs.`);
  }
  return parsed;
}

function savePairing(pairing) {
  const file = pairingFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(pairing, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** The key, made on first use: 16 random bytes. An existing key is never replaced. */
export function ensurePairing() {
  const existing = loadPairing();
  if (existing) return { pairing: existing, created: false };
  const pairing = { version: 1, key: randomBytes(16).toString('hex'), port: DEFAULT_PORT, createdAt: new Date().toISOString() };
  savePairing(pairing);
  return { pairing, created: true };
}

export function recordStart(pairing, host, watch, serial) {
  savePairing({ ...pairing, lastStart: { host, watch, serial, at: new Date().toISOString() } });
}

// ───────────────────────────── Watch packet v1 ─────────────────────────────

export const KIND = { samples: 1, status: 2, hello: 3, haptic: 16, ping: 17, pong: 18 };
export const SENSOR = { 1: 'accel', 2: 'gyro', 3: 'grv' };
export const PATTERN = { tick: 1, double: 2, long: 3 };
export const MAX_DATAGRAM = 1232;
const HEADER = 24;
const TAG = 8;
const SAMPLE = 28;
const MAGIC = Buffer.from('SKW1', 'ascii');

function tagOf(key, signed) {
  return createHmac('sha256', key).update(signed).digest().subarray(0, TAG);
}

/** One datagram: header, body, tag. `seq` is a u32; `tSendNs` a BigInt. */
export function encode(key, kind, seq, tSendNs, body = Buffer.alloc(0), count = 0) {
  const buf = Buffer.alloc(HEADER + body.length + TAG);
  MAGIC.copy(buf, 0);
  buf.writeUInt8(kind, 4);
  buf.writeUInt8(0, 5);
  buf.writeUInt16LE(count, 6);
  buf.writeUInt32LE(seq >>> 0, 8);
  buf.writeUInt32LE(0, 12);
  buf.writeBigInt64LE(BigInt(tSendNs), 16);
  body.copy(buf, HEADER);
  tagOf(key, buf.subarray(0, HEADER + body.length)).copy(buf, HEADER + body.length);
  return buf;
}

export function encodePing(key, seq, tSendNs, id) {
  const body = Buffer.alloc(4);
  body.writeUInt32LE(id >>> 0, 0);
  return encode(key, KIND.ping, seq, tSendNs, body);
}

export function encodeHaptic(key, seq, tSendNs, pattern, amplitude, ms) {
  const body = Buffer.alloc(4);
  body.writeUInt8(pattern, 0);
  body.writeUInt8(amplitude, 1);
  body.writeUInt16LE(ms, 2);
  return encode(key, KIND.haptic, seq, tSendNs, body);
}

/**
 * `{ ok: true, packet }` or `{ ok: false, reason }`. Nothing in a datagram is believed before its
 * tag verifies. The reasons carry the names the Kotlin decoder uses.
 */
export function decode(key, buf) {
  if (buf.length < HEADER + TAG) return { ok: false, reason: 'TOO_SHORT' };
  if (buf.length > MAX_DATAGRAM) return { ok: false, reason: 'TOO_LONG' };
  if (!buf.subarray(0, 4).equals(MAGIC)) return { ok: false, reason: 'BAD_MAGIC' };
  const signed = buf.subarray(0, buf.length - TAG);
  if (!timingSafeEqual(tagOf(key, signed), buf.subarray(buf.length - TAG))) return { ok: false, reason: 'BAD_TAG' };

  const kind = buf.readUInt8(4);
  const flags = buf.readUInt8(5);
  const count = buf.readUInt16LE(6);
  const seq = buf.readUInt32LE(8);
  const reserved = buf.readUInt32LE(12);
  const tSendNs = buf.readBigInt64LE(16);
  if (flags !== 0 || reserved !== 0) return { ok: false, reason: 'BAD_HEADER' };
  const body = buf.subarray(HEADER, buf.length - TAG);
  const packet = { kind, flags, count, seq, reserved, tSendNs };

  if (kind === KIND.samples) {
    if (count > 42 || body.length !== count * SAMPLE) return { ok: false, reason: 'BAD_COUNT' };
  } else if (count !== 0) return { ok: false, reason: 'BAD_COUNT' };

  switch (kind) {
    case KIND.samples: {
      packet.samples = [];
      for (let i = 0; i < count; i++) {
        const at = i * SAMPLE;
        const sensor = body.readUInt8(at);
        if (!SENSOR[sensor] || body.readUInt16LE(at + 2) !== 0) return { ok: false, reason: 'BAD_BODY' };
        packet.samples.push({
          sensor,
          accuracy: body.readUInt8(at + 1),
          tNs: body.readBigInt64LE(at + 4),
          x: body.readFloatLE(at + 12),
          y: body.readFloatLE(at + 16),
          z: body.readFloatLE(at + 20),
          w: body.readFloatLE(at + 24),
        });
      }
      return { ok: true, packet };
    }
    case KIND.status:
    case KIND.hello:
      try {
        packet.text = body.toString('utf8');
        packet.json = JSON.parse(packet.text);
        if (packet.json === null || typeof packet.json !== 'object' || Array.isArray(packet.json)) return { ok: false, reason: 'BAD_BODY' };
        return { ok: true, packet };
      } catch {
        return { ok: false, reason: 'BAD_BODY' };
      }
    case KIND.haptic:
      if (body.length !== 4 || !(body.readUInt8(0) >= 1 && body.readUInt8(0) <= 3)) return { ok: false, reason: 'BAD_BODY' };
      Object.assign(packet, { pattern: body.readUInt8(0), amplitude: body.readUInt8(1), ms: body.readUInt16LE(2) });
      return { ok: true, packet };
    case KIND.ping:
      if (body.length !== 4) return { ok: false, reason: 'BAD_BODY' };
      packet.id = body.readUInt32LE(0);
      return { ok: true, packet };
    case KIND.pong:
      if (body.length !== 12) return { ok: false, reason: 'BAD_BODY' };
      packet.id = body.readUInt32LE(0);
      packet.tWatchNs = body.readBigInt64LE(4);
      return { ok: true, packet };
    default:
      return { ok: false, reason: 'UNKNOWN_KIND' };
  }
}
