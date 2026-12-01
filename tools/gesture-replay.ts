/**
 * Replay a recording of real hands through the real classifier and the real control machine, with
 * nothing attached.
 *
 *   npx vite-node --config vitest.config.ts tools/gesture-replay.ts <recording.jsonl> [options]
 *
 *     --v1              run the machine on the vocabulary of 2026-11-20 (index pinch, peace sign)
 *     --verbose         print every event the machine raised, as it happened
 *     --series A B      also print the classifier's features ten times a second from second A to B
 *     --all             list every gesture episode, not only the first sixty
 *
 * The recording is what `tools/gesture-live.py --record` wrote: HandFrames exactly as the daemon
 * sent them, one JSON line each, numbers only, in %APPDATA%/SkynetOS/gesture/sessions/. Every line
 * goes through the same sanitiser main uses (`inspectDaemonMessage`), the same classifier both the
 * desktop machine and the Workbench use (`hand-vocab.ts`), and the same machine (`createOsControl`,
 * default config), on the frames' own emit clock. A line the sanitiser refuses is still stepped, as
 * a message that arrived with no frame in it: that is what main does, and it is why a bad second no
 * longer reads as a silent daemon.
 *
 * NOTHING IS INJECTED. The "injector" here is twenty lines that remember what the machine asked
 * for, so the machine sees an honest report of its own commands and nothing reaches Windows.
 *
 * What it prints, in order:
 *   1. what the sanitiser kept, dropped and clamped;
 *   2. what the daemon said about the hands, and which source the pinch was read from;
 *   3. THE CLASSIFIER: per pose, time spent, runs and transitions, and the distribution of every
 *      feature it decides with (this is what the thresholds in hand-vocab.ts are fitted from);
 *   4. THE MACHINE: what the indicator would have read, and every command it would have sent;
 *   5. GESTURE BY GESTURE: each episode the classifier saw (a tap, a fist, a two-finger point, and
 *      the old vocabulary's index pinch and peace sign), and what the machine did with it, or why
 *      it did nothing.
 *
 * Written for recording C (the new vocabulary on William's hand, which did not exist when this was
 * written): run it on C and section 5 says, gesture by gesture, what would have happened.
 */

import { readFileSync } from 'node:fs';
import { DEFAULT_OS_CONFIG, V1_OS_CONFIG, createOsControl, handShape, type OsControlConfig, type OsEvent, type OsFacts, type OsStepOutput } from '../packages/shared/gesture-os.js';
import { inspectDaemonMessage } from '../packages/shared/hand-frame-parse.js';
import type { FrameHand, HandFrame } from '../packages/shared/hand-frame.js';
import { HAND_POSES_V2, handFeatures, handPicture, readingFrom, type HandFeatures, type HandPoseV2, type HandReading, type HandVocabConfig } from '../packages/shared/hand-vocab.js';
import type { HeldState, InjectReport, OsCommand, VirtualDesktop } from '../packages/shared/os-command.js';
import { argmax } from '../packages/shared/pose-model.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && Number.isNaN(Number(a)));
const flag = (name: string): boolean => args.includes(name);
if (!file) {
  console.log('usage: npx vite-node --config vitest.config.ts tools/gesture-replay.ts <recording.jsonl> [--v1] [--verbose] [--series FROM TO] [--all]');
  process.exit(1);
}
const seriesAt = args.indexOf('--series');
const series = seriesAt >= 0 ? { from: Number(args[seriesAt + 1] ?? 0), to: Number(args[seriesAt + 2] ?? 1e9) } : null;
const config: OsControlConfig = flag('--v1') ? V1_OS_CONFIG : DEFAULT_OS_CONFIG;
const vocab: HandVocabConfig = { ...config.vocab, pinchOn: config.pinchOn, pinchOff: config.pinchOff };

/** This desk, as the injector measured it on 2026-11-29. Only the pointer's clamp reads it. */
const DESKTOP: VirtualDesktop = {
  x: -2640, y: 0, width: 4560, height: 1433,
  displays: [
    { x: -1920, y: 82, width: 1920, height: 1080, primary: false },
    { x: -2640, y: 153, width: 720, height: 1280, primary: false },
    { x: 0, y: 0, width: 1920, height: 1080, primary: true }
  ]
};

