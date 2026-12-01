/*
 * tools/gesture-inject-parent.mjs — a parent for the injector helper whose only job is to be killed.
 *
 * Part of `tools/gesture-inject-probe.ts orphan`, which answers the question the whole S1 design
 * hangs on (docs/13-GESTURE.md § Safety): when SkynetOS's main process is hard-killed while a
 * button is held, does the helper still let go, and how fast?
 *
 * This file runs unchanged under plain Node and as an Electron main process (the real case). It
 * spawns the helper exactly as the app would (the probe hands it the app's own recipe from
 * src/main/services/gesture-inject.ts `helperRecipe`, in a kit file), "holds" the left button, and
 * then sends a heartbeat every few milliseconds until the probe kills it with `taskkill /F`.
 *
 * The helper is in DRY RUN (the recipe carries `-Dry <log>`): it logs what it would send and sends
 * nothing. No button goes down on this machine. This file knows nothing about the wire: the lines
 * it writes were made by the probe with the real encoder and arrive in the kit.
 *
 *   node     tools/gesture-inject-parent.mjs <kit.json>
 *   electron tools/gesture-inject-parent.mjs <kit.json>
 */

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const kitPath = process.argv.slice(2).find((a) => a.endsWith('.json'));
if (!kitPath) {
  console.error('usage: gesture-inject-parent.mjs <kit.json>   (run by tools/gesture-inject-probe.ts orphan)');
  process.exit(2);
}
const kit = JSON.parse(readFileSync(kitPath, 'utf8'));

async function main() {
  if (process.versions.electron) {
    const { app } = await import('electron');
    app.on('window-all-closed', () => {});
    await app.whenReady();
  }
  const child = spawn(kit.command, kit.args, { ...kit.options, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  child.on('exit', (code) => {
    // The helper is never meant to leave before this parent is killed.
    writeFileSync(kit.status, JSON.stringify({ failed: `the helper exited first, code ${code}` }));
    process.exit(1);
  });
  let seen = '';
  let started = false;
  let seq = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (started) return;
    seen += chunk;
    const hello = /^H \d+ (\d+) /m.exec(seen);
    if (!hello) return;
    started = true;
    child.stdin.write(kit.hold);
    setInterval(() => {
      seq += 1;
      child.stdin.write(kit.beat.replaceAll('{seq}', String(seq)));
    }, kit.beatEveryMs);
    // Give the hold a moment to be carried out, then say who to kill.
    setTimeout(() => writeFileSync(kit.status, JSON.stringify({ parent: process.pid, child: child.pid, helper: Number(hello[1]), electron: process.versions.electron ?? null })), 150);
  });
}

void main();
