/*
 * tools/workbench-probe-presence.mjs — the node-side half of `workbench-probe.mjs presence`.
 *
 * docs/14-WORKBENCH.md § Presence. A HAND played into the Workbench, in the probe's window that is
 * never shown: the stills, a census of their colours, and the frame budget with the behavioural
 * animation engine busy, beside the same frames with no hand in them.
 *
 *   npx electron tools/workbench-probe.mjs presence [--recording <HandFrame .jsonl>]
 *
 * Two streams (tools/workbench-probe-presence-page.mjs has both): a SCRIPTED hand, for the gestures no
 * recording has yet, and a RECORDED session's HandFrames through the same builder main uses. The
 * default recording is William's old-vocabulary session in userData; with none, the recorded stills
 * and budget rows are skipped and said to be.
 *
 * The stills go to private/workbench-stills/presence/ with presence.json beside them. `private/` is
 * ignored by git: nothing made from a recording of his hands enters the repo. Nothing of SkynetOS is
 * started, no camera is opened, gesture control is not touched, and no window is shown.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 60 frames a second with 8 ms to spare (packages/shared/workbench-budget.ts `WB_BUDGET.totalMs`). */
const TOTAL_MS = 1000 / 60 - 8;
/** The inside holds exactly the palette's seven colours (docs/14 § The ray). A presence mark may add none. */
const PALETTE_MAX = 7;

/** Runs the mode. `js` evaluates in the probe's page; returns how many things failed. */
export async function presence(js, { say, flag, repo }) {
  let failed = 0;
  const STILLS = join(repo, 'private', 'workbench-stills', 'presence');
  mkdirSync(STILLS, { recursive: true });
  const recording = flag('recording', join(process.env.APPDATA ?? '', 'SkynetOS', 'gesture', 'sessions', '20261130-145004-mediapipe.jsonl'));
  const palette = new Set();
  const index = [];
  const save = (result, what) => {
    if (result.error) { say(`[presence] ${what} REFUSED: ${result.error}`); failed++; return; }
    for (const s of result.shots) {
      if (s.error) { say(`[presence] ${s.name} REFUSED: ${s.error}`); failed++; continue; }
      writeFileSync(join(STILLS, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
      for (const c of s.palette) palette.add(c);
      index.push({ file: `${s.name}.png`, stream: s.stream, atMs: s.atMs ?? null, says: s.says, hands: s.hands, colours: s.colours, segments: s.segments });
      say(`[presence] ${s.name}.png ${s.size[0]}x${s.size[1]} colours ${s.colours} marks ${s.marks} (presence ${s.segments} segments) hands ${s.hands.state}/${s.hands.phase}${s.hover ? ` hover ${s.hover}` : ''}${s.selected ? ` selected ${s.selected}` : ''}${s.context ? ' ring open' : ''} — ${s.says}`);
    }
  };

  const view = { width: 1920, height: 1080, fraction: 2 };
  save(await js(`ProbeWork.presenceScripted(${JSON.stringify(view)})`), 'the scripted hand');
  save(await js(`ProbeWork.presenceStates(${JSON.stringify(view)})`), 'the states with no hand');

  let recorded = false;
  if (existsSync(recording)) {
    // The first fifty seconds of it: numbers only, as every recording is (docs/13).
    const text = readFileSync(recording, 'utf8').split('\n').slice(0, 3000).join('\n');
    const loaded = await js(`ProbeWork.presenceLoad(${JSON.stringify(text)})`);
    say(`[presence] recording ${recording}: ${loaded.frames} frames, ${loaded.seconds.toFixed(1)} s, a hand in ${loaded.withHand}`);
    const played = await js(`ProbeWork.presenceRecorded(${JSON.stringify({ ...view, frames: 3000 })})`);
    save(played, 'the recorded hand');
    if (played.count) say(`[presence] recorded hand, ${played.count.frames} frames: engaged ${played.count.engaged}, seen and not engaged ${played.count.seen}, unsure ${played.count.unsure}; most presence segments in a frame ${played.count.maxSegments}`);
    recorded = loaded.frames > 0;
  } else {
    say(`[presence] no recording at ${recording}: the recorded stills and the recorded budget rows are skipped`);
  }

  // No colour that is not the palette's: every still together holds no more than the inside's seven.
  say(`[presence] colours on all ${index.length} stills together: ${palette.size} — ${[...palette].sort().join(' ')}`);
  if (palette.size > PALETTE_MAX) { failed++; say('[presence] FAILED: a presence mark put a colour on the canvas that the inside does not have'); }

  const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}`;
  const table = [];
  for (const [width, height] of [[1920, 1080], [720, 1280]]) {
    for (const fraction of [2, 1]) {
      for (const hand of recorded ? ['none', 'scripted', 'recorded'] : ['none', 'scripted']) {
        const spec = { width, height, fraction, hand, frames: 400 };
        const synced = await js(`ProbeWork.presenceBudget(${JSON.stringify({ ...spec, measure: true })})`);
        const cpu = await js(`ProbeWork.presenceBudget(${JSON.stringify({ ...spec, measure: false })})`);
        table.push({ spec, synced, cpu });
        if (synced.error || cpu.error) { say(`[presence-budget] ${width}x${height} 1/${fraction} ${hand}: ${synced.error ?? cpu.error}`); failed++; continue; }
        const over = synced.total.p95 > TOTAL_MS;
        if (over) failed++;
        say(`[presence-budget] ${width}x${height} 1/${fraction} hand ${hand.padEnd(8)} ${synced.rendered.w}x${synced.rendered.h} | GPU waited for: sim+engine ${f(synced.sim)} light ${f(synced.intensity)} dither ${f(synced.post)} blocks ${f(synced.upscale)} icons ${f(synced.overlay)} TOTAL ${f(synced.total)} | CPU submit: TOTAL ${f(cpu.total)}, sim+engine ${cpu.sim.p50.toFixed(3)}/${cpu.sim.p95.toFixed(3)} | a sample in ${cpu.input.p50.toFixed(3)}/${cpu.input.p95.toFixed(3)} | presence segments ${synced.segments.p50} (most ${synced.segments.max}), mark vertices at most ${synced.marks.max} (p50/p95 ms)${over ? '  OVER BUDGET' : ''}`);
      }
    }
  }
  writeFileSync(join(STILLS, 'presence.json'), JSON.stringify({
    made: new Date().toISOString(), recording: recorded ? recording : null, palette: [...palette].sort(), stills: index,
    budget: table.filter((row) => !row.synced.error && !row.cpu.error).map((row) => ({ spec: row.spec, gpuWaitedFor: row.synced.total, cpuSubmit: row.cpu.total, sim: row.cpu.sim, sampleIn: row.cpu.input, segments: row.synced.segments, markVertices: row.synced.marks }))
  }, null, 2));
  say(`[presence] stills and presence.json in ${STILLS}`);
  say(failed ? `[presence] FAILED: ${failed}` : `[presence] PASS: ${index.length} stills, no colour outside the palette, every budget row under ${TOTAL_MS.toFixed(2)} ms at p95 with the GPU waited for`);
  return failed;
}