// ── small arithmetic for the tables ──────────────────────────────────────────────────────────────

const count = (map: Map<string, number>, key: string, by = 1): void => { map.set(key, (map.get(key) ?? 0) + by); };
const table = (map: Map<string, number>, total: number): string =>
  [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `    ${k.padEnd(40)} ${String(v).padStart(6)}  ${((100 * v) / Math.max(1, total)).toFixed(1).padStart(5)}%`).join('\n');
const quantile = (values: number[], p: number): number => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
};
const f2 = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : ' n/a');
const spread = (values: number[]): string => `${f2(quantile(values, 0.05))} ${f2(quantile(values, 0.5))} ${f2(quantile(values, 0.95))}`;
const pct = (part: number, whole: number): string => `${((100 * part) / Math.max(1, whole)).toFixed(1)}%`;

// ── read the recording through the sanitiser ─────────────────────────────────────────────────────

interface Line { frame: HandFrame | null }
const lines: Line[] = [];
let refused = 0;
let droppedHands = 0;
let clamped = 0;
let watchDropped = 0;
for (const text of readFileSync(file, 'utf8').split('\n')) {
  if (!text.trim()) continue;
  const inspected = inspectDaemonMessage(text);
  droppedHands += inspected.droppedHands;
  clamped += inspected.clamped;
  if (inspected.watchDropped) watchDropped += 1;
  if (inspected.message && inspected.message.type === 'frame') lines.push({ frame: inspected.message });
  else if (inspected.message === null) { refused += 1; lines.push({ frame: null }); }
}
const frames = lines.filter((line) => line.frame !== null).map((line) => line.frame!);
if (frames.length === 0) {
  console.log(`no HandFrame in ${file} (${refused} lines the sanitiser refused whole)`);
  process.exit(1);
}

// ── the machine, and the pretend injector ────────────────────────────────────────────────────────

const machine = createOsControl(config);
const facts: OsFacts = { enabled: true, paused: false, emergencyStop: false, confirmRects: [], calibration: null };
const held: HeldState = { left: false, right: false, ctrl: false };
let cursor = { x: 960, y: 540 };
let sent = 0;
const obey = (commands: readonly OsCommand[]): void => {
  for (const c of commands) {
    if (c.op === 'move') { cursor = { x: c.x, y: c.y }; sent += 1; }
    else if (c.op === 'button') { held[c.button] = c.down; sent += 1; }
    else if (c.op === 'ctrl') { held.ctrl = c.down; sent += 1; }
    else if (c.op === 'wheel') { sent += 1; }
    else if (c.op === 'release' || c.op === 'recover') { held.left = false; held.right = false; held.ctrl = false; }
  }
};
const report = (): InjectReport => ({ held: { ...held }, cursor: { ...cursor }, physicalAt: null, blocked: false, console: false, desktop: DESKTOP, sent, failed: 0 });

// ── per frame: what the classifier read on the hand that matters, and what the machine did ───────

interface Row {
  t: number;
  hand: FrameHand | null;
  features: HandFeatures | null;
  reading: HandReading | null;
  /** The old vocabulary's own readings, for the episodes of it: thumb to index, and the webcam pose model's "peace". */
  indexPinched: boolean;
  peace: boolean;
  believed: boolean;
  out: OsStepOutput;
}
const rows: Row[] = [];
const indicator = new Map<string, number>();
const phases = new Map<string, number>();
const events = new Map<string, number>();
const misfires = new Map<string, number>();
const commands = new Map<string, number>();
const tiers = new Map<string, number>();
let handsSeen = 0;
let handsLowConf = 0;
let handsByPicture = 0;
let handsIgnored = 0;
let tipsBelieved = 0;
let travel = 0;
let lastCursor: { x: number; y: number } | null = null;
let leftDowns = 0;
let leftUps = 0;
let rightClicks = 0;
let releases = 0;
const previous = new Map<number, HandReading>();

