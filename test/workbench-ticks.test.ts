import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandFrame } from '../packages/shared/hand-frame.js';
import { metricFrame } from '../packages/shared/hand-synth-metric.js';
import type { AgentOrb, AgentsReport } from '../packages/shared/workbench-agents.js';
import {
  TICK_KINDS, TICK_RULES, TickGovernor, WB_TICKS, WINDOW_TICK_KINDS, detentsOn, isWindowTick, newWaits, tickFor, tickStrength, watchStreams, wristOf,
  type TickBy, type TickFacts, type TickKind, type WatchWord, type WorkbenchTickEvent
} from '../packages/shared/workbench-ticks.js';
import { REQUESTS_BURST, REQUESTS_PER_SECOND, createWorkbenchTicks, type WorkbenchTicksDeps } from '../src/main/services/workbench-ticks.js';

/**
 * The wrist inside the Workbench (packages/shared/workbench-ticks.ts, src/main/services/workbench-ticks.ts).
 *
 * Held here: WHICH events tick and which stay silent; that NOTHING is sent without a watch, outside
 * the Workbench, or in the first moment of having the hands; that the hard ceiling holds under a
 * flood, and a fast spin is a purr; that speech silences feels and only delays the message; that a
 * wait ticks when it BEGINS and never because it was there; and that the Workbench's ticks cannot be
 * the desktop machine's.
 *
 * Time is a number the test advances. The daemon is a fake that records what it was asked for.
 */

const WATCH: WatchWord = { rateHz: 50, delayMs: 18, battery: 80 };
const IN: TickFacts = { workbench: true, quiet: false };

/** A governor that has had the hands for a while, with a watch streaming, at time `t`. */
function ready(t = 10_000): { g: TickGovernor; t: number } {
  const g = new TickGovernor();
  g.hear(WATCH, t - 500);
  g.pump(t - 500, IN);
  g.hear(WATCH, t);
  return { g, t };
}

