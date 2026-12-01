import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { HandFrame } from '../packages/shared/hand-frame.js';
import { HandSampleBuilder, WB_HANDS, WorkbenchHands, type WorkbenchHandsConfig } from '../packages/shared/workbench-hands.js';
import { DEFAULT_REACH, reachHands, reachTravel } from '../packages/shared/workbench-reach.js';
import { genericLines, type GenericSegment } from './helpers/generic-hand-session.js';

/**
 * A REAL, SEATED HAND UNDER THE APP'S REACH (2026-11-30; the app uses `reachHands(DEFAULT_REACH)`,
 * src/renderer/hologram/renderer.ts). When the wave was joined a recorded hand read `unsure` in the
 * probe, and nobody had asked why. This asks, on the same frames, under the phase-1 mapping and
 * under the reach, and holds what was found:
 *
 *   1. WHETHER A HAND IS FOLLOWED IS NOT THE REACH'S TO DECIDE. The same frames are followed under
 *      both mappings, to the frame. What stops a hand being followed is its shape (not an open hand)
 *      and the angle of its palm to the lens (60 degrees to take the ray, 80 to keep it): the
 *      clutch, which the reach does not touch, and which is what keeps desk life from acting.
 *   2. `unsure` IS THE HAND'S CONFIDENCE AGAINST `sureConf` (0.63), AND NOTHING ELSE. In the recordings
 *      it is under that on nearly every frame because the daemon that made them HALVED a hand's
 *      confidence whenever the lift into metres failed its checks (0.98 became 0.49). Under both
 *      mappings alike. The daemon no longer lowers it (gesture-daemon/.../pipeline.py: "the model's
 *      own score. Nothing here lowers it."); scored that way, the same frames are never unsure.
 *   3. WHAT THE REACH DOES DECIDE IS WHERE THE RAY IS. With the patch as first written (28, 12 and 18
 *      degrees) the ray was pressed against an edge of the view far more often than under phase 1;
 *      the default patch is larger now, and holds the ray off the edge more of the time on the very
 *      same frames, with less wander. And phase 1's own fault stays shown: a hand held below the
 *      lens's axis has its ray in the bottom half of the view, where the reach puts it above the middle.
 *
 * TWO KINDS OF REAL MOTION, as in test/workbench-reach.test.ts: the TRACKED generic session, which
 * runs everywhere; and the owner's own recordings (`test/fixtures/gesture/`, ignored by git, and the
 * sessions in userData), read where they are and never copied. No figure from his recordings is
 * written here: what is held of them is a comparison between two mappings on the same frames. Those
 * tests SKIP, and say so, on a machine that does not have them.
 */

interface Played {
  withHand: number; followed: number; offered: number; unsure: number; atEdge: number; wander: number; rayY: number; lowConf: number; halved: number;
  actions: Record<string, number>; engagements: number; why: Record<string, number>;
}

/** A frame as TODAY's daemon scores it: the old one halved a hand's confidence on a frame whose joints it had all capped at 0.5 (gesture-daemon/tools/analyze_recording.py undoes exactly this, by the same rule). */
function asToday(frame: HandFrame): HandFrame {
  return { ...frame, hands: frame.hands.map((h) => (Math.max(...h.joint_conf) <= 0.5 + 1e-6 ? { ...h, conf: Math.min(1, h.conf / 0.5) } : h)) };
}