const t0 = frames[0]!.t_emit_ns / 1e6;
let clockMs = 1_000_000;
let armed = false;
for (const line of lines) {
  const frame = line.frame;
  // A refused line has no stamp of its own: it arrived one frame after the last.
  clockMs = frame ? 1_000_000 + (frame.t_emit_ns / 1e6 - t0) : clockMs + 1000 / 60;
  const t = (clockMs - 1_000_000) / 1000;
  // The machine starts paused, every time (S2). Ask to start until it has.
  const out = machine.step({ atMs: clockMs, frame, report: report(), facts, ...(frame ? {} : { alive: true }), ...(armed ? {} : { resume: true }) });
  if (out.indicator.state !== 'paused') armed = true;
  obey(out.commands);

  count(indicator, `${out.indicator.state}${out.indicator.reason ? ` / ${out.indicator.reason}` : ''}`);
  count(phases, out.phase);
  for (const c of out.commands) {
    count(commands, c.op === 'button' ? `button ${c.button} ${c.down ? 'down' : 'up'}` : c.op === 'release' ? `release (${c.reason})` : c.op);
    if (c.op === 'button' && c.button === 'left') { if (c.down) leftDowns += 1; else leftUps += 1; }
    if (c.op === 'button' && c.button === 'right' && c.down) rightClicks += 1;
    if (c.op === 'release') releases += 1;
    if (c.op === 'move') {
      if (lastCursor) travel += Math.hypot(c.x - lastCursor.x, c.y - lastCursor.y);
      lastCursor = { x: c.x, y: c.y };
    }
  }
  for (const e of out.events) {
    count(events, e.type);
    if (e.type === 'misfireSuppressed') count(misfires, `${e.gesture}: ${e.reason}`);
    if (flag('--verbose')) console.log(`${t.toFixed(2).padStart(7)}s  ${JSON.stringify(e)}`);
  }

  // The hand that matters this frame: the one the machine gave the pointer, else the surest it would act on.
  let main: FrameHand | null = null;
  const seen = new Set<number>();
  for (const hand of frame?.hands ?? []) {
    handsSeen += 1;
    seen.add(hand.id);
    const sure = hand.conf >= config.minHandConf;
    const byPicture = !sure && hand.conf >= config.minHandConf2d && handPicture(hand, vocab).clear;
    if (!sure) handsLowConf += 1;
    if (byPicture) handsByPicture += 1;
    if (!sure && !byPicture) { handsIgnored += 1; continue; }
    if (hand.id === out.pointerHand) main = hand;
    else if (!main || (main.id !== out.pointerHand && hand.conf > main.conf)) main = hand;
  }
  for (const id of [...previous.keys()]) if (!seen.has(id)) previous.delete(id);
  let features: HandFeatures | null = null;
  let reading: HandReading | null = null;
  let indexPinched = false;
  let peace = false;
  let believed = false;
  if (main) {
    features = handFeatures(main, vocab);
    if (features) {
      reading = readingFrom(main, features, previous.get(main.id)?.pose ?? null, vocab);
      previous.set(main.id, reading);
      count(tiers, features.apertureTier);
      const tips = config.vocabulary === 'v1' ? [4, 8] : [4, 8, 12];
      const tier = config.vocabulary === 'v1' ? features.apertureIndexTier : features.apertureTier;
      believed = tier !== 'model' || tips.every((k) => (main!.joint_conf[k] ?? 0) >= config.minTipConf);
      if (believed) tipsBelieved += 1;
      indexPinched = features.apertureIndex < config.pinchOn && reading.pose !== 'pinch2' && reading.pose !== 'fist';
      const shape = handShape(main);
      if (shape) { const top = argmax(shape.posterior); peace = top.pose === 'peace' && top.p >= 0.6; }
    }
  }
  rows.push({ t, hand: main, features, reading, indexPinched, peace, believed, out });
}

const seconds = rows[rows.length - 1]!.t;
const n = rows.length;
const dt = seconds / Math.max(1, n - 1);

// ── 1 and 2: the sanitiser and the daemon ────────────────────────────────────────────────────────

