/*
 * tools/workbench-probe-lens.mjs — READING THE WALL, seen and measured, on this GPU.
 *
 * docs/14-WORKBENCH-IDEAS.md §§ 4 and 6: the lens, the age in the fill, the whose-touch signs. The
 * real renderer, by hand, in an Electron window that is never shown:
 *
 *   stills     into private/workbench-stills/lens/ (ignored by git): the lens over a dense place,
 *              over empty ground, over a broken file, at the edge of the view, in a corner, with
 *              nothing but the keyboard's ray, with the satellites in orbit, on the portrait display;
 *              the lens opening, step by step; and the AGE of a whole wall, from inside, from a hall,
 *              and on the way in, with the files' real modification times and with a spread of dates.
 *              Every still's colours are counted: one outside the palette fails the run.
 *   budget     the frame at 1920 x 1080 with a full globe (4,096 files), lens OFF and ON, three ways:
 *              the GPU waited for after each pass, the CPU's submit time, and the GPU's own time; and
 *              the lens's own two calls on Node's clock. p50 / p95.
 *   alloc      the bytes a frame leaves for the collector, lens off and on, the ray still and moving.
 *
 *   npx electron tools/workbench-probe-lens.mjs [--no-stills] [--no-budget] [--no-alloc] [--heap] [--only <part of a still's name>] [--frames 600]
 *              (--heap: the DevTools sampling heap profiler round three thousand frames, lens off and on: WHICH functions allocate)
 *
 * WHAT IT IS FED. This repo's own tree, walked read-only, as the map: no name is invented. The DATES
 * in the "spread" stills, the whose-touch facts and the files flagged missing ARE made up, here, over
 * those real paths (tools/workbench-probe-lens-page.mjs `lensLoad`): there is no other way to see
 * five ages on a tree that was all checked out the same week. The app never does that: it draws
 * main's map. One still (`age-real-mtimes`) uses nothing made up at all.
 *
 * Nothing of SkynetOS is started, no window is shown, no camera is opened, no sound is made. It exits
 * by itself: 0, or 1 if a still holds a colour outside the palette, a row is over the budget, or the
 * lens adds bytes to a frame. A failure is said on the console, never in a dialog.
 */

import { app, BrowserWindow, dialog } from 'electron';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe-lens');
const STILLS = join(REPO, 'private', 'workbench-stills', 'lens');
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const has = (name) => process.argv.includes(`--${name}`);

/** 60 frames a second with 8 ms to spare (packages/shared/workbench-budget.ts `WB_BUDGET.totalMs`). */
const TOTAL_MS = 1000 / 60 - 8;
/** What one layer may add to a frame, p95 (the wave's rule). */
const LAYER_MS = 0.5;
/** Bytes a frame, median of the batches, under which a frame "allocates nothing": the heap's own reading is good to about this. */
const ALLOC_NOISE = 16;
const PALETTE = ['#04090F', '#0B1E36', '#12466E', '#1F80B8', '#48C8F0', '#B8F4FF', '#FFFFFF'];

