#!/usr/bin/env node
// "Is the watch alive?" Listens on the watch's UDP port for a few seconds and prints what arrives:
// verified datagrams a second, each sensor's rate, battery, signal, and a ping round trip. Usable
// before the gesture daemon exists; it applies the daemon's rules (docs/13-GESTURE.md, Contract B):
// a datagram counts only if its tag verifies with the stored key, its seq advances, and it comes
// from a private-LAN address.
//
//   node tools/watch/status.mjs [--seconds 5] [--port 7422] [--no-ping]
//                               [--haptic tick|double|long [--strength 1..255]]
//
// --haptic buzzes the wrist once. --strength is the datagram's amplitude byte: 1 is the faintest,
// 255 the strongest; without it the watch plays at full strength. It changes how hard the buzz is
// only on a watch whose vibrator has amplitude control (the app logs which: adb logcat -s SkynetWatch).
//
// It cannot run while the gesture daemon does: one process owns the port.
//
// --allow-loopback is for testing against an Android emulator on this PC only (an emulator's
// traffic arrives from 127.0.0.1). It is off unless given. A real watch is never on loopback.

import { createSocket } from 'node:dgram';
import {
  DEFAULT_PORT, KIND, PATTERN, SENSOR, decode, encodeHaptic, encodePing, isPrivateIpv4, loadPairing, pairingFile,
  parseArgs, runMain, stop,
} from './lib.mjs';