console.log(`REPLAY of ${file}`);
console.log(`  ${frames.length} frames over ${seconds.toFixed(1)} s (${(frames.length / Math.max(0.001, seconds)).toFixed(1)} a second); frame space '${frames[0]!.frame}'; vocabulary ${config.vocabulary === 'v1' ? 'v1 (2026-11-20: index pinch, peace sign)' : 'v2 (2026-11-30: two-finger tap, fist)'}`);
console.log(`  machine config: pinch on ${config.pinchOn} / off ${config.pinchOff}, minHandConf ${config.minHandConf} (${config.minHandConf2d} with a clear picture), minTipConf ${config.minTipConf}, right dwell ${config.rightDwellMs} ms; no calibration; nothing injected`);
console.log('\n1. THE SANITISER');
console.log(`    lines refused whole (stepped as "alive, no frame")  ${String(refused).padStart(6)}`);
console.log(`    hands dropped from frames that were kept           ${String(droppedHands).padStart(6)}`);
console.log(`    values clamped                                     ${String(clamped).padStart(6)}`);
console.log(`    watch blocks dropped                               ${String(watchDropped).padStart(6)}`);
console.log('\n2. WHAT THE DAEMON SAID ABOUT THE HANDS (per hand per frame)');
console.log(`    hands seen                                         ${String(handsSeen).padStart(6)}`);
console.log(`    confidence under ${config.minHandConf}                               ${String(handsLowConf).padStart(6)}  ${pct(handsLowConf, handsSeen).padStart(6)}`);
console.log(`      of those, acted on because the picture is clear  ${String(handsByPicture).padStart(6)}  ${pct(handsByPicture, handsLowConf).padStart(6)}`);
console.log(`    hands not acted on at all                          ${String(handsIgnored).padStart(6)}  ${pct(handsIgnored, handsSeen).padStart(6)}`);
const read = rows.filter((row) => row.features).length;
console.log(`    the pinch distance was read from (hand that matters, ${read} frames):`);
for (const tier of ['measured', 'picture', 'model']) console.log(`      ${({ measured: 'measured depth (3D)', picture: 'the clear picture (2D)', model: 'unmeasured depth (3D)' } as Record<string, string>)[tier]!.padEnd(30)} ${String(tiers.get(tier) ?? 0).padStart(6)}  ${pct(tiers.get(tier) ?? 0, read).padStart(6)}`);
console.log(`    ...and was believed                                ${String(tipsBelieved).padStart(6)}  ${pct(tipsBelieved, read).padStart(6)}`);

// ── 3: the classifier ────────────────────────────────────────────────────────────────────────────

/** Runs of one value of `key` along the rows, bridging gaps of up to `bridge` rows. */
interface Run { key: string; from: number; to: number }
function runsOf(key: (row: Row) => string | null, bridge = 3): Run[] {
  const out: Run[] = [];
  let current: Run | null = null;
  let gap = 0;
  rows.forEach((row, i) => {
    const k = key(row);
    if (current && k === current.key) { current.to = i; gap = 0; return; }
    if (current && gap < bridge && k === null) { gap += 1; return; }
    if (current) out.push(current);
    current = k === null ? null : { key: k, from: i, to: i };
    gap = 0;
  });
  if (current) out.push(current);
  return out;
}

