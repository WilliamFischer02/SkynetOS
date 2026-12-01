/*
 * tools/workbench-probe-hands.mjs — a hand made trustworthy inside the globe, seen and measured.
 *
 * docs/14-WORKBENCH-IDEAS § 20 (snap and detent), § 21 (the frame), § 26 (the reach). The real
 * renderer, by hand, in an Electron window that is NEVER SHOWN, with a hand played into it as numbers:
 *
 *   stills   the frame in each of its states (seen, turned away, being offered, his, about to leave by
 *            the right and by the bottom, too far, out of reach, lost), the snap with its tether and the
 *            mouse without one, a detent as a grid line passes, and the same low hand through phase 1's
 *            mapping and through the reach. Into private/workbench-stills/hands/ (ignored by git), with
 *            a census of every still's colours: one that is not the palette's fails the run.
 *   budget   the frame's cost with the frame, the snap and the detents busy: the presence layer's OWN
 *            time round its two calls, and every pass beside the same frames with no hand in view.
 *            Exits 1 if the layer is over the half millisecond a layer is given at p95.
 *   bytes    what a frame leaves for the collector: the presence layer alone, one hand sample through
 *            the mapping and the snap, and the whole frame with and without a hand. By V8's own figure.
 *
 *   npx electron tools/workbench-probe-hands.mjs [--no-stills] [--no-budget] [--no-alloc]
 *                                                [--recording <HandFrame .jsonl>] [--frames 400]
 *
 * The controller does not yet make the calls this needs (it is an integration file): the page side
 * (tools/workbench-probe-hands-page.mjs `wire`) makes exactly those calls at run time, and says so.
 *
 * Nothing of SkynetOS is started, no camera is opened, gesture control is not touched, no watch is
 * ticked, no input is injected and no window is shown. It exits by itself; if it fails it says so on
 * the console and in the log, never in a dialog. A recording, when one is on this machine, is read
 * from userData as numbers and nothing made from it leaves private/.
 */

import { app, BrowserWindow, dialog } from 'electron';
import { build } from 'esbuild';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-probe-hands');
const STILLS = join(REPO, 'private', 'workbench-stills', 'hands');
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const has = (name) => process.argv.includes(`--${name}`);

/** The inside's seven colours (packages/shared/hologram.ts `HOLOGRAM_PALETTE`), as a census prints them. */
const PALETTE = ['#04090f', '#0b1e36', '#12466e', '#1f80b8', '#48c8f0', '#b8f4ff', '#ffffff'];
/** A layer's share of the frame, p95 (the wave's rule 5), ms. */
const LAYER_MS = 0.5;
/** 60 frames a second with 8 ms to spare. */
const TOTAL_MS = 1000 / 60 - 8;
/** Bytes a frame under which the layer "allocates nothing": the heap's own reading is good to about this. */
const ALLOC_NOISE = 16;

mkdirSync(OUT, { recursive: true });
mkdirSync(STILLS, { recursive: true });
const LOG = join(OUT, 'probe.log');
writeFileSync(LOG, `[hands] ${new Date().toISOString()}\n`);
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

// A failure is words on the console. Never a box on his screen.
dialog.showErrorBox = (title, content) => { say(`[hands] ${title}: ${content}`); };
process.on('uncaughtException', (err) => { say(`[hands] FAILED ${err?.stack ?? err}`); process.exitCode = 1; app.quit(); });

