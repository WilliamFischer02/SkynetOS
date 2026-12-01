/*
 * tools/workbench-probe-ring.mjs — the options ring's picture, its cost and what it leaves the collector.
 *
 * docs/14-WORKBENCH-IDEAS.md § 25. The ring (packages/shared/workbench-ring.ts, drawn by
 * src/renderer/hologram/ring-layer.ts) in the REAL renderer, inside the globe, on this repo's own
 * map, in an Electron window that is never shown:
 *
 *   stills   every state of the ring (open, opening, dimmed sectors, an unread one, a fist pulling, a
 *            sector aimed at, the chosen one, a refusal on and off, by keys, in a corner, main's
 *            refusal after it closed, reduced motion), at 1920 x 1080 at 1/2 and 1/1, at 720 x 1280,
 *            and on the smallest canvas the Workbench allows; a census of the colours on each (a
 *            colour outside the palette fails the run); close-ups at four times.
 *   budget   the frame with the ring closed and with it open, pass by pass, GPU waited for; and the
 *            ring's own two calls timed apart. A row over the Workbench's budget fails the run; so
 *            does a ring that costs more than half a millisecond at p95.
 *   alloc    the bytes a frame leaves for the collector with the ring closed, with it open, and the
 *            ring's own two calls alone. The ring allocating fails the run.
 *
 *   npx electron tools/workbench-probe-ring.mjs [--no-stills] [--no-budget] [--no-alloc]
 *
 * Nothing of SkynetOS is started, no camera is opened, no window is shown, nothing is sent anywhere
 * and no deed is carried out: a taken sector is a number the page does nothing with. It reads this
 * repo's tree (read-only) for the map, writes the stills and ring.json to private/workbench-stills/ring/
 * (git-ignored) and its bundle to the system temp directory, and exits by itself. What fails is said
 * on the console; nothing is ever put in a dialog.
 */

import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe-ring');
const STILLS = join(REPO, 'private', 'workbench-stills', 'ring');
/** 60 frames a second with 8 ms to spare (packages/shared/workbench-budget.ts). */
const TOTAL_MS = 1000 / 60 - 8;
/** What one layer may cost at p95 (the wave-3 brief). */
const LAYER_MS = 0.5;
/** Bytes a frame under which a frame "allocates nothing": the heap's own reading is good to about this over 600 frames. */
const ALLOC_NOISE = 16;