describe('which Workbench events tick, and with which pattern', () => {
  it('the table: six feels and one message, on the three patterns the watch has', () => {
    expect([...TICK_KINDS]).toEqual(['select', 'grab', 'detent', 'ring-open', 'ring-choice', 'refuse', 'wait']);
    expect(Object.fromEntries(TICK_KINDS.map((k) => [k, `${TICK_RULES[k].pattern}/${TICK_RULES[k].strength}/${TICK_RULES[k].class}`]))).toEqual({
      select: 'tick/his/feel', grab: 'tick/his/feel', detent: 'tick/soft/feel', 'ring-open': 'tick/his/feel', 'ring-choice': 'tick/his/feel',
      refuse: 'double/his/feel', wait: 'long/own/message'
    });
    // A refusal is told from a take by its rhythm, and the message from both: never by strength alone.
    expect(new Set([TICK_RULES.select.pattern, TICK_RULES.refuse.pattern, TICK_RULES.wait.pattern]).size).toBe(3);
  });

  it('a hand\'s select, grab, detent, ring and choice tick; a refusal is its own', () => {
    const by = 'hand' as const;
    const cases: [WorkbenchTickEvent, string][] = [
      [{ what: 'select', by, on: true }, 'select'], [{ what: 'select', by, on: false }, 'refuse'],
      [{ what: 'grab', by }, 'grab'], [{ what: 'detent', by }, 'detent'],
      [{ what: 'ring', by, opened: true }, 'ring-open'], [{ what: 'ring', by, opened: false }, 'refuse'],
      [{ what: 'choice', by, locked: false }, 'ring-choice'], [{ what: 'choice', by, locked: true }, 'refuse'],
      [{ what: 'limit', by }, 'refuse']
    ];
    for (const [event, kind] of cases) expect(tickFor(event), JSON.stringify(event)).toBe(kind);
  });

  it('NOTHING for mere pointing, for the ray taking or leaving a pin, for letting go, or for an orb or a card moving', () => {
    for (const what of ['point', 'hover', 'release', 'orb', 'card'] as const) expect(tickFor({ what, by: 'hand' })).toBeNull();
  });

  it('only a HAND is told on the wrist: the same events from the mouse, a key or a sentence are silent', () => {
    for (const by of ['mouse', 'key', 'voice'] as TickBy[]) {
      expect(tickFor({ what: 'select', by, on: true })).toBeNull();
      expect(tickFor({ what: 'grab', by })).toBeNull();
      expect(tickFor({ what: 'detent', by })).toBeNull();
      expect(tickFor({ what: 'ring', by, opened: true })).toBeNull();
      expect(tickFor({ what: 'choice', by, locked: true })).toBeNull();
    }
  });

  it('what the window may ask for is a closed set of six; `wait` is not in it, and nothing else is a tick', () => {
    expect([...WINDOW_TICK_KINDS]).toEqual(['select', 'grab', 'detent', 'ring-open', 'ring-choice', 'refuse']);
    for (const k of WINDOW_TICK_KINDS) expect(isWindowTick(k)).toBe(true);
    for (const bad of ['wait', 'tick', 'long', 'double', '', 'SELECT', ' select', 'select ', null, undefined, 0, 1, true, {}, [], ['select'], { kind: 'select' }]) expect(isWindowTick(bad), JSON.stringify(bad)).toBe(false);
    // Everything `tickFor` can answer is something the window may ask for.
    expect(WINDOW_TICK_KINDS.every((k) => (TICK_KINDS as readonly string[]).includes(k))).toBe(true);
  });

  it('strength: his for a take, under half of it for a detent, the watch\'s own for the message; and its own when he has set none', () => {
    expect(tickStrength('select', 200)).toBe(200);
    expect(tickStrength('refuse', 200)).toBe(200);
    expect(tickStrength('detent', 200)).toBe(90);
    expect(tickStrength('wait', 200)).toBeNull();
    expect(tickStrength('select', null)).toBeNull();
    // No strength set: a detent is still softer than the watch's own tick (128), so it is sent with one.
    expect(tickStrength('detent', null)).toBe(Math.round(WB_TICKS.tickOwnStrength * WB_TICKS.softShare));
    expect(tickStrength('detent', null)!).toBeLessThan(WB_TICKS.tickOwnStrength / 2);
    // Whatever the file says, what is sent is 1..255 or nothing.
    for (const his of [0, -5, 1, 2, 999, 127.6, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const k of TICK_KINDS) {
        const s = tickStrength(k, his);
        if (s !== null) { expect(Number.isInteger(s)).toBe(true); expect(s).toBeGreaterThanOrEqual(1); expect(s).toBeLessThanOrEqual(255); }
      }
    }
  });
});