app.setPath('userData', join(OUT, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// The bytes a frame allocates need a collection on demand.
app.commandLine.appendSwitch('js-flags', '--expose-gc');

async function run() {
  say(`[hands] output: ${OUT}; stills: ${STILLS}`);
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-probe-hands-page.mjs')], bundle: true, format: 'iife', globalName: 'ProbeWork', logLevel: 'warning',
    alias: { RENDERER: join(REPO, 'src/renderer/hologram/renderer.ts'), '@shared': join(REPO, 'packages/shared') }, outfile: join(OUT, 'ProbeWork.js')
  });
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#04090f;overflow:hidden}</style><body><script>window.__PROBE_TAG__="work"</script><script src="ProbeWork.js"></script>');
  const win = new BrowserWindow({
    show: false, width: 1920, height: 1280, useContentSize: true, frame: false,
    // V8's own heap figure (node:v8), as the engine's tests read it: only this probe's window, which loads only the bundle above, gets Node.
    webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, nodeIntegration: true }
  });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(OUT, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  say(`[gpu] ${JSON.stringify(await js('ProbeWork.gpu()'))}`);
  say('[hands] the controller is wired by the page for this run (senseHand after each sample; the snap in front of the pick; the reach where a still says so)');

  let failed = 0;
  const report = { made: new Date().toISOString(), stills: [], budget: [], alloc: null };
  const view = { width: 1920, height: 1080, fraction: 2 };

  if (!has('no-stills')) {
    const colours = new Set();
    const save = (result, what) => {
      if (!result || result.error) { say(`[hands] ${what} REFUSED: ${result?.error ?? 'no answer'}`); failed++; return; }
      for (const s of result.shots) {
        if (s.error) { say(`[hands] ${s.name} REFUSED: ${s.error}`); failed++; continue; }
        writeFileSync(join(STILLS, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
        if (s.crop) writeFileSync(join(STILLS, `${s.name}-close.png`), Buffer.from(s.crop.split(',')[1], 'base64'));
        const off = s.palette.filter((c) => !PALETTE.includes(c));
        for (const c of s.palette) colours.add(c);
        if (off.length) { failed++; say(`[hands] ${s.name}: OFF PALETTE ${off.slice(0, 8).join(' ')}`); }
        report.stills.push({ file: `${s.name}.png`, says: s.says, hands: s.hands, why: s.why, edge: s.edge, edgeSide: s.edgeSide, offer: s.offer, reach: s.reach, ray: s.ray, hover: s.hover, held: s.held, band: s.band, detent: s.detent, colours: s.colours, segments: s.segments });
        say(`[hands] ${s.name}.png ${s.size[0]}x${s.size[1]} colours ${s.colours}${off.length ? ' (OFF PALETTE)' : ''} | hands ${s.hands} why ${s.why} offer ${s.offer} edge ${s.edge}/${s.edgeSide} reach ${s.reach.join(',')} ray ${s.ray.join(',')}${s.hover ? ` hover ${s.hover}` : ''}${s.band ? ` band ${s.band} deg` : ''} detent ${s.detent.join('/')} | presence ${s.segments} segments`);
        say(`[hands]     ${s.says}`);
      }
    };
    save(await js(`ProbeWork.handsFrameShots(${JSON.stringify(view)})`), 'the frame');
    save(await js(`ProbeWork.handsSnapShots(${JSON.stringify(view)})`), 'snap and detent');
    save(await js(`ProbeWork.handsReachShots(${JSON.stringify(view)})`), 'the reach');
    // His own recording, where there is one: numbers in, a still into private/, nothing anywhere else.
    const recording = flag('recording', join(process.env.APPDATA ?? '', 'SkynetOS', 'gesture', 'sessions', '20261130-145004-mediapipe.jsonl'));
    if (existsSync(recording)) {
      const text = readFileSync(recording, 'utf8').split('\n').slice(0, 3000).join('\n');
      const loaded = await js(`ProbeWork.presenceLoad(${JSON.stringify(text)})`);
      say(`[hands] a recording is on this machine: ${loaded.frames} frames, ${loaded.seconds.toFixed(1)} s, a hand in ${loaded.withHand}`);
      const played = await js(`ProbeWork.handsRecordedShot(${JSON.stringify({ ...view, frames: 3000 })})`);
      save(played, 'the recorded hand');
      if (played.count) say(`[hands] the recorded hand through the reach, ${played.count.frames} frames: the ray his in ${played.count.engaged}, warned of an edge in ${played.count.warned}`);
    } else {
      say('[hands] no recording on this machine: the recorded still is skipped');
    }
    say(`[hands] colours on all ${report.stills.length} stills together: ${colours.size} — ${[...colours].sort().join(' ')}`);
  }

  if (!has('no-budget')) {
    const frames = Number(flag('frames', '400'));
    const f = (q) => `${q.p50.toFixed(3)}/${q.p95.toFixed(3)}/${q.max.toFixed(3)}`;
    const g = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}`;
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const hand of ['none', 'busy']) {
        const spec = { width, height, fraction: 2, hand, frames };
        const synced = await js(`ProbeWork.handsBudget(${JSON.stringify({ ...spec, measure: true })})`);
        const cpu = await js(`ProbeWork.handsBudget(${JSON.stringify({ ...spec, measure: false })})`);
        report.budget.push({ spec, synced, cpu });
        if (synced.error || cpu.error) { say(`[hands-budget] ${width}x${height} ${hand}: ${synced.error ?? cpu.error}`); failed++; continue; }
        const over = cpu.layer.p95 > LAYER_MS || synced.total.p95 > TOTAL_MS;
        if (over) failed++;
        say(`[hands-budget] ${width}x${height} 1/2 hand ${hand.padEnd(4)} | THE PRESENCE LAYER, its two calls (p50/p95/max ms): ${f(cpu.layer)} of ${LAYER_MS} | a hand sample in ${f(cpu.input)} | presence segments ${cpu.segments.p50} (most ${cpu.segments.max}), detents in the run ${cpu.detents}`);
        say(`[hands-budget]     the whole frame, GPU waited for (p50/p95 ms): sim+engine ${g(synced.sim)} light ${g(synced.intensity)} dither ${g(synced.post)} blocks ${g(synced.upscale)} icons ${g(synced.overlay)} TOTAL ${g(synced.total)} of ${TOTAL_MS.toFixed(2)} | CPU submit TOTAL ${g(cpu.total)}${over ? '  OVER' : ''}`);
      }
    }
  }

  if (!has('no-alloc')) {
    const a = await js(`ProbeWork.handsAlloc(${JSON.stringify({ ...view, frames: 600 })})`);
    report.alloc = a;
    if (a.error) { say(`[hands-alloc] NOT MEASURED: ${a.error}`); failed++; }
    else {
      const each = (xs) => xs.map((v) => Math.round(v)).join(', ');
      const line = (r) => `the median call ${Math.round(r.median)} bytes (each batch: ${each(r.medians)}); mean ${Math.round(r.mean)} (${each(r.all)}); calls of ${r.calls} that grew the heap: ${each(r.grew)}, the largest ${each(r.most)}`;
      say(`[hands-alloc] 1920x1080 inside, five batches of 600 calls, by V8's own heap figure read after every call; ${a.segments} presence segments`);
      say(`[hands-alloc]     THE PRESENCE LAYER ALONE (engine step, both of its calls, the detent count): ${line(a.layerOnly)}`);
      say(`[hands-alloc]     one hand sample (the mapping, the frame's measurements, the pick through the snap): ${line(a.sampleOnly)}`);
      say(`[hands-alloc]     the same sample through the controller as it is wired today: ${line(a.sampleBare)}`);
      say(`[hands-alloc]     the whole frame, nothing arriving: ${line(a.steady)}`);
      say(`[hands-alloc]     the whole frame, a hand sample every frame: ${line(a.withHand)}`);
      // Steady state is what a call allocates every time: the median call. A loop that boxed one number would show sixteen bytes in every call.
      if (a.layerOnly.median > ALLOC_NOISE) { failed++; say('[hands-alloc] FAILED: the presence layer allocates in steady state'); }
    }
  }

  writeFileSync(join(STILLS, 'hands.json'), JSON.stringify(report, null, 2));
  say(`[hands] ${report.stills.length} stills and hands.json in ${STILLS}`);
  say(failed ? `[hands] FAILED: ${failed}` : '[hands] PASS');
  return failed ? 1 : 0;
}

app.whenReady().then(run).then((code) => { process.exitCode = code; }).catch((err) => { say(`[hands] FAILED ${err?.stack ?? err}`); process.exitCode = 1; }).finally(() => app.quit());