mkdirSync(OUT, { recursive: true });
mkdirSync(STILLS, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[ring] ${new Date().toISOString()}\n`);
// To a file as well as stdout: Electron's stdout through a pipe is block buffered.
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };
const has = (name) => process.argv.includes(`--${name}`);

app.setPath('userData', join(OUT, 'userdata'));
// One CSS pixel is one device pixel, as in the JARVIS window (which cancels the OS scale).
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// `alloc` counts the bytes a frame allocates: it needs a collection on demand.
app.commandLine.appendSwitch('js-flags', '--expose-gc');
// A failure is words on the console and an exit code: never a dialog on his screen.
process.on('uncaughtException', (err) => { say(`[ring] FAILED ${err?.stack ?? err}`); app.exit(1); });

/** Folders whose contents the app sends to the `build` moon: not on the map. */
const MOON_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.vite', '.next', '.nuxt', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', 'coverage']);

/** Every path under `root`, breadth first, read-only: { path, mtime, dir }. `.git` and `private` are never entered. */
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
      if (e.name === '.git' || e.name === 'private' || MOON_DIRS.has(e.name)) continue;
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
  say(`[ring] output: ${OUT}; stills: ${STILLS}`);
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-probe-ring-page.mjs')], bundle: true, format: 'iife', globalName: 'ProbeRing', logLevel: 'warning',
    alias: { RENDERER: join(REPO, 'src/renderer/hologram/renderer.ts'), '@shared': join(REPO, 'packages/shared') }, outfile: join(OUT, 'ProbeRing.js')
  });
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#04090f;overflow:hidden}</style><body><script>window.__PROBE_TAG__="work"</script><script src="ProbeRing.js"></script>');

  const win = new BrowserWindow({
    show: false, width: 1920, height: 1280, useContentSize: true, frame: false,
    // Only this probe's window, which loads only the bundle above, gets Node: for V8's own heap figure.
    webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: true }
  });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeRing.gpu()'))}`);
  let failed = 0;

  const root = REPO.replace(/\\/g, '/');
  const files = [{ path: root, mtime: Math.round(statSync(REPO).mtimeMs), dir: true }, ...walk(REPO, 20000)];
  const loaded = await js(`ProbeRing.ringLoad(${JSON.stringify({ files, known: { containers: [root] } })})`);
  say(`[ring] the map: this repo's own tree, ${loaded.placed} files in ${loaded.slots} slots, ${loaded.countries} countries`);
  const report = { made: new Date().toISOString(), map: loaded, stills: [], budget: [], alloc: null };

  if (!has('no-stills')) {
    const views = [
      { tag: '1080', width: 1920, height: 1080, fraction: 2 },
      { tag: '1080-f1', width: 1920, height: 1080, fraction: 1, only: ['01', '06', '09'] },
      { tag: 'portrait', width: 720, height: 1280, fraction: 2, only: ['01', '03', '12'] },
      { tag: 'small-360', width: 360, height: 360, fraction: 2, only: ['01', '11'] }
    ];
    for (const view of views) {
      const result = await js(`ProbeRing.ringShots(${JSON.stringify(view)})`);
      for (const s of result.shots) {
        if (view.only && !view.only.some((n) => s.name.includes(`-${n}-`))) continue;
        if (s.error) { say(`[ring] ${s.name}: REFUSED ${s.error}`); failed++; continue; }
        writeFileSync(join(STILLS, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
        if (s.crop) writeFileSync(join(STILLS, `${s.name}-x4.png`), Buffer.from(s.crop.split(',')[1], 'base64'));
        if (s.off.length) failed++;
        report.stills.push({ file: `${s.name}.png`, says: s.says, note: s.note, size: s.size, colours: s.colours, offPalette: s.off, mode: s.mode, by: s.by, aimed: s.aimed, live: s.live, unit: s.unit, centre: s.centre, instances: s.instances, line: s.line, selected: s.selected });
        say(`[ring] ${s.name}.png ${s.size[0]}x${s.size[1]} | ring ${s.mode}${s.mode === 'held' ? ` by ${s.by}` : ''}, aimed ${s.aimed ?? '-'}, live ${s.live || 'none'} | unit ${s.unit}, middle ${s.centre.join(',')}, ${s.instances} rectangles | colours ${s.colours}${s.off.length ? ` OFF PALETTE: ${s.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'}`);
        say(`[ring]     ${s.says}${s.note ? ` — ${s.note}` : ''}${s.line ? ` — line: "${s.line}"` : ''}`);
      }
    }
  }

  if (!has('no-budget')) {
    const f = (q) => `${q.p50.toFixed(2)}/${q.p95.toFixed(2)}/${q.max.toFixed(2)}`;
    for (const [width, height, fraction] of [[1920, 1080, 2], [1920, 1080, 1], [720, 1280, 2]]) {
      const row = { width, height, fraction };
      for (const open of [false, true]) {
        const spec = { width, height, fraction, frames: 400, open };
        const synced = await js(`ProbeRing.ringBudget(${JSON.stringify({ ...spec, measure: true })})`);
        const cpu = await js(`ProbeRing.ringBudget(${JSON.stringify({ ...spec, measure: false })})`);
        row[open ? 'open' : 'closed'] = { synced, cpu };
        if (synced.error || cpu.error) { say(`[ring-budget] ${width}x${height} 1/${fraction} ${open ? 'open' : 'closed'}: ${synced.error ?? cpu.error}`); failed++; continue; }
        const over = synced.total.p95 > TOTAL_MS;
        if (over) failed++;
        say(`[ring-budget] ${width}x${height} 1/${fraction} ring ${open ? 'OPEN  ' : 'closed'} ${synced.rendered.w}x${synced.rendered.h}, ${synced.tiles} tiles, ${synced.instances} ring rectangles | GPU waited for (p50/p95/max ms): light ${f(synced.intensity)} TOTAL ${f(synced.total)}${over ? '  OVER BUDGET' : ''} | the ring's two calls: ${f(cpu.own)} CPU alone; ${f(synced.own)} with the GPU waited for and the wait itself (${f(synced.wait)}) taken off | CPU submit TOTAL ${f(cpu.total)}`);
      }
      // The ring's own cost, held to the limit: its CPU time and the GPU's own time for it (a timer query: no wait in it).
      const g = await js(`ProbeRing.ringGpuTime(${JSON.stringify({ width, height, fraction, frames: 300 })})`);
      row.gpu = g;
      const cpuOwn = row.open?.cpu?.own;
      if (g.error || !cpuOwn) { say(`[ring-budget] ${width}x${height} 1/${fraction} the ring's own GPU time: NOT MEASURED ${g.error ?? ''}`); failed++; }
      else {
        const p95 = cpuOwn.p95 + g.gpu.p95;
        const heavy = p95 > LAYER_MS;
        if (heavy) failed++;
        say(`[ring-budget] ${width}x${height} 1/${fraction} THE RING'S OWN COST, ${g.instances} rectangles: CPU ${cpuOwn.p50.toFixed(2)}/${cpuOwn.p95.toFixed(2)} + GPU alone ${g.gpu.p50.toFixed(3)}/${g.gpu.p95.toFixed(3)}/${g.gpu.max.toFixed(3)} ms (p50/p95/max, ${g.samples} queries) = ${p95.toFixed(2)} ms at p95 of ${LAYER_MS}${heavy ? '  OVER' : ''}`);
      }
      report.budget.push(row);
    }
  }

  if (!has('no-alloc')) {
    const a = await js(`ProbeRing.ringAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, frames: 600 })})`);
    report.alloc = a;
    if (a.error) { say(`[ring-alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const each = (xs) => xs.map((v) => Math.round(v)).join(', ');
      say(`[ring-alloc] 1920x1080 at 1/2, 600 frames a batch, bytes a frame (median of five batches; every batch: ...)`);
      const added = a.open.median - a.without.median;
      say(`[ring-alloc]     the whole frame, ring closed:                          ${Math.round(a.closed.median)} (${each(a.closed.all)})`);
      say(`[ring-alloc]     the whole frame, ring open and aimed (${a.instances} rectangles):  ${Math.round(a.open.median)} (${each(a.open.all)})`);
      say(`[ring-alloc]     the same frames with the ring's two calls left out:    ${Math.round(a.without.median)} (${each(a.without.all)})   so the ring adds ${Math.round(added)}`);
      say(`[ring-alloc]     the ring's two calls alone, one at a time, ${a.perCall.calls} of them: ${a.perCall.allocating} left anything for the collector; bytes a call: median ${Math.round(a.perCall.median)}, p95 ${Math.round(a.perCall.p95)}, p99 ${Math.round(a.perCall.p99)}, the most ${Math.round(a.perCall.most)} (a reading of the heap itself: ${Math.round(a.perCall.reading)})`);
      say(`[ring-alloc]     and what those two calls take, ms (p50/p95/max): ${a.aloneMs.p50.toFixed(3)}/${a.aloneMs.p95.toFixed(3)}/${a.aloneMs.max.toFixed(3)} with the GPU waited for, ${a.aloneCpuMs.p50.toFixed(3)}/${a.aloneCpuMs.p95.toFixed(3)}/${a.aloneCpuMs.max.toFixed(3)} CPU alone`);
      // The ring allocates if a CALL of its own does (the median call, or one in a hundred of them).
      if (a.perCall.median > 0 || a.perCall.p99 > ALLOC_NOISE) { failed++; say('[ring-alloc] FAILED: the ring allocates in the frame loop'); }
      // In the whole frame its share is a difference of two noisy figures: said, and failed only when it is plainly there.
      if (added > 256) { failed++; say(`[ring-alloc] FAILED: the frame allocates ${Math.round(added)} bytes more with the ring's calls in it`); }
      if (a.closed.median > ALLOC_NOISE) say(`[ring-alloc]     NOTE: the frame allocates ${Math.round(a.closed.median)} bytes with the ring CLOSED: that is not the ring's (it returns before it does anything), and is somebody else's to find`);
    }
  }

  writeFileSync(join(STILLS, 'ring.json'), JSON.stringify(report, null, 2));
  say(`[ring] ${report.stills.length} stills and ring.json in ${STILLS}`);
  say(failed ? `[ring] FAILED: ${failed}` : '[ring] PASS');
  win.destroy();
  return failed ? 1 : 0;
}

// `app.exit` with the code: the run's verdict is the process's.
app.whenReady().then(run).then((code) => code, (err) => { say(`[ring] FAILED ${err?.stack ?? err}`); return 1; }).then((code) => app.exit(code));
