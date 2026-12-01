#!/usr/bin/env node
// Pairs this PC with the watch over Wi-Fi (once per PC), then connects to it (again after every
// watch restart or network change). Wraps `adb pair` and `adb connect`; changes nothing else.
//
//   node tools/watch/pair.mjs                                   what to read off the watch, in plain words
//   node tools/watch/pair.mjs <pair-ip:port> <code>             pair, then connect if adb can find the watch
//   node tools/watch/pair.mjs <pair-ip:port> <code> <ip:port>   pair, then connect to that address
//   node tools/watch/pair.mjs --connect <ip:port>               connect only (already paired)

import { adb, devices, findAdb, isPrivateIpv4, parseArgs, runMain, stop } from './lib.mjs';

const HOW = `
Pairing the watch with this PC. Both must be on the same Wi-Fi network.

ON THE WATCH, once:
  1. Settings > About watch > Software information. Tap "Software version" until the watch says
     developer mode is on (five taps).
  2. Settings > Developer options. Turn on "ADB debugging", then "Wireless debugging". If it asks,
     choose "Always allow on this network".

THERE ARE TWO DIFFERENT PORTS. This is the part that goes wrong.
  A. The PAIRING address and code. In Wireless debugging, tap "Pair new device". The watch shows an
     IP address with a port, like 192.168.1.50:37123, and a six-digit code. They are valid only
     while that screen is open. Used once per PC.
  B. The CONNECT address. It is on the Wireless debugging screen itself (go back one screen), like
     192.168.1.50:41235. The IP is the same; the port is NOT. It changes whenever Wireless debugging
     is switched off and on or the watch restarts.

ON THIS PC:
  First time:   node tools/watch/pair.mjs <A: pairing ip:port> <six-digit code> <B: connect ip:port>
  Afterwards:   node tools/watch/pair.mjs --connect <B: connect ip:port>

If the Wireless debugging screen shows no IP address, the watch is using its phone's connection
instead of Wi-Fi: turn Bluetooth off on the watch for a moment, and check Wi-Fi is on.
`;

function endpoint(text, what) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(text ?? '');
  if (!m) stop(`${what} must look like 192.168.1.50:37123 (an IP address, a colon, a port). Got: ${text ?? 'nothing'}`);
  if (!isPrivateIpv4(m[1])) stop(`${what}: ${m[1]} is not a private LAN address (10.x, 172.16-31.x, 192.168.x). The watch must be on the home network.`);
  const port = Number(m[2]);
  if (port < 1 || port > 65535) stop(`${what}: ${m[2]} is not a port number.`);
  return { ip: m[1], port, text: `${m[1]}:${port}` };
}

function connect(target) {
  const r = adb(['connect', target.text], { allowFailure: true, timeoutMs: 20_000 });
  const said = `${r.stdout}${r.stderr}`.trim();
  console.log(`adb connect ${target.text}: ${said}`);
  const ok = /connected to/.test(said) && !/failed|cannot|unable/i.test(said);
  if (!ok) {
    stop(
      'The watch did not accept the connection.\n' +
        '  - Is this the CONNECT port (on the Wireless debugging screen itself), not the pairing port?\n' +
        '  - Is Wireless debugging still on? It switches itself off when the watch leaves Wi-Fi.\n' +
        '  - Has this PC been paired? If not: node tools/watch/pair.mjs',
    );
  }
  const me = devices().find((d) => d.serial === target.text);
  console.log(me ? `Connected: ${me.serial} ${me.model} (${me.state})` : 'Connected, but adb does not list the device yet; run `adb devices` in a moment.');
  if (me && me.state === 'unauthorized') console.log('The watch is asking "Allow debugging?". Accept it there.');
  console.log('\nNext: node tools/watch/install.mjs');
}

runMain('pair', () => {
  const { flags, positional } = parseArgs(process.argv.slice(2), ['connect']);
  if (flags.help || (positional.length === 0 && !flags.connect)) {
    console.log(HOW);
    console.log(`adb: ${findAdb()}`);
    return;
  }
  if (flags.connect) {
    connect(endpoint(flags.connect, 'The connect address'));
    return;
  }

  const pairAt = endpoint(positional[0], 'The pairing address');
  const code = positional[1];
  if (!/^\d{6}$/.test(code ?? '')) stop(`The pairing code is the six digits on the watch's "Pair new device" screen. Got: ${code ?? 'nothing'}`);

  const r = adb(['pair', pairAt.text, code], { allowFailure: true, timeoutMs: 30_000 });
  const said = `${r.stdout}${r.stderr}`.trim();
  console.log(`adb pair ${pairAt.text}: ${said}`);
  if (!/Successfully paired/i.test(said)) {
    stop(
      'Pairing did not succeed.\n' +
        '  - The address and code are only good while the "Pair new device" screen is open on the watch. Open it again for a fresh pair.\n' +
        '  - Use the port from THAT screen, not the one on the Wireless debugging screen.\n' +
        '  - The PC and the watch must be on the same Wi-Fi network.',
    );
  }

  if (positional[2]) {
    connect(endpoint(positional[2], 'The connect address'));
    return;
  }
  // No connect address given: adb may already have found the watch by mDNS.
  const found = devices().find((d) => d.serial.startsWith(`${pairAt.ip}:`) || /_adb-tls-connect/.test(d.serial));
  if (found && found.state === 'device') {
    console.log(`Paired, and adb is already connected: ${found.serial} ${found.model}`);
    console.log('\nNext: node tools/watch/install.mjs');
    return;
  }
  console.log(
    '\nPaired. Now connect: go BACK to the Wireless debugging screen on the watch, read the IP address and port shown there\n' +
      '(the port is different from the pairing port), and run:\n' +
      '  node tools/watch/pair.mjs --connect <ip:port>',
  );
});