describe('no tick without a watch', () => {
  it('none was ever heard of, none is streaming, its samples have stopped, or the word is over a second old', () => {
    const never = new TickGovernor();
    never.pump(9000, IN);
    expect(never.ask('select', 10_000, IN).verdict).toBe('no-watch');

    const none = new TickGovernor();
    none.pump(9000, IN);
    none.hear(null, 9990);
    expect(none.ask('select', 10_000, IN).verdict).toBe('no-watch');

    const silent = new TickGovernor();
    silent.pump(9000, IN);
    silent.hear({ rateHz: 0, delayMs: 10, battery: 90 }, 9990);
    expect(silent.ask('select', 10_000, IN).verdict).toBe('no-watch');

    const stale = new TickGovernor();
    stale.pump(8000, IN);
    stale.hear(WATCH, 9000 - 1);
    expect(stale.streaming(9000)).toBe(true);
    expect(stale.ask('select', 9000 + WB_TICKS.watchFreshMs, IN).verdict).toBe('no-watch');
    // And with one: sent.
    const { g, t } = ready();
    expect(g.ask('select', t, IN)).toMatchObject({ verdict: 'sent', pattern: 'tick', strengthOf: 'select' });
  });

  it('every kind, in every order, for ten seconds with no watch: not one', () => {
    const g = new TickGovernor();
    g.pump(0, IN);
    for (let t = 1000; t < 11_000; t += 7) {
      g.hear(null, t);
      expect(g.ask(TICK_KINDS[(t / 7) % TICK_KINDS.length | 0]!, t, IN).verdict).toBe('no-watch');
      expect(g.pump(t, IN)).toBeNull();
    }
    expect(g.count).toBe(0);
  });

  it('the watch\'s word: streaming, detents on, and the three things the frame draws', () => {
    expect(watchStreams(null)).toBe(false);
    expect(watchStreams({ rateHz: 0, delayMs: 5, battery: 50 })).toBe(false);
    expect(watchStreams({ rateHz: Number.NaN, delayMs: 5, battery: 50 })).toBe(false);
    expect(watchStreams(WATCH)).toBe(true);
    expect(detentsOn(WATCH)).toBe(true);
    // A slow link: a tick that arrives late is worse than none.
    expect(detentsOn({ ...WATCH, delayMs: WB_TICKS.detentMaxDelayMs + 1 })).toBe(false);
    expect(detentsOn({ ...WATCH, delayMs: Number.NaN })).toBe(false);
    expect(detentsOn({ ...WATCH, battery: WB_TICKS.detentMinBattery - 1 })).toBe(false);
    // A watch that has not said its battery is not assumed flat.
    expect(detentsOn({ ...WATCH, battery: null })).toBe(true);
    expect([wristOf(null), wristOf(WATCH), wristOf({ ...WATCH, delayMs: 90 }), wristOf({ ...WATCH, rateHz: 0 })]).toEqual([0, 1, 2, 0]);
  });

  it('on a slow link or a low battery detents stop, and everything else goes on', () => {
    for (const watch of [{ ...WATCH, delayMs: 75 }, { ...WATCH, battery: 9 }]) {
      const g = new TickGovernor();
      g.pump(9000, IN);
      g.hear(watch, 10_000);
      expect(g.ask('detent', 10_000, IN).verdict).toBe('detents-off');
      expect(g.ask('select', 10_000, IN).verdict).toBe('sent');
      expect(g.ask('wait', 10_600, IN).verdict).toBe('sent');
    }
  });
});

describe('the rates', () => {
  /** The most haptics in any 1000 ms of a list of send times. */
  const worstSecond = (times: number[]): number => {
    let worst = 0;
    for (let i = 0; i < times.length; i++) { let n = 0; for (let j = i; j < times.length && times[j]! - times[i]! < 1000; j++) n++; worst = Math.max(worst, n); }
    return worst;
  };

  it('THE CEILING HOLDS UNDER A FLOOD: every kind asked for every millisecond for twenty seconds, and never more than eight in any second', () => {
    const { g } = ready(1000);
    const sent: { t: number; kind: TickKind }[] = [];
    let asked = 0;
    for (let t = 1000; t < 21_000; t++) {
      if (t % 200 === 0) g.hear(WATCH, t);
      for (const kind of TICK_KINDS) {
        asked++;
        if (g.ask(kind, t, IN).verdict === 'sent') sent.push({ t, kind });
      }
    }
    expect(asked).toBe(140_000);
    expect(worstSecond(sent.map((s) => s.t))).toBeLessThanOrEqual(WB_TICKS.ceiling);
    // It is a ceiling and not a wall: about eight a second do go.
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.length).toBeLessThanOrEqual(20 * WB_TICKS.ceiling);
    // No two nearer than the gap: separate ticks, never a buzz.
    for (let i = 1; i < sent.length; i++) expect(sent[i]!.t - sent[i - 1]!.t).toBeGreaterThanOrEqual(WB_TICKS.gapMs);
    // And nothing inside a long buzz.
    for (let i = 0; i < sent.length; i++) if (sent[i]!.kind === 'wait' && sent[i + 1]) expect(sent[i + 1]!.t - sent[i]!.t).toBeGreaterThanOrEqual(WB_TICKS.afterLongMs);
    expect(g.count).toBe(sent.length);
    expect(g.dropped).toBe(asked - sent.length);
  });

  it('a fast spin is a purr and not a buzz: detents asked for every frame go out six a second', () => {
    const { g } = ready(1000);
    const sent: number[] = [];
    for (let t = 1000; t < 6000; t += 1000 / 60) { g.hear(WATCH, t); if (g.ask('detent', t, IN).verdict === 'sent') sent.push(t); }
    expect(worstSecond(sent)).toBeLessThanOrEqual(Math.ceil(1000 / WB_TICKS.detentGapMs));
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(WB_TICKS.detentGapMs);
    // Five seconds of spin: thirty, near enough; a hundred and sixty were asked for.
    expect(sent.length).toBeGreaterThanOrEqual(25);
    expect(sent.length).toBeLessThanOrEqual(31);
  });

  it('a select in the middle of a spin still gets through: the purr leaves room under the ceiling', () => {
    const { g } = ready(1000);
    let got = false;
    for (let t = 1000; t < 4000; t += 1000 / 60) {
      g.hear(WATCH, t);
      g.ask('detent', t, IN);
      if (t > 3000 && !got && g.ask('select', t, IN).verdict === 'sent') { got = true; expect(t).toBeLessThan(3000 + 60); }
    }
    expect(got).toBe(true);
  });

  it('one message every two seconds at most, and a refusal is not repeated inside a quarter of a second', () => {
    const { g, t } = ready();
    expect(g.ask('wait', t, IN).verdict).toBe('sent');
    g.hear(WATCH, t + 1999);
    expect(g.ask('wait', t + 1999, IN).verdict).toBe('too-soon');
    g.hear(WATCH, t + 2000);
    expect(g.ask('wait', t + 2000, IN).verdict).toBe('sent');
    g.hear(WATCH, t + 3000);
    expect(g.ask('refuse', t + 3000, IN).verdict).toBe('sent');
    expect(g.ask('refuse', t + 3200, IN).verdict).toBe('too-soon');
    expect(g.ask('refuse', t + 3250, IN).verdict).toBe('sent');
  });
});

