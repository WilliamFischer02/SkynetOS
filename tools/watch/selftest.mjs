#!/usr/bin/env node
// Checks the JavaScript codec in lib.mjs (the one status.mjs uses) against
// watch/vectors/packets-v1.json, the file the Kotlin codec generates and the Python daemon's tests
// decode. Three implementations, one file. No watch and no network needed.
//
//   node tools/watch/selftest.mjs

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERN, broadcastResult, decode, encodeHaptic, encodePing, hostFor, isPrivateIpv4 } from './lib.mjs';

const file = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'watch', 'vectors', 'packets-v1.json');
const text = readFileSync(file, 'utf8');
const vectors = JSON.parse(text);
const key = Buffer.from(vectors.key_hex, 'hex');
let checks = 0;
const failures = [];

function check(name, condition, detail = '') {
  checks++;
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}

// JSON.parse reads 64-bit integers as doubles; every t_* in the file is below 2^53, so compare as numbers.
const num = (big) => Number(big);

for (const v of vectors.valid) {
  const bytes = Buffer.from(v.hex, 'hex');
  check(`${v.name} length`, bytes.length === v.length);
  const d = decode(key, bytes);
  check(`${v.name} decodes`, d.ok, d.reason);
  if (!d.ok) continue;
  const p = d.packet;
  const want = v.decoded;
  check(`${v.name} header`, p.kind === want.kind && p.flags === 0 && p.count === want.count && p.seq === want.seq && num(p.tSendNs) === want.t_send_ns);
  if (want.samples) {
    check(`${v.name} sample count`, p.samples.length === want.samples.length);
    want.samples.forEach((s, i) => {
      const g = p.samples[i];
      check(`${v.name} sample ${i}`, g.sensor === s.sensor && g.accuracy === s.accuracy && num(g.tNs) === s.t_ns && g.x === s.x && g.y === s.y && g.z === s.z && g.w === s.w);
    });
  }
  if (want.body_utf8 !== undefined) {
    check(`${v.name} body`, p.text === want.body_utf8);
    check(`${v.name} json`, JSON.stringify(p.json) === JSON.stringify(want.json));
  }
  if (want.pattern !== undefined) check(`${v.name} haptic`, p.pattern === want.pattern && p.amplitude === want.amplitude && p.ms === want.ms);
  if (want.id !== undefined) check(`${v.name} id`, p.id === want.id);
  if (want.t_watch_ns !== undefined) check(`${v.name} t_watch_ns`, num(p.tWatchNs) === want.t_watch_ns);
}

for (const v of vectors.invalid) {
  const d = decode(key, Buffer.from(v.hex, 'hex'));
  check(`${v.name} is dropped`, !d.ok);
  check(`${v.name} reason`, d.reason === v.reject, `${d.reason} vs ${v.reject}`);
}

// The two things status.mjs SENDS must come out byte for byte as the Kotlin encoder wrote them.
const byName = Object.fromEntries(vectors.valid.map((v) => [v.name, v]));
const ping = byName.ping.decoded;
check('ping encodes identically', encodePing(key, ping.seq, BigInt(ping.t_send_ns), ping.id).toString('hex') === byName.ping.hex);
for (const name of ['haptic_tick', 'haptic_double', 'haptic_long']) {
  const h = byName[name].decoded;
  check(`${name} encodes identically`, encodeHaptic(key, h.seq, BigInt(h.t_send_ns), h.pattern, h.amplitude, h.ms).toString('hex') === byName[name].hex);
  check(`${name} pattern name`, PATTERN[h.pattern_name] === h.pattern);
}

// The address rule, and choosing the PC address that shares the watch's subnet.
for (const a of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.20']) check(`${a} is private`, isPrivateIpv4(a));
for (const a of ['8.8.8.8', '127.0.0.1', '169.254.1.1', '100.64.0.1', '172.32.0.1', '192.168.01.1', 'example.com', '::1', '']) check(`${a} is refused`, !isPrivateIpv4(a));
const nics = [
  { name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' },
  { name: 'vEthernet', address: '172.20.0.1', netmask: '255.255.240.0' },
];
check('subnet match', hostFor('192.168.1.77', nics)?.address === '192.168.1.20');
check('second subnet match', hostFor('172.20.5.9', nics)?.address === '172.20.0.1');
check('no match off-subnet', hostFor('192.168.2.77', nics) === null);

// What `am broadcast` prints, which is how start.mjs and stop.mjs hear the watch's answer.
const done = broadcastResult(
  ['Broadcasting: Intent { act=co.goob.skynet.watch.START flg=0x400020 cmp=co.goob.skynet.watch/.ControlReceiver (has extras) }', 'Broadcast completed: result=1, data="STARTED"'].join('\n'),
);
check('broadcast result with data', done.code === 1 && done.data === 'STARTED');
const refused = broadcastResult('Broadcast completed: result=2, data="REFUSED: HOST IS NOT ON A PRIVATE LAN"');
check('broadcast refusal', refused.code === 2 && refused.data === 'REFUSED: HOST IS NOT ON A PRIVATE LAN');
const nobody = broadcastResult(['Broadcasting: Intent { ... }', 'Broadcast completed: result=0'].join('\n'));
check('broadcast nobody received', nobody.code === 0 && nobody.data === '');
check('broadcast no result line', broadcastResult('Error: something else').code === null);

if (failures.length) {
  for (const f of failures) console.error(`FAILED ${f}`);
  console.error(`selftest: ${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`selftest: ${checks} checks passed (${vectors.valid.length} valid datagrams decoded, ${vectors.invalid.length} invalid dropped, against ${file})`);
