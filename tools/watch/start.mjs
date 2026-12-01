#!/usr/bin/env node
// Starts the stream: hands the watch `host`, `port` and `key` over adb, which stores them and
// begins sending.
//
//   node tools/watch/start.mjs [--serial <serial>] [--host <pc ip>] [--port 7422]
//                              [--quiet-stop <seconds>] [--haptic-usage <name>]
//
// The command it runs on the watch is a broadcast to the app's control receiver, which only the
// adb shell is allowed to reach (the receiver requires android.permission.DUMP):
//
//   adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.START
//       --include-stopped-packages --es host <ip> --ei port 7422 --es key <hex32>
//
// The 16-byte key is made on first use and kept in SkynetOS's userData as gesture-watch.json
// (never in the repo). --host is only needed when the PC address on the watch's network cannot be
// worked out. --quiet-stop makes the watch stop by itself after that many seconds with nothing
// verified from the PC (off unless given: only use it when something on the PC pings the watch).
// --haptic-usage chooses the Android vibration usage the buzzes play under (hardware, media, touch,
// notification, communication, alarm, accessibility), to compare them on the wrist.

import {
  ACTIVITY, DEFAULT_PORT, RECEIVER, START_ACTION, adb, broadcastResult, deviceWifiAddress, ensurePairing, hostFor,
  isPrivateIpv4, lanAddresses, pairingFile, parseArgs, pickDevice, recordStart, runMain, serviceRunning, sleep, stop,
} from './lib.mjs';

const USAGES = ['hardware', 'media', 'touch', 'notification', 'communication', 'alarm', 'accessibility'];

function waitForService(serial, ms) {
  for (let waited = 0; waited <= ms; waited += 300) {
    if (serviceRunning(serial)) return true;
    sleep(300);
  }
  return false;
}

runMain('start', () => {
  const { flags } = parseArgs(process.argv.slice(2), ['serial', 'host', 'port', 'quiet-stop', 'haptic-usage']);
  const { pairing, created } = ensurePairing();
  console.log(created ? `Made a new pairing key: ${pairingFile()}` : `Pairing key: ${pairingFile()}`);

  const port = flags.port ? Number(flags.port) : pairing.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) stop(`--port must be a whole number from 1024 to 65535. Got: ${flags.port}`);
  let quiet = 0;
  if (flags['quiet-stop'] !== undefined) {
    quiet = Number(flags['quiet-stop']);
    if (!Number.isInteger(quiet) || quiet < 0 || quiet > 86_400) stop('--quiet-stop is a whole number of seconds.');
  }
  const usage = flags['haptic-usage'];
  if (usage !== undefined && !USAGES.includes(usage)) stop(`--haptic-usage is one of: ${USAGES.join(', ')}`);

  const device = pickDevice(flags.serial);
  const serial = device.serial;
  const watch = deviceWifiAddress(serial);
  console.log(`Watch    ${serial} ${device.model}${watch ? `, address ${watch.address} on ${watch.iface}` : ', no Wi-Fi address found'}`);

  let host = flags.host;
  if (host) {
    if (!isPrivateIpv4(host)) stop(`--host ${host} is not a private LAN address (10.x, 172.16-31.x, 192.168.x). The watch refuses anything else.`);
  } else {
    const mine = lanAddresses();
    if (!watch) {
      stop(
        'The watch reports no Wi-Fi address, so it cannot reach this PC by UDP.\n' +
          'Turn Wi-Fi on on the watch (Settings > Connections > Wi-Fi). If it is on, the watch may be using its phone over Bluetooth:\n' +
          'the app asks Android for Wi-Fi when it starts, so you can also give the PC address yourself with --host <ip>.\n' +
          `This PC's LAN addresses: ${mine.map((a) => `${a.address} (${a.name})`).join(', ') || 'none'}`,
      );
    }
    const match = hostFor(watch.address, mine);
    if (!match) {
      stop(
        `None of this PC's addresses is on the watch's network (${watch.address}/${watch.prefix}).\n` +
          `This PC has: ${mine.map((a) => `${a.address} mask ${a.netmask} (${a.name})`).join(', ') || 'no private LAN address'}\n` +
          'Put both on the same network, or name the address the watch should send to with --host <ip>.',
      );
    }
    host = match.address;
    console.log(`PC       ${host} (${match.name}), same network as the watch`);
  }

  // The key is passed to adb directly, not through a shell on this PC, and is not printed.
  const args = [
    'shell', 'am', 'broadcast', '-n', RECEIVER, '-a', START_ACTION, '--include-stopped-packages',
    '--es', 'host', host, '--ei', 'port', String(port), '--es', 'key', pairing.key,
  ];
  if (quiet > 0) args.push('--ei', 'quiet_stop_s', String(quiet));
  if (usage) args.push('--es', 'haptic_usage', usage);
  console.log(
    `adb -s ${serial} shell am broadcast -n ${RECEIVER} -a ${START_ACTION} --include-stopped-packages ` +
      `--es host ${host} --ei port ${port} --es key <hidden>${quiet > 0 ? ` --ei quiet_stop_s ${quiet}` : ''}${usage ? ` --es haptic_usage ${usage}` : ''}`,
  );
  const r = adb(args, { serial, allowFailure: true });
  const said = `${r.stdout}${r.stderr}`.trim();
  const result = broadcastResult(said);

  if (r.status !== 0 || result.code === null) stop(`The watch did not take the broadcast:\n${said}`);
  if (result.code === 0) {
    stop(
      'Nothing on the watch received the start.\n' +
        'Either the app is not installed, or the copy on the watch is the first build, which was started a different way.\n' +
        'Build and install the current one:  node tools/watch/build-direct.mjs   then   node tools/watch/install.mjs',
    );
  }
  if (result.code === 2) stop(`The watch refused the pairing: ${result.data}`);
  recordStart(pairing, host, watch?.address ?? null, serial);

  if (result.code === 3) {
    // The pairing is stored, but Android would not let the app start its service from the
    // background. Opening the app (with no extras: it reads none) puts it in front, and it then
    // carries out the start this broadcast asked for.
    console.log('The watch stored the pairing but could not start in the background; opening the app to finish the start.');
    adb(['shell', 'am', 'start', '-n', ACTIVITY], { serial, allowFailure: true });
  }

  if (!waitForService(serial, 5000)) {
    stop(
      `The watch answered "${result.data}" but its stream service is not running after 5 seconds.\n` +
        'Open "Skynet Watch" on the watch and tap START. If it says NO WI-FI, turn Wi-Fi on on the watch.\n' +
        `What the app says about itself:  adb -s ${serial} logcat -d -s SkynetWatch`,
    );
  }
  console.log(`\nThe watch answered "${result.data}" and its stream service is running.`);
  console.log('It should read STREAMING (or NO WI-FI while it waits for the network).');
  console.log('Check that datagrams arrive:   node tools/watch/status.mjs');
  console.log('If none arrive, the firewall:  node tools/watch/firewall.mjs');
});
