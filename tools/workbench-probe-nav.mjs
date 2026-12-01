/*
 * tools/workbench-probe-nav.mjs — getting around the Workbench with the hand down, seen and measured.
 *
 * docs/14-WORKBENCH-IDEAS § 1 (bring, the thread, stations) and § 23 (the latch). The REAL renderer in
 * an Electron window that is never shown, on a REAL map (this repo's own tree, walked read-only, the
 * files git tracks), with the navigation layer drawn in its intensity pass:
 *
 *   stills   the thread after three brings by name; a bring in flight and arrived; the latch held
 *            and fading; three stations (one broken); BACK; the thread while JARVIS speaks. Into
 *            private/workbench-stills/nav/ with nav.json beside them (`private/` is ignored by git).
 *            A census of every still's colours: one outside the palette fails the probe.
 *   budget   the layer's cost with everything it draws on at once: the whole frame with it and
 *            without it (GPU waited for), and its own draw alone, in batches (the page's clock is
 *            0.1 ms). Over 0.5 ms at p95 fails the probe.
 *   alloc    bytes of heap one frame of the layer leaves: drawing everything with no turn in flight,
 *            with one in flight, and with one in flight before V8 has compiled the turn's step. The
 *            first two over the reading's own noise fail the probe; the third is reported.
 *
 *   npx electron tools/workbench-probe-nav.mjs [--no-stills] [--no-budget] [--no-alloc] [--alloc-parts]
 *            (--alloc-parts: for looking into a frame that allocates: the layer's frame, a part at a time)
 *
 * Nothing of SkynetOS is started, no camera is opened, no sound is made, no window is shown, and the
 * only git command is `git ls-files` (it changes nothing). It exits by itself; if it cannot run it
 * says why on the console and exits 1, never in a dialog.
 */

import { app, BrowserWindow, dialog } from 'electron';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe-nav');
const STILLS = join(REPO, 'private', 'workbench-stills', 'nav');
/** The layer's share of the frame (the wave-3 brief): 0.5 ms at p95. */
const LAYER_MS = 0.5;
/** Bytes a frame under which a frame "allocates nothing": what the heap's own reading is good to (tools/workbench-probe-combined.mjs). */
const ALLOC_NOISE = 16;
const PALETTE = ['#04090f', '#0b1e36', '#12466e', '#1f80b8', '#48c8f0', '#b8f4ff', '#ffffff'];
const has = (name) => process.argv.includes(`--${name}`);

mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[nav] ${new Date().toISOString()}\n`);
// To a file as well as stdout: Electron's stdout through a pipe is block buffered.
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

// Never a dialog on his screen: a failure is a line on the console and an exit code.
dialog.showErrorBox = (title, content) => { say(`[nav] FAILED ${title}: ${content}`); };
process.on('uncaughtException', (err) => { say(`[nav] FAILED ${err?.stack ?? err}`); app.exit(1); });
process.on('unhandledRejection', (err) => { say(`[nav] FAILED ${err?.stack ?? err}`); app.exit(1); });
// And never left running: whatever happens, it is gone in five minutes.
setTimeout(() => { say('[nav] FAILED: still running after five minutes'); app.exit(1); }, 5 * 60 * 1000).unref();

app.setPath('userData', join(OUT, 'userdata'));
// One CSS pixel is one device pixel, as in the JARVIS window (which cancels the OS scale).
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// The bytes a frame allocates need a collection on demand.
app.commandLine.appendSwitch('js-flags', '--expose-gc');

/** Folders the app keeps off the terrain (globe-atlas.ts `moonOf`): not walked. */
const SKIP = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.vite', '.next', '.nuxt', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', 'coverage', '.git']);

/** Every path under `root`, breadth first, read-only: { path, mtime, dir }. */
function walk(root, cap) {
  const out = [];
  const queue = [root];
  while (queue.length && out.length < cap) {
    const dir = queue.shift();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (out.length >= cap) break;
      if (SKIP.has(e.name)) continue;
      const full = join(dir, e.name);
      let st;
      try { st = statSync(full); } catch { continue; }
      out.push({ path: full.replace(/\\/g, '/'), mtime: Math.round(st.mtimeMs), dir: st.isDirectory() });
      if (st.isDirectory()) queue.push(full);
    }
  }
  return out;
}

async function run() {
  say(`[nav] output: ${OUT}`);
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-probe-nav-page.mjs')], bundle: true, format: 'iife', globalName: 'ProbeNav', logLevel: 'warning',
    alias: { RENDERER: join(REPO, 'src/renderer/hologram/renderer.ts'), '@shared': join(REPO, 'packages/shared') }, outfile: join(OUT, 'ProbeNav.js')
  });
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#04090f;overflow:hidden}</style><body><script>window.__PROBE_TAG__="work"</script><script src="ProbeNav.js"></script>');
  const win = new BrowserWindow({
    show: false, width: 1920, height: 1280, useContentSize: true, frame: false,
    // Only this probe's window, which loads only the bundle above, gets Node: for V8's own heap figure.
    webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: true }
  });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeNav.gpu()'))}`);
  let failed = 0;

  // The map: this repo's own tree, the files git tracks and the folders that hold them. As the app reads it: one country.
  const repo = REPO.replace(/\\/g, '/');
  const lower = (p) => p.toLowerCase();
  const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString().split('\n').filter(Boolean).map((f) => lower(`${repo}/${f}`)));
  for (const f of [...tracked]) for (let d = dirname(f); d.length > repo.length; d = dirname(d)) tracked.add(d);
  const files = [{ path: repo, mtime: Math.round(statSync(REPO).mtimeMs), dir: true }, ...walk(REPO, 20000).filter((e) => tracked.has(lower(e.path)))];
  const loaded = await js(`ProbeNav.navLoad(${JSON.stringify({ files, known: { roots: [repo], containers: [dirname(repo)] } })})`);
  say(`[nav] the map: ${loaded.placed} files of ${repo} in ${loaded.slots} slots, ${loaded.countries} countries, ${loaded.provinces} provinces; ${loaded.places} places a name can mean`);

  // Real names, said as he would say them. Each must be ONE place on that map.
  const places = ['intent dot ts', '14 workbench', 'board schema', 'main index'];
  // And names that are not one place: what he is told is recorded, and nothing turns.
  const asks = ['bring me handoff', 'bring me index', 'bring me the banana folder', 'bring me gesture', 'bring me workbench', 'go to its terminal', 'station nine', 'delete it', 'stop it'];
  const index = [];

  if (!has('no-stills')) {
    mkdirSync(STILLS, { recursive: true });
    const palette = new Set();
    for (const [tag, width, height, fraction] of [['nav-1080-f2', 1920, 1080, 2], ['nav-1080-f1', 1920, 1080, 1]]) {
      const result = await js(`ProbeNav.navShots(${JSON.stringify({ tag, width, height, fraction, places, asks })})`);
      for (const problem of result.problems) { failed++; say(`[nav] A NAME DID NOT RESOLVE TO ONE PLACE: ${problem}`); }
      for (const s of result.shots) {
        if (s.error) { failed++; say(`[nav] ${s.name} REFUSED: ${s.error}`); continue; }
        writeFileSync(join(STILLS, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
        // Beside it: only what the layer added (on the palette's ground), and the middle of the view three times the size.
        writeFileSync(join(STILLS, `${s.name}.layer.png`), Buffer.from(s.layerUrl.split(',')[1], 'base64'));
        writeFileSync(join(STILLS, `${s.name}.close.png`), Buffer.from(s.closeUrl.split(',')[1], 'base64'));
        if (s.off.length || s.layerOff.length) { failed++; say(`[nav] ${s.name}: A COLOUR OUTSIDE THE PALETTE: ${[...s.off, ...s.layerOff].map((c) => `${c.hex} x${c.count}`).join(' ')}`); }
        if (!s.added) { failed++; say(`[nav] ${s.name}: THE LAYER ADDED NOTHING TO THE PICTURE`); }
        palette.add(s.colours);
        index.push({ file: `${s.name}.png`, layer: `${s.name}.layer.png`, close: `${s.name}.close.png`, says: s.says, note: s.note, size: s.size, colours: s.colours, offPalette: s.off, layerPixels: s.added, layerBox: s.addedBox, segments: s.segments, thread: s.thread, here: s.here, going: s.going, stations: s.stations, latch: s.latch, turn: s.turn, log: s.log });
        say(`[nav] ${s.name}.png ${s.size[0]}x${s.size[1]} colours ${s.colours}${s.off.length ? ' OFF PALETTE' : ' (all palette)'} | the layer: ${s.segments} segments, ${s.added} device pixels changed | thread ${s.thread}, stations [${s.stations.join(', ')}], latch ${s.latch.phase} ${s.latch.caption}, turn ${s.turn.active ? `in flight, ${s.turn.leftDeg} deg to go` : s.turn.ended} | ${s.note ?? ''}`);
      }
      // What he was told, sentence by sentence, once (the same in every still's log).
      if (tag === 'nav-1080-f2') {
        const first = result.shots.find((s) => !s.error);
        for (const entry of first?.log ?? []) say(`[nav]   "${entry.heard}" -> ${entry.answer ? `${entry.answer.kind}: ${entry.answer.say}${entry.did ? ` [${entry.did}]` : ''}` : 'not a Workbench sentence'}`);
      }
    }
  }

  const budget = [];
  if (!has('no-budget')) {
    const f = (q) => `${q.p50.toFixed(2)}/${q.p95.toFixed(2)}`;
    for (const [width, height, fraction] of [[1920, 1080, 2], [1920, 1080, 1], [720, 1280, 2]]) {
      const row = await js(`ProbeNav.navBudget(${JSON.stringify({ width, height, fraction, frames: 400, places })})`);
      budget.push(row);
      if (row.error) { failed++; say(`[nav-budget] ${width}x${height} 1/${fraction}: ${row.error}`); continue; }
      const over = row.alone.p95 > LAYER_MS;
      if (over) failed++;
      say(`[nav-budget] ${width}x${height} 1/${fraction} ${row.rendered.w}x${row.rendered.h} | ${row.segments} segments, thread ${row.thread}, ${row.stations} stations, latch ${row.latch} | the layer alone, GPU waited for: ${f(row.alone)} ms (CPU ${f(row.cpu)}) | the frame: light ${f(row.withLayer.intensity)} with, ${f(row.without.intensity)} without; total ${f(row.withLayer.total)} with, ${f(row.without.total)} without (p50/p95 ms)${over ? `  OVER ${LAYER_MS} MS` : ''}`);
    }
  }

  // For looking into a frame that allocates: the layer's frame, a part at a time.
  if (has('alloc-parts')) say(`[nav-alloc-parts] ${JSON.stringify(await js(`ProbeNav.navAllocParts(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, places })})`))}`);

  let alloc = null;
  if (!has('no-alloc')) {
    alloc = await js(`ProbeNav.navAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, frames: 600, places })})`);
    if (alloc.error) { failed++; say(`[nav-alloc] ${alloc.error}`); }
    else {
      const list = (xs) => xs.map((b) => b.toFixed(1)).join(', ');
      const leaves = alloc.steady > ALLOC_NOISE || alloc.turning > ALLOC_NOISE;
      if (leaves) failed++;
      say(`[nav-alloc] steady (everything drawn, no turn in flight, ${alloc.steadySegments} segments): ${alloc.steady.toFixed(1)} bytes a frame (batches of ${alloc.frames}: ${list(alloc.steadyBatches)})`);
      say(`[nav-alloc] turning (a turn in flight on ${(alloc.shareInFlight * 100).toFixed(0)} % of frames, ${alloc.segments} segments): ${alloc.turning.toFixed(1)} bytes a frame (${list(alloc.turningBatches)})`);
      say(`[nav-alloc] turning, before V8 has compiled the turn's step (in flight on ${(alloc.coldShareInFlight * 100).toFixed(0)} % of frames): ${alloc.cold.toFixed(1)} bytes a frame (${list(alloc.coldBatches)}): the lower tiers box every fraction; reported, not held${leaves ? '  A FRAME ALLOCATES' : ''}`);
    }
  }

  if (!has('no-stills')) {
    writeFileSync(join(STILLS, 'nav.json'), JSON.stringify({ made: new Date().toISOString(), map: loaded, palette: PALETTE, places, asks, stills: index, budget, alloc }, null, 2));
    say(`[nav] stills and nav.json in ${STILLS}`);
  }
  say(failed ? `[nav] FAILED: ${failed}` : '[nav] PASS');
  win.destroy();
  return failed ? 1 : 0;
}

app.whenReady().then(run).then((code) => { process.exitCode = code; }).catch((err) => { say(`[nav] FAILED ${err?.stack ?? err}`); process.exitCode = 1; }).finally(() => app.quit());