describe('only while the Workbench has the hands', () => {
  it('on the desktop nothing is sent, whatever is asked and however good the watch', () => {
    const g = new TickGovernor();
    const out: TickFacts = { workbench: false, quiet: false };
    for (let t = 1000; t < 4000; t += 16) {
      g.hear(WATCH, t);
      for (const kind of TICK_KINDS) expect(g.ask(kind, t, out).verdict).toBe('not-in-workbench');
      expect(g.pump(t, out)).toBeNull();
    }
    expect(g.count).toBe(0);
  });

  it('nothing in the first 300 ms of having them, and nothing waits across the hand-back', () => {
    const g = new TickGovernor();
    g.hear(WATCH, 5000);
    g.pump(5000, { workbench: false, quiet: false });
    // The Workbench takes the hands at 5100.
    g.pump(5100, IN);
    g.hear(WATCH, 5100);
    expect(g.ask('select', 5100 + WB_TICKS.handoverMs - 1, IN).verdict).toBe('handover');
    expect(g.ask('select', 5100 + WB_TICKS.handoverMs, IN).verdict).toBe('sent');
    // A message held for speech, and then the hands are given back: it is gone, and never plays on the desktop.
    g.hear(WATCH, 9000);
    expect(g.ask('wait', 9000, { workbench: true, quiet: true }).verdict).toBe('held');
    expect(g.pump(9050, { workbench: false, quiet: false })).toBeNull();
    g.hear(WATCH, 9100);
    expect(g.pump(9100, { workbench: false, quiet: false })).toBeNull();
    // Back in the Workbench a moment later: it does not come back to life.
    g.hear(WATCH, 9600);
    expect(g.pump(9600, IN)).toBeNull();
    expect(g.pump(9999, IN)).toBeNull();
  });
});

