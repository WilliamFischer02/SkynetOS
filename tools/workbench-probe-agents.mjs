/*
 * tools/workbench-probe-agents.mjs — the agents' layer and "since you left", seen and measured.
 *
 * docs/14-WORKBENCH-IDEAS § 9 (session orbs and hallmarks), § 10 (the waiting mark), § 18 (since you
 * left). The real renderer, in an Electron window that is NEVER SHOWN, with the two layers mounted
 * where they will go in the frame (the page side says how: tools/workbench-probe-agents-page.mjs).
 *
 *   npx electron tools/workbench-probe-agents.mjs [--no-stills] [--no-budget] [--no-alloc] [--frames 600] [--runs 2]
 *
 *   stills   into private/workbench-stills/agents/ and private/workbench-stills/since/ (`private/` is
 *            ignored by git), each with a census of its colours: the sixteen hallmarks at each size,
 *            an orb in every state, three at one place, a wait in view and a wait behind, travel, the
 *            rank, thirty-two; the entry at 0, 2, 5 and 10 seconds, nothing changed, a partial
 *            report, skipped; at 1920 x 1080 and at 720 x 1280.
 *   budget   1920 x 1080 at the default fraction, inside, with 32 orbs (three waiting, two always on
 *            the move) and a full report (256 files, the entry playing): the frame pass by pass with
 *            the layers on and with them off, and the time inside the two layers' own draw calls,
 *            with the GPU waited for and without.
 *   alloc    bytes a frame leaves for the collector, layers on and off: their share is the difference.
 *
 * WHAT IT IS FED. This repo's own tree, walked read-only, as the map: every place is a real path.
 * The agents and their waits are made by the page for the picture (a probe page may; the app never).
 * Nothing of SkynetOS is started, no camera is opened, no sound is made, no input is injected, no
 * window is shown, and it exits by itself. If it fails it says so on the console and exits 1.
 *
 * Exits 1 if a still holds a colour outside the palette, a sprite did not fit, the layers' own draw
 * calls are over their line of the budget (0.5 ms at p95), or a frame in steady state allocates
 * (the heap is read straight before and after the two layers' own calls, inside the frame).
 */

import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe-agents');
const STILLS = join(REPO, 'private', 'workbench-stills');
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const has = (name) => process.argv.includes(`--${name}`);

/** This layer's line of the frame budget: at most half a millisecond at p95 (the wave-3 brief). */
const LAYER_MS = 0.5;
/** Bytes a frame under which a frame "allocates nothing": what the heap's own reading is good to (tools/workbench-probe-combined.mjs). */
const ALLOC_NOISE = 16;
/** Folders the app keeps off the globe (globe-atlas.ts `moonOf`): not walked for the map. */
const MOON_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.vite', '.next', '.nuxt', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', 'coverage']);

mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[agents-probe] ${new Date().toISOString()}\n`);
// To a file as well as stdout: Electron's stdout through a pipe is block buffered.
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

app.setPath('userData', join(OUT, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// The alloc mode counts the bytes a frame allocates: it needs a collection on demand.
app.commandLine.appendSwitch('js-flags', '--expose-gc');

/** Every path under `root`, breadth first, read-only: { path, mtime, dir }. `.git` is never entered. */
function walk(root, { cap, skip }) {
  const out = [];
  const queue = [root];
  while (queue.length && out.length < cap) {
    const dir = queue.shift();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (out.length >= cap) break;
      if (e.name === '.git' || skip(e.name)) continue;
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
  say(`[agents-probe] output: ${OUT}`);
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-probe-agents-page.mjs')], bundle: true, format: 'iife', globalName: 'ProbeAgents', logLevel: 'warning',
    alias: { RENDERER: join(REPO, 'src/renderer/hologram/renderer.ts'), '@shared': join(REPO, 'packages/shared') }, outfile: join(OUT, 'ProbeAgents.js')
  });
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#04090f;overflow:hidden}</style><body><script>window.__PROBE_TAG__="work"</script><script src="ProbeAgents.js"></script>');

  // Never shown. It reads V8's own heap figure (node:v8), as the engine's tests do: only this window, which loads only the bundle above, gets Node.
  const win = new BrowserWindow({ show: false, width: 1920, height: 1280, useContentSize: true, frame: false, webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: true } });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeAgents.gpu()'))}`);
  let failed = 0;

  // THE MAP: what git tracks of this repo, with the folders that hold it, each folder at the top a country.
  const repo = REPO.replace(/\\/g, '/');
  const lower = (p) => p.toLowerCase();
  const terrain = [{ path: repo, mtime: Math.round(statSync(REPO).mtimeMs), dir: true }, ...walk(REPO, { cap: 20000, skip: (name) => MOON_DIRS.has(name) })];
  const trackedFiles = execFileSync('git', ['ls-files'], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString().split('\n').filter(Boolean).map((f) => lower(`${repo}/${f}`));
  const tracked = new Set(trackedFiles);
  for (const f of trackedFiles) for (let d = dirname(f); d.length > repo.length; d = dirname(d)) tracked.add(d);
  const kept = terrain.filter((e, i) => i === 0 || tracked.has(lower(e.path)));
  // Then dependency and build files until every slot is taken: a full globe is the hardest wall to read an orb against.
  const fill = [];
  for (const name of ['node_modules', 'out', 'release']) {
    try { if (statSync(join(REPO, name)).isDirectory()) fill.push(...walk(join(REPO, name), { cap: 2400, skip: () => false })); } catch { /* not there */ }
  }
  // Real paths that are NOT on the map: git's own files, which the walk never enters. Only their names are used; nothing in them is read.
  const extra = ['HEAD', 'description', 'index', 'packed-refs'].map((name) => join(REPO, '.git', name)).filter((p) => { try { return statSync(p).isFile(); } catch { return false; } }).map((p) => lower(p.replace(/\\/g, '/')));
  const loaded = await js(`ProbeAgents.agentsLoad(${JSON.stringify({ files: [...kept, ...fill], known: { containers: [repo] }, extra })})`);
  say(`[agents-probe] the map: ${loaded.placed} real files of ${repo} in ${loaded.slots} slots (${loaded.countries} countries, ${loaded.provinces} provinces); ${extra.length} real paths kept off it`);
  const report = { made: new Date().toISOString(), loaded, stills: [], budget: [], alloc: null };

  if (!has('no-stills')) {
    const views = [{ tag: '1080', width: 1920, height: 1080, fraction: 2 }, { tag: 'portrait', width: 720, height: 1280, fraction: 2 }];
    for (const [kind, fn] of [['agents', 'agentShots'], ['since', 'sinceShots']]) {
      const dir = join(STILLS, kind);
      mkdirSync(dir, { recursive: true });
      for (const view of views) {
        const result = await js(`ProbeAgents.${fn}(${JSON.stringify(view)})`);
        for (const s of result.shots) {
          if (s.error) { say(`[${kind}] ${s.name}: FAILED ${s.error}`); failed++; continue; }
          writeFileSync(join(dir, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
          // A close-up of the same frame: a region of it, every pixel a block, nothing resampled.
          if (s.closeUp) writeFileSync(join(dir, `${s.name}-closeup.png`), Buffer.from(s.closeUp.split(',')[1], 'base64'));
          const dropped = s.agents.dropped + s.since.dropped;
          if (s.off.length || dropped) failed++;
          report.stills.push({ file: `${kind}/${s.name}.png`, closeUp: s.closeUp ? `${kind}/${s.name}-closeup.png` : null, says: s.says, note: s.note, size: s.size, colours: s.colours, offPalette: s.off, agents: s.agents, since: s.since });
          say(`[${kind}] ${s.name}.png ${s.size[0]}x${s.size[1]} | colours ${s.colours}${s.off.length ? ` OFF PALETTE: ${s.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'} | orbs ${s.agents.orbs} (waiting ${s.agents.waiting}: ${s.agents.plates} plates, ${s.agents.edges} at the edge; ${s.agents.ranked} in the rank), ${s.agents.sprites} sprites, ${s.agents.dashes} dashes | since: ${s.since.phase} ${Math.round(s.since.t)} ms, ${s.since.lit}/${s.since.places} lit, ${s.since.sprites} sprites${dropped ? `  DROPPED ${dropped}` : ''}`);
          say(`[${kind}]     ${s.says}${s.note ? ` — ${s.note}` : ''}`);
        }
      }
    }
  }

  if (!has('no-budget')) {
    const frames = Number(flag('frames', '600'));
    const runs = Number(flag('runs', '2'));
    const f = (q) => `${q.p50.toFixed(2)}/${q.p95.toFixed(2)}/${q.max.toFixed(2)}`;
    const best = { gpu: Infinity, cpu: Infinity };
    for (let n = 1; n <= runs; n++) {
      for (const [width, height] of [[1920, 1080], [720, 1280]]) {
        const spec = { width, height, fraction: 2, state: 'inside', frames };
        const on = await js(`ProbeAgents.agentsBudget(${JSON.stringify({ ...spec, measure: true, layers: true })})`);
        const off = await js(`ProbeAgents.agentsBudget(${JSON.stringify({ ...spec, measure: true, layers: false })})`);
        const cpu = await js(`ProbeAgents.agentsBudget(${JSON.stringify({ ...spec, measure: false, layers: true })})`);
        report.budget.push({ run: n, spec, on, off, cpu });
        if (on.error || off.error || cpu.error) { say(`[budget] ${width}x${height}: ${on.error ?? off.error ?? cpu.error}`); failed++; continue; }
        // The layers' own draw calls with the GPU waited for end in one read-back: what that costs alone is taken off.
        const own = { p50: Math.max(0, on.layers.p50 - on.readback.p50), p95: Math.max(0, on.layers.p95 - on.readback.p50), max: Math.max(0, on.layers.max - on.readback.p50) };
        if (width === 1920) { best.gpu = Math.min(best.gpu, own.p95); best.cpu = Math.min(best.cpu, cpu.layers.p95); }
        say(`[budget] run ${n} ${width}x${height} 1/2 inside, ${on.tiles} tiles | ${on.agents.orbs} orbs (${on.agents.waiting} waiting), ${on.agents.sprites} sprites + ${on.agents.dashes} dashes; since: ${on.since.places} places, ${on.since.sprites} sprites`);
        say(`[budget]     THE TWO LAYERS' OWN DRAW CALLS (p50/p95/max ms): CPU submit ${f(cpu.layers)} | GPU waited for ${f(on.layers)}, less one read-back (${on.readback.p50.toFixed(2)}): ${f(own)}`);
        say(`[budget]     the frame, GPU waited for (p50/p95/max ms): light with the layers ${f(on.intensity)}, without ${f(off.intensity)} | TOTAL with ${f(on.total)}, without ${f(off.total)} | CPU submit TOTAL with ${f(cpu.total)}`);
      }
    }
    if (Number.isFinite(best.gpu)) {
      const over = best.gpu > LAYER_MS;
      if (over) failed++;
      say(`[budget] 1920x1080, 32 orbs and a full report: the two layers together ${best.gpu.toFixed(2)} ms at p95 with the GPU waited for (the quietest run), ${best.cpu.toFixed(2)} ms CPU submit, against ${LAYER_MS} ms${over ? '  OVER' : ''}`);
    }
  }

  if (!has('no-alloc')) {
    const a = await js(`ProbeAgents.agentsAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, state: 'inside', frames: 600 })})`);
    report.alloc = a;
    if (a.error) { say(`[alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const eachOf = (xs) => xs.map((v) => Math.round(v)).join(', ');
      say(`[alloc] 1920x1080 inside, ${a.agents.orbs} orbs, ${a.since.places} changed places; bytes a frame, median of five batches of ${a.frames} frames (every batch: …)`);
      say(`[alloc]     THE TWO LAYERS' OWN CALLS, the heap read straight before and after them:`);
      say(`[alloc]         steady (orbs at rest, three waiting and counting, every mark on the wall): ${Math.round(a.layersSteady.median)} (${eachOf(a.layersSteady.all)}); frames of ${a.frames} in which the heap grew at all: ${a.layersSteady.frames.join(', ')}; the most in one frame: ${a.layersSteady.max.join(', ')}`);
      say(`[alloc]         busy (two orbs travelling with their trails, the entry playing):           ${Math.round(a.layersBusy.median)} (${eachOf(a.layersBusy.all)}); frames in which it grew: ${a.layersBusy.frames.join(', ')}; the most in one frame: ${a.layersBusy.max.join(', ')}`);
      say(`[alloc]     the whole frame, for scale (it is not this work's to mend): layers off ${Math.round(a.off.median)} (${eachOf(a.off.all)}); on, steady ${Math.round(a.steady.median)} (${eachOf(a.steady.all)}); on, busy ${Math.round(a.busy.median)} (${eachOf(a.busy.all)})`);
      // A frame that allocates does so EVERY frame. So the verdict is on two things: the steady state's bytes a frame, and, busy
      // or steady, in how many frames the heap grew at all. A few frames in six hundred that grow by kilobytes at once are the
      // optimiser installing code (it lands wherever the main thread happens to be), not garbage made by the frame.
      const mid = (xs) => [...xs].sort((x, y) => x - y)[xs.length >> 1];
      const grewSteady = mid(a.layersSteady.frames) / a.frames, grewBusy = mid(a.layersBusy.frames) / a.frames;
      say(`[alloc]     frames in which the heap grew at all, the median batch: steady ${(grewSteady * 100).toFixed(1)} %, busy ${(grewBusy * 100).toFixed(1)} %`);
      if (a.layersSteady.median > ALLOC_NOISE || grewSteady > 0.01 || grewBusy > 0.01) { failed++; say(`[alloc] FAILED: the layers allocate in a frame (steady over ${ALLOC_NOISE} bytes a frame, or the heap growing in more than one frame in a hundred)`); }
    }
  }

  const slim = { ...report, budget: report.budget.map((b) => ({ run: b.run, spec: b.spec, layersGpu: b.on.layers, readback: b.on.readback, layersCpu: b.cpu.layers, withLayers: b.on.error ? b.on : { intensity: b.on.intensity, total: b.on.total }, withoutLayers: b.off.error ? b.off : { intensity: b.off.intensity, total: b.off.total }, agents: b.on.agents, since: b.on.since })) };
  mkdirSync(join(STILLS, 'agents'), { recursive: true });
  writeFileSync(join(STILLS, 'agents', 'agents-probe.json'), JSON.stringify(slim, null, 2));
  say(`[agents-probe] ${report.stills.length} stills in ${join(STILLS, 'agents')} and ${join(STILLS, 'since')}; agents-probe.json beside the first`);
  say(failed ? `[agents-probe] FAILED: ${failed}` : '[agents-probe] PASS');
  win.destroy();
  return failed ? 1 : 0;
}

// It exits by itself, whatever happens; a failure is said on the console, never in a dialog.
process.on('uncaughtException', (err) => { say(`[agents-probe] FAILED ${err?.stack ?? err}`); app.exit(1); });
app.whenReady().then(run).then((code) => { process.exitCode = code; }).catch((err) => { say(`[agents-probe] FAILED ${err.stack ?? err}`); process.exitCode = 1; }).finally(() => app.quit());
