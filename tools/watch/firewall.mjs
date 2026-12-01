#!/usr/bin/env node
// PRINTS the Windows Firewall rule that lets the watch's datagrams in. It does not run it, and it
// changes nothing on this PC: the rule needs an elevated PowerShell and that is the owner's hand.
//
//   node tools/watch/firewall.mjs [<watch ip>] [--port 7422] [--serial <serial>]
//
// The watch's address comes from the argument, else from the connected watch, else from the last
// start.mjs.

import { DEFAULT_PORT, deviceWifiAddress, devices, isPrivateIpv4, loadPairing, parseArgs, runMain, stop } from './lib.mjs';

const RULE_NAME = 'SkynetOS watch UDP in';

runMain('firewall', () => {
  const { flags, positional } = parseArgs(process.argv.slice(2), ['port', 'serial']);
  const pairing = (() => {
    try {
      return loadPairing();
    } catch {
      return null;
    }
  })();
  const port = flags.port ? Number(flags.port) : pairing?.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) stop('--port must be a whole number from 1024 to 65535.');

  let ip = positional[0];
  let from = 'the address you gave';
  if (!ip) {
    try {
      const ready = devices().filter((d) => d.state === 'device' && (!flags.serial || d.serial === flags.serial));
      if (ready.length === 1) {
        ip = deviceWifiAddress(ready[0].serial)?.address;
        from = `the connected watch (${ready[0].serial})`;
      }
    } catch {
      // adb missing or no device: fall through to the stored address.
    }
  }
  if (!ip && pairing?.lastStart?.watch) {
    ip = pairing.lastStart.watch;
    from = `the last start.mjs (${pairing.lastStart.at})`;
  }
  if (!ip) {
    stop(
      'The watch\'s address is not known. Give it: node tools/watch/firewall.mjs <watch ip>\n' +
        'It is on the watch under Settings > Connections > Wi-Fi > the network > IP address, and on the Wireless debugging screen.',
    );
  }
  if (!isPrivateIpv4(ip)) stop(`${ip} is not a private LAN address (10.x, 172.16-31.x, 192.168.x). The rule is only ever written for the watch on the home network.`);

  console.log(`This script changes nothing. It prints one command for you to run yourself.

WHY: the watch sends its motion to this PC as UDP datagrams on port ${port}. Windows Firewall blocks
unsolicited inbound traffic on a network marked "Public", which this PC's network is, so the
datagrams are dropped before any program sees them.

THE RULE allows exactly this and nothing more: inbound, UDP only, local port ${port} only, and only
from the watch's address ${ip} (${from}).

Open PowerShell AS ADMINISTRATOR (Start, type "powershell", right-click, Run as administrator) and paste:

  New-NetFirewallRule -DisplayName "${RULE_NAME}" -Direction Inbound -Action Allow -Protocol UDP -LocalPort ${port} -RemoteAddress ${ip} -Profile Public

To see the rule later:   Get-NetFirewallRule -DisplayName "${RULE_NAME}" | Get-NetFirewallAddressFilter
To remove it:            Remove-NetFirewallRule -DisplayName "${RULE_NAME}"
If the watch's address changes (the router may hand it a new one), remove the rule and add it again
with the new address, or reserve the watch's address in the router.
To check which profile the network is on:   Get-NetConnectionProfile   (the rule above is for "Public")

TWO THINGS THAT DEFEAT AN ALLOW RULE:
  1. A BLOCK rule wins over an allow rule. The first time a program listens on the network, Windows
     asks "Allow access?"; closing or cancelling that prompt leaves block rules for that program
     (python.exe for the gesture daemon, node.exe for tools/watch/status.mjs). If datagrams still do
     not arrive, look for them and delete them (elevated PowerShell):
       Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True | Format-Table DisplayName, Profile
       Remove-NetFirewallRule -DisplayName "<the python or node entry>"
  2. A VPN client's "invisible on LAN" setting makes this PC unreachable from every device on the
     home network, the watch included. If a VPN client is installed, turn that setting off while on
     the home network.

Then check:   node tools/watch/status.mjs`);
});