console.log('\n3. THE CLASSIFIER (hand-vocab.ts, on the hand that matters)');
const poseRuns = runsOf((row) => row.reading?.pose ?? null, 0);
console.log('    pose        time     share   runs   median run');
for (const pose of HAND_POSES_V2) {
  const mine = poseRuns.filter((run) => run.key === pose);
  const framesIn = mine.reduce((sum, run) => sum + (run.to - run.from + 1), 0);
  const lengths = mine.map((run) => (run.to - run.from + 1) * dt * 1000);
  console.log(`    ${pose.padEnd(8)} ${(framesIn * dt).toFixed(1).padStart(6)} s  ${pct(framesIn, read).padStart(6)}  ${String(mine.length).padStart(5)}   ${Number.isFinite(quantile(lengths, 0.5)) ? `${quantile(lengths, 0.5).toFixed(0)} ms` : '-'}`);
}
const transitions = new Map<string, number>();
// Transitions between poses that each lasted three frames or more: a one-frame flicker is not a transition.
const settled = poseRuns.filter((run) => run.to - run.from + 1 >= 3);
for (let i = 1; i < settled.length; i++) {
  if (settled[i]!.key !== settled[i - 1]!.key && settled[i]!.from - settled[i - 1]!.to <= 12) count(transitions, `${settled[i - 1]!.key} -> ${settled[i]!.key}`);
}
console.log('    transitions (between poses held three frames or more):');
console.log(transitions.size ? [...transitions.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `      ${k.padEnd(22)} ${String(v).padStart(5)}`).join('\n') : '      none');
console.log('    features by pose, as 5th / 50th / 95th percentile:');
console.log('      pose      frames   aperture2        together         curl index       curl middle      curl ring        curl little      thumb tuck       picture face-on');
for (const pose of HAND_POSES_V2) {
  const mine = rows.filter((row) => row.reading?.pose === pose && row.features);
  if (!mine.length) continue;
  const col = (pick: (features: HandFeatures) => number): string => spread(mine.map((row) => pick(row.features!))).padEnd(16);
  console.log(`      ${pose.padEnd(8)} ${String(mine.length).padStart(6)}   ${col((x) => x.aperture2)} ${col((x) => x.together)} ${col((x) => x.curl.index)} ${col((x) => x.curl.middle)} ${col((x) => x.curl.ring)} ${col((x) => x.curl.little)} ${col((x) => x.thumbTuck)} ${col((x) => x.picture.faceOn)}`);
}
const both = rows.filter((row) => row.features && Number.isFinite(row.features.aperture2d) && Number.isFinite(row.features.aperture3d));
if (both.length) {
  const gap = both.map((row) => Math.abs(row.features!.aperture2d - row.features!.aperture3d));
  console.log(`    the picture against the joints, |aperture2 in 2D - in 3D| over ${both.length} frames: median ${f2(quantile(gap, 0.5))}, 95th percentile ${f2(quantile(gap, 0.95))}`);
}

// ── 4: the machine ───────────────────────────────────────────────────────────────────────────────

console.log('\n4. THE MACHINE');
console.log('  what the indicator would have read (share of steps):');
console.log(table(indicator, n));
console.log('  phase (share of steps):');
console.log(table(phases, n));
console.log('  commands it would have sent:');
console.log(commands.size ? table(commands, [...commands.values()].reduce((a, b) => a + b, 0)) : '    none');
console.log(`  left button: ${leftDowns} down, ${leftUps} up; right clicks: ${rightClicks}; releases: ${releases}; held at the end: ${JSON.stringify(held)}`);
console.log(`  cursor travel: ${Math.round(travel)} px`);
console.log('  events:');
console.log(events.size ? table(events, [...events.values()].reduce((a, b) => a + b, 0)) : '    none');
if (misfires.size) { console.log('  presses refused, and why:'); console.log(table(misfires, [...misfires.values()].reduce((a, b) => a + b, 0))); }

// ── 5: gesture by gesture ────────────────────────────────────────────────────────────────────────

interface Episode { kind: string; from: number; to: number }
const episodes: Episode[] = [];
const add = (kind: string, runs: Run[], minMs: number): void => {
  for (const run of runs) if ((run.to - run.from + 1) * dt * 1000 >= minMs) episodes.push({ kind, from: run.from, to: run.to });
};
add('tap (pinch2)', runsOf((row) => (row.reading?.pose === 'pinch2' ? 'x' : null)), 30);
add('fist', runsOf((row) => (row.reading?.pose === 'fist' ? 'x' : null)), 100);
add('two-finger point', runsOf((row) => (row.reading?.pose === 'point2' ? 'x' : null)), 150);
add('index pinch (old)', runsOf((row) => (row.indexPinched ? 'x' : null)), 30);
add('peace sign (old)', runsOf((row) => (row.peace ? 'x' : null)), 150);
episodes.sort((a, b) => a.from - b.from);

const what = (event: OsEvent): string =>
  event.type === 'misfireSuppressed' ? `REFUSED ${event.gesture} (${event.reason})` : event.type === 'press' ? `left down${event.count === 2 ? ' (2nd)' : ''}` : event.type;