describe('while he is speaking or being spoken to', () => {
  const QUIET: TickFacts = { workbench: true, quiet: true };

  it('feels are dropped: a tick that came after the sentence would confirm nothing', () => {
    const { g, t } = ready();
    for (const kind of WINDOW_TICK_KINDS) expect(g.ask(kind, t, QUIET).verdict).toBe('quiet');
    expect(g.pump(t + 500, IN)).toBeNull();
    expect(g.count).toBe(0);
  });

  it('the message waits for the end, goes once, and is forgotten if the end is too long coming', () => {
    const { g, t } = ready();
    expect(g.ask('wait', t, QUIET).verdict).toBe('held');
    for (let at = t + 16; at < t + 3000; at += 16) { g.hear(WATCH, at); expect(g.pump(at, QUIET)).toBeNull(); }
    g.hear(WATCH, t + 3000);
    expect(g.pump(t + 3000, IN)).toMatchObject({ verdict: 'sent', pattern: 'long' });
    expect(g.pump(t + 3016, IN)).toBeNull();
    expect(g.count).toBe(1);
    // Held, and he goes on talking past the limit.
    const long = ready();
    expect(long.g.ask('wait', long.t, QUIET).verdict).toBe('held');
    long.g.hear(WATCH, long.t + WB_TICKS.waitHoldMs + 100);
    expect(long.g.pump(long.t + WB_TICKS.waitHoldMs + 100, IN)).toBeNull();
    expect(long.g.count).toBe(0);
  });

  it('a held message that meets a tick just sent waits a moment more; it is not lost to the gap', () => {
    const { g, t } = ready();
    expect(g.ask('wait', t, QUIET).verdict).toBe('held');
    g.hear(WATCH, t + 1000);
    expect(g.ask('select', t + 1000, IN).verdict).toBe('sent');
    expect(g.pump(t + 1010, IN)).toBeNull();
    expect(g.pump(t + 1000 + WB_TICKS.gapMs, IN)).toMatchObject({ verdict: 'sent', pattern: 'long' });
  });
});

describe('a NEW wait by an agent', () => {
  const orb = (id: string, state: AgentOrb['state'], since?: number): AgentOrb => ({ id, hallmark: 0, state, source: 'hook', ...(since !== undefined ? { wait: { since, kind: 'permission' } } : {}) });
  const report = (...orbs: AgentOrb[]): AgentsReport => ({ v: 1, at: 1_800_000_000_000, orbs, hooks: 'on' });

  it('a wait that was already there when the listening began is not news', () => {
    const known = new Map<string, number>();
    expect(newWaits(known, report(orb('a', 'waiting', 100), orb('b', 'working')), true)).toBe(0);
    expect([...known]).toEqual([['a', 100]]);
    expect(newWaits(known, report(orb('a', 'waiting', 100), orb('b', 'working')), false)).toBe(0);
  });

  it('a wait that BEGINS is counted once; the same wait reported again is not; a later wait by the same agent is', () => {
    const known = new Map<string, number>();
    newWaits(known, report(orb('a', 'working')), true);
    expect(newWaits(known, report(orb('a', 'waiting', 500)), false)).toBe(1);
    for (let i = 0; i < 20; i++) expect(newWaits(known, report(orb('a', 'waiting', 500)), false)).toBe(0);
    // Answered, working again, and then it asks once more.
    expect(newWaits(known, report(orb('a', 'working')), false)).toBe(0);
    expect(known.size).toBe(0);
    expect(newWaits(known, report(orb('a', 'waiting', 900)), false)).toBe(1);
    // Two agents begin to wait in one report: two, and the caller makes one message of them.
    expect(newWaits(known, report(orb('a', 'waiting', 900), orb('b', 'waiting', 950), orb('c', 'waiting', 960)), false)).toBe(2);
    // A session that ended, and one said to be waiting with no wait attached, are nobody waiting.
    expect(newWaits(known, report(orb('d', 'ended'), { ...orb('e', 'waiting') }), false)).toBe(0);
  });
});

/* ────────────────────────── main's service ────────────────────────── */