mkdirSync(OUT, { recursive: true });
mkdirSync(STILLS, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[lens] ${new Date().toISOString()}\n`);
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

// Never a dialog on his screen: an error box is the console's line.
dialog.showErrorBox = (title, content) => { say(`[lens] ${title}: ${content}`); };
process.on('uncaughtException', (err) => { say(`[lens] FAILED ${err?.stack ?? err}`); process.exitCode = 1; app.quit(); });

app.setPath('userData', join(OUT, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// `alloc` counts the bytes a frame allocates: it needs a collection on demand.
app.commandLine.appendSwitch('js-flags', '--expose-gc');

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

async function run() {
  say(`[lens] output: ${OUT}; stills: ${STILLS}`);
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-probe-lens-page.mjs')], bundle: true, format: 'iife', globalName: 'ProbeLens', logLevel: 'warning',
    alias: { RENDERER: join(REPO, 'src/renderer/hologram/renderer.ts'), '@shared': join(REPO, 'packages/shared') }, outfile: join(OUT, 'ProbeLens.js')
  });
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#04090f;overflow:hidden}</style><body><script>window.__PROBE_TAG__="work"</script><script src="ProbeLens.js"></script>');
  const win = new BrowserWindow({
    show: false, width: 1920, height: 1280, useContentSize: true, frame: false,
    // Only this probe's window, which loads only the bundle above, gets Node: for V8's own heap figure and a clock finer than the page's.
    webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: true }
  });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeLens.gpu()'))}`);
  let failed = 0;
  const report = { made: new Date().toISOString(), maps: {}, stills: [], budget: [], alloc: null };

  // The repo's own tree: everything the app keeps on the globe, and apart from it the dependency and build folders, used only to fill the globe.
  const repo = REPO.replace(/\\/g, '/');
  const root = { path: repo, mtime: Math.round(statSync(REPO).mtimeMs), dir: true };
  const terrain = [root, ...walk(REPO, { cap: 20000, skip: (name) => MOON_DIRS.has(name) })];
  const fill = [];
  for (const name of ['node_modules', 'out', 'release']) {
    try { if (statSync(join(REPO, name)).isDirectory()) fill.push(...walk(join(REPO, name), { cap: 2400, skip: () => false })); } catch { /* not there */ }
  }
  const lower = (p) => p.toLowerCase();
  const trackedFiles = execFileSync('git', ['--no-optional-locks', 'ls-files'], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString().split('\n').filter(Boolean).map((f) => lower(`${repo}/${f}`));
  const tracked = new Set(trackedFiles);
  for (const f of trackedFiles) for (let d = dirname(f); d.length > repo.length; d = dirname(d)) tracked.add(d);
  const kept = terrain.filter((e) => e === root || tracked.has(lower(e.path)));
  say(`[lens] walked ${repo}: ${terrain.length} paths on the terrain (${kept.length} tracked by git or holding something that is), ${fill.length} more from dependency and build folders`);
  // Real paths, flagged as not resolving for the stills: every eleventh tracked test file. The files themselves are untouched.
  const flagged = kept.filter((e) => !e.dir && /\/test\/.*\.test\.ts$/.test(e.path)).filter((_, i) => i % 11 === 3).map((e) => lower(e.path));

  const load = async (name, files, opts) => {
    const info = await js(`ProbeLens.lensLoad(${JSON.stringify({ files, opts })})`);
    report.maps[name] = info;
    say(`[lens] MAP ${name}: ${info.placed} files in ${info.slots} slots, ${info.countries} countries, ${info.provinces} provinces | age: ${Object.entries(info.age).map(([k, v]) => `${k} ${v}`).join(', ')} | an agent's write on ${info.agent}, a change on disk on ${info.you}, board nodes on ${info.nodes}, missing ${info.missing}`);
    return info;
  };
  const only = flag('only', null);
  const shoot = async (spec) => {
    if (only && !spec.name.includes(only)) return null;
    const r = await js(`ProbeLens.lensShot(${JSON.stringify(spec)})`);
    if (r.error) { say(`[lens] ${spec.name}: REFUSED ${r.error}`); failed++; return r; }
    const bytes = Buffer.from(r.url.split(',')[1], 'base64');
    writeFileSync(join(STILLS, `${r.name}.png`), bytes);
    if (r.crop) writeFileSync(join(STILLS, `${r.name}-closeup.png`), Buffer.from(r.crop.split(',')[1], 'base64'));
    if (r.off.length) failed++;
    const lens = r.lens;
    report.stills.push({ file: `${r.name}.png`, note: r.note, size: r.size, colours: r.colours, offPalette: r.off, byPalette: Object.fromEntries(PALETTE.map((h, i) => [h, r.by[i]])), lens, plates: r.plates, platesHeld: r.platesHeld, hover: r.hover, selected: r.selected });
    say(`[lens] ${r.name}.png ${r.size[0]}x${r.size[1]} | ${r.files} tiles | lens ${lens.on ? `on: ${lens.inside} inside, ${lens.seen} on the picture, ${lens.rows} rows (${lens.chars} characters), plate ${lens.plate ? 'yes' : 'no'}, held ${lens.held}, dropped ${lens.dropped}` : 'off'} | hover ${r.hover ?? '-'} | colours ${r.colours}${r.off.length ? ` OFF PALETTE: ${r.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'}${r.note ? ` | ${r.note}` : ''}`);
    return r;
  };
  const HD = { width: 1920, height: 1080, fraction: 2, state: 'inside' };
  const TALL = { width: 720, height: 1280, fraction: 2, state: 'inside' };

  if (!has('no-stills')) {
    // 1. The files' own modification times against the clock on the wall when this ran. Nothing made up.
    await load('real', kept, { known: { containers: [repo] }, now: Date.now() });
    await shoot({ ...HD, name: 'age-real-mtimes-1080', crop: [1000, 430, 480, 270, 4] });

    // 2. A spread of dates and touches laid over the same real paths (the probe's; see the head of this file).
    await load('spread', kept, { known: { containers: [repo] }, spread: true, missing: flagged });
    await shoot({ ...HD, name: 'age-spread-1080', crop: [1000, 430, 480, 270, 4] });
    await shoot({ ...HD, name: 'age-spread-1080-hall', radius: 2.2 });
    await shoot({ ...HD, name: 'age-spread-1080-tight', radius: 0.5 });
    await shoot({ ...HD, name: 'age-spread-1080-approach', state: 0.62 });
    await shoot({ ...HD, name: 'age-spread-1080-f1', fraction: 1 });
    await shoot({ ...TALL, name: 'age-spread-portrait' });
    await shoot({ ...HD, name: 'touch-signs-1080', at: 'touched', park: true, frames: 30, crop: 'pins' });
    await shoot({ ...HD, name: 'age-spread-1080-turned', turn: [1.9, 0.25] });

    // 3. The lens.
    await shoot({ ...HD, name: 'lens-empty-1080', lens: true, at: 'empty', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-broken-1080', lens: true, at: 'broken', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-touched-1080', lens: true, at: 'touched', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-edge-right-1080', lens: true, at: 'right', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-edge-left-1080', lens: true, at: 'left', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-corner-1080', lens: true, at: 'corner' });
    await shoot({ ...HD, name: 'lens-edge-bottom-1080', lens: true, at: 'bottom' });
    await shoot({ ...HD, name: 'lens-edge-top-1080', lens: true, at: 'top' });
    await shoot({ ...HD, name: 'lens-speaking-1080', lens: true, at: 'dense', speaking: true });
    await shoot({ ...HD, name: 'lens-keys-1080', lens: true, at: 'keys', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-selected-1080', lens: true, at: 'dense', select: true, crop: 'lens' });
    await shoot({ ...HD, name: 'lens-cards-1080', lens: true, at: 'dense', cards: true });
    await shoot({ ...HD, name: 'lens-hall-1080', lens: true, at: 'dense', radius: 2.2 });
    await shoot({ ...HD, name: 'lens-f1-1080', lens: true, at: 'dense', fraction: 1 });
    await shoot({ ...TALL, name: 'lens-portrait', lens: true, at: 'dense', crop: [0, 380, 720, 520, 2] });
    await shoot({ ...TALL, name: 'lens-portrait-edge', lens: true, at: 'right' });
    // The lens opening: a third of the ring a step, then the names as half of themselves, then whole. Five frames a step.
    for (const [tag, frames] of [['1-ring-third', 2], ['2-ring-two-thirds', 7], ['3-ring-whole', 12], ['4-names-half', 17], ['5-names-whole', 23]]) {
      await shoot({ ...HD, name: `lens-opening-${tag}`, lens: true, at: 'dense', frames, crop: 'lens' });
    }
    await shoot({ ...HD, name: 'lens-off-same-place-1080', at: 'dense' });

    // 4. A dense place: every slot of the globe taken.
    await load('full', [...terrain, ...fill], { known: { containers: [repo] }, full: true, spread: true, missing: flagged });
    await shoot({ ...HD, name: 'lens-dense-1080', lens: true, at: 'dense', crop: 'lens' });
    await shoot({ ...HD, name: 'lens-dense-1080-pins', lens: true, at: 'dense', crop: 'pins' });
    await shoot({ ...TALL, name: 'lens-dense-portrait', lens: true, at: 'dense' });
    await shoot({ ...HD, name: 'age-full-globe-1080' });
  } else {
    await load('full', [...terrain, ...fill], { known: { containers: [repo] }, full: true, spread: true, missing: flagged });
  }

  // 5. The frame, lens off and on, with a full globe.
  if (!has('no-budget')) {
    const frames = Number(flag('frames', '600'));
    const f = (q) => `${q.p50.toFixed(2)}/${q.p95.toFixed(2)}`;
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const motion of ['still', 'sweep', 'turn']) {
        const row = { width, height, motion };
        for (const lens of [false, true]) {
          const spec = { width, height, fraction: 2, state: 'inside', frames, motion, lens };
          const synced = await js(`ProbeLens.lensBudget(${JSON.stringify({ ...spec, measure: true })})`);
          const cpu = await js(`ProbeLens.lensBudget(${JSON.stringify({ ...spec, measure: false })})`);
          const whole = await js(`ProbeLens.lensBudget(${JSON.stringify({ ...spec, measure: 'frame' })})`);
          const gpu = motion === 'sweep' ? await js(`ProbeLens.lensGpuTime(${JSON.stringify({ ...spec, frames: 240 })})`) : null;
          row[lens ? 'on' : 'off'] = { synced, cpu, whole, gpu };
          if (synced.error || cpu.error || whole.error) { say(`[lens-budget] ${width}x${height} ${motion} lens ${lens ? 'ON ' : 'OFF'}: ${synced.error ?? cpu.error ?? whole.error}`); failed++; continue; }
          const over = synced.total.p95 > TOTAL_MS;
          if (over) failed++;
          say(`[lens-budget] ${width}x${height} 1/2 ${motion.padEnd(5)} lens ${lens ? 'ON ' : 'OFF'} ${synced.tiles} tiles${lens ? `, ${synced.mean.inside.toFixed(1)} files inside, ${synced.mean.rows.toFixed(1)} rows, a plate in ${(synced.mean.plate * 100).toFixed(0)}% of frames` : ''}`);
          say(`[lens-budget]     GPU waited for (p50/p95 ms): light ${f(synced.intensity)} | dither ${f(synced.post)} | blocks ${f(synced.upscale)} | overlay ${f(synced.overlay)} | TOTAL ${f(synced.total)}${over ? '  OVER BUDGET' : ''}`);
          say(`[lens-budget]     GPU waited for ONCE, at the end of the frame: TOTAL ${f(whole.total)} | CPU submit: light ${f(cpu.intensity)} | overlay ${f(cpu.overlay)} | TOTAL ${f(cpu.total)}${gpu && !gpu.error ? ` | GPU alone ${gpu.gpu.p50.toFixed(3)}/${gpu.gpu.p95.toFixed(3)}` : ''}${lens ? ` | the lens's own two calls ${cpu.lensCpu.p50.toFixed(3)}/${cpu.lensCpu.p95.toFixed(3)} (max ${cpu.lensCpu.max.toFixed(3)})` : ''}`);
        }
        report.budget.push(row);
        if (row.on && row.off && !row.on.synced.error && !row.off.synced.error) {
          const added = { synced: row.on.synced.total.p95 - row.off.synced.total.p95, whole: row.on.whole.total.p95 - row.off.whole.total.p95, cpu: row.on.cpu.total.p95 - row.off.cpu.total.p95 };
          row.added = added;
          // The lens's cost is what turning it on adds: judged on the CPU's own figure and on its two calls, which no other process's GPU work can move.
          const bad = row.on.cpu.lensCpu.p95 > LAYER_MS || added.cpu > LAYER_MS;
          if (bad) failed++;
          say(`[lens-budget]     THE LENS ADDS, p95: ${added.synced.toFixed(2)} ms with the GPU waited for after each pass, ${added.whole.toFixed(2)} ms waited for once, ${added.cpu.toFixed(2)} ms of CPU submit (limit ${LAYER_MS} ms)${bad ? '  OVER' : ''}`);
        }
      }
    }
  }

  // 6. What a frame leaves for the collector.
  if (!has('no-alloc')) {
    const a = await js(`ProbeLens.lensAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, state: 'inside', frames: 600 })})`);
    report.alloc = a;
    if (a.error) { say(`[lens-alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const each = (xs) => xs.map((v) => Math.round(v)).join(', ');
      say(`[lens-alloc] 1920x1080 inside, ${a.tiles} tiles, 600 frames a batch, bytes a frame (median of five batches; every batch: …)`);
      say(`[lens-alloc]     the ray still,  lens OFF: ${Math.round(a.still.off.median)} (${each(a.still.off.all)})`);
      say(`[lens-alloc]     the ray still,  lens ON:  ${Math.round(a.still.on.median)} (${each(a.still.on.all)})`);
      say(`[lens-alloc]     the ray moving, lens OFF: ${Math.round(a.sweep.off.median)} (${each(a.sweep.off.all)})`);
      say(`[lens-alloc]     the ray moving, lens ON:  ${Math.round(a.sweep.on.median)} (${each(a.sweep.on.all)})`);
      // What is judged is what the LENS adds. The frame loop without it already leaves several kilobytes a frame
      // (docs/14 § Together, "still open": the globe's quaternions, the wisps, the orbit's cards; `--heap` names them),
      // and that is not this layer's to fix. Moving, the file under the ray changes and its plate's lines are made
      // (an event, as the selection is): the old plate made its label then too, so the lens may add nothing there either.
      const still = a.still.on.median - a.still.off.median, moving = a.sweep.on.median - a.sweep.off.median;
      say(`[lens-alloc]     THE LENS ADDS: ${Math.round(still)} bytes a frame with the ray still, ${Math.round(moving)} with it moving (limit ${ALLOC_NOISE})`);
      if (still > ALLOC_NOISE) { failed++; say('[lens-alloc] FAILED: with the ray still, the lens makes a frame allocate'); }
      if (moving > ALLOC_NOISE) { failed++; say('[lens-alloc] FAILED: the lens adds allocation to a moving ray'); }
    }
  }

  // 7. Whose bytes they are: the sampling heap profiler round a few thousand frames, by function, lens off and on.
  if (has('heap')) {
    const frames = 3000;
    for (const [lens, sweep] of [[false, false], [true, false], [false, true], [true, true]]) {
      const held = await js(`ProbeLens.lensHold(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, state: 'inside', lens, sweep })})`);
      if (held.error) { say(`[lens-heap] ${held.error}`); break; }
      const dbg = win.webContents.debugger;
      dbg.attach('1.3');
      let tree = null;
      try {
        await dbg.sendCommand('HeapProfiler.enable');
        // Everything allocated, not only what is still alive when the sampling stops: garbage is the point.
        await dbg.sendCommand('HeapProfiler.startSampling', { samplingInterval: 64, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
        await js(`ProbeLens.lensSpin(${frames}, ${sweep})`);
        tree = (await dbg.sendCommand('HeapProfiler.stopSampling')).profile;
      } finally { dbg.detach(); }
      await js('ProbeLens.lensRelease()');
      const sites = new Map();
      const walkTree = (node, parent) => {
        const f = node.callFrame;
        if (node.selfSize > 0) {
          const key = `${f.functionName || '(anonymous)'} :${f.lineNumber + 1} <- ${parent}`;
          sites.set(key, (sites.get(key) ?? 0) + node.selfSize);
        }
        for (const child of node.children ?? []) walkTree(child, f.functionName || '(anonymous)');
      };
      walkTree(tree.head, '(root)');
      const total = [...sites.values()].reduce((a, b) => a + b, 0);
      say(`[lens-heap] the ray ${sweep ? 'moving' : 'still'}, lens ${lens ? 'ON' : 'OFF'}: about ${Math.round(total / frames)} bytes a frame sampled over ${frames} frames; by function (bytes a frame, function :line of the bundle <- caller):`);
      for (const [key, size] of [...sites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 28)) say(`[lens-heap]   ${String(Math.round(size / frames)).padStart(6)}  ${key}`);
    }
  }

  writeFileSync(join(STILLS, 'lens.json'), JSON.stringify(report, (key, value) => (key === 'url' || key === 'crop' ? undefined : value), 2));
  say(`[lens] ${report.stills.length} stills and lens.json in ${STILLS}`);
  say(failed ? `[lens] FAILED: ${failed}` : '[lens] PASS');
  win.destroy();
  return failed ? 1 : 0;
}

// `app.exit`, not `app.quit`: the code is the run's, whatever the windows think of closing.
app.whenReady().then(run).catch((err) => { say(`[lens] FAILED ${err?.stack ?? err}`); return 1; }).then((code) => app.exit(code));