const outcomes = new Map<string, Map<string, number>>();
const listing: string[] = [];
for (const episode of episodes) {
  // What the machine did from just before the gesture to a moment after it.
  const from = Math.max(0, episode.from - 3);
  const to = Math.min(rows.length - 1, episode.to + 9);
  const did: string[] = [];
  for (let i = from; i <= to; i++) for (const event of rows[i]!.out.events) did.push(what(event));
  const states = new Map<string, number>();
  for (let i = episode.from; i <= episode.to; i++) count(states, `${rows[i]!.out.indicator.state}${rows[i]!.out.indicator.reason ? ` / ${rows[i]!.out.indicator.reason}` : ''}`);
  const mostly = [...states.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const believedShare = rows.slice(episode.from, episode.to + 1).filter((row) => row.believed).length / (episode.to - episode.from + 1);
  const outcome = did.length ? did.join(', ') : `nothing (indicator: ${mostly})`;
  const summary = did.some((d) => d.startsWith('left down')) ? 'left button' : did.includes('rightClick') ? 'right click' : did.some((d) => d.startsWith('REFUSED')) ? 'refused' : did.some((d) => d.startsWith('zoom')) ? 'zoom' : `nothing: ${mostly}`;
  const per = outcomes.get(episode.kind) ?? new Map<string, number>();
  count(per, summary);
  outcomes.set(episode.kind, per);
  listing.push(`    ${rows[episode.from]!.t.toFixed(2).padStart(7)} s  ${episode.kind.padEnd(18)} ${String(Math.round((episode.to - episode.from + 1) * dt * 1000)).padStart(5)} ms  believed ${(100 * believedShare).toFixed(0).padStart(3)}%  ${outcome}`);
}
console.log('\n5. GESTURE BY GESTURE: what the classifier saw, and what the machine did with it');
if (!episodes.length) console.log('    no tap, fist, two-finger point, index pinch or peace sign was seen');
for (const [kind, per] of outcomes) {
  const total = [...per.values()].reduce((a, b) => a + b, 0);
  console.log(`  ${kind}: ${total} seen`);
  for (const [outcome, v] of [...per.entries()].sort((a, b) => b[1] - a[1])) console.log(`      ${String(v).padStart(4)}  ${outcome}`);
}
const shown = flag('--all') ? listing : listing.slice(0, 60);
if (shown.length) {
  console.log('  one by one (start, kind, how long it lasted, share of it whose pinch distance was believed, outcome):');
  console.log(shown.join('\n'));
  if (shown.length < listing.length) console.log(`    ... and ${listing.length - shown.length} more (--all lists them)`);
}

// ── the series, when asked for ───────────────────────────────────────────────────────────────────

if (series) {
  console.log(`\nSERIES, ${series.from} s to ${series.to} s, ten a second`);
  console.log('        t  pose     settled  phase     aperture2 (tier)   together  curl i    m    r    l   tuck  conf  tip conf  indicator');
  let next = series.from;
  for (const row of rows) {
    if (row.t < next || row.t > series.to) continue;
    next = row.t + 0.1;
    const x = row.features;
    const hand = row.hand;
    const where = `${row.out.indicator.state}${row.out.indicator.reason ? ` / ${row.out.indicator.reason}` : ''}`;
    if (!x || !hand) { console.log(`  ${row.t.toFixed(2).padStart(7)}  -        -        ${row.out.phase.padEnd(9)} no hand acted on${' '.repeat(52)}${where}`); continue; }
    console.log(`  ${row.t.toFixed(2).padStart(7)}  ${(row.reading?.pose ?? '-').padEnd(8)} ${(row.out.pose ?? '-').padEnd(8)} ${row.out.phase.padEnd(9)} ${f2(x.aperture2)} (${x.apertureTier.padEnd(8)})    ${f2(x.together)}      ${f2(x.curl.index)} ${f2(x.curl.middle)} ${f2(x.curl.ring)} ${f2(x.curl.little)}  ${f2(x.thumbTuck)}  ${f2(hand.conf)}  ${f2(Math.min(hand.joint_conf[4] ?? 0, hand.joint_conf[8] ?? 0, hand.joint_conf[12] ?? 0))}      ${where}`);
  }
}