function rig(over: Partial<WorkbenchTicksDeps> = {}) {
  const state = { now: 10_000, route: 'workbench' as 'desktop' | 'workbench', strength: 180 as number | null, quiet: false, ok: true };
  const sent: { pattern: string; strength: number | null; at: number }[] = [];
  const log: string[] = [];
  const ticks = createWorkbenchTicks({
    haptic: (pattern, strength) => { if (!state.ok) return false; sent.push({ pattern, strength, at: state.now }); return true; },
    route: () => state.route,
    strength: () => state.strength,
    quiet: () => state.quiet,
    now: () => state.now,
    log: (line) => { log.push(line); },
    ...over
  });
  let seq = 0;
  /** One frame from the daemon at the rig's clock, with a watch streaming or not. */
  const frame = (watch: { rate_hz: number; delay_ms: number; battery: number | null } | null = { rate_hz: 50, delay_ms: 18, battery: 80 }): void => {
    const f: HandFrame = { ...metricFrame({ seq: seq++, tMs: state.now, hands: [] }), watch: watch ? { t_ns: state.now * 1e6, gyro: [0, 0, 0], quat: [0, 0, 0, 1], energy: 0, pinch_p: null, ...watch } : null };
    ticks.frame(f, state.now);
  };
  /** Frames for `ms`, sixty a second. */
  const run = (ms: number, watch?: Parameters<typeof frame>[0]): void => { const end = state.now + ms; while (state.now < end) { frame(watch); state.now += 1000 / 60; } };
  return { ticks, state, sent, log, frame, run };
}

