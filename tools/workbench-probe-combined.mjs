/*
 * tools/workbench-probe-combined.mjs — the node-side half of `workbench-probe.mjs combined`.
 *
 * docs/14-WORKBENCH.md. Every layer of the Workbench in one scene, in the probe's window that is
 * never shown: the frame budget with everything on (a full globe of 4,096 tiles, eight cards with
 * their trails, a touch from the feed every 2.6 s, a recorded hand driving presence), the bytes a
 * frame leaves for the collector, and stills of the layers meeting.
 *
 *   npx electron tools/workbench-probe.mjs combined [--no-budget] [--no-stills] [--no-alloc]
 *                                                   [--recording <HandFrame .jsonl>] [--frames 600] [--runs 3]
 *   npx electron tools/workbench-probe.mjs combined --wave3 [--no-budget] [--no-lens] [--no-alloc] [--no-stills]
 *
 * `--wave3` (2026-11-30, when the eight features of wave 3 were joined): the same scene with EVERYTHING
 * the wave added in it, fed through the renderer's own seam: agents on real files (one waiting in view,
 * two behind him, one with no place), what changed since he left on real files, the lens on, three
 * stations and the thread. It measures the whole frame at 1920 x 1080 and 720 x 1280 (p50 / p95 / max
 * against 8.67 ms, the GPU waited for); the LENS's own cost with the ray moving, as a difference
 * between alternating batches of one scene (not between two runs: its builder could not tell it from
 * the spread between runs); the bytes a frame allocates with all of it on; and the wave's stills, into
 * private/workbench-stills/wave3/ with wave3.json beside them.
 *
 * WHAT IT IS FED. This repo's own tree, walked read-only, as the map; the orbit probe's sample of
 * real files (what git says happened to each) as the feed's replay; and William's recorded hand
 * session from userData (numbers only, as every recording is), or the scripted hand when there is
 * none. Nothing of SkynetOS is started, no camera is opened, no sound is made, no window is shown.
 *
 * WHAT ELSE WAS RUNNING is part of the result: a budget measured on a busy machine is a budget of
 * the machine. The processes that used the most CPU over one second, and the machine's load, are
 * read (read-only) before the rows and printed with them.
 *
 * The stills go to private/workbench-stills/combined/ with combined.json beside them (`private/` is
 * ignored by git). Exits 1 if the 1920 x 1080 row is over the target, a row is over the budget, a
 * still holds a colour outside the palette, or a frame allocates.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample } from './workbench-probe-orbits.mjs';

/** 60 frames a second with 8 ms to spare (packages/shared/workbench-budget.ts `WB_BUDGET.totalMs`). */
const TOTAL_MS = 1000 / 60 - 8;
/** The integration target: everything on at 1920 x 1080, p95, with the GPU waited for. */
const TARGET_MS = 6;
/** Bytes a frame, median of the batches, under which a frame "allocates nothing": the heap's own reading is good to about this over 600 frames. */
const ALLOC_NOISE = 16;

/** What used the CPU over one second, and how loaded the machine was: read-only. Null where it cannot be asked. */
function machineLoad() {
  try {
    const script = [
      "$a = @{}; Get-Process | ForEach-Object { $a[$_.Id] = $_.CPU }",
      'Start-Sleep -Milliseconds 1000',
      "$rows = Get-Process | ForEach-Object { $d = $_.CPU - $a[$_.Id]; if ($d -gt 0.02) { [pscustomobject]@{ name = $_.ProcessName; cpuMs = [int]($d * 1000) } } }",
      "$top = $rows | Group-Object name | ForEach-Object { [pscustomobject]@{ name = $_.Name; cpuMs = ($_.Group | Measure-Object cpuMs -Sum).Sum; n = $_.Count } } | Sort-Object cpuMs -Descending | Select-Object -First 8",
      '$load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average',
      '$cores = (Get-CimInstance Win32_Processor | Measure-Object NumberOfLogicalProcessors -Sum).Sum',
      '[pscustomobject]@{ load = $load; cores = $cores; top = @($top) } | ConvertTo-Json -Depth 4 -Compress'
    ].join('; ');
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000 }).toString());
  } catch { return null; }
}