/** HandFrame lines through the builder and the mapping, exactly as main and the window would. */
function play(lines: string[], config: Partial<WorkbenchHandsConfig>, today = false): Played {
  const builder = new HandSampleBuilder();
  const hands = new WorkbenchHands(config);
  const out: Played = { withHand: 0, followed: 0, offered: 0, unsure: 0, atEdge: 0, wander: 0, rayY: 0, lowConf: 0, halved: 0, actions: {}, engagements: 0, why: {} };
  let t0 = Number.NaN, last = 'idle', wander = 0, y = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let frame = JSON.parse(line) as HandFrame;
    if (frame.type !== 'frame') continue;
    if (today) frame = asToday(frame);
    const capture = frame.t_capture_ns / 1e6;
    if (Number.isNaN(t0)) t0 = capture;
    const sample = builder.build(frame, 50_000 + (capture - t0) + 4);
    for (const a of hands.step(sample)) { const k = a.kind === 'rotate' ? `rotate:${a.phase}` : a.kind === 'point' && a.on === false ? 'point:off' : a.kind; out.actions[k] = (out.actions[k] ?? 0) + 1; }
    const feel = hands.feel;
    const h = sample.hands[0];
    if (h) {
      out.withHand++;
      if (h.conf < WB_HANDS.sureConf) out.lowConf++;
      if (Math.max(...(frame.hands.find((f) => f.id === h.id)?.joint_conf ?? [1])) <= 0.5 + 1e-6) out.halved++;
      out.why[feel.why] = (out.why[feel.why] ?? 0) + 1;
      if (feel.state === 'engaged' || feel.offer > 0) out.offered++;
      if (feel.unsure) out.unsure++;
      if (feel.state === 'engaged' && feel.phase !== 'zooming') {
        out.followed++;
        if (Math.abs(feel.x) >= 0.999 || Math.abs(feel.y) >= 0.999) out.atEdge++;
        wander += feel.jitter; y += feel.y;
      }
    }
    if (feel.phase === 'pointing' && last === 'seen') out.engagements++;
    last = feel.phase;
  }
  out.wander = out.followed ? wander / out.followed : 0;
  out.rayY = out.followed ? y / out.followed : 0;
  return out;
}

const PHASE1: Partial<WorkbenchHandsConfig> = {};
const REACH = reachHands(DEFAULT_REACH);
/** The patch as it was first written, from a description of an arm. */
const FIRST = reachHands({ ...DEFAULT_REACH, swing: { side: 28, up: 12, down: 18 } });
const share = (n: number, of: number): string => (of ? `${((100 * n) / of).toFixed(1)}%` : '-');