describe("main's service: a request becomes the daemon's haptic, or nothing", () => {
  it('a select from the window, in the Workbench, with a watch: one `tick` at his strength', () => {
    const r = rig();
    r.run(500);
    expect(r.ticks.request('select')).toEqual({ sent: true, why: 'sent' });
    expect(r.sent).toEqual([{ pattern: 'tick', strength: 180, at: r.state.now }]);
    r.state.now += 300;
    r.frame();
    expect(r.ticks.request('detent')).toEqual({ sent: true, why: 'sent' });
    expect(r.sent[1]).toMatchObject({ pattern: 'tick', strength: 81 });
    r.state.now += 300;
    r.frame();
    expect(r.ticks.request('refuse').sent).toBe(true);
    expect(r.sent[2]).toMatchObject({ pattern: 'double', strength: 180 });
    expect(r.ticks.stats()).toMatchObject({ sent: 3, flooded: 0, refused: 0 });
  });

  it('NO WATCH: the daemon is not asked at all, for anything, ever', () => {
    const r = rig();
    r.run(2000, null);
    for (const kind of WINDOW_TICK_KINDS) { r.state.now += 100; r.frame(null); expect(r.ticks.request(kind)).toEqual({ sent: false, why: 'no-watch' }); }
    // Nor before a single frame has said anything about a watch.
    const blind = rig();
    expect(blind.ticks.request('select')).toEqual({ sent: false, why: 'handover' });
    blind.state.now += 1000;
    expect(blind.ticks.request('select')).toEqual({ sent: false, why: 'no-watch' });
    // A watch that stopped streaming a second and a half ago.
    const gone = rig();
    gone.run(500);
    gone.state.now += 1500;
    expect(gone.ticks.request('select')).toEqual({ sent: false, why: 'no-watch' });
    expect(r.sent).toEqual([]);
    expect(blind.sent).toEqual([]);
    expect(gone.sent).toEqual([]);
    expect([r.ticks.wrist(), gone.ticks.wrist()]).toEqual([0, 0]);
  });

  it('on the desktop route nothing is sent; the route is asked at the moment of each request, never remembered', () => {
    const r = rig();
    r.state.route = 'desktop';
    r.run(1000);
    expect(r.ticks.request('select')).toEqual({ sent: false, why: 'not-in-workbench' });
    // The globe goes inside: 300 ms of nothing, then it ticks.
    r.state.route = 'workbench';
    r.run(100);
    expect(r.ticks.request('select').why).toBe('handover');
    r.run(250);
    expect(r.ticks.request('select').sent).toBe(true);
    // And comes out between two requests.
    r.run(200);
    r.state.route = 'desktop';
    expect(r.ticks.request('grab')).toEqual({ sent: false, why: 'not-in-workbench' });
    expect(r.sent).toHaveLength(1);
    // A route that cannot be read is the desktop's.
    const blind = rig({ route: () => { throw new Error('no feed yet'); } });
    blind.run(1000);
    expect(blind.ticks.request('select').why).toBe('not-in-workbench');
  });

  it('anything that is not one of the six words is refused, and `wait` cannot be asked for by a window', () => {
    const r = rig();
    r.run(500);
    for (const bad of ['wait', 'long', 'tick', '', 'Select', null, undefined, 7, {}, ['select'], { kind: 'select' }, 'select; rm -rf']) {
      r.state.now += 50;
      expect(r.ticks.request(bad), JSON.stringify(bad)).toEqual({ sent: false, why: 'not-a-tick' });
    }
    expect(r.sent).toEqual([]);
    expect(r.ticks.stats().refused).toBe(12);
  });

  it('A FLOOD FROM THE WINDOW: ten thousand requests a second for five seconds, and the ceiling still holds', () => {
    const r = rig();
    r.run(500);
    const start = r.state.now;
    let n = 0;
    for (let ms = 0; ms < 5000; ms += 0.1) {
      r.state.now = start + ms;
      if (Math.round(ms * 10) % 160 === 0) r.frame();
      r.ticks.request(WINDOW_TICK_KINDS[n++ % WINDOW_TICK_KINDS.length]);
    }
    const times = r.sent.map((s) => s.at);
    for (let i = 0; i < times.length; i++) {
      let inSecond = 0;
      for (let j = i; j < times.length && times[j]! - times[i]! < 1000; j++) inSecond++;
      expect(inSecond).toBeLessThanOrEqual(WB_TICKS.ceiling);
    }
    expect(times.length).toBeGreaterThan(20);
    expect(times.length).toBeLessThanOrEqual(5 * WB_TICKS.ceiling);
    // The flood was cut before the rules were even asked: forty a second were read, the rest dropped unread.
    const stats = r.ticks.stats();
    expect(stats.flooded).toBeGreaterThan(49_000);
    expect(n - stats.flooded).toBeLessThanOrEqual(5 * REQUESTS_PER_SECOND + REQUESTS_BURST + 1);
    // And what was read was read steadily, so the wrist was not starved by the page's own noise.
    expect(times.length).toBeGreaterThanOrEqual(4 * WB_TICKS.ceiling - 4);
  });

  it('while he speaks, feels are dropped and a new wait is held until he stops', () => {
    const r = rig();
    r.run(500);
    r.state.quiet = true;
    expect(r.ticks.request('select')).toEqual({ sent: false, why: 'quiet' });
    const orbs = (since?: number): AgentsReport => ({ v: 1, at: 0, hooks: 'on', orbs: [{ id: 's1', hallmark: 3, state: since ? 'waiting' : 'working', source: 'hook', ...(since ? { wait: { since, kind: 'permission' as const, tool: 'Bash' } } : {}) }] });
    r.ticks.agents(orbs());
    r.ticks.agents(orbs(4242));
    r.run(1500);
    expect(r.sent).toEqual([]);
    r.state.quiet = false;
    r.run(100);
    expect(r.sent).toHaveLength(1);
    // The watch's own strength for the message: none is sent with it.
    expect(r.sent[0]).toMatchObject({ pattern: 'long', strength: null });
    r.run(3000);
    r.ticks.agents(orbs(4242));
    expect(r.sent).toHaveLength(1);
    // Not knowing whether he is speaking is treated as: he is.
    const unsure = rig({ quiet: () => { throw new Error('voice is not up'); } });
    unsure.run(500);
    expect(unsure.ticks.request('select').why).toBe('quiet');
  });

  it('a new wait ticks once, in the Workbench only; one that was there before the first report never does', () => {
    const waiting = (...ids: string[]): AgentsReport => ({ v: 1, at: 0, hooks: 'on', orbs: ids.map((id) => ({ id, hallmark: 1, state: 'waiting' as const, source: 'hook' as const, wait: { since: 1000 + id.length, kind: 'question' as const } })) });
    const r = rig();
    r.run(500);
    r.ticks.agents(waiting('a'));
    expect(r.sent).toEqual([]);
    r.run(200);
    r.ticks.agents(waiting('a', 'bb'));
    expect(r.sent.map((s) => s.pattern)).toEqual(['long']);
    r.run(200);
    r.ticks.agents(waiting('a', 'bb'));
    expect(r.sent).toHaveLength(1);
    // Outside the globe a new wait is the waiting mark's and the console's to show: the wrist says nothing.
    const out = rig();
    out.state.route = 'desktop';
    out.run(500);
    out.ticks.agents(waiting());
    out.ticks.agents(waiting('a'));
    expect(out.sent).toEqual([]);
  });

  it('a daemon that will not take it, or throws: counted, said once in the log, and nothing else happens', () => {
    const r = rig();
    r.run(500);
    r.state.ok = false;
    expect(r.ticks.request('select')).toEqual({ sent: false, why: 'send-failed' });
    expect(r.ticks.stats().sent).toBe(0);
    const thrower = rig({ haptic: () => { throw new Error('socket closed'); } });
    thrower.run(500);
    expect(() => thrower.ticks.request('select')).not.toThrow();
    expect(thrower.ticks.request('grab').sent).toBe(false);
    expect(thrower.log.some((l) => l.includes('socket closed'))).toBe(true);
    // A strength that cannot be read is the watch's own.
    const noFile = rig({ strength: () => { throw new Error('settings unreadable'); } });
    noFile.run(500);
    expect(noFile.ticks.request('select').sent).toBe(true);
    expect(noFile.sent[0]!.strength).toBeNull();
  });

  it('the wrist, for the frame: ticking, there with detents off, or not there', () => {
    const r = rig();
    r.run(200);
    expect(r.ticks.wrist()).toBe(1);
    r.run(200, { rate_hz: 50, delay_ms: 95, battery: 80 });
    expect(r.ticks.wrist()).toBe(2);
    expect(r.ticks.request('detent').why).toBe('detents-off');
    r.run(200, null);
    expect(r.ticks.wrist()).toBe(0);
  });
});

