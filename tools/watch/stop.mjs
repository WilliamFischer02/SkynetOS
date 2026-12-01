#!/usr/bin/env node
// Stops the stream on the watch: the app stops its service, unregisters the sensors, closes the
// socket and releases the wake lock.
//
//   node tools/watch/stop.mjs [--serial <serial>] [--force]
//
// It sends a broadcast to the app's control receiver, which only the adb shell may reach:
//
//   adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.STOP --include-stopped-packages
//
// --force kills the app's process outright (adb shell am force-stop) instead of asking it to stop.

import { PACKAGE, RECEIVER, STOP_ACTION, adb, broadcastResult, parseArgs, pickDevice, runMain, serviceRunning, sleep, stop } from './lib.mjs';

runMain('stop', () => {
  const { flags } = parseArgs(process.argv.slice(2), ['serial']);
  const device = pickDevice(flags.serial);
  const serial = device.serial;

  if (flags.force) {
    adb(['shell', 'am', 'force-stop', PACKAGE], { serial });
    console.log(`Force-stopped ${PACKAGE} on ${serial}.`);
  } else {
    const r = adb(['shell', 'am', 'broadcast', '-n', RECEIVER, '-a', STOP_ACTION, '--include-stopped-packages'], { serial, allowFailure: true });
    const said = `${r.stdout}${r.stderr}`.trim();
    const result = broadcastResult(said);
    if (r.status !== 0 || result.code === null) stop(`The watch did not take the stop:\n${said}\nTry: node tools/watch/stop.mjs --force`);
    if (result.code === 0 && serviceRunning(serial)) {
      stop(
        'Nothing on the watch received the stop, and its stream service is running.\n' +
          'The copy on the watch is probably the first build, which was stopped a different way.\n' +
          'Stop it with the STOP control on the watch, or: node tools/watch/stop.mjs --force',
      );
    }
  }

  // Believe the watch, not the command: wait for the service to be gone.
  for (let i = 0; i < 10; i++) {
    if (!serviceRunning(serial)) {
      console.log('Stopped: the stream service is no longer running on the watch.');
      return;
    }
    sleep(300);
  }
  stop('The stream service is STILL running on the watch after 3 seconds.\nStop it from the watch (the STOP control), or: node tools/watch/stop.mjs --force');
});
