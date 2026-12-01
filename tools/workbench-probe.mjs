/*
 * tools/workbench-probe.mjs — the Workbench's picture and its frame budget, measured, on this GPU.
 *
 * docs/14-WORKBENCH.md makes three claims a unit test cannot hold, because they are about pixels
 * and milliseconds on a real GPU. This runs the real renderer, by hand, in an Electron window that
 * is never shown, and answers them:
 *
 *   identity   With the Workbench at rest, is the picture the one the hologram drew before it had a
 *              camera? Renders the same 630 frames (every mood, both level streams, a focus coming
 *              and going) with the working tree's renderer and with the renderer of a baseline
 *              revision, at four canvas sizes, and compares 48 captured frames byte for byte.
 *              Exits 1 on any difference.
 *   budget     What does a frame cost? For 1920 x 1080 and 720 x 1280, at fractions 1/1 to 1/4,
 *              outside, mid-flight and inside: the simulation and every pass, three ways (CPU submit
 *              time, the repo's own figure; with the GPU waited for after each pass; and the GPU's
 *              own time for the whole frame from a timer query). Exits 1 if any frame is over the
 *              budget in packages/shared/workbench-budget.ts.
 *   shots      Stills of OUTSIDE, mid-flight and INSIDE, with a census of the colours on each.
 *   world      The world layer (docs/14 § The world) on a REAL map: this repo's own tree is walked
 *              (read-only), every path claimed into the slot table by the code main's atlas store
 *              uses, and the result drawn. Stills (outside, on the way in, inside, a border close-up,
 *              a full globe), the name-to-glyph contact sheet, and the frame budget with the globe
 *              full (4,096 files) beside the same rows with no world, so its cost is a difference.
 *              Exits 1 if a row is over the budget or a still holds a colour outside the palette.
 *
 *   npx electron tools/workbench-probe.mjs identity [--baseline <rev>]
 *   npx electron tools/workbench-probe.mjs budget
 *   npx electron tools/workbench-probe.mjs shots
 *   npx electron tools/workbench-probe.mjs world [--stills <dir>] [--sheet <dir>] [--no-budget]
 *   npx electron tools/workbench-probe.mjs presence [--recording <HandFrame .jsonl>]
 *              (a HAND played into the scene, docs/14 § Presence: stills of the reticle following, a tap
 *              anticipated, its ripple, a grab and its release, the fist's ring, tracking unsure and
 *              every no-hand state, into private/workbench-stills/presence/, and the frame budget with
 *              the animation engine busy. Its halves: tools/workbench-probe-presence.mjs and -page.mjs.)
 *   npx electron tools/workbench-probe.mjs orbits [--no-budget] [--no-stills]
 *              (the ORBIT LAYER, docs/14 § The orbit, fed a replay of real files of this repo: stills of
 *              eight satellites outside and inside, a card in each state, a file flying up and one going
 *              home, into private/workbench-stills/orbits/, and the frame budget with eight cards and
 *              every trail live. Its halves: tools/workbench-probe-orbits.mjs and -orbits-page.mjs.)
 *   npx electron tools/workbench-probe.mjs combined [--no-budget] [--no-stills] [--no-alloc] [--runs 3]
 *              (EVERY LAYER IN ONE SCENE: a full globe of 4,096 tiles, eight cards with their trails, a
 *              touch from the feed every 2.6 s and a recorded hand driving presence. The frame budget
 *              pass by pass at 1920 x 1080 and 720 x 1280 (p50 / p95 / max), what else was running on
 *              the machine, the bytes a frame leaves for the collector, and the combined stills into
 *              private/workbench-stills/combined/. Its halves: tools/workbench-probe-combined.mjs and
 *              -combined-page.mjs.)
 *
 * Nothing of SkynetOS is started, no window is shown, and nothing is written but the output folder
 * (the system temp directory, printed first) and, for `world`, the folders named by `--stills` and
 * `--sheet`. The baseline is read with `git archive`, which changes nothing in the repo. What this
 * does NOT measure is in docs/14 § What the probe cannot see.
 */

import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { combined } from './workbench-probe-combined.mjs';
import { orbits } from './workbench-probe-orbits.mjs';
import { presence } from './workbench-probe-presence.mjs';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe');
// `presence` (docs/14 § Presence): a hand played into the scene. Its two halves are tools/workbench-probe-presence*.mjs.
const MODES = ['identity', 'budget', 'shots', 'world', 'presence', 'orbits', 'combined'];
const mode = process.argv.find((a) => MODES.includes(a));
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
/** The last commit before the Workbench's camera: the renderer `identity` compares against. */
const BASELINE = flag('baseline', '91ec8d4');

mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[probe] ${mode ?? 'no mode'} ${new Date().toISOString()}\n`);
// To a file as well as stdout: Electron's stdout through a pipe is block buffered (see wizard-layout-probe.mjs).
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

app.setPath('userData', join(OUT, 'userdata'));
// One CSS pixel is one device pixel, as in the JARVIS window (which cancels the OS scale).
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// `combined` counts the bytes a frame allocates: it needs a collection on demand.
if (mode === 'combined') app.commandLine.appendSwitch('js-flags', '--expose-gc');

async function bundle(name, renderer, shared, entry = 'workbench-probe-page.mjs') {
  await build({
    entryPoints: [join(REPO, 'tools', entry)], bundle: true, format: 'iife', globalName: name, logLevel: 'warning',
    alias: { RENDERER: renderer, '@shared': shared }, outfile: join(OUT, `${name}.js`)
  });
}

const SHOTS = [
  { name: 'outside', state: 'outside' }, { name: 'mid-30', state: 0.3 }, { name: 'mid-62', state: 0.62 }, { name: 'mid-84', state: 0.84 }, { name: 'mid-90', state: 0.9 },
  { name: 'inside', state: 'inside' }, { name: 'inside-selected', state: 'inside', select: true },
  { name: 'inside-radius-min', state: 'inside', radius: 0.1 }, { name: 'inside-radius-max', state: 'inside', radius: 9 }, { name: 'inside-listening', state: 'inside', mood: 'listening' }
];

async function run() {
  if (!mode) { say(`usage: npx electron tools/workbench-probe.mjs ${MODES.join(' | ')} [--baseline <rev>]`); return 2; }
  say(`[probe] output: ${OUT}`);
  // `presence` bundles its own page side, which is the phase-1 page and a hand to play into it.
  await bundle('ProbeWork', join(REPO, 'src/renderer/hologram/renderer.ts'), join(REPO, 'packages/shared'), mode === 'presence' ? 'workbench-probe-presence-page.mjs' : mode === 'orbits' ? 'workbench-probe-orbits-page.mjs' : mode === 'combined' ? 'workbench-probe-combined-page.mjs' : undefined);
  if (mode === 'identity') {
    const base = join(OUT, 'baseline');
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    const tar = join(OUT, 'baseline.tar');
    writeFileSync(tar, execFileSync('git', ['archive', '--format=tar', BASELINE, 'src/renderer/hologram', 'packages/shared'], { cwd: REPO, maxBuffer: 256 * 1024 * 1024 }));
    // Relative names from the folder itself: a drive letter's colon means a remote host to GNU tar (Git Bash's), not to Windows' own.
    execFileSync('tar', ['-xf', 'baseline.tar', '-C', 'baseline'], { cwd: OUT });
    await bundle('ProbeBase', join(base, 'src/renderer/hologram/renderer.ts'), join(base, 'packages/shared'));
    say(`[identity] baseline ${BASELINE}: ${execFileSync('git', ['log', '-1', '--format=%h %ad %s', '--date=short', BASELINE], { cwd: REPO }).toString().trim()}`);
  }
  if (mode === 'world') {
    await bundle('ProbeWorld', join(REPO, 'src/renderer/hologram/renderer.ts'), join(REPO, 'packages/shared'), 'workbench-probe-world.mjs');
    // The window's own face, beside the page: the world's labels do not need it (their letters are
    // data), but whatever else in the picture is painted by a 2D canvas should be set in it.
    copyFileSync(join(REPO, 'assets/fonts/DepartureMono-Regular.otf'), join(OUT, 'DepartureMono-Regular.otf'));
  }
  writeFileSync(join(OUT, 'index.html'), `<!doctype html><meta charset="utf-8"><style>${
    mode === 'world' ? '@font-face{font-family:"Departure Mono";src:url("DepartureMono-Regular.otf")}' : ''
  }html,body{margin:0;background:#04090f;overflow:hidden}</style><body>${
    mode === 'identity' ? '<script>window.__PROBE_TAG__="base"</script><script src="ProbeBase.js"></script>' : ''
  }<script>window.__PROBE_TAG__="work"</script><script src="ProbeWork.js"></script>${mode === 'world' ? '<script src="ProbeWorld.js"></script>' : ''}`);

  const win = new BrowserWindow({
    show: false, width: 1920, height: 1280, useContentSize: true, frame: false,
    // `combined` reads V8's own heap figure (node:v8), as the engine's tests do: only this probe's window, which loads only the bundle above, gets Node.
    webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: mode === 'combined' } });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeWork.gpu()'))}`);
  let failed = 0;

  if (mode === 'identity') {
    const keep = [0, 1, 60, 149, 151, 200, 260, 300, 421, 480, 560, 629];
    for (const [w, h] of [[480, 480], [330, 330], [640, 900], [767, 767]]) {
      const rows = await js(`(() => {
        const keep = ${JSON.stringify(keep)};
        const a = ProbeBase.identityRun(${w}, ${h}, 630, keep), b = ProbeWork.identityRun(${w}, ${h}, 630, keep), again = ProbeWork.identityRun(${w}, ${h}, 630, keep);
        return keep.map((frame, i) => {
          const x = a.shots[i], y = b.shots[i], z = again.shots[i];
          let differing = 0, runToRun = 0, lit = 0;
          for (let j = 0; j < x.length; j++) { if (x[j] !== y[j]) differing++; if (y[j] !== z[j]) runToRun++; }
          for (let j = 0; j < x.length; j += 4) if (x[j] + x[j + 1] + x[j + 2] > 60) lit++;
          return { frame, bytes: x.length, differing, runToRun, lit };
        });
      })()`);
      for (const r of rows) {
        if (r.differing) failed++;
        say(`[identity] ${w}x${h} frame ${String(r.frame).padStart(3)}: ${r.bytes} bytes, ${r.differing} differ from ${BASELINE}, ${r.runToRun} differ run to run, ${r.lit} lit pixels`);
      }
    }
    say(failed ? `[identity] FAILED: ${failed} frames differ from ${BASELINE}` : `[identity] PASS: 48 frames at four sizes, every one byte-identical to the renderer at ${BASELINE}`);
  }

  if (mode === 'budget') {
    // packages/shared/workbench-budget.ts `WB_BUDGET.totalMs`: 60 frames a second with 8 ms to spare.
    const TOTAL_MS = 1000 / 60 - 8;
    const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}`;
    const table = [];
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const fraction of [1, 2, 3, 4]) {
        for (const state of ['outside', 'mid', 'inside']) {
          const spec = { width, height, fraction, state, frames: 400 };
          const g = await js(`ProbeWork.gpuTimeRun(${JSON.stringify({ ...spec, frames: 300 })})`);
          const synced = await js(`ProbeWork.budgetRun(${JSON.stringify({ ...spec, measure: true })})`);
          const cpu = await js(`ProbeWork.budgetRun(${JSON.stringify({ ...spec, measure: false })})`);
          table.push({ spec, gpu: g, synced, cpu });
          if (synced.error || cpu.error) { say(`[budget] ${width}x${height} 1/${fraction} ${state}: ${synced.error ?? cpu.error}`); failed++; continue; }
          const over = synced.total.p95 > TOTAL_MS;
          if (over) failed++;
          say(`[budget] ${width}x${height} 1/${fraction} ${state.padEnd(7)} ${synced.rendered.w}x${synced.rendered.h} | GPU waited for: sim ${f(synced.sim)} light ${f(synced.intensity)} dither ${f(synced.post)} blocks ${f(synced.upscale)} icons ${f(synced.overlay)} TOTAL ${f(synced.total)} | CPU submit TOTAL ${f(cpu.total)} | GPU alone ${g.error ? 'n/a' : `${g.gpu.p50.toFixed(3)}/${g.gpu.p95.toFixed(3)}`} (p50/p95 ms)${over ? '  OVER BUDGET' : ''}`);
        }
      }
    }
    writeFileSync(join(OUT, 'budget.json'), JSON.stringify(table, null, 2));
    say(failed ? `[budget] FAILED: ${failed} rows over ${TOTAL_MS.toFixed(2)} ms at p95` : `[budget] PASS: every row is under ${TOTAL_MS.toFixed(2)} ms at p95 with the GPU waited for (60 frames a second, 8 ms to spare)`);
  }

  if (mode === 'shots') {
    for (const [width, height, tag] of [[1920, 1080, '1080'], [720, 1280, 'portrait']]) {
      for (const fraction of tag === '1080' ? [2, 1, 3] : [2]) {
        for (const spec of fraction === 2 ? SHOTS : SHOTS.filter((s) => s.name === 'inside')) {
          const r = await js(`ProbeWork.shot(${JSON.stringify({ ...spec, name: `${tag}-f${fraction}-${spec.name}`, width, height, fraction })})`);
          writeFileSync(join(OUT, `${r.name}.png`), Buffer.from(r.url.split(',')[1], 'base64'));
          say(`[shot] ${r.name}.png ${r.size[0]}x${r.size[1]} enter ${r.enter.toFixed(2)} colours ${r.colours}${r.error ? ` REFUSED: ${r.error}` : ''} ${JSON.stringify(r.readout)}`);
        }
      }
    }
  }
  if (mode === 'world') failed += await world(js);
  // A hand played into the scene: stills into private/workbench-stills/presence/, and the budget with the animation engine busy.
  if (mode === 'presence') failed += await presence(js, { say, flag, repo: REPO });
  // The orbit layer on a replay of real files: stills into private/workbench-stills/orbits/, and its frame budget.
  if (mode === 'orbits') failed += await orbits(js, { say, flag, repo: REPO });
  // Every layer in one scene: the budget with everything on, the bytes a frame allocates, the combined stills.
  if (mode === 'combined') {
    /** The DevTools sampling heap profiler round `body`: which functions allocated, and how much. */
    const profile = async (body) => {
      const dbg = win.webContents.debugger;
      dbg.attach('1.3');
      try {
        await dbg.sendCommand('HeapProfiler.enable');
        // Everything allocated, not only what is still alive when the sampling stops: garbage is the point.
        await dbg.sendCommand('HeapProfiler.startSampling', { samplingInterval: 64, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
        await body();
        return (await dbg.sendCommand('HeapProfiler.stopSampling')).profile;
      } finally { dbg.detach(); }
    };
    failed += await combined(js, { say, flag, repo: REPO, out: OUT, walk, moonDirs: MOON_DIRS, profile });
  }
  win.destroy();
  return failed ? 1 : 0;
}

/* ────────────────────────── world: the map of this repo's own tree ────────────────────────── */

/** Folders whose contents the app sends to the `build` moon (globe-atlas.ts `moonOf`): walked apart, only to fill a globe. */
const MOON_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.vite', '.next', '.nuxt', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', 'coverage']);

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

const PALETTES = [
  new Set(['#04090F', '#0B1E36', '#12466E', '#1F80B8', '#48C8F0', '#B8F4FF', '#FFFFFF']),
  new Set(['#0F0904', '#3A2208', '#6E4412', '#B87A1E', '#F0BE46', '#FFE9B8', '#FFFFFF'])
];

async function world(js) {
  const stills = flag('stills', null);
  const sheetDir = flag('sheet', null);
  const noBudget = process.argv.includes('--no-budget');
  for (const dir of [stills, sheetDir]) if (dir) mkdirSync(dir, { recursive: true });
  let failed = 0;
  const repo = REPO.replace(/\\/g, '/');
  await js(`document.fonts.load('11px "Departure Mono"').then(() => true, () => false)`);

  // The repo's own tree: the terrain (everything the app keeps on the globe), and apart from it the
  // dependency and build folders, used only to fill the globe to its last slot for the budget.
  const root = { path: repo, mtime: Math.round(statSync(REPO).mtimeMs), dir: true };
  const terrain = [root, ...walk(REPO, { cap: 20000, skip: (name) => MOON_DIRS.has(name) })];
  const fill = [];
  for (const name of ['node_modules', 'out', 'release']) {
    try { if (statSync(join(REPO, name)).isDirectory()) fill.push(...walk(join(REPO, name), { cap: 2400, skip: () => false })); } catch { /* not there */ }
  }
  say(`[world] walked ${repo}: ${terrain.length} paths on the terrain, ${fill.length} more from dependency and build folders (kept apart)`);
  const save = (name, url) => {
    const bytes = Buffer.from(url.split(',')[1], 'base64');
    writeFileSync(join(OUT, `${name}.png`), bytes);
    if (stills) writeFileSync(join(stills, `${name}.png`), bytes);
  };
  const describe = (info) => `${info.placed} files in ${info.slots} slots, ${info.countries.length} countries, ${info.provinces} provinces; borders: coast ${info.coast}, country ${info.country}, province ${info.province}; graph ${info.graphMs.toFixed(1)} ms, placing ${info.claimMs.toFixed(1)} ms; evicted ${info.evicted}`;
  const shoot = async (spec) => {
    const r = await js(`ProbeWorld.worldShot(${JSON.stringify(spec)})`);
    if (r.error) { say(`[world] ${spec.name}: REFUSED ${r.error}`); failed++; return r; }
    save(r.name, r.url);
    if (r.crop) save(`${r.name}-closeup`, r.crop);
    const off = r.colours.filter((c) => !PALETTES.some((set) => set.has(c.hex)));
    if (off.length) failed++;
    say(`[world] ${r.name}.png ${r.size[0]}x${r.size[1]} enter ${r.enter.toFixed(2)} | ${r.world.files} tiles, hover ${r.readout.hover ?? '-'}, selected ${r.readout.selected ?? '-'} | colours ${r.colours.length}${off.length ? ` OFF PALETTE: ${off.map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'} | frame ${r.passes.total.toFixed(1)} ms`);
    return r;
  };
  const only = flag('only', null);
  const want = (name) => !only || name.includes(only);

  // What git tracks, with the folders that hold it: the repo as its author keeps it, without the
  // scratch folders beside it. About half a globe, so the map has sea round its countries.
  const lower = (p) => p.toLowerCase();
  const trackedFiles = execFileSync('git', ['ls-files'], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString().split('\n').filter(Boolean).map((f) => lower(`${repo}/${f}`));
  const tracked = new Set(trackedFiles);
  for (const f of trackedFiles) for (let d = dirname(f); d.length > repo.length; d = dirname(d)) tracked.add(d);
  const kept = terrain.filter((e) => e === root || tracked.has(lower(e.path)));
  say(`[world] of those, ${kept.length} are tracked by git or hold something that is`);

  // 1. The tracked tree with the repo's top-level folders standing as countries, so that countries
  //    touch and the borders between them, the tints and the frames can be seen. (In the app a repo
  //    is one country; this is what several repos side by side look like, made from one.)
  const many = await js(`ProbeWorld.buildWorld(${JSON.stringify(kept)}, ${JSON.stringify({ containers: [repo] })})`);
  say(`[world] FOLDERS AS COUNTRIES: ${describe(many)}`);
  say(`[world]   glyphs: ${Object.entries(many.byGlyph).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(', ')}`);
  say(`[world]   at the centre: ${many.focus?.path} (${many.focus?.action})`);
  for (const c of many.countries.slice(0, 16)) say(`[world]   ${c.name.padEnd(18)} ${String(c.size).padStart(5)} slots  tint ${c.tint}  frame ${c.motif.padEnd(10)} touches ${c.touches}`);
  for (const spec of [
    { name: 'world-1080-outside', width: 1920, height: 1080, fraction: 2, state: 0.24, scene: 'none' },
    { name: 'world-1080-approach', width: 1920, height: 1080, fraction: 2, state: 0.62 },
    { name: 'world-1080-inside', width: 1920, height: 1080, fraction: 2, state: 'inside', select: true, hover: true, crop: [600, 330, 480, 270, 4] },
    { name: 'world-1080-inside-reading', width: 1920, height: 1080, fraction: 2, state: 'inside', scene: 'read', phase: 5 },
    { name: 'world-1080-inside-wide', width: 1920, height: 1080, fraction: 2, state: 'inside', radius: 2.2, hover: true },
    { name: 'world-1080-inside-f1', width: 1920, height: 1080, fraction: 1, state: 'inside', select: true, hover: true },
    { name: 'world-portrait-inside', width: 720, height: 1280, fraction: 2, state: 'inside', hover: true },
    { name: 'world-1080-fault', width: 1920, height: 1080, fraction: 2, state: 'inside', mood: 'fault', hover: true }
  ]) if (want(spec.name)) await shoot(spec);

  // 2. As the app would have it: the repo is one country, its top-level folders its provinces.
  const one = await js(`ProbeWorld.buildWorld(${JSON.stringify(kept)}, ${JSON.stringify({ roots: [repo], containers: [dirname(repo)] })})`);
  say(`[world] ONE COUNTRY (as the app reads this repo): ${describe(one)}`);
  for (const spec of [
    { name: 'repo-1080-outside', width: 1920, height: 1080, fraction: 2, state: 0.24, scene: 'none' },
    { name: 'repo-1080-inside', width: 1920, height: 1080, fraction: 2, state: 'inside', select: true, hover: true }
  ]) if (want(spec.name)) await shoot(spec);

  // 3. A full globe: everything on the terrain, and then dependency and build files until every slot is taken.
  const full = await js(`ProbeWorld.buildWorld(${JSON.stringify([...terrain, ...fill])}, ${JSON.stringify({ containers: [repo], full: true })})`);
  say(`[world] FULL GLOBE: ${describe(full)}`);
  if (full.placed < full.slots) say(`[world]   NOT FULL: ${full.placed} of ${full.slots}`);
  for (const spec of [
    { name: 'full-1080-outside', width: 1920, height: 1080, fraction: 2, state: 0.24, scene: 'none' },
    { name: 'full-1080-inside', width: 1920, height: 1080, fraction: 2, state: 'inside', select: true, hover: true },
    { name: 'full-portrait-inside', width: 720, height: 1280, fraction: 2, state: 'inside', hover: true }
  ]) if (want(spec.name)) await shoot(spec);

  // 4. The contact sheet.
  if (want('glyph-contact-sheet')) {
    const sheet = await js('ProbeWorld.sheet({ zoom: 3 })');
    save('glyph-contact-sheet', sheet.url);
    if (sheetDir) writeFileSync(join(sheetDir, 'glyph-contact-sheet.png'), Buffer.from(sheet.url.split(',')[1], 'base64'));
    say(`[world] glyph-contact-sheet.png ${sheet.size[0]}x${sheet.size[1]} (${sheet.glyphs} glyphs, each pixel ${sheet.zoom}x; letters ${sheet.font.advance} wide, capitals ${sheet.font.cap} tall)`);
  }

  // 5. The frame budget with the globe full, and the same rows without the world: its cost is the difference.
  if (!noBudget) {
    const TOTAL_MS = 1000 / 60 - 8;
    const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}`;
    const table = [];
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const fraction of [2, 1]) {
        for (const state of ['mid', 'inside']) {
          const spec = { width, height, fraction, state, frames: 400 };
          const row = { spec };
          for (const on of [true, false]) {
            const tag = on ? 'world' : 'bare';
            const g = await js(`ProbeWorld.worldGpuTime(${JSON.stringify({ ...spec, frames: 240, world: on })})`);
            const synced = await js(`ProbeWorld.worldBudget(${JSON.stringify({ ...spec, measure: true, world: on })})`);
            const cpu = await js(`ProbeWorld.worldBudget(${JSON.stringify({ ...spec, measure: false, world: on })})`);
            row[tag] = { gpu: g, synced, cpu };
            if (synced.error || cpu.error) { say(`[world-budget] ${width}x${height} 1/${fraction} ${state} ${tag}: ${synced.error ?? cpu.error}`); failed++; continue; }
            const over = on && synced.total.p95 > TOTAL_MS;
            if (over) failed++;
            say(`[world-budget] ${width}x${height} 1/${fraction} ${state.padEnd(6)} ${tag.padEnd(5)} ${on ? `${synced.world.files} tiles` : 'no world  '} | GPU waited for: light ${f(synced.intensity)} dither ${f(synced.post)} blocks ${f(synced.upscale)} overlay ${f(synced.overlay)} TOTAL ${f(synced.total)} | CPU submit: light ${f(cpu.intensity)} overlay ${f(cpu.overlay)} TOTAL ${f(cpu.total)} | GPU alone ${g.error ? 'n/a' : `${g.gpu.p50.toFixed(3)}/${g.gpu.p95.toFixed(3)}`} (p50/p95 ms)${over ? '  OVER BUDGET' : ''}`);
          }
          table.push(row);
        }
      }
    }
    writeFileSync(join(OUT, 'world-budget.json'), JSON.stringify(table, null, 2));
    say(failed ? `[world-budget] FAILED: ${failed}` : `[world-budget] PASS: every row with a full globe is under ${TOTAL_MS.toFixed(2)} ms at p95 with the GPU waited for`);
  }
  return failed;
}

app.whenReady().then(run).then((code) => { process.exitCode = code; }).catch((err) => { say(`[probe] FAILED ${err.stack ?? err}`); process.exitCode = 1; }).finally(() => app.quit());