runMain('status', async () => {
  const { flags } = parseArgs(process.argv.slice(2), ['seconds', 'port', 'haptic', 'strength']);
  const pairing = loadPairing();
  if (!pairing) stop(`No pairing key yet (${pairingFile()} does not exist). Run: node tools/watch/start.mjs`);
  const key = Buffer.from(pairing.key, 'hex');
  const port = flags.port ? Number(flags.port) : pairing.port ?? DEFAULT_PORT;
  const seconds = flags.seconds ? Number(flags.seconds) : 5;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) stop('--port must be a whole number from 1024 to 65535.');
  if (!(seconds >= 1 && seconds <= 3600)) stop('--seconds must be between 1 and 3600.');
  if (flags.haptic && !PATTERN[flags.haptic]) stop('--haptic is one of: tick, double, long');
  let strength = 0; // 0 on the wire means "not specified": the watch plays at full strength.
  if (flags.strength !== undefined) {
    if (!flags.haptic) stop('--strength goes with --haptic.');
    strength = Number(flags.strength);
    if (!Number.isInteger(strength) || strength < 1 || strength > 255) stop('--strength is a whole number from 1 (faintest) to 255 (strongest).');
  }
  const allowLoopback = flags['allow-loopback'] === true;

  const socket = createSocket('udp4');
  const t0 = process.hrtime.bigint();
  const now = () => process.hrtime.bigint() - t0;
  // The watch drops a PC datagram whose seq does not advance (unless the PC has been quiet for
  // 5 s), so each run starts above the last: tenths of a second since 1970, as a u32.
  let seq = Math.floor(Date.now() / 100) >>> 0;
  const nextSeq = () => {
    seq = (seq + 1) >>> 0;
    return seq;
  };

  const total = { verified: 0, samples: { accel: 0, gyro: 0, grv: 0 }, rejected: {}, stale: 0, lost: 0 };
  let second = { verified: 0, samples: { accel: 0, gyro: 0, grv: 0 } };
  const span = { accel: null, gyro: null, grv: null }; // first and last SensorEvent.timestamp seen, per sensor
  let watch = null; // learned from the first verified datagram; pings and haptics go only there
  let lastSeq = -1;
  let lastStatus = null;
  let hello = null;
  const pings = new Map();
  const rtts = [];
  let pingId = 1;
  let hapticSent = false;

  const reject = (why) => {
    total.rejected[why] = (total.rejected[why] ?? 0) + 1;
  };

  socket.on('message', (msg, from) => {
    const loopback = from.address === '127.0.0.1';
    if (!(isPrivateIpv4(from.address) || (allowLoopback && loopback))) return reject('NOT_A_LAN_ADDRESS');
    if (watch && from.address !== watch.address) return reject('NOT_THE_WATCH');
    const d = decode(key, msg);
    if (!d.ok) return reject(d.reason);
    const p = d.packet;
    if (p.seq <= lastSeq) {
      total.stale++;
      return;
    }
    if (lastSeq >= 0) total.lost += p.seq - lastSeq - 1;
    lastSeq = p.seq;
    if (!watch) {
      watch = { address: from.address, port: from.port };
      console.log(`First verified datagram from ${watch.address}:${watch.port}${loopback ? '  (LOOPBACK: a test, not a watch)' : ''}`);
    }
    watch.port = from.port;
    total.verified++;
    second.verified++;

    if (p.kind === KIND.samples) {
      for (const s of p.samples) {
        const name = SENSOR[s.sensor];
        total.samples[name]++;
        second.samples[name]++;
        if (!span[name]) span[name] = { first: s.tNs, last: s.tNs, n: 0 };
        span[name].last = s.tNs;
        span[name].n++;
      }
    } else if (p.kind === KIND.status) lastStatus = p.json;
    else if (p.kind === KIND.hello) {
      if (!hello) {
        hello = p.json;
        console.log(`Hello: model ${hello.model}, Android API ${hello.sdk}, app ${hello.app}`);
        for (const [name, s] of Object.entries(hello.sensors ?? {})) {
          console.log(s ? `  ${name.padEnd(5)} ${s.name} (${s.vendor}), minDelay ${s.minDelay} us${s.minDelay > 0 ? ` = up to ${(1e6 / s.minDelay).toFixed(0)} Hz` : ''}` : `  ${name.padEnd(5)} ABSENT on this watch`);
        }
      }
    } else if (p.kind === KIND.pong) {
      const sent = pings.get(p.id);
      if (sent !== undefined) {
        pings.delete(p.id);
        rtts.push(Number(now() - sent) / 1e6);
      }
    }
  });

  await new Promise((resolve, rejectBind) => {
    socket.once('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        rejectBind(new Error(`UDP port ${port} is already in use. The gesture daemon is probably running: it owns this port, and its own systems check (lines 7 and 8) reports the watch.`));
      } else rejectBind(e);
    });
    socket.bind(port, '0.0.0.0', resolve);
  }).catch((e) => stop(e.message));

  socket.on('error', (e) => console.error(`socket error (carrying on): ${e.message}`));
  console.log(`Listening on UDP ${port} for ${seconds} s. Key from ${pairingFile()}`);

  let elapsed = 0;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      elapsed++;
      const s = second;
      second = { verified: 0, samples: { accel: 0, gyro: 0, grv: 0 } };
      const st = lastStatus;
      const told = st ? `  batt ${st.battery ?? '?'}%${st.charging ? ' charging' : ''}  rssi ${st.rssi ?? '?'} dBm  screen ${st.screen}  dropped ${st.dropped}` : '';
      const rtt = rtts.length ? `  ping ${rtts[rtts.length - 1].toFixed(1)} ms` : '';
      console.log(`${String(elapsed).padStart(3)} s  ${String(s.verified).padStart(3)} datagrams/s  accel ${s.samples.accel} Hz  gyro ${s.samples.gyro} Hz  grv ${s.samples.grv} Hz${told}${rtt}`);

      if (watch && !flags['no-ping']) {
        const id = pingId++;
        pings.set(id, now());
        socket.send(encodePing(key, nextSeq(), now(), id), watch.port, watch.address);
      }
      if (watch && flags.haptic && !hapticSent) {
        hapticSent = true;
        socket.send(encodeHaptic(key, nextSeq(), now(), PATTERN[flags.haptic], strength, 0), watch.port, watch.address);
        console.log(`       sent haptic "${flags.haptic}" at ${strength ? `strength ${strength} of 255` : 'full strength'} to the watch: you should feel it`);
      }
      if (elapsed >= seconds) {
        clearInterval(timer);
        // One more moment for the last pong to come back.
        setTimeout(resolve, 300);
      }
    }, 1000);
  });
  socket.close();

  console.log('');
  const rejected = Object.entries(total.rejected).map(([k, v]) => `${v} ${k}`).join(', ');
  if (total.verified === 0) {
    console.log(`NOTHING VERIFIED arrived on UDP ${port} in ${seconds} s.${rejected ? ` Dropped: ${rejected}.` : ' Nothing arrived at all.'}`);
    if (total.rejected.BAD_TAG) console.log('  BAD_TAG means the watch is sending with a different key: run start.mjs again to hand it this one.');
    if (total.rejected.NOT_A_LAN_ADDRESS) console.log('  NOT_A_LAN_ADDRESS means something arrived from an address that is not on a private network.');
    if (!rejected) {
      console.log('  1. Does the watch read STREAMING? If IDLE: node tools/watch/start.mjs. If NO WI-FI: turn Wi-Fi on on the watch.');
      console.log('  2. Windows Firewall blocks inbound UDP on a "Public" network: node tools/watch/firewall.mjs prints the rule to add.');
      console.log(`  3. A VPN client's "invisible on LAN" setting, if one is installed, also stops it.`);
    }
    process.exit(1);
  }

  const all = total.verified + total.lost;
  console.log(`VERIFIED ${total.verified} datagrams in ${seconds} s (${(total.verified / seconds).toFixed(1)}/s), ${total.lost} lost in transit by seq (${((100 * total.lost) / all).toFixed(2)} %), ${total.stale} out of order${rejected ? `, dropped: ${rejected}` : ''}`);
  for (const name of ['accel', 'gyro', 'grv']) {
    const sp = span[name];
    if (!sp || sp.n < 2) {
      console.log(`  ${name.padEnd(5)} no samples`);
      continue;
    }
    // By the sensor's own timestamps: the rate the watch produced, whatever the network did.
    const hz = (sp.n - 1) / (Number(sp.last - sp.first) / 1e9);
    console.log(`  ${name.padEnd(5)} ${String(total.samples[name]).padStart(6)} samples, ${hz.toFixed(1)} Hz by sensor timestamps${lastStatus?.rate ? `, ${lastStatus.rate[name]} Hz measured by the watch` : ''}`);
  }
  if (lastStatus) console.log(`  battery ${lastStatus.battery ?? '?'}%${lastStatus.charging ? ' (charging)' : ''}, rssi ${lastStatus.rssi ?? '?'} dBm, screen ${lastStatus.screen}, dropped by the watch ${lastStatus.dropped}`);
  else console.log('  no status datagram arrived (one is sent each second)');
  if (!flags['no-ping']) {
    if (rtts.length) {
      const sorted = [...rtts].sort((a, b) => a - b);
      console.log(`  ping/pong round trip: ${rtts.length} answered of ${pingId - 1}, min ${sorted[0].toFixed(1)} ms, median ${sorted[Math.floor(sorted.length / 2)].toFixed(1)} ms, max ${sorted[sorted.length - 1].toFixed(1)} ms`);
    } else {
      console.log(`  ping/pong: ${pingId - 1} sent, none answered. The watch is sending but not hearing this PC (or the answers are blocked).`);
    }
  }
});