describe('the tracked generic session: the same frames under phase 1 and under the app\'s reach', () => {
  const generic = (segment: GenericSegment, config: Partial<WorkbenchHandsConfig>, today = false): Played => play(genericLines(segment), config, today);

  it('WHETHER it is followed is the same under both, to the frame; a false second detection is followed under neither', () => {
    for (const segment of ['open-still', 'pinches'] as GenericSegment[]) {
      const a = generic(segment, PHASE1), b = generic(segment, REACH);
      expect(b.followed, segment).toBe(a.followed);
      expect(b.offered, segment).toBe(a.offered);
      expect(b.engagements, segment).toBe(a.engagements);
      expect(b.why, segment).toEqual(a.why);
      expect(b.followed / b.withHand, segment).toBeGreaterThan(0.8);
      console.info(`[reach] generic ${segment}: followed ${share(a.followed, a.withHand)} under phase 1, ${share(b.followed, b.withHand)} under the reach; offered ${share(a.offered, a.withHand)} and ${share(b.offered, b.withHand)}; unsure ${share(a.unsure, a.withHand)} and ${share(b.unsure, b.withHand)}`);
    }
    for (const config of [PHASE1, REACH]) { const g = generic('ghost', config); expect(g.followed).toBe(0); expect(g.actions).toEqual({}); }
  });

  it('`unsure` is the hand\'s confidence against sureConf, under both mappings alike: the old daemon halved it, today\'s does not, and then nothing is unsure', () => {
    const a = generic('pinches', PHASE1), b = generic('pinches', REACH);
    // Every hand of this excerpt was halved by the daemon that recorded it: it sits under sureConf, and over minConf (so it is read, and obeyed).
    expect(b.halved).toBe(b.withHand);
    expect(b.lowConf).toBe(b.withHand);
    expect(b.unsure / b.withHand).toBeGreaterThan(0.9);
    expect(b.unsure).toBe(a.unsure);
    expect(WB_HANDS.sureConf).toBe(0.63);
    expect(WB_HANDS.minConf).toBeLessThan(0.49);
    // The still hand's lift passed: it was never halved, and never unsure, under either.
    for (const config of [PHASE1, REACH]) { const still = generic('open-still', config); expect(still.halved).toBe(0); expect(still.unsure).toBe(0); }
    // Scored as the daemon scores now: the same frames, followed exactly as much, and never unsure.
    const today = generic('pinches', REACH, true);
    expect(today.lowConf).toBe(0);
    expect(today.unsure).toBe(0);
    expect(today.followed).toBe(b.followed);
    expect(today.actions).toEqual(b.actions);
    // And that IS how it scores now: the tracked daemon says so itself.
    const pipeline = readFileSync(join(process.cwd(), 'gesture-daemon', 'gesture_daemon', 'perception', 'pipeline.py'), 'utf8');
    expect(pipeline).toMatch(/conf=float\(score\),\s*# the model's own score\. Nothing here lowers it\./);
  });

  it('WHERE the ray is, is the reach\'s: above the middle for a hand held below the lens (phase 1 puts it in the bottom half), off the edge, and steadier than with the first figures', () => {
    for (const segment of ['open-still', 'pinches'] as GenericSegment[]) {
      const a = generic(segment, PHASE1), b = generic(segment, REACH), first = generic(segment, FIRST);
      expect(a.rayY, segment).toBeLessThan(-0.4);
      expect(b.rayY, segment).toBeGreaterThan(0);
      expect(b.atEdge, segment).toBe(0);
      expect(b.wander, segment).toBeLessThan(first.wander);
      // The same hand is followed whatever the patch's size.
      expect(first.followed, segment).toBe(b.followed);
    }
  });

  it('the app\'s patch is larger than the first one each way, smaller than phase 1 asked, and keeps the shape: wider than tall, less up than down', () => {
    const now = reachTravel(DEFAULT_REACH), first = reachTravel({ ...DEFAULT_REACH, swing: { side: 28, up: 12, down: 18 } });
    expect(DEFAULT_REACH.swing).toEqual({ side: 38, up: 18, down: 22 });
    expect(now.side).toBeGreaterThan(first.side);
    expect(now.up).toBeGreaterThan(first.up);
    expect(now.down).toBeGreaterThan(first.down);
    expect(REACH.reach![0]).toBeLessThan(WB_HANDS.reach[0]);
    expect(REACH.reach![1]).toBeLessThan(WB_HANDS.reach[1]);
    expect(now.side).toBeGreaterThan(now.up + now.down - 0.03);
    expect(now.up).toBeLessThan(now.down * 0.7);
    // The clutch is not the reach's: what keeps desk life from acting is exactly what it was.
    for (const key of ['engageDeg', 'awayDeg', 'engageDwellMs', 'engageMaxSpeed', 'clutchMs', 'minConf', 'sureConf', 'fistDwellMs', 'grabHoldMs'] as const) expect((REACH as Record<string, unknown>)[key], key).toBeUndefined();
    expect(readFileSync('src/renderer/hologram/renderer.ts', 'utf8')).toContain('new WorkbenchController({ hands: reachHands(DEFAULT_REACH) })');
  });
});

/* ────────────────────────── his own recordings: read where they are, never copied ────────────────────────── */

const FIXTURES = join(process.cwd(), 'test', 'fixtures', 'gesture');
const EXCERPTS = ['recording-a-ten-pinches.jsonl.gz', 'recording-a-peace-and-fist.jsonl.gz'];
const haveFixtures = EXCERPTS.every((name) => existsSync(join(FIXTURES, name)));
const SESSIONS = join(process.env['APPDATA'] ?? '', 'SkynetOS', 'gesture', 'sessions');
const HAND_SESSION = join(SESSIONS, '20261130-145004-mediapipe.jsonl');
const DESK_LIFE = join(SESSIONS, '20261130-145205-mediapipe.jsonl');
const haveSession = existsSync(HAND_SESSION), haveDeskLife = existsSync(DESK_LIFE);
const SKIPPED_FIXTURES = 'SKIPPED: test/fixtures/gesture/ is not on this machine (the owner\'s own hand: ignored by git, never committed); the generic hand session covers it';
const SKIPPED_SESSION = 'SKIPPED: the recorded hand session is not on this machine (it lives in userData, never in the repo)';
const SKIPPED_DESK = 'SKIPPED: the desk-life recording is not on this machine (it lives in userData, never in the repo)';
if (!haveFixtures) console.info(`[workbench-wave3-reach] ${SKIPPED_FIXTURES}.`);
if (!haveSession) console.info(`[workbench-wave3-reach] ${SKIPPED_SESSION}.`);
if (!haveDeskLife) console.info(`[workbench-wave3-reach] ${SKIPPED_DESK}.`);
/** A skipped `describe` still runs its body to collect its tests: it must not open a file that is not there. */
const excerpt = (name: string): string[] => (haveFixtures ? gunzipSync(readFileSync(join(FIXTURES, name))).toString('utf8').split(/\r?\n/) : []);
const session = (path: string, have: boolean): string[] => (have ? readFileSync(path, 'utf8').split(/\r?\n/) : []);

/** What is held of ONE real recording: the comparison, never a figure of it. The shares are printed for whoever runs it here. */
function compare(name: string, lines: string[]): void {
  const a = play(lines, PHASE1), b = play(lines, REACH), first = play(lines, FIRST), today = play(lines, REACH, true);
  console.info(`[reach] ${name}: FOLLOWED ${share(a.followed, a.withHand)} under phase 1, ${share(b.followed, b.withHand)} under the reach | offered ${share(a.offered, a.withHand)}, ${share(b.offered, b.withHand)} | unsure as recorded ${share(a.unsure, a.withHand)}, ${share(b.unsure, b.withHand)} (hands halved by the old daemon: ${share(b.halved, b.withHand)}); as today's daemon scores it ${share(today.unsure, today.withHand)} | ray at an edge of the view: phase 1 ${share(a.atEdge, a.followed)}, the first patch ${share(first.atEdge, first.followed)}, the app's ${share(b.atEdge, b.followed)} | not followed because: ${JSON.stringify(b.why)}`);
  // Followed as often under the reach as under phase 1 (the region differs by a frame or two at its rim, and never against him).
  expect(b.followed, name).toBeGreaterThanOrEqual(a.followed);
  expect(b.followed - a.followed, name).toBeLessThanOrEqual(a.withHand * 0.005);
  expect(b.followed, name).toBeGreaterThan(100);
  expect(first.followed, name).toBe(b.followed);
  // `unsure` is the old daemon's halving, under both mappings alike; scored as today, it is gone and the hand is followed as it was.
  expect(Math.abs(b.unsure - a.unsure), name).toBeLessThanOrEqual(a.withHand * 0.005);
  expect(b.unsure, name).toBeLessThanOrEqual(b.lowConf);
  expect(today.unsure, name).toBe(0);
  expect(today.followed, name).toBe(b.followed);
  // Where it is in the region is never why it is not followed.
  expect((b.why['outside'] ?? 0) + (b.why['too-far'] ?? 0) + (b.why['too-near'] ?? 0), name).toBe(0);
  // The larger patch holds the ray off the edge at least as well as the first one, and it wanders less.
  expect(b.atEdge, name).toBeLessThanOrEqual(first.atEdge);
  expect(b.wander, name).toBeLessThan(first.wander);
  // Phase 1 on a hand held below the lens: its ray lives in the bottom half. The reach lifts it.
  expect(b.rayY, name).toBeGreaterThan(a.rayY);
  // None of the old vocabulary's shapes selects, grabs or opens anything under either.
  for (const r of [a, b]) expect(Object.keys(r.actions).filter((k) => k !== 'point' && k !== 'point:off' && k !== 'expand'), name).toEqual([]);
}

describe.skipIf(!haveFixtures)(`his own hand, the two local excerpts${haveFixtures ? '' : ` [${SKIPPED_FIXTURES}]`}`, () => {
  it('followed as under phase 1; unsure only by the old daemon\'s halving; the ray off the edge more of the time than with the first patch', () => {
    for (const name of EXCERPTS) compare(name.replace('.jsonl.gz', ''), excerpt(name));
    // On the excerpt where the first patch pinned the ray, the app's pins it under two thirds as often.
    const lines = excerpt(EXCERPTS[0]!);
    expect(play(lines, REACH).atEdge).toBeLessThan(play(lines, FIRST).atEdge * 0.67);
  });
});

describe.skipIf(!haveSession)(`his own hand, the recorded session the probes replay${haveSession ? '' : ` [${SKIPPED_SESSION}]`}`, () => {
  it('eighty-five seconds of it: the same comparison', () => {
    const lines = session(HAND_SESSION, haveSession);
    compare('the recorded session', lines);
    expect(play(lines, REACH).atEdge).toBeLessThan(play(lines, FIRST).atEdge * 0.8);
  });
});

describe.skipIf(!haveDeskLife)(`five minutes of ordinary desk life${haveDeskLife ? '' : ` [${SKIPPED_DESK}]`}`, () => {
  it('STILL PRODUCES NO ACTION under the app\'s larger patch: no ray, no selection, no drag, no ring; and none scored as today\'s daemon scores it', () => {
    const lines = session(DESK_LIFE, haveDeskLife);
    for (const today of [false, true]) {
      const r = play(lines, REACH, today);
      expect(r.withHand).toBeGreaterThan(1000);
      expect(r.actions).toEqual({});
      expect(r.engagements).toBe(0);
      expect(r.followed).toBe(0);
    }
  });
});