/** How sure a difference between two sets of batch means is: the difference, its standard error, and the two together as a t. */
function compare(on, off) {
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const variance = (xs) => { const m = mean(xs); return xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1); };
  const diff = mean(on) - mean(off);
  const se = Math.sqrt(variance(on) / Math.max(1, on.length) + variance(off) / Math.max(1, off.length));
  return { on: mean(on), off: mean(off), diff, se, t: se > 0 ? diff / se : 0 };
}

/** `--wave3`: everything the wave added, in the one scene. Returns how many things failed. */
async function wave3(js, { say, flag, repo, out, hand, profile }) {
  let failed = 0;
  const STILLS = join(repo, 'private', 'workbench-stills', 'wave3');
  mkdirSync(STILLS, { recursive: true });
  const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}/${q.max.toFixed(1)}`;
  const report = { made: new Date().toISOString(), machine: null, budget: [], lens: [], alloc: null, stills: [] };

  if (!process.argv.includes('--no-budget')) {
    const frames = Number(flag('frames', '600'));
    const runs = Number(flag('runs', '3'));
    for (let run = 1; run <= runs; run++) {
      const machine = machineLoad();
      if (run === 1) report.machine = machine;
      say(machine ? `[wave3] run ${run} of ${runs}; the machine just before: load ${machine.load}% of ${machine.cores} logical cores; most CPU over one second: ${(machine.top ?? []).map((p) => `${p.name}${p.n > 1 ? ` x${p.n}` : ''} ${p.cpuMs} ms`).join(', ') || 'nothing above 20 ms'}` : `[wave3] run ${run} of ${runs}; the machine's load could not be read`);
      for (const [width, height] of [[1920, 1080], [720, 1280]]) {
        const spec = { width, height, fraction: 2, state: 'inside', hand, frames, wave3: true, entry: 'over' };
        const synced = await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: true })})`);
        const whole = await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: 'frame' })})`);
        const cpu = await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: false })})`);
        report.budget.push({ run, spec, synced, whole, cpu });
        if (synced.error || cpu.error || whole.error) { say(`[wave3-budget] ${width}x${height}: ${synced.error ?? cpu.error ?? whole.error}`); failed++; continue; }
        const w = synced.w3;
        say(`[wave3-budget] run ${run} ${width}x${height} 1/2 inside, EVERYTHING ON: ${synced.tiles} tiles, ${synced.cards} cards, ${w.orbs} orbs (${w.waiting} waiting: ${w.waitPlates} plates, ${w.edgeMarks} at the edge), ${w.sincePlaces} changed places (${w.sinceUnseen} marked), lens ${w.lens ? `on, ${w.lensInside} inside` : 'off'}, thread ${w.thread} back, stations ${w.stations}, ${w.navSegments} nav segments, hands ${synced.hands}`);
        say(`[wave3-budget]     GPU waited for after every pass (p50/p95/max ms): sim ${f(synced.sim)} | light ${f(synced.intensity)} | dither ${f(synced.post)} | blocks ${f(synced.upscale)} | overlay ${f(synced.overlay)} | TOTAL ${f(synced.total)}${synced.total.p95 > TOTAL_MS ? '  OVER BUDGET' : ''}`);
        say(`[wave3-budget]     GPU waited for ONCE, at the end of the frame:     TOTAL ${f(whole.total)}`);
        say(`[wave3-budget]     CPU submit:                                       sim ${f(cpu.sim)} | light ${f(cpu.intensity)} | dither ${f(cpu.post)} | blocks ${f(cpu.upscale)} | overlay ${f(cpu.overlay)} | TOTAL ${f(cpu.total)} | a hand sample in ${f(cpu.input)}`);
      }
    }
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      const mine = report.budget.filter((b) => b.spec.width === width && !b.synced.error);
      if (!mine.length) continue;
      const best = mine.reduce((a, b) => (b.synced.total.p95 < a.synced.total.p95 ? b : a));
      const worst = mine.reduce((a, b) => (b.synced.total.p95 > a.synced.total.p95 ? b : a));
      if (best.synced.total.p95 > TOTAL_MS) failed++;
      say(`[wave3-budget] ${width}x${height} inside, everything on: the whole frame p50/p95/max ${f(best.synced.total)} ms in the quietest run, ${f(worst.synced.total)} in the busiest, against ${TOTAL_MS.toFixed(2)} ms${best.synced.total.p95 > TOTAL_MS ? '  FAILED' : ''}`);
    }
  }

  if (!process.argv.includes('--no-lens')) {
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const measure of [false, 'frame']) {
        const r = await js(`ProbeWork.wave3Lens(${JSON.stringify({ width, height, fraction: 2, state: 'inside', measure, pairs: Number(flag('pairs', '16')), frames: Number(flag('lens-frames', '300')) })})`);
        report.lens.push({ width, height, measure, ...(r.error ? { error: r.error } : { on: r.on, off: r.off, onMeans: r.onMeans, offMeans: r.offMeans, onP95: r.onP95, offP95: r.offP95, filesInside: r.filesInside }) });
        if (r.error) { say(`[wave3-lens] ${width}x${height}: ${r.error}`); failed++; continue; }
        const m = compare(r.onMeans, r.offMeans), p = compare(r.onP95, r.offP95);
        const sure = Math.abs(m.t) >= 3 ? 'well clear of the spread between batches' : Math.abs(m.t) >= 2 ? 'just clear of the spread between batches' : 'NOT told apart from the spread between batches';
        say(`[wave3-lens] ${width}x${height}, the ray moving, ${r.onMeans.length} batches each way of ${flag('lens-frames', '300')} frames, ${measure === false ? 'CPU submit' : 'the GPU waited for once a frame'}: lens ON ${f(r.on)} | OFF ${f(r.off)} (p50/p95/max ms)`);
        say(`[wave3-lens]     the lens costs ${m.diff >= 0 ? '+' : ''}${m.diff.toFixed(3)} ms a frame in the mean (${m.on.toFixed(3)} against ${m.off.toFixed(3)}; standard error ${m.se.toFixed(3)}, t = ${m.t.toFixed(1)}: ${sure}), and ${p.diff >= 0 ? '+' : ''}${p.diff.toFixed(3)} ms at p95 (standard error ${p.se.toFixed(3)}); files inside it as the ray moved: ${r.filesInside.p50} at the median, ${r.filesInside.max} at most`);
      }
    }
  }

  if (!process.argv.includes('--no-alloc')) {
    const a = await js(`ProbeWork.combinedAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, state: 'inside', hand, frames: 600, wave3: true, entry: 'over' })})`);
    report.alloc = a;
    if (a.error) { say(`[wave3-alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const each = (xs) => xs.map((v) => Math.round(v)).join(', ');
      say(`[wave3-alloc] 1920x1080 inside, everything on (${a.tiles} tiles, ${a.cards} cards), 600 frames a batch, bytes a frame (median of five batches; every batch: …)`);
      say(`[wave3-alloc]     the frame loop alone, nothing arriving: ${Math.round(a.steady.median)} (${each(a.steady.all)})`);
      say(`[wave3-alloc]     with a hand sample every frame:         ${Math.round(a.hand.median)} (${each(a.hand.all)})`);
      if (a.steady.median > ALLOC_NOISE || a.hand.median > ALLOC_NOISE) { failed++; say('[wave3-alloc] FAILED: a frame in steady state allocates'); }
    }
  }

  // WHERE the bytes come from with everything on: the sampling heap profiler round three thousand frames, by function.
  if (process.argv.includes('--heap-profile') && profile) {
    const spec = { width: 1920, height: 1080, fraction: 2, state: 'inside', hand, wave3: true, entry: 'over' };
    for (const withHand of [false, true]) {
      const held = await js(`ProbeWork.combinedHold(${JSON.stringify(spec)})`);
      if (held.error) { say(`[wave3-heap] ${held.error}`); break; }
      await js('ProbeWork.combinedSpin(600, ' + withHand + ')');
      const frames = 3000;
      const tree = await profile(() => js(`ProbeWork.combinedSpin(${frames}, ${withHand})`));
      await js('ProbeWork.combinedRelease()');
      const sites = new Map();
      const walkTree = (node, parent) => {
        const fn = node.callFrame;
        if (node.selfSize > 0) {
          const key = `${fn.functionName || '(anonymous)'} :${fn.lineNumber + 1} <- ${parent}`;
          sites.set(key, (sites.get(key) ?? 0) + node.selfSize);
        }
        for (const child of node.children ?? []) walkTree(child, fn.functionName || '(anonymous)');
      };
      walkTree(tree.head, '(root)');
      const total = [...sites.values()].reduce((a, b) => a + b, 0);
      report[withHand ? 'heapHand' : 'heap'] = [...sites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([site, size]) => ({ site, bytesAFrame: Math.round(size / frames) }));
      say(`[wave3-heap] ${withHand ? 'with a hand sample every frame' : 'the frame loop alone'}, everything on: about ${Math.round(total / frames)} bytes a frame sampled over ${frames} frames; by function (bytes a frame, function :line of the bundle <- caller):`);
      for (const [key, size] of [...sites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 48)) say(`[wave3-heap]   ${String(Math.round(size / frames)).padStart(6)}  ${key}`);
    }
  }

  if (!process.argv.includes('--no-stills')) {
    for (const view of [{ tag: '1080', width: 1920, height: 1080, fraction: 2 }, { tag: 'portrait', width: 720, height: 1280, fraction: 2 }]) {
      const result = await js(`ProbeWork.wave3Shots(${JSON.stringify({ ...view, hand })})`);
      for (const s of result.shots) {
        if (s.error) { say(`[wave3] ${s.name}: REFUSED ${s.error}`); failed++; continue; }
        const bytes = Buffer.from(s.url.split(',')[1], 'base64');
        writeFileSync(join(STILLS, `${s.name}.png`), bytes);
        writeFileSync(join(out, `${s.name}.png`), bytes);
        if (s.off.length) failed++;
        report.stills.push({ file: `${s.name}.png`, says: s.says, note: s.note, colours: s.colours, offPalette: s.off, w3: s.w3, said: s.said, hover: s.hover, selected: s.selected, hands: s.hands });
        say(`[wave3] ${s.name}.png ${s.size[0]}x${s.size[1]} | colours ${s.colours}${s.off.length ? ` OFF PALETTE: ${s.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'} | ${s.w3.orbs} orbs, ${s.w3.waitPlates} waiting plates, ${s.w3.edgeMarks} edge marks, since ${s.w3.since} ${s.w3.sinceUnseen}/${s.w3.sincePlaces}, lens ${s.w3.lens ? `${s.w3.lensInside} inside ${s.w3.lensRows} rows` : 'off'}, ring ${s.w3.ring}, thread ${s.w3.thread}, stations ${s.w3.stations || '-'}, name plates ${s.w3.plates} (${s.w3.platesHeld} held)`);
        say(`[wave3]     ${s.says}`);
        if (s.note) say(`[wave3]     ${s.note}`);
      }
    }
  }
  const name = flag('report', 'wave3.json');
  writeFileSync(join(STILLS, name), JSON.stringify(report, null, 2));
  say(`[wave3] ${report.stills.length} stills and ${name} in ${STILLS}`);
  say(failed ? `[wave3] FAILED: ${failed}` : '[wave3] PASS');
  return failed;
}

/** Runs the mode. `js` evaluates in the probe's page; returns how many things failed. */
export async function combined(js, { say, flag, repo, out, walk, moonDirs, profile }) {
  let failed = 0;
  const STILLS = join(repo, 'private', 'workbench-stills', 'combined');
  mkdirSync(STILLS, { recursive: true });
  const root = repo.replace(/\\/g, '/');

  // The map: everything the app keeps on the globe, then dependency and build files until every slot is taken.
  const terrain = [{ path: root, mtime: Math.round(statSync(repo).mtimeMs), dir: true }, ...walk(repo, { cap: 20000, skip: (name) => moonDirs.has(name) })];
  const fill = [];
  for (const name of ['node_modules', 'out', 'release']) {
    try { if (statSync(join(repo, name)).isDirectory()) fill.push(...walk(join(repo, name), { cap: 2400, skip: () => false })); } catch { /* not there */ }
  }
  const replay = sample(repo, say);
  const recordingPath = flag('recording', join(process.env.APPDATA ?? '', 'SkynetOS', 'gesture', 'sessions', '20261130-145004-mediapipe.jsonl'));
  const recording = existsSync(recordingPath) ? readFileSync(recordingPath, 'utf8').split('\n').slice(0, 3000).join('\n') : null;
  const loaded = await js(`ProbeWork.combinedLoad(${JSON.stringify({ files: [...terrain, ...fill], replay, known: { containers: [root] }, recording })})`);
  say(`[combined] the map: ${loaded.world.placed} files in ${loaded.world.slots} slots (${loaded.world.countries} countries, ${loaded.world.provinces} provinces; ${loaded.world.evicted} gave way; the neighbour graph took ${loaded.world.graphMs.toFixed(1)} ms)`);
  say(`[combined] the feed's replay: ${loaded.replay} real files of ${loaded.replayOffered} sampled, each at its slot's coordinate`);
  say(recording ? `[combined] the hand: ${recordingPath}, ${loaded.hand.frames} frames, ${loaded.hand.seconds.toFixed(1)} s, a hand in ${loaded.hand.withHand}` : `[combined] no recording at ${recordingPath}: the scripted hand drives presence`);
  if (loaded.world.placed < loaded.world.slots) say(`[combined]   NOT A FULL GLOBE: ${loaded.world.placed} of ${loaded.world.slots}`);
  const hand = recording && loaded.hand.frames > 0 ? 'recorded' : 'scripted';
  // `--wave3`: the same scene with everything the wave added in it; that, and nothing else.
  if (process.argv.includes('--wave3')) return wave3(js, { say, flag, repo, out, hand, profile });
  const report = { made: new Date().toISOString(), loaded, hand, machine: null, budget: [], alloc: null, stills: [] };

  if (!process.argv.includes('--no-budget')) {
    const frames = Number(flag('frames', '600'));
    const runs = Number(flag('runs', '3'));
    const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}/${q.max.toFixed(1)}`;
    for (let run = 1; run <= runs; run++) {
      const machine = machineLoad();
      if (run === 1) report.machine = machine;
      say(machine
        ? `[combined] run ${run} of ${runs}; the machine just before: load ${machine.load}% of ${machine.cores} logical cores; most CPU over one second: ${(machine.top ?? []).map((p) => `${p.name}${p.n > 1 ? ` x${p.n}` : ''} ${p.cpuMs} ms`).join(', ') || 'nothing above 20 ms'}`
        : `[combined] run ${run} of ${runs}; the machine's load could not be read`);
      for (const [width, height] of [[1920, 1080], [720, 1280]]) {
        for (const state of ['inside', 'mid', 'outside']) {
          const spec = { width, height, fraction: 2, state, hand, frames };
          const g = run === 1 ? await js(`ProbeWork.combinedGpuTime(${JSON.stringify({ ...spec, frames: 240 })})`) : null;
          const synced = await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: true })})`);
          const cpu = await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: false })})`);
          // One wait for the GPU at the END of the frame instead of four: the whole frame's GPU work and a single round trip.
          const whole = state === 'inside' ? await js(`ProbeWork.combinedBudget(${JSON.stringify({ ...spec, measure: 'frame' })})`) : null;
          report.budget.push({ run, spec, gpu: g, synced, cpu, whole, machine });
          if (synced.error || cpu.error) { say(`[combined-budget] ${width}x${height} ${state}: ${synced.error ?? cpu.error}`); failed++; continue; }
          const over = synced.total.p95 > TOTAL_MS;
          const target = width === 1920 && state === 'inside' && synced.total.p95 > TARGET_MS;
          say(`[combined-budget] run ${run} ${width}x${height} 1/2 ${state.padEnd(7)} ${synced.tiles} tiles, ${synced.cards} cards, ${synced.orbit.lines + synced.orbit.front} orbit segments, ${synced.markVertices} mark vertices, hands ${synced.hands}`);
          say(`[combined-budget]     GPU waited for (p50/p95/max ms): sim ${f(synced.sim)} | light ${f(synced.intensity)} | dither ${f(synced.post)} | blocks ${f(synced.upscale)} | overlay ${f(synced.overlay)} | TOTAL ${f(synced.total)}${over ? '  OVER BUDGET' : ''}${target ? `  OVER THE ${TARGET_MS} MS TARGET` : ''}`);
          say(`[combined-budget]     CPU submit     (p50/p95/max ms): sim ${f(cpu.sim)} | light ${f(cpu.intensity)} | dither ${f(cpu.post)} | blocks ${f(cpu.upscale)} | overlay ${f(cpu.overlay)} | TOTAL ${f(cpu.total)} | a hand sample in ${f(cpu.input)}${g && !g.error ? ` | GPU alone ${g.gpu.p50.toFixed(3)}/${g.gpu.p95.toFixed(3)}/${g.gpu.max.toFixed(3)}` : ''}`);
          if (whole && !whole.error) say(`[combined-budget]     GPU waited for ONCE, at the end of the frame: TOTAL ${f(whole.total)} (the map was rebuilt ${synced.rebuilds} times in the measured frames' scene, last in ${synced.rebuildMs.toFixed(1)} ms)`);
        }
      }
    }
    // The verdict is the BEST run's: another process taking the GPU can only add to a frame, never take from it.
    const rows = report.budget.filter((b) => !b.synced.error && b.spec.state === 'inside');
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      const mine = rows.filter((b) => b.spec.width === width);
      if (!mine.length) continue;
      const best = mine.reduce((a, b) => (b.synced.total.p95 < a.synced.total.p95 ? b : a));
      const worst = mine.reduce((a, b) => (b.synced.total.p95 > a.synced.total.p95 ? b : a));
      const limit = width === 1920 ? TARGET_MS : TOTAL_MS;
      if (best.synced.total.p95 > limit) failed++;
      say(`[combined-budget] ${width}x${height} inside, everything on: p95 total ${best.synced.total.p95.toFixed(1)} ms in the quietest run, ${worst.synced.total.p95.toFixed(1)} ms in the busiest, against ${limit.toFixed(2)} ms${best.synced.total.p95 > limit ? '  FAILED' : ''}`);
    }
  }

  if (!process.argv.includes('--no-alloc')) {
    const a = await js(`ProbeWork.combinedAlloc(${JSON.stringify({ width: 1920, height: 1080, fraction: 2, state: 'inside', hand, frames: 600 })})`);
    report.alloc = a;
    if (a.error) { say(`[combined-alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const each = (xs) => xs.map((v) => Math.round(v)).join(', ');
      say(`[combined-alloc] 1920x1080 inside, ${a.tiles} tiles, ${a.cards} cards, 600 frames a batch, bytes a frame (median of five batches; every batch: …)`);
      say(`[combined-alloc]     the frame loop alone, nothing arriving: ${Math.round(a.steady.median)} (${each(a.steady.all)})`);
      say(`[combined-alloc]     with a hand sample every frame:         ${Math.round(a.hand.median)} (${each(a.hand.all)})`);
      say(`[combined-alloc]     one scene from the feed (an event):     ${Math.round(a.touch.median)} bytes (${each(a.touch.all)})`);
      if (a.steady.median > ALLOC_NOISE || a.hand.median > ALLOC_NOISE) { failed++; say('[combined-alloc] FAILED: a frame in steady state allocates'); }
    }
  }

  // WHERE the bytes come from: the DevTools sampling heap profiler round a few thousand frames, by function.
  if (process.argv.includes('--heap-profile') && profile) {
    const spec = { width: 1920, height: 1080, fraction: 2, state: 'inside', hand };
    for (const withHand of [false, true]) {
      const held = await js(`ProbeWork.combinedHold(${JSON.stringify(spec)})`);
      if (held.error) { say(`[combined-heap] ${held.error}`); break; }
      await js('ProbeWork.combinedSpin(600, ' + withHand + ')');
      const frames = 3000;
      const tree = await profile(() => js(`ProbeWork.combinedSpin(${frames}, ${withHand})`));
      await js('ProbeWork.combinedRelease()');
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
      say(`[combined-heap] ${withHand ? 'with a hand sample every frame' : 'the frame loop alone'}: about ${Math.round(total / frames)} bytes a frame sampled over ${frames} frames; by function (bytes a frame, function :line of the bundle <- caller):`);
      for (const [key, size] of [...sites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) say(`[combined-heap]   ${String(Math.round(size / frames)).padStart(6)}  ${key}`);
    }
  }

  if (!process.argv.includes('--no-stills')) {
    for (const view of [{ tag: '1080', width: 1920, height: 1080, fraction: 2 }, { tag: 'portrait', width: 720, height: 1280, fraction: 2 }]) {
      const result = await js(`ProbeWork.combinedShots(${JSON.stringify({ ...view, hand })})`);
      for (const s of result.shots) {
        if (s.error) { say(`[combined] ${s.name}: REFUSED ${s.error}`); failed++; continue; }
        const bytes = Buffer.from(s.url.split(',')[1], 'base64');
        writeFileSync(join(STILLS, `${s.name}.png`), bytes);
        writeFileSync(join(out, `${s.name}.png`), bytes);
        if (s.off.length) failed++;
        report.stills.push({ file: `${s.name}.png`, says: s.says, note: s.note, enter: s.enter, colours: s.colours, offPalette: s.off, tiles: s.tiles, cards: s.cardNames, hover: s.hover, selected: s.selected, hands: s.hands });
        say(`[combined] ${s.name}.png ${s.size[0]}x${s.size[1]} enter ${s.enter.toFixed(2)} | ${s.tiles} tiles, ${s.cards} cards (${s.cardNames.join(' ')}) | hover ${s.hover ?? '-'}, selected ${s.selected ?? '-'}, hands ${s.hands} | colours ${s.colours}${s.off.length ? ` OFF PALETTE: ${s.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'}`);
        say(`[combined]     ${s.says}${s.note ? ` — ${s.note}` : ''}`);
      }
    }
  }

  const slim = { ...report, budget: report.budget.map((b) => ({ run: b.run, spec: b.spec, machine: b.machine, gpuAlone: b.gpu && !b.gpu.error ? b.gpu.gpu : null, oneWait: b.whole && !b.whole.error ? b.whole.total : null, gpuWaitedFor: b.synced.error ? b.synced : { sim: b.synced.sim, intensity: b.synced.intensity, post: b.synced.post, upscale: b.synced.upscale, overlay: b.synced.overlay, total: b.synced.total }, cpuSubmit: b.cpu.error ? b.cpu : { sim: b.cpu.sim, intensity: b.cpu.intensity, post: b.cpu.post, upscale: b.cpu.upscale, overlay: b.cpu.overlay, total: b.cpu.total, input: b.cpu.input } })) };
  const name = flag('report', 'combined.json');
  writeFileSync(join(STILLS, name), JSON.stringify(slim, null, 2));
  say(`[combined] ${report.stills.length} stills and ${name} in ${STILLS}`);
  say(failed ? `[combined] FAILED: ${failed}` : '[combined] PASS');
  return failed;
}