describe("never mistaken for the desktop machine's", () => {
  const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');

  it('the desktop machine asks for a bare `tick` at his strength, on its own events, and never for a double or a long', () => {
    const os = read('src/main/services/gesture-os.ts');
    // What the desktop machine sends, as it is written today: one pattern, at his strength, when a hand pressed Windows' button.
    expect(os).toContain("daemon?.haptic('tick', watchConfig()?.hapticStrength ?? null);");
    expect(os).toMatch(/event\.type === 'click' \|\| event\.type === 'dragStart' \|\| event\.type === 'rightClick'\) && watchStreaming\(at\)/);
    // The two patterns the Workbench has to itself are named nowhere in it.
    expect(os).not.toMatch(/haptic\(\s*'(double|long)'/);
    // And it knows nothing of this service: the Workbench's ticks reach the daemon by a door that is handed in, not through the machine.
    expect(os).not.toMatch(/workbench-ticks/);
    // While the Workbench has the hands the machine is paused, whoever asks otherwise: so it has no event to tick for.
    expect(os).toContain("paused: userPaused || route === 'workbench',");
  });

  it('with the route on the desktop for a whole minute of a hand doing everything, the Workbench sends nothing', () => {
    const r = rig();
    r.state.route = 'desktop';
    let n = 0;
    for (let i = 0; i < 3600; i++) {
      r.frame();
      r.state.now += 1000 / 60;
      if (i % 5 === 0) r.ticks.request(WINDOW_TICK_KINDS[n++ % WINDOW_TICK_KINDS.length]);
    }
    expect(r.sent).toEqual([]);
  });

  it('what the Workbench sends that the desktop never does: a soft tick, a double, a long', () => {
    const softer = tickStrength('detent', 255)!;
    expect(softer).toBeLessThan(128);
    expect(TICK_RULES.refuse.pattern).toBe('double');
    expect(TICK_RULES.wait.pattern).toBe('long');
  });

  it('the service can press nothing: no Electron, no injector, no input command, no window', () => {
    const source = read('src/main/services/workbench-ticks.ts');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(['@shared/hand-frame.js', '@shared/workbench-agents.js', '@shared/workbench-ticks.js']);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/gesture-inject|os-command|SendInput|OsCommand|webContents|ipcMain|BrowserWindow|require\(|setTimeout|setInterval/);
    // It can reach the daemon by one door, and what goes through it is a pattern and a strength.
    expect(code.match(/deps\.haptic\(/g)).toHaveLength(1);
  });

  it('the rules read no clock and start no timer', () => {
    expect(read('packages/shared/workbench-ticks.ts')).not.toMatch(/Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
  });
});
