import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HoloItem } from '../packages/shared/holo-scene.js';
import type { HandPoseV2, HandReading } from '../packages/shared/hand-vocab.js';
import { AGENTS_VERSION, type AgentOrb, type AgentsReport } from '../packages/shared/workbench-agents.js';
import { readAgentsReport } from '../packages/shared/workbench-agents-view.js';
import { latLonInto } from '../packages/shared/workbench-camera.js';
import { WORKBENCH_KEYS, createPick, pickRay, workbenchKey, type WorkbenchKey } from '../packages/shared/workbench-control.js';
import { DEED_RULES, type DeedBy, type DeedResult, type WorkbenchDeed } from '../packages/shared/workbench-deeds.js';
import { SnapIndex } from '../packages/shared/workbench-detent.js';
import type { WorkbenchHandSample } from '../packages/shared/workbench-hands.js';
import {
  BENCH_KEYS, BENCH_KEYS_LINE, DRAW_ORDER, KEY_OWNERS, RAY_ORDER, benchKey, deedIsHere, streamAgents, streamLine, streamSince
} from '../packages/shared/workbench-meet.js';
import { M, WorkbenchMotion } from '../packages/shared/workbench-motion.js';
import { readStations, type StationFile } from '../packages/shared/workbench-nav.js';
import { RING_AT, RING_GEOM, RING_OUT, WorkbenchRing } from '../packages/shared/workbench-ring.js';
import { SINCE_VERSION, type SinceReport } from '../packages/shared/workbench-since.js';
import { SINCE_LEGEND_WORDS, SK, SinceView, readSinceReport, sinceWords } from '../packages/shared/workbench-since-view.js';
import { nearestSlot, slotGraph, type WorldSnapshot } from '../packages/shared/workbench-slots.js';
import { AgentsLayer } from '../src/renderer/hologram/agents-layer.js';
import { RETICLE_PULL } from '../src/renderer/hologram/presence-layer.js';
import { SinceLayer } from '../src/renderer/hologram/since-layer.js';
import { WorkbenchController, type BenchPorts } from '../src/renderer/hologram/workbench.js';
import { KEYS_LINE, KEYS_LINE_2, agentsLine, helpRows, helpRowsWave3, navLine, sinceWordsLine, type SeamWords } from '../src/renderer/hologram/workbench-words.js';
import { DRIVE, fakeGl } from './workbench-agents-view.helpers.js';

/**
 * WHERE WAVE 3 MEETS (docs/14-WORKBENCH.md § Wave 3, joined). Eight features were built apart and
 * tested alone. These tests are of the JOINS, through the real controller with the real agents' and
 * since layers behind it (a WebGL that draws nothing: what a layer decides is what it writes):
 *
 *   the entry        "since you left" leads every visit; anything he DOES skips it at once; looking does not
 *   the keys         one set, and no key answers twice
 *   the ring         through the real controller, by key, by the right button and by a fist
 *   deeds            a view deed is carried out here; a reach deed goes to main with who asked; a refusal is said
 *   the mouse        is exactly as it was: the snap is a hand's
 *   the seam         a report that does not read is refused whole, in words
 *   a wait           is shown and leads to one thing, its terminal: never an answer
 *   the order        who is drawn over whom is what the renderer does
 *
 * Every name below is made up, as a test's may be (`c:/test/...`): nothing here is read from a disk.
 */

const FRAME = 1000 / 60;
const Q = [0, 0, 0, 1];
/** A place of the map as a unit vector in the map's own frame. */
const latLonTo = (lat: number, lon: number): Float64Array => latLonInto(lat, lon, new Float64Array(3)) as Float64Array;
const N = 512;
const G = slotGraph(N);
const NOW = 1_800_000_000_000;

const READINGS: Record<HandPoseV2, Omit<HandReading, 'pose'>> = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.14, curl: { index: 0.6, middle: 0.6, ring: 0.6, little: 0.6 }, pointing: null },
  relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
  point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] },
  pinch2: { confidence: 0.8, aperture2: 0.07, apertureSource: '3d', together: 0.1, curl: { index: 0.2, middle: 0.22, ring: 0.08, little: 0.08 }, pointing: null },
  fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null }
};

interface Bench {
  wb: WorkbenchController;
  agents: AgentsLayer;
  since: SinceLayer;
  lens: { lensOn: boolean; setLens(on: boolean): void };
  said: string[];
  sent: { deed: WorkbenchDeed; by: DeedBy }[];
  ticks: string[];
  filtered: (string | null)[];
  /** What main answers the next deed with. */
  answer: { value: DeedResult };
  items: HoloItem[];
  /** The files on the wall: three in view, one behind him. Where each is on the canvas, NDC, when in view. */
  at: [number, number][];
  snapshot: WorldSnapshot;
  now: number;
  frame(n?: number): void;
  point(x: number, y: number, by?: DeedBy): void;
  goInside(): void;
  hand(pose: HandPoseV2 | null, x?: number, y?: number): void;
}

const VIEW: [number, number][] = [[0, 0], [0.45, 0.3], [-0.5, -0.3]];

function bench(options: { ports?: Partial<BenchPorts>; snap?: boolean } = {}): Bench {
  const { gl } = fakeGl(false);
  const agents = new AgentsLayer(gl);
  const since = new SinceLayer(gl, agents.sprites);
  agents.clock = () => NOW;
  const wb = new WorkbenchController();
  const said: string[] = [], sent: Bench['sent'] = [], ticks: string[] = [], filtered: (string | null)[] = [];
  const answer: { value: DeedResult } = { value: { ok: true } };
  const lens = { lensOn: false, setLens(on: boolean): void { this.lensOn = on; } };
  wb.orbs = agents;
  wb.since = since;
  wb.lens = lens;
  if (options.snap) wb.snap = new SnapIndex(wb.motion.input);
  wb.ports = {
    deed: (deed, by) => { sent.push({ deed, by }); return Promise.resolve(answer.value); },
    tick: (kind) => { ticks.push(kind); },
    say: (line) => { said.push(line); },
    speak: null, stations: null,
    filter: (id) => { filtered.push(id); },
    ...options.ports
  };
  wb.setCanvas(1920, 1080);
  wb.setPicture(960, 540);
  const whole = [0, 0, 0, 1];
  const b: Bench = {
    wb, agents, since, lens, said, sent, ticks, filtered, answer, items: [], at: VIEW, snapshot: { n: N, rev: 1, at: NOW, roots: ['c:/test/alpha'], containers: ['c:/test'], entries: [] }, now: 10_000,
    frame(n = 1) {
      for (let i = 0; i < n; i++) {
        b.now += FRAME;
        wb.step(FRAME, 16 / 9, b.now);
        // The globe's whole orientation, as the renderer hands it over: here the globe has no turn of its own, so it is the arcball's.
        const st = wb.sim.state, o = wb.sim.quatOffset;
        const x = st[o]!, y = st[o + 1]!, z = st[o + 2]!, w = st[o + 3]!;
        whole[0] = x; whole[1] = y; whole[2] = z; whole[3] = w;
        wb.resolve(whole, b.items);
        // The same turn as a matrix, column by column, for the layers that place things on the wall.
        const rot = new Float32Array([1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]);
        const wall = { width: 960, height: 540, pose: wb.pose, rot, bands: [0, 0, 0, 0, 0, 0, 0, 0], rms: 0 };
        agents.draw(wall, DRIVE, wb.sim);
        if (wb.sinceShown) since.draw(wall, DRIVE, wb.sim);
      }
    },
    point(x, y, by = 'mouse') { wb.act({ kind: 'point', x, y, t: b.now }, by); },
    goInside() {
      wb.step(FRAME, 16 / 9, b.now);
      expect(wb.enter(b.now).ok).toBe(true);
      b.frame(200);
      expect(wb.readout().rest).toBe('inside');
    },
    hand(pose, x = 0, y = 0) {
      const r = pose ? READINGS[pose] : null;
      const sample: WorkbenchHandSample = {
        t: b.now, seq: 0, frame: 'desk', presence: pose !== null, pipelineMs: 2,
        hands: pose && r ? [{ id: 1, side: 'right', palm: [x, y, 0], normal: [0, 0, -1], conf: 0.95, reading: { pose, ...r, curl: { ...r.curl } } }] : []
      };
      wb.hand(sample, b.now);
      b.frame();
    }
  };
  return b;
}

/** A bench inside the globe with a map on the wall: three files in view (at `VIEW`), one behind him. */
function inside(options: Parameters<typeof bench>[0] = {}): Bench {
  const b = bench(options);
  b.goInside();
  // Where each of three points of the view lands on the map, and the slot nearest it: a file is put there.
  const taken = new Set<number>();
  const put = (slot: number, name: string): void => {
    if (taken.has(slot)) throw new Error(`slot ${slot} taken twice`);
    taken.add(slot);
    const path = `c:/test/alpha/${name}`;
    b.snapshot.entries.push({ slot, path, lastUsed: NOW - 60_000, useCount: 3, ...(name === 'gamma.ts' ? { nodes: ['u7'] } : {}) });
    b.items.push({ id: path, path, name, kind: 'code', lat: G.lat[slot]!, lon: G.lon[slot]!, priority: 1, lastSeen: NOW - 60_000 });
  };
  const names = ['alpha.ts', 'beta.md', 'gamma.ts'];
  VIEW.forEach(([x, y], i) => {
    b.point(x, y);
    b.frame();
    const ro = b.wb.readout();
    expect(ro.hit).toBe(true);
    const d = latLonTo(ro.lat, ro.lon);
    put(nearestSlot(G, d[0]!, d[1]!, d[2]!), names[i]!);
  });
  // And one straight behind where the middle of the view looks.
  const front = latLonTo(b.items[0]!.lat, b.items[0]!.lon);
  put(nearestSlot(G, -front[0]!, -front[1]!, -front[2]!), 'behind.ts');
  b.items = [...b.items];
  b.agents.setSnapshot(b.snapshot);
  b.since.setSnapshot(b.snapshot);
  b.wb.setMap(b.snapshot);
  b.frame(2);
  return b;
}

const orb = (id: string, label: string, state: AgentOrb['state'], at?: string, extra: Partial<AgentOrb> = {}): AgentOrb =>
  ({ id, label, hallmark: 3, state, source: 'hook', ...(at ? { at, atSince: NOW - 40_000 } : {}), ...(state === 'waiting' ? { wait: { since: NOW - 30_000, kind: 'permission' as const, tool: 'Bash' } } : {}), ...extra });
const agentsReport = (orbs: AgentOrb[]): AgentsReport => {
  const read = readAgentsReport({ v: AGENTS_VERSION, at: NOW, orbs, hooks: 'on' });
  if (!read.ok) throw new Error(read.reason);
  return read.report;
};
const sinceReport = (files: { path: string; who: string[] }[] = [{ path: 'c:/test/alpha/alpha.ts', who: ['agent'] }, { path: 'c:/test/alpha/beta.md', who: ['you'] }]): SinceReport => {
  const read = readSinceReport({
    v: SINCE_VERSION, from: NOW - 3_600_000, to: NOW, first: false,
    files: files.map((f, i) => ({ path: f.path, who: f.who, sessions: f.who.includes('agent') ? ['s1'] : [], edits: 2, lastAt: NOW - 1000 * (i + 1) })),
    sessions: files.length ? [{ id: 's1', label: 'BUILDER', state: 'finished', turns: 2, files: 1, lastAt: NOW - 1000 }] : [],
    totals: { files: files.length, edits: files.length * 2, sessions: files.length ? 1 : 0, waiting: 0, yours: files.filter((f) => f.who.includes('you')).length, created: 0, missing: 0 }, truncated: false
  });
  if (!read.ok) throw new Error(read.reason);
  return read.report;
};
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/* ────────────────────────── the entry ────────────────────────── */

describe('SINCE YOU LEFT leads every entry', () => {
  it('plays the moment the eye is inside, when its report came as he went in; looking round does not skip it, doing anything does, at once', () => {
    const b = bench();
    b.wb.step(FRAME, 16 / 9, b.now);
    // Main builds the report as he goes in: it reaches the window before the camera has arrived.
    b.wb.setSince(sinceReport());
    expect(b.since.playing).toBe(false);
    expect(b.wb.enter(b.now).ok).toBe(true);
    let first = -1;
    for (let i = 0; i < 200 && first < 0; i++) { b.frame(); if (b.since.playing) first = i; }
    expect(first).toBeGreaterThan(0);
    // It began in the frame the eye came inside, not a frame later and not before.
    expect(b.wb.pose.inside).toBe(true);
    expect(b.since.stats().t).toBeLessThan(2 * FRAME + 1);
    // LOOKING is not doing: the ray may wander (a mouse, an offered hand) and the answer stays up.
    for (let i = 0; i < 30; i++) { b.point(Math.sin(i) * 0.4, Math.cos(i) * 0.3); b.frame(); }
    expect(b.since.playing).toBe(true);
    // Anything he DOES, and it is gone in that call: the marks stay, the words do not.
    b.wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.1, pitch: 0, t: b.now }, 'key');
    expect(b.since.playing).toBe(false);
    expect(b.since.stats().phase).toBe('over');
  });

  it('every kind of act skips it: a tap, a turn, the size, the ring, a key of the wave, a sentence, Escape', () => {
    const acts: ((b: Bench) => void)[] = [
      (b) => b.wb.act({ kind: 'select', t: b.now }, 'mouse'),
      (b) => b.wb.act({ kind: 'rotate', phase: 'grab', x: 0, y: 0, t: b.now }, 'mouse'),
      (b) => b.wb.act({ kind: 'expand', factor: 1.15, t: b.now }, 'key'),
      (b) => b.wb.act({ kind: 'context', t: b.now }, 'key'),
      (b) => b.wb.command({ cmd: 'lens' }),
      (b) => b.wb.command({ cmd: 'waiting' }),
      (b) => b.wb.said({ ask: { ask: 'what', target: { the: 'this' } }, by: 'voice' }),
      (b) => { b.wb.escape(b.now); }
    ];
    for (const act of acts) {
      const b = bench();
      b.wb.step(FRAME, 16 / 9, b.now);
      b.wb.setSince(sinceReport());
      b.wb.enter(b.now);
      b.frame(200);
      expect(b.since.playing).toBe(true);
      act(b);
      expect(b.since.playing, act.toString()).toBe(false);
    }
  });

  it('a report that arrives after he is inside plays then, if he has done nothing; if he has, it waits to be asked for', () => {
    const quiet = bench();
    quiet.goInside();
    expect(quiet.since.playing).toBe(false);
    quiet.wb.setSince(sinceReport());
    expect(quiet.since.playing).toBe(true);

    const busy = bench();
    busy.goInside();
    busy.wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.1, pitch: 0, t: busy.now }, 'key');
    busy.wb.setSince(sinceReport());
    expect(busy.since.playing).toBe(false);
    // R: again. Shift + R: put away, and then it is not drawn at all.
    busy.wb.command({ cmd: 'since', on: true });
    expect(busy.since.playing).toBe(true);
    busy.wb.command({ cmd: 'since', on: false });
    expect(busy.since.playing).toBe(false);
    expect(busy.wb.sinceShown).toBe(false);
    busy.wb.command({ cmd: 'since', on: true });
    expect(busy.wb.sinceShown).toBe(true);
  });

  it('the NEXT visit does not replay the last visit\'s report: it waits for this visit\'s', () => {
    const b = bench();
    b.wb.step(FRAME, 16 / 9, b.now);
    b.wb.setSince(sinceReport());
    b.wb.enter(b.now);
    b.frame(200);
    expect(b.since.playing).toBe(true);
    b.wb.leave(b.now);
    b.frame(300);
    expect(b.wb.readout().rest).toBe('outside');
    b.wb.enter(b.now);
    b.frame(200);
    expect(b.wb.readout().rest).toBe('inside');
    expect(b.since.playing).toBe(false);
    b.wb.setSince(sinceReport());
    expect(b.since.playing).toBe(true);
  });

  it('with nothing changed it says so in one line and gets out of the way; with no report it plays nothing and says why when asked', () => {
    const b = bench();
    b.wb.step(FRAME, 16 / 9, b.now);
    b.wb.setSince(sinceReport([]));
    b.wb.enter(b.now);
    b.frame(200);
    expect(b.since.view.quiet).toBe(true);
    expect(b.since.view.lines.map((l) => l.text).join(' ')).toMatch(/^NOTHING CHANGED SINCE /);
    expect(b.since.view.lines).toHaveLength(1);
    // Two and a half seconds, and it is gone by itself.
    b.frame(Math.ceil(2700 / FRAME));
    expect(b.since.playing).toBe(false);

    const none = bench();
    none.goInside();
    none.wb.command({ cmd: 'since', on: true });
    expect(none.since.playing).toBe(false);
    expect(none.said.join(' | ')).toContain('NOTHING HAS COME FROM MAIN ABOUT WHAT CHANGED');
  });

  it('MAIN SENDS IT AGAIN on every request that says he is inside (the D key among them): a re-send never replays the entry over him', () => {
    const b = bench();
    b.wb.step(FRAME, 16 / 9, b.now);
    b.wb.setSince(sinceReport());
    b.wb.enter(b.now);
    b.frame(200);
    expect(b.since.playing).toBe(true);
    // PLAYING, and the same absence arrives again (the page said `inside`): it goes on from where it was, not from the top.
    b.frame(90);
    const at = b.since.stats().t;
    expect(at).toBeGreaterThan(1000);
    b.wb.setSince(sinceReport());
    expect(b.since.playing).toBe(true);
    b.frame();
    expect(b.since.stats().t).toBeGreaterThan(at);
    // The page's own keys are acts of his too (D, S, H): it gives way to them as to anything else.
    b.wb.touched();
    expect(b.since.playing).toBe(false);
    // OVER, and it arrives again, and again after he has looked at a file: nothing plays, and what he had looked at stays looked at.
    b.wb.setSince(sinceReport());
    expect(b.since.playing).toBe(false);
    expect(b.since.stats().phase).toBe('over');
    expect(b.since.seen('c:/test/alpha/alpha.ts')).toBe(false);
    b.frame(30);
    b.wb.setSince(sinceReport());
    b.frame(30);
    expect(b.since.playing).toBe(false);
    // The page calls it for each of its three keys, before it does what the key does.
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    expect(page.match(/wb\?\.touched\(\);/g)).toHaveLength(3);
  });

  it('a file he has looked at loses its mark: chosen, or the lens held on it', () => {
    const b = inside();
    b.wb.setSince(sinceReport());
    expect(b.since.stats().unseen).toBe(2);
    b.point(...VIEW[0]!);
    b.wb.act({ kind: 'select', t: b.now }, 'mouse');
    expect(b.since.stats().unseen).toBe(1);
    // The lens, held on the other for more than half a second.
    b.wb.command({ cmd: 'lens' });
    b.point(...VIEW[1]!);
    b.frame(20);
    expect(b.since.stats().unseen).toBe(1);
    b.frame(30);
    expect(b.since.stats().unseen).toBe(0);
  });
});

/* ────────────────────────── the keys ────────────────────────── */

describe('one set of keys, and no key answers twice', () => {
  const on = { active: true, typing: false };
  const press = (key: string, shift = false): WorkbenchKey => ({ key, shift, code: /^[1-8]$/.test(key) ? `Digit${key}` : undefined } as WorkbenchKey);

  it('with the ring closed every key has at most one owner: the scene\'s, the page\'s three, or this wave\'s', () => {
    const every = new Set<string>([...KEY_OWNERS.scene, ...KEY_OWNERS.page, ...KEY_OWNERS.bench, ...KEY_OWNERS.ring, '9', '0', 'a', 'q', 'Tab', ' ', 'F5']);
    for (const key of every) {
      for (const shift of [false, true]) {
        const e = press(key, shift);
        const owners = [workbenchKey(e, on, 1) !== null ? 'scene' : '', KEY_OWNERS.page.includes(key as never) ? 'page' : '', benchKey(e, on) !== null ? 'bench' : ''].filter(Boolean);
        expect(owners.length, `${shift ? 'Shift+' : ''}${key}: ${owners.join(' and ')}`).toBeLessThanOrEqual(1);
      }
    }
    // The three lists say what the three readers do.
    for (const key of KEY_OWNERS.scene) expect(workbenchKey(press(key), on, 1), key).not.toBeNull();
    for (const key of KEY_OWNERS.bench) expect(benchKey(press(key), on), key).not.toBeNull();
    for (const key of [...KEY_OWNERS.scene, ...KEY_OWNERS.page]) expect(benchKey(press(key), on), key).toBeNull();
  });

  it('what each new key asks for', () => {
    expect(benchKey(press('i'), on)).toEqual({ cmd: 'lens' });
    expect(benchKey(press('T'), on)).toEqual({ cmd: 'thread' });
    expect(benchKey(press('b'), on)).toEqual({ cmd: 'back' });
    expect(benchKey(press('Backspace'), on)).toEqual({ cmd: 'back' });
    expect(benchKey(press('r'), on)).toEqual({ cmd: 'since', on: true });
    expect(benchKey(press('R', true), on)).toEqual({ cmd: 'since', on: false });
    expect(benchKey(press('w'), on)).toEqual({ cmd: 'waiting' });
    for (let n = 1; n <= 8; n++) {
      expect(benchKey(press(String(n)), on)).toEqual({ cmd: 'station', n, save: false });
      // Shift turns the row's 1 into `!` (and into something else on another layout): the physical key does not move.
      expect(benchKey({ key: '!@#$%^&*'[n - 1]!, code: `Digit${n}`, shift: true }, on)).toEqual({ cmd: 'station', n, save: true });
      expect(benchKey({ key: String(n), code: `Numpad${n}` }, on)).toEqual({ cmd: 'station', n, save: false });
    }
    expect(benchKey(press('9'), on)).toBeNull();
    expect(benchKey({ key: '1', code: 'KeyQ' }, on)).toBeNull();
  });

  it('never a chord, never while typing, never outside, and never while the ring is open: the ring\'s keys are its own', () => {
    for (const key of KEY_OWNERS.bench) {
      expect(benchKey({ key, ctrl: true }, on), key).toBeNull();
      expect(benchKey({ key, alt: true }, on), key).toBeNull();
      expect(benchKey({ key, meta: true }, on), key).toBeNull();
      expect(benchKey({ key }, { active: true, typing: true }), key).toBeNull();
      expect(benchKey({ key }, { active: false, typing: false }), key).toBeNull();
      expect(benchKey({ key }, { active: true, typing: false, ring: true }), key).toBeNull();
    }
    // Open, the ring is asked first and takes its own; the scene's reader then gives those keys nothing to do.
    const ring = new WorkbenchRing();
    ring.setFace({ live: 0xff, unread: 0, hub: -1 });
    for (const key of KEY_OWNERS.ring) {
      if (key === 'Escape') continue;
      ring.follow({ hover: null, selected: 'x', context: true }, 'key', 1, 0, 0);
      expect(ring.key({ key }, 2), key).not.toBe(RING_OUT.none);
      ring.follow({ hover: null, selected: 'x', context: false }, 'key', 3, 0, 0);
    }
    for (const key of ['ArrowLeft', 'Enter', '3']) expect(workbenchKey({ key }, { active: true, typing: false, ring: true }, 1), key).toBeNull();
  });

  it('the page asks in that order: the open ring, the page\'s three, this wave\'s, the scene\'s; and Escape is never the ring\'s to take', () => {
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    const keys = page.slice(page.indexOf('const onKey = (event: KeyboardEvent): void => {'));
    const order = ['wb.ringKey(pressed, event.timeStamp)', "event.key === 'd'", "event.key === 's'", "event.key === 'h'", 'benchKey(pressed, { active, typing, ring })', 'wb.enterOnWait()', 'workbenchKey(pressed, { active, typing, ring }, event.timeStamp)'];
    const at = order.map((needle) => keys.indexOf(needle));
    for (let i = 0; i < at.length; i++) expect(at[i], order[i]).toBeGreaterThan(i ? at[i - 1]! : -1);
    expect(keys).toContain("if (action.kind === 'leave' && event.key === 'Escape') return;");
  });

  it('every key is on the readout and in the help, and the help says what the ring\'s eight directions are', () => {
    for (const word of ['I LENS', 'T THREAD', 'B BACK', '1-8 STATION', 'SHIFT SAVES', 'R SINCE YOU LEFT', 'W NEXT WAITING']) expect(BENCH_KEYS_LINE).toContain(word);
    expect(KEYS_LINE_2).toBe(BENCH_KEYS_LINE);
    // The first line is the one it was.
    expect(KEYS_LINE).toBe('ARROWS LOOK · +/- SIZE · ENTER SELECT · C OPTIONS · S SOUND · D DISPLAY · H HELP · ESC OUT');
    expect(helpRows().map((g) => g.title)).toEqual(['KEYS', 'MOUSE', 'HANDS']);
    const more = helpRowsWave3();
    expect(more.map((g) => g.title)).toEqual(['MORE KEYS', 'THE OPTIONS RING', 'CHOOSING FROM IT', 'AN AGENT THAT IS WAITING']);
    expect(more[0]!.rows).toHaveLength(BENCH_KEYS.length);
    expect(more[1]!.rows.map((r) => r.what)).toEqual(['1 N NODE', '2 NE TERMINAL', '3 E EDITOR', '4 SE ONLY', '5 S LENS', '6 SW BRING', '7 W REVEAL', '8 NW START']);
    // Nothing in any of it offers to answer, approve or stop an agent.
    const all = [...helpRows(), ...more].flatMap((g) => g.rows.flatMap((r) => [r.what, r.does])).join(' | ').toLowerCase();
    for (const banned of ['approve', 'deny', 'allow ', 'kill', 'stop the', 'delete', 'discard']) expect(all, banned).not.toContain(banned);
    expect(WORKBENCH_KEYS.map((k) => k.keys)).toEqual(['F11', 'Arrows', '+  -', 'Enter', 'C  Menu', 'D', 'S', 'H', 'Esc']);
  });
});

/* ────────────────────────── the ring, through the real controller ────────────────────────── */

describe('the options ring through the real controller', () => {
  const open = (b: Bench, file = 0): void => {
    b.point(...VIEW[file]!);
    b.frame();
    expect(b.wb.readout().hover?.name).toBe(b.items[file]!.name);
    b.wb.act({ kind: 'select', t: b.now }, 'key');
    b.wb.act({ kind: 'context', t: b.now }, 'key');
    b.frame();
    expect(b.wb.ringOpen).toBe(true);
  };

  it('BY KEY: C opens it on the file under the ray; the arrows aim, Enter takes; a VIEW deed (the lens) is carried out here and main is not asked', () => {
    const b = inside();
    open(b);
    expect(b.wb.readout().ring).toMatch(/^OPTIONS · MOVE TOWARD ONE AND LET GO/);
    expect(b.wb.ringKey({ key: 'ArrowDown' }, b.now)).toBe(true);
    expect(b.wb.ring.aimed).toBe(RING_AT.S);
    expect(b.wb.readout().ring).toMatch(/^LENS · /);
    expect(b.wb.ringKey({ key: 'Enter' }, b.now)).toBe(true);
    expect(b.lens.lensOn).toBe(true);
    expect(b.sent).toEqual([]);
    expect(b.said).toContain('LENS ON');
    // The ring has closed through the reducer, and what it was open on is still chosen.
    expect(b.wb.ringOpen).toBe(false);
    expect(b.wb.readout().context).toBe(false);
    expect(b.wb.readout().selected?.name).toBe('alpha.ts');
    // Again: the same direction now turns it off (a direction never changes its meaning; its word does not move).
    b.wb.act({ kind: 'context', t: b.now }, 'key');
    expect(b.wb.ringKey({ key: '5' }, b.now)).toBe(true);
    expect(b.lens.lensOn).toBe(false);
  });

  it('BY KEY: a REACH deed (the editor) goes to main, once, with the file\'s own path and `by: key`', () => {
    const b = inside();
    open(b);
    expect(b.wb.ringKey({ key: '3' }, b.now)).toBe(true);
    expect(b.sent).toEqual([{ deed: { deed: 'open-in-editor', path: 'c:/test/alpha/alpha.ts' }, by: 'key' }]);
    expect(b.said).toContain('THE EDITOR — ASKED');
    expect(b.wb.ringOpen).toBe(false);
  });

  it('BY THE RIGHT BUTTON: down opens it, moving aims, letting go takes; the deed says a mouse asked', () => {
    const b = inside();
    const handlers = new Map<string, (e: unknown) => void>();
    const canvas = {
      addEventListener: (name: string, fn: (e: unknown) => void) => { handlers.set(name, fn); }, removeEventListener: () => undefined,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }), setPointerCapture: () => undefined, releasePointerCapture: () => undefined
    };
    b.wb.setLayout(true, 2);
    const detach = b.wb.attach(canvas as unknown as HTMLCanvasElement);
    const ev = (x: number, y: number, button: number): unknown => ({ button, clientX: x, clientY: y, timeStamp: (b.now += 5), pointerId: 1, preventDefault: () => undefined });
    // The middle of the view, where alpha.ts is.
    handlers.get('pointermove')!(ev(960, 540, 0));
    b.frame();
    handlers.get('pointerdown')!(ev(960, 540, 2));
    expect(b.wb.ringOpen).toBe(true);
    expect(b.wb.ring.mode).toBe('held');
    // To the west, past the dotted circle (twelve ring pixels: 24 CSS pixels here): REVEAL.
    handlers.get('pointermove')!(ev(960 - 60, 540, 0));
    expect(b.wb.ring.aimed).toBe(RING_AT.W);
    handlers.get('pointerup')!(ev(960 - 60, 540, 2));
    expect(b.wb.ringOpen).toBe(false);
    expect(b.sent).toEqual([{ deed: { deed: 'reveal', path: 'c:/test/alpha/alpha.ts' }, by: 'mouse' }]);
    // A plain right click leaves it open; a tap on a sector then takes it, and still a mouse asked.
    handlers.get('pointerdown')!(ev(960, 540, 2));
    handlers.get('pointerup')!(ev(960, 540, 2));
    expect(b.wb.ring.mode).toBe('latched');
    handlers.get('pointermove')!(ev(960 + 60, 540, 0));
    expect(b.wb.ring.aimed).toBe(RING_AT.E);
    handlers.get('pointerdown')!(ev(960 + 60, 540, 0));
    handlers.get('pointerup')!(ev(960 + 60, 540, 0));
    expect(b.sent[1]).toEqual({ deed: { deed: 'open-in-editor', path: 'c:/test/alpha/alpha.ts' }, by: 'mouse' });
    detach();
  });

  it('BY A FIST: held, it opens the ring on what is chosen; carried and opened, it takes; the deed says a hand asked, and the wrist is told', () => {
    const b = inside();
    b.point(...VIEW[0]!);
    b.wb.act({ kind: 'select', t: b.now }, 'mouse');
    b.wb.act({ kind: 'point', on: false, t: b.now }, 'mouse');
    // An open hand offered, then a fist held still.
    for (let t = 0; t < 500; t += FRAME) b.hand('open', 0, 0);
    for (let t = 0; t < 700 && !b.wb.ringOpen; t += FRAME) b.hand('fist', 0, 0);
    expect(b.wb.ringOpen).toBe(true);
    expect(b.wb.ring.by).toBe('hand');
    expect(b.ticks).toContain('ring-open');
    // The fist carried eight centimetres DOWN (a tired arm sinks: the lower three only change the view), held, then the hand opened.
    for (let i = 1; i <= 12; i++) b.hand('fist', 0, -0.08 * (i / 12));
    for (let t = 0; t < 200; t += FRAME) b.hand('fist', 0, -0.08);
    expect(b.wb.ring.aimed).toBe(RING_AT.S);
    for (let t = 0; t < 200 && b.wb.ringOpen; t += FRAME) b.hand('open', 0, -0.08);
    expect(b.wb.ringOpen).toBe(false);
    expect(b.lens.lensOn).toBe(true);
    expect(b.ticks).toContain('ring-choice');
    expect(b.sent).toEqual([]);
  });

  it('a direction that does not apply is REFUSED in words, the ring stays open, and nothing is sent', () => {
    const b = inside();
    open(b);
    // No agent is on this file: its terminal does not apply.
    expect(b.wb.ringKey({ key: '2' }, b.now)).toBe(true);
    expect(b.wb.ringOpen).toBe(true);
    expect(b.sent).toEqual([]);
    expect(b.said[b.said.length - 1]).toBe('TERMINAL DOES NOT APPLY HERE — NO AGENT IS ON IT NOW');
    // Escape, after the window's stop: the ring closes and he is still inside.
    expect(b.wb.escape(b.now)).toBe(true);
    expect(b.wb.ringOpen).toBe(false);
    expect(b.wb.readout().rest).toBe('inside');
    // And with no ring open, Escape is the way out.
    expect(b.wb.escape(b.now)).toBe(false);
  });

  it('the ring is in front: on it, nothing behind its plate answers the ray, and a tap in its middle changes nothing', () => {
    const b = inside();
    open(b);
    const at = VIEW[0]!;
    b.point(at[0] + 0.01, at[1] + 0.01);
    b.frame();
    expect(b.wb.rayStopped).toBe(true);
    expect(b.wb.wallIndex).toBe(-1);
    expect(b.wb.readout().hover).toBeNull();
    b.wb.act({ kind: 'select', t: b.now }, 'mouse');
    expect(b.wb.ringOpen).toBe(true);
    expect(b.wb.readout().selected?.name).toBe('alpha.ts');
    // Beyond its reach the wall answers again.
    b.point(...VIEW[1]!);
    b.frame();
    expect(b.wb.rayStopped).toBe(false);
    expect(b.wb.readout().hover?.name).toBe('beta.md');
    expect(RAY_ORDER).toEqual(['ring', 'orb', 'card', 'wall']);
    expect(RING_GEOM.reachU).toBeGreaterThan(RING_GEOM.plate);
  });
});

/* ────────────────────────── deeds ────────────────────────── */

describe('whose a deed is', () => {
  it('every view deed is the window\'s, every other is main\'s: by the contract\'s own table', () => {
    const here = (Object.keys(DEED_RULES) as (keyof typeof DEED_RULES)[]).filter(deedIsHere).sort();
    expect(here).toEqual(['back', 'bring', 'filter-session', 'lens', 'since', 'station', 'thread']);
    const b = inside();
    for (const deed of [{ deed: 'lens', on: true }, { deed: 'thread', on: false }, { deed: 'back' }, { deed: 'station', n: 3 }, { deed: 'since', on: false }, { deed: 'filter-session', id: null }, { deed: 'bring', path: 'c:/test/alpha/behind.ts' }] as WorkbenchDeed[]) {
      b.wb.perform(deed, 'key');
    }
    expect(b.sent).toEqual([]);
    for (const [deed, by] of [[{ deed: 'go-to-terminal', session: 's1' }, 'hand'], [{ deed: 'open-in-editor', path: 'c:/test/alpha/alpha.ts' }, 'voice'], [{ deed: 'reveal', path: 'c:/test/alpha/alpha.ts' }, 'mouse'], [{ deed: 'open-node', node: 'u7' }, 'key'],
      [{ deed: 'start-service', node: 'u7' }, 'hand'], [{ deed: 'brief', session: 's1', text: 'run the tests' }, 'voice']] as [WorkbenchDeed, DeedBy][]) {
      b.wb.perform(deed, by);
    }
    expect(b.sent.map((s) => `${s.deed.deed}:${s.by}`)).toEqual(['go-to-terminal:hand', 'open-in-editor:voice', 'reveal:mouse', 'open-node:key', 'start-service:hand', 'brief:voice']);
  });

  it('a hand may never hand an agent words: refused here, in words, before main is asked', () => {
    const b = inside();
    b.wb.perform({ deed: 'brief', session: 's1', text: 'yes' }, 'hand');
    b.wb.perform({ deed: 'brief', session: 's1', text: 'yes' }, 'mouse');
    expect(b.sent).toEqual([]);
    expect(b.said).toEqual(['A HAND MAY NOT ASK FOR BRIEF — SAY IT, OR TYPE IT', 'A MOUSE MAY NOT ASK FOR BRIEF — SAY IT, OR TYPE IT']);
  });

  it('main\'s refusal is shown in main\'s own words, and the sector it was taken from flashes as refused', async () => {
    const b = inside();
    b.point(...VIEW[0]!);
    b.wb.act({ kind: 'select', t: b.now }, 'key');
    b.wb.act({ kind: 'context', t: b.now }, 'key');
    b.answer.value = { ok: false, error: 'THE EDITOR IS NOT CONFIGURED — SET settings.editor' };
    const refusals = b.wb.ring.refusals;
    b.wb.ringKey({ key: '3' }, b.now);
    await flush();
    expect(b.said[b.said.length - 1]).toBe('THE EDITOR IS NOT CONFIGURED — SET settings.editor');
    expect(b.wb.ring.refusals).toBe(refusals + 1);
    expect(b.wb.ring.refused).toBe(RING_AT.E);
    // A refusal with no words is still said to be one.
    b.answer.value = { ok: false, error: '' };
    b.wb.perform({ deed: 'reveal', path: 'c:/test/alpha/alpha.ts' }, 'key');
    await flush();
    expect(b.said[b.said.length - 1]).toBe('REACH REFUSED, AND MAIN DID NOT SAY WHY');
    // What main says it did is shown too.
    b.answer.value = { ok: true, said: 'CC-BUILDER — ITS TAB IS IN FRONT' };
    b.wb.perform({ deed: 'go-to-terminal', session: 's1' }, 'key');
    await flush();
    expect(b.said[b.said.length - 1]).toBe('CC-BUILDER — ITS TAB IS IN FRONT');
  });

  it('with no channel to main (an older main) a reach deed says so; a channel that throws is said too; the view\'s own deeds still work', async () => {
    const none = inside({ ports: { deed: null } });
    none.wb.perform({ deed: 'open-in-editor', path: 'c:/test/alpha/alpha.ts' }, 'key');
    expect(none.said[none.said.length - 1]).toBe('EDITOR NEEDS MAIN — RESTART SKYNETOS FOR IT');
    none.wb.perform({ deed: 'lens', on: true }, 'key');
    expect(none.lens.lensOn).toBe(true);
    const broken = inside({ ports: { deed: () => Promise.reject(new Error("Error invoking remote method 'hologram:deed': Error: NOT THE JARVIS WINDOW")) } });
    broken.wb.perform({ deed: 'reveal', path: 'c:/test/alpha/alpha.ts' }, 'key');
    await flush();
    expect(broken.said[broken.said.length - 1]).toBe('MAIN DID NOT ANSWER — NOT THE JARVIS WINDOW');
  });
});

/* ────────────────────────── getting around, and "this" ────────────────────────── */

describe('getting around: bring, back, stations, the latch', () => {
  it('a sentence about "this" means what the ray was on at the wake word, though the ray has moved on; the turn is planned, flown and arrives exactly', () => {
    const b = inside();
    b.point(...VIEW[1]!);
    b.frame();
    b.wb.wake();
    expect(b.wb.readout().latch).toBe('[beta.md]');
    // His hand has dropped: the ray is somewhere else, and "this" has not moved.
    b.point(...VIEW[2]!);
    b.frame();
    b.wb.heard('bring this');
    b.wb.said({ ask: { ask: 'bring', target: { the: 'this' } }, by: 'voice' });
    expect(b.said).toContain('Bringing beta.md.');
    expect(b.wb.turn.active).toBe(true);
    expect(b.wb.readout().turning).toBe(true);
    expect(b.sent).toEqual([]);
    b.frame(120);
    expect(b.wb.turn.ended).toBe('arrived');
    // What was up and to the right is now in the middle of the wall in front of him.
    b.point(0, 0);
    b.frame();
    expect(b.wb.readout().hover?.name).toBe('beta.md');
    expect(b.wb.readout().thread).toBe(1);
    // BACK: the view it was.
    b.wb.command({ cmd: 'back' });
    b.frame(120);
    b.point(0, 0);
    b.frame();
    expect(b.wb.readout().hover?.name).toBe('alpha.ts');
    expect(b.wb.readout().thread).toBe(0);
    b.wb.command({ cmd: 'back' });
    expect(b.said[b.said.length - 1]).toBe('THE THREAD ENDS HERE — THIS IS WHERE THE VISIT BEGAN');
  });

  it('a place behind him is brought round; a name the map does not hold is a miss in words, never a guess', () => {
    const b = inside();
    b.wb.said({ ask: { ask: 'bring', target: { the: 'name', words: 'behind' } }, by: 'key' });
    b.frame(150);
    expect(b.wb.turn.ended).toBe('arrived');
    b.point(0, 0);
    b.frame();
    expect(b.wb.readout().hover?.name).toBe('behind.ts');
    b.wb.said({ ask: { ask: 'bring', target: { the: 'name', words: 'nowhere' } }, by: 'voice' });
    expect(b.said[b.said.length - 1]).toMatch(/^Nothing on the map is called nowhere/);
    expect(b.wb.turn.active).toBe(false);
  });

  it('A PLANNED TURN NEVER FIGHTS A HAND: taken hold of, it is over at once, says so, and does not resume', () => {
    const b = inside();
    b.wb.perform({ deed: 'bring', path: 'c:/test/alpha/behind.ts' }, 'key');
    b.frame(6);
    expect(b.wb.turn.active).toBe(true);
    b.wb.act({ kind: 'rotate', phase: 'grab', x: 0, y: 0, t: b.now }, 'mouse');
    b.frame(2);
    expect(b.wb.turn.active).toBe(false);
    expect(b.wb.turn.ended).toBe('held');
    expect(b.said).toContain('YOUR HAND HAS THE GLOBE — THE TURN STOPPED');
    b.wb.act({ kind: 'rotate', phase: 'cancel', t: b.now }, 'mouse');
    b.frame(60);
    expect(b.wb.turn.active).toBe(false);
    // A key that turns the globe stops one too.
    b.wb.perform({ deed: 'bring', path: 'c:/test/alpha/behind.ts' }, 'key');
    b.frame(4);
    b.wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.1, pitch: 0, t: b.now }, 'key');
    expect(b.wb.turn.ended).toBe('cancelled');
  });

  it('stations: saved and gone to by number; in a window with no way to main for them they last this run, and saving says so', () => {
    const b = inside();
    b.wb.command({ cmd: 'station', n: 2, save: true });
    expect(b.said[b.said.length - 1]).toBe('Station two saved. FOR THIS RUN OF THE WINDOW ONLY: THIS BUILD HAS NO WAY TO MAIN FOR STATIONS.');
    expect(b.wb.readout().stations).toBe('2');
    b.wb.perform({ deed: 'bring', path: 'c:/test/alpha/behind.ts' }, 'key');
    b.frame(150);
    b.wb.command({ cmd: 'station', n: 2, save: false });
    b.frame(150);
    b.point(0, 0);
    b.frame();
    expect(b.wb.readout().hover?.name).toBe('alpha.ts');
    b.wb.command({ cmd: 'station', n: 5, save: false });
    expect(b.said[b.said.length - 1]).toBe('STATION 5 IS EMPTY — SAY "SAVE STATION FIVE" TO KEEP THIS VIEW THERE');
    // With a channel, the file is handed to main and nothing is said about this run.
    const kept: unknown[] = [];
    const c = inside({ ports: { stations: (file) => { kept.push(file); } } });
    c.wb.command({ cmd: 'station', n: 1, save: true });
    expect(kept).toHaveLength(1);
    expect(c.said[c.said.length - 1]).toBe('Station one saved.');
    expect(navLine({ thread: 0, threadOn: true, stations: '2', turning: false }, false)).toBe('THREAD · NOWHERE TO GO BACK TO YET · STATIONS 2 · FOR THIS RUN ONLY');
    expect(navLine({ thread: 2, threadOn: true, stations: '1 4!', turning: true }, true)).toBe('THREAD · 2 BACK · STATIONS 1 4! (! ITS PLACE HAS LEFT THE MAP) · TURNING');
  });

  it('STATIONS PERSIST: what is saved goes to main as a file its own reader takes, and what main answers with is the stations again, in another run', () => {
    // What the controller hands main on a save crosses the wire and reads back whole (workbench-nav.ts `readStations`: main's check and the page's).
    const kept: StationFile[] = [];
    const first = inside({ ports: { stations: (file) => { kept.push(JSON.parse(JSON.stringify(file)) as StationFile); } } });
    first.wb.command({ cmd: 'station', n: 3, save: true });
    first.wb.perform({ deed: 'bring', path: 'c:/test/alpha/behind.ts' }, 'key');
    first.frame(150);
    first.wb.command({ cmd: 'station', n: 7, save: true });
    expect(kept).toHaveLength(2);
    const read = readStations(kept[1]);
    if (!read.ok) throw new Error(read.reason);
    expect(read.notes).toEqual([]);
    expect(read.file.stations.map((s) => (s ? 1 : 0))).toEqual([0, 0, 1, 0, 0, 0, 1, 0]);
    expect(read.file.stations[6]!.path).toBe('c:/test/alpha/behind.ts');
    // ANOTHER RUN: a window that has saved nothing is handed main's file, and goes to the station that was saved.
    const next = inside();
    expect(next.wb.readout().stations).toBe('');
    next.wb.setStations(read.file);
    expect(next.wb.readout().stations).toBe('3 7');
    next.wb.command({ cmd: 'station', n: 7, save: false });
    next.frame(150);
    next.point(0, 0);
    next.frame();
    expect(next.wb.readout().hover?.name).toBe('behind.ts');
    // A file that is not a stations file is refused whole, in words; one bad station is left empty and named, and the rest are kept.
    expect(readStations({ v: 9, stations: [] })).toEqual({ ok: false, reason: 'THE STATIONS FILE IS VERSION 9 — THIS BUILD READS 1' });
    const holed = readStations({ v: 1, stations: [{ q: [0, 0, 0, 1], dir: [0, 0, 1], radius: 'wide', path: null }, ...kept[1]!.stations.slice(1)] });
    expect(holed.ok && holed.notes).toEqual(['STATION 1 COULD NOT BE READ — IT IS EMPTY NOW']);
  });

  it('the page keeps them through the channel the layout has, takes them from any answer, and says the reason main gives in words', () => {
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    // Saved: `hologram:setWorkbench({ stations })`. A main that answers with neither stations nor a reason does not keep them, and that is said.
    expect(page).toContain('void askRef.current({ stations: file }).then((st) => {');
    expect(page).toContain("note('THE STATION IS NOT KEPT — THIS MAIN DOES NOT SAVE STATIONS. IT LASTS THIS RUN OF THE WINDOW', 6000);");
    // Loaded: from the answer to going inside, to the D key, and to a save.
    const take = page.slice(page.indexOf('const takeStations = useCallback('), page.indexOf('takeStationsRef.current = takeStations;'));
    const read = take.indexOf('const read = readStations(st.stations);'), no = take.indexOf('if (!read.ok) {', read), back = take.indexOf('return;', no), give = take.indexOf('r.workbench.setStations(read.file)', back);
    for (const [at, after] of [[read, 0], [no, read], [back, no], [give, back]] as const) expect(at).toBeGreaterThan(after);
    expect(take).toContain('note(`THE STATIONS FROM MAIN WERE REFUSED — ${read.reason}`, 8000);');
    expect(take).toContain('note(`STATIONS — ${st.stationsNote}`, 8000);');
    expect(page.match(/takeStations\(st\);/g)).toHaveLength(2);
    expect(page).toContain('takeStationsRef.current(st);');
    // Still the Workbench's three channels and no other.
    expect([...new Set([...page.matchAll(/\['([a-zA-Z]+:[a-zA-Z]+)'\]/g)].map((m) => m[1]))].sort()).toEqual(['hologram:deed', 'hologram:setWorkbench', 'hologram:tick']);
  });

  it('with nothing latched and nothing chosen, "this" is refused in words; in stream mode no full path is said', () => {
    const b = inside();
    b.wb.said({ ask: { ask: 'editor', target: { the: 'this' } }, by: 'voice' });
    expect(b.said[b.said.length - 1]).toBe('I do not know which you mean: nothing is latched and nothing is selected.');
    expect(b.sent).toEqual([]);
    b.point(...VIEW[0]!);
    b.wb.act({ kind: 'select', t: b.now }, 'key');
    b.wb.said({ ask: { ask: 'what', target: { the: 'this' } }, by: 'key' });
    expect(b.said[b.said.length - 1]).toContain('c:/test/alpha/alpha.ts');
    b.wb.stream = true;
    b.wb.said({ ask: { ask: 'what', target: { the: 'this' } }, by: 'key' });
    expect(b.said[b.said.length - 1]).not.toContain('c:/test');
    expect(b.said[b.said.length - 1]).toContain('alpha.ts');
  });
});

/* ────────────────────────── a wait ────────────────────────── */

describe('a wait is shown and never answered', () => {
  /** Put the ray where there is nothing under it: no file, no orb, no card. Fails if the view has no such place. */
  const empty = (b: Bench): void => {
    for (let i = 0; i < 400; i++) {
      b.point(Math.sin(i * 2.4) * 0.85, Math.cos(i * 1.7) * 0.85);
      b.frame();
      const ro = b.wb.readout();
      if (ro.hover === null && ro.orb === null) return;
    }
    throw new Error('no empty place in the view');
  };

  it('W steps to the next agent that is waiting and brings its place; Enter then goes to its terminal: that deed, to main, and nothing else', () => {
    const b = inside();
    b.wb.setAgents(agentsReport([orb('s-wait', 'CC-BUILDER', 'waiting', 'c:/test/alpha/behind.ts', { console: true }), orb('s-work', 'CC-STALKER', 'working', 'c:/test/alpha/beta.md')]));
    b.frame(40);
    expect(b.wb.readout().waiting).toBe(1);
    b.wb.act({ kind: 'point', on: false, t: b.now }, 'key');
    b.wb.command({ cmd: 'waiting' });
    expect(b.said[b.said.length - 1]).toBe('CC-BUILDER IS WAITING — ENTER GOES TO ITS TERMINAL');
    expect(b.wb.readout().selectedOrb?.id).toBe('s-wait');
    expect(b.wb.turn.active).toBe(true);
    expect(b.sent).toEqual([]);
    b.frame(150);
    // Enter, with the ray on nothing: its terminal.
    empty(b);
    expect(b.wb.enterOnWait()).toBe(true);
    expect(b.sent).toEqual([{ deed: { deed: 'go-to-terminal', session: 's-wait' }, by: 'key' }]);
    // With the ray on a FILE, Enter is that file's: it is not taken for the wait.
    b.wb.act({ kind: 'point', on: false, t: b.now }, 'key');
    b.frame();
    expect(b.wb.readout().orb !== null || b.wb.readout().hover !== null).toBe(true);
    expect(b.wb.enterOnWait()).toBe(false);
  });

  it('a tap on a waiting agent chooses it; a second tap goes to its terminal, in the name of whoever tapped; nothing else is ever sent', () => {
    const b = inside();
    b.wb.setAgents(agentsReport([orb('s-wait', 'CC-BUILDER', 'waiting', 'c:/test/alpha/beta.md', { console: true })]));
    b.frame(60);
    const where = new Float64Array(2);
    const index = b.agents.view.indexOf('s-wait');
    expect(b.agents.where(index, where)).toBe(true);
    // Its orb stands on a trunk above its place: the ray finds it by the layer's own answer.
    let found: [number, number] | null = null;
    for (let dy = 0; dy <= 0.3 && !found; dy += 0.005) for (const dx of [0, -0.01, 0.01]) { if (b.agents.pick(where[0]! + dx, where[1]! + dy) === index) { found = [where[0]! + dx, where[1]! + dy]; break; } }
    expect(found).not.toBeNull();
    b.point(found![0], found![1]);
    b.frame();
    expect(b.wb.readout().orb?.id).toBe('s-wait');
    // An orb is in front of the wall: the file under it does not answer.
    expect(b.wb.readout().hover).toBeNull();
    expect(b.wb.rayStopped).toBe(true);
    b.wb.act({ kind: 'select', t: b.now }, 'mouse');
    expect(b.wb.readout().selectedOrb?.id).toBe('s-wait');
    expect(b.sent).toEqual([]);
    b.wb.act({ kind: 'select', t: b.now }, 'mouse');
    expect(b.sent).toEqual([{ deed: { deed: 'go-to-terminal', session: 's-wait' }, by: 'mouse' }]);
    // Its ring: an agent is not a file, so the editor and Explorer do not apply; and no sector can brief it.
    b.wb.act({ kind: 'context', open: true, t: b.now }, 'mouse');
    expect(b.wb.ringOpen).toBe(true);
    for (const key of ['3', '7']) { b.wb.ringKey({ key }, b.now); expect(b.wb.ringOpen).toBe(true); }
    expect(b.said.filter((l) => l.includes('DOES NOT APPLY HERE — NOT A FILE'))).toHaveLength(2);
    expect(b.sent.every((s) => s.deed.deed !== 'brief')).toBe(true);
  });

  it('a waiting agent with no tab in the console leads nowhere, and says where it is answered; the report gone, it is no longer chosen', () => {
    const b = inside();
    b.wb.setAgents(agentsReport([orb('s-out', 'CC-ELSEWHERE', 'waiting')]));
    b.frame(40);
    b.wb.command({ cmd: 'waiting' });
    expect(b.said[b.said.length - 1]).toBe('CC-ELSEWHERE IS WAITING — IT HAS NO TAB IN THE CONSOLE');
    empty(b);
    expect(b.wb.enterOnWait()).toBe(true);
    expect(b.said[b.said.length - 1]).toBe('CC-ELSEWHERE HAS NO TAB IN THE CONSOLE — ANSWER IT WHERE IT WAS STARTED');
    expect(b.sent).toEqual([]);
    b.wb.setAgents(agentsReport([]));
    expect(b.wb.readout().selectedOrb).toBeNull();
    b.wb.command({ cmd: 'waiting' });
    expect(b.said[b.said.length - 1]).toBe('NOBODY IS WAITING ON YOU');
  });

  it('agents on NEIGHBOURING files do not stand on each other: the later one steps up on a longer trunk, still planted on its own file', () => {
    const b = bench();
    b.goInside();
    // A full lattice of made-up files, so two agents can be put on slots that are neighbours on the wall.
    const full = { n: 4096, rev: 2, at: NOW, roots: ['c:/test/alpha'], containers: ['c:/test'], entries: Array.from({ length: 4096 }, (_, slot) => ({ slot, path: `c:/test/alpha/f${slot}.ts`, lastUsed: NOW, useCount: 1 })) };
    b.agents.setSnapshot(full);
    b.point(0, 0);
    b.frame();
    const g = slotGraph(4096);
    const d = latLonTo(b.wb.readout().lat, b.wb.readout().lon);
    const mid = nearestSlot(g, d[0]!, d[1]!, d[2]!);
    const next = g.nbr[g.nbrStart[mid]!]!;
    b.wb.setAgents(agentsReport([orb('s-a', 'CC-ONE', 'waiting', `c:/test/alpha/f${mid}.ts`, { console: true }), orb('s-b', 'CC-TWO', 'working', `c:/test/alpha/f${next}.ts`)]));
    b.frame(60);
    const lift = (b.agents as unknown as { lift: Uint8Array }).lift;
    // The first of the report (the one that is waiting) keeps its place; the second steps up clear of it.
    expect(lift[0]).toBe(0);
    expect(lift[1]).toBeGreaterThan(0);
    // What a pointer finds for each is its own square, and the two squares share no point.
    const a = new Float64Array(2), c = new Float64Array(2);
    expect(b.agents.where(0, a) && b.agents.where(1, c)).toBe(true);
    const hits = (b.agents as unknown as { hit: Int32Array; hits: number });
    const boxes: number[][] = [];
    for (let i = 0; i < hits.hits; i++) boxes.push(Array.from(hits.hit.subarray(i * 5, i * 5 + 5)));
    const one = boxes.find((r) => r[4] === 0)!, two = boxes.find((r) => r[4] === 1)!;
    expect(one[0]! < two[0]! + two[2]! && one[0]! + one[2]! > two[0]! && one[1]! < two[1]! + two[3]! && one[1]! + one[3]! > two[1]!).toBe(false);
    // Far apart, nobody steps up: the lift is for a crowd, and only for one.
    b.wb.setAgents(agentsReport([orb('s-a', 'CC-ONE', 'waiting', `c:/test/alpha/f${mid}.ts`, { console: true }), orb('s-b', 'CC-TWO', 'working', `c:/test/alpha/f${(mid + 2000) % 4096}.ts`)]));
    b.frame(400);
    expect(lift[0]).toBe(0);
    expect(lift[1]).toBe(0);
  });

  it('nothing in the controller, the page or the readout can approve, answer or type into an agent', () => {
    for (const file of ['src/renderer/hologram/workbench.ts', 'src/renderer/hologram/useWorkbench.ts', 'src/renderer/hologram/WorkbenchHud.tsx', 'packages/shared/workbench-meet.ts']) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const banned of ["deed: 'brief'", 'approve', 'console:write', 'console:answer', 'sessions:send', 'confirm:answer', 'sendKeys']) expect(code.toLowerCase(), `${file}: ${banned}`).not.toContain(banned.toLowerCase());
    }
    // The page asks main for the Workbench's three channels and no other.
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    expect([...new Set([...page.matchAll(/\['([a-zA-Z]+:[a-zA-Z]+)'\]/g)].map((m) => m[1]))].sort()).toEqual(['hologram:deed', 'hologram:setWorkbench', 'hologram:tick']);
  });
});

/* ────────────────────────── the mouse is as it was ────────────────────────── */

describe('the snap is a hand\'s: the mouse is exactly as it was', () => {
  it('for the mouse and the keys the snap answers as the bare pick, ray for ray, and remembers nothing', () => {
    const b = inside({ snap: true });
    const plain = inside();
    const snap = b.wb.snap as SnapIndex;
    for (let i = 0; i < 400; i++) {
      const x = Math.sin(i * 0.7) * 0.9, y = Math.cos(i * 1.3) * 0.8;
      b.point(x, y); plain.point(x, y);
      b.frame(); plain.frame();
      expect(b.wb.readout().hover?.id ?? null, `ray ${i}`).toBe(plain.wb.readout().hover?.id ?? null);
      expect(snap.held).toBe(-1);
      expect(snap.band).toBe(0);
    }
    // And against `pickRay` with no index at all, for a source that is not a hand.
    const source = { hand: false, dragging: false, vx: 0, vy: 0, jitter: 0.01 };
    const index = new SnapIndex(source);
    const a = createPick(), c = createPick();
    for (let i = 0; i < 200; i++) {
      const ray = [Math.sin(i) * 0.9, Math.cos(i * 0.37) * 0.8];
      pickRay(b.wb.pose, Q, 0, b.items, ray, a, 15, null);
      pickRay(b.wb.pose, Q, 0, b.items, ray, c, 15, index.over(b.items, null));
      expect(c.index).toBe(a.index);
    }
  });

  it('the mouse\'s reticle leans toward the pin by the law it always had: the same spring, three quarters of the way; the hand\'s pull is the hand\'s alone', () => {
    const mouse = new WorkbenchMotion(), hand = new WorkbenchMotion();
    Object.assign(mouse.input, { active: true, hand: false, pinOn: true });
    Object.assign(hand.input, { active: true, hand: true, pinOn: true });
    for (let ms = 0; ms <= 600; ms += 1000 / 120) {
      mouse.scrubTo(ms); hand.scrubTo(ms);
      // Step for step the mouse's own spring is the spring the pull was before the snap (which a still hand's still is).
      expect(mouse.shown[M.MPULL]).toBe(hand.shown[M.PULL]);
    }
    expect(mouse.shown[M.MPULL]).toBe(1);
    expect(mouse.shown[M.PULL]).toBe(0);
    expect(hand.shown[M.MPULL]).toBe(0);
    expect(RETICLE_PULL).toEqual({ hand: 1, mouse: 0.75 });
    // The pin gone, it lets go; and nothing of it is left at rest outside.
    mouse.input.pinOn = false;
    mouse.scrubTo(1600);
    expect(mouse.shown[M.MPULL]).toBe(0);
    mouse.reset();
    expect(mouse.shown[M.MPULL]).toBe(0);
    const layer = readFileSync('src/renderer/hologram/presence-layer.ts', 'utf8');
    expect(layer).toContain('if (f.hover && mouse > 0.01) { cx += (f.n[PF.HOVER_X]! - cx) * RETICLE_PULL.mouse * mouse; cy += (f.n[PF.HOVER_Y]! - cy) * RETICLE_PULL.mouse * mouse; }');
  });

  it('the app is given the snap and the reach fitted to an elbow at the lap; a controller made bare has neither (the earlier mapping, which the earlier tests pin)', () => {
    const renderer = readFileSync('src/renderer/hologram/renderer.ts', 'utf8');
    expect(renderer).toContain('new WorkbenchController({ hands: reachHands(DEFAULT_REACH) })');
    expect(renderer).toContain('workbench.snap = new SnapIndex(workbench.motion.input);');
    expect(renderer).toContain('workbench.presence.setSurface(worldFrame);');
    expect(new WorkbenchController().snap).toBeNull();
  });
});

/* ────────────────────────── the seam ────────────────────────── */

describe('a report that does not read is refused whole, in words', () => {
  it('the sessions: one bad orb refuses the whole report, and the words say which and why', () => {
    const good = { id: 's1', hallmark: 2, state: 'working', source: 'hook' };
    expect(readAgentsReport({ v: AGENTS_VERSION, at: NOW, orbs: [good, { hallmark: 1, state: 'idle', source: 'hook' }], hooks: 'on' })).toEqual({ ok: false, reason: 'AGENT 1 HAS NO SESSION ID' });
    expect(readAgentsReport({ v: 99, at: NOW, orbs: [], hooks: 'on' })).toEqual({ ok: false, reason: 'IT IS VERSION 99 — THIS WINDOW READS 1' });
    expect(readAgentsReport('nonsense')).toEqual({ ok: false, reason: 'IT IS NOT A REPORT' });
    expect(readAgentsReport({ v: AGENTS_VERSION, at: NOW, orbs: [good, good], hooks: 'on' }).ok).toBe(false);
    // What reads comes through whole, with when it was last heard from, and a tool's NAME cut at the name.
    const read = readAgentsReport({ v: AGENTS_VERSION, at: NOW, orbs: [{ ...good, heardAt: NOW - 5 }, { id: 's2', hallmark: 1, state: 'waiting', source: 'hook', wait: { since: NOW - 9, kind: 'permission', tool: 'Bash(rm -rf /)' } }], hooks: 'on' });
    expect(read.ok && read.report.orbs[0]!.heardAt).toBe(NOW - 5);
    expect(read.ok && read.report.orbs[1]!.wait!.tool).toBe('Bash');
  });

  it('what changed: one bad file refuses the whole report; and the third answer to WHO is read and worded as exactly what it is', () => {
    const base = { v: SINCE_VERSION, from: NOW - 1000, to: NOW, first: false, sessions: [], totals: { files: 1, edits: 1, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 }, truncated: false };
    expect(readSinceReport({ ...base, files: [{ path: 'c:/test/a.ts', who: ['agent'], sessions: [], edits: 1, lastAt: NOW }, { path: 'c:/test/b.ts', who: ['nobody'], sessions: [], edits: 1, lastAt: NOW }] })).toEqual({ ok: false, reason: 'FILE 1 DOES NOT SAY WHO CHANGED IT' });
    expect(readSinceReport({ ...base, files: [{ who: ['agent'], edits: 1, lastAt: NOW }] })).toEqual({ ok: false, reason: 'FILE 0 HAS NO PATH' });
    expect(readSinceReport({ ...base, files: 'none' })).toEqual({ ok: false, reason: 'IT HAS NO LIST OF FILES' });
    const read = readSinceReport({ ...base, totals: { ...base.totals, files: 3 }, files: [
      { path: 'c:/test/alpha/alpha.ts', who: ['command'], sessions: ['s1'], edits: 1, lastAt: NOW - 3 },
      { path: 'c:/test/alpha/beta.md', who: ['you', 'command'], sessions: [], edits: 1, lastAt: NOW - 2 },
      { path: 'c:/test/alpha/gamma.ts', who: ['agent', 'command'], sessions: ['s1'], edits: 1, lastAt: NOW - 1 }
    ] });
    if (!read.ok) throw new Error(read.reason);
    expect(read.report.files.map((f) => f.who)).toEqual([['command'], ['command', 'you'], ['agent', 'command']]);
    const words = sinceWords(read.report, { cols: 120, tzOffsetMin: 0, unplaced: 0 }).map((l) => l.text).join(' | ');
    expect(words).toContain('1 BY AGENTS · 2 CHANGED ON DISK WHILE AN AGENT WAS ACTIVE, HAND NOT KNOWN');
    expect(SINCE_LEGEND_WORDS.command).toBe('CHANGED ON DISK WHILE AN AGENT WAS ACTIVE, HAND NOT KNOWN');
    // On the wall: an agent's own write outranks it (solid); without one it is its own mark, and never "no agent".
    const b = inside();
    b.wb.setSince(read.report);
    const view: SinceView = b.since.view;
    const kinds = new Map(Array.from({ length: view.count }, (_, i) => [view.paths[i]!, view.kind[i]!]));
    expect(kinds.get('c:/test/alpha/alpha.ts')).toBe(SK.command);
    expect(kinds.get('c:/test/alpha/beta.md')).toBe(SK.command);
    expect(kinds.get('c:/test/alpha/gamma.ts')).toBe(SK.agent);
    expect(view.legend).toEqual({ agent: true, command: true, disk: false, created: false, missing: false });
  });

  it('the page reads each as it arrives; refused, it says why and RETURNS before the renderer is reached; the last good one stays', () => {
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    for (const [event, reader, refused, give] of [
      ["on('workbench:agents'", 'const read = readAgentsReport(raw);', "note(`THE SESSIONS' REPORT FROM MAIN WAS REFUSED — ${read.reason}`, 8000);", 'if (r) r.setAgents(report);'],
      ["on('workbench:since'", 'const read = readSinceReport(raw);', 'note(`WHAT CHANGED SINCE YOU LEFT WAS REFUSED — ${read.reason}`, 8000);', 'if (r) r.setSince(report);']
    ] as const) {
      const handler = page.slice(page.indexOf(event));
      const read = handler.indexOf(reader), no = handler.indexOf('if (!read.ok) {', read), say = handler.indexOf(refused, no), back = handler.indexOf('return;', say), hand = handler.indexOf(give, back);
      for (const [at, after] of [[read, 0], [no, read], [say, no], [back, say], [hand, back]] as const) expect(at, `${event}`).toBeGreaterThan(after);
    }
    // The only two places a report reaches the renderer from the wire, and the two for one that came before there was a renderer.
    expect(page.match(/r\.setAgents\(/g)).toHaveLength(2);
    expect(page.match(/r\.setSince\(/g)).toHaveLength(2);
    // The readout keeps saying it, with what is shown instead.
    const seam: SeamWords = { agents: '2 SESSIONS', agentsRefused: 'AGENT 1 HAS NO SESSION ID', agentsSupported: true, since: null, sinceRefused: 'IT HAS NO TOTALS', sinceSupported: true, sincePlaying: false, sinceUnseen: 0, deeds: true, stations: false };
    expect(agentsLine(seam)).toEqual({ text: 'SESSIONS REFUSED — AGENT 1 HAS NO SESSION ID — SHOWING THE LAST GOOD REPORT', warn: true });
    expect(sinceWordsLine(seam)).toEqual({ text: 'WHAT CHANGED WAS REFUSED — IT HAS NO TOTALS', warn: true });
    // Not read is never drawn as fine: no word from main is not "no agent running".
    expect(agentsLine({ ...seam, agents: null, agentsRefused: null }).text).toBe('NO WORD OF THE SESSIONS FROM MAIN YET — NO AGENT IS SHOWN, WHICH IS NOT THE SAME AS NONE RUNNING');
    expect(agentsLine({ ...seam, agents: null, agentsRefused: null, agentsSupported: false }).warn).toBe(true);
  });

  it('a refused report changes nothing that is drawn: the orbs and the marks are what they were', () => {
    const b = inside();
    b.wb.setAgents(agentsReport([orb('s1', 'CC-BUILDER', 'working', 'c:/test/alpha/alpha.ts')]));
    b.wb.setSince(sinceReport());
    b.frame(10);
    const orbs = b.agents.stats().orbs, places = b.since.stats().places;
    expect(orbs).toBe(1);
    expect(places).toBe(2);
    // The page refuses before it calls: a bad payload never reaches these two. Held above; here, that nothing else moves them.
    b.frame(10);
    expect(b.agents.stats().orbs).toBe(orbs);
    expect(b.since.stats().places).toBe(places);
  });

  it('STREAM MODE: at the door a waiting plate loses the tool\'s name and main\'s note, and no line carries a full path', () => {
    const report = agentsReport([orb('s1', 'CC-BUILDER', 'waiting', 'c:/test/alpha/alpha.ts')]);
    report.note = 'THE FEED COULD NOT BE READ';
    const shown = streamAgents(report);
    expect(shown.orbs[0]!.wait).toEqual({ since: NOW - 30_000, kind: 'permission' });
    expect(shown.note).toBeUndefined();
    expect(shown.orbs[0]!.label).toBe('CC-BUILDER');
    // The original is not touched.
    expect(report.orbs[0]!.wait!.tool).toBe('Bash');
    const since = { ...sinceReport(), note: 'ONE TRANSCRIPT WAS LOCKED' };
    expect(streamSince(since).note).toBeUndefined();
    // A report that was partial is still said to be.
    expect(streamSince(since).truncated).toBe(true);
    expect(streamSince(sinceReport()).truncated).toBe(false);
    expect(streamLine('alpha.ts, in ALPHA. c:/test/alpha/alpha.ts.', ['c:/test/alpha/alpha.ts', undefined, null])).toBe('alpha.ts, in ALPHA. alpha.ts.');
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    expect(page).toContain('const report = streamMode ? streamAgents(read.report) : read.report;');
    expect(page).toContain('const report = streamMode ? streamSince(read.report) : read.report;');
    expect(readFileSync('src/renderer/ui/HologramApp.tsx', 'utf8')).toContain('useWorkbench({ renderer: rendererRef, legacy, note, perf, streamMode,');
    expect(readFileSync('src/renderer/hologram/WorkbenchHud.tsx', 'utf8')).toContain("<dt>{stream ? 'NAME' : 'PATH'}</dt><dd>{stream ? item.name : item.path}</dd>");
  });
});

/* ────────────────────────── the order ────────────────────────── */

describe('who is drawn over whom is what the renderer does', () => {
  const renderer = readFileSync('src/renderer/hologram/renderer.ts', 'utf8');
  const body = renderer.slice(renderer.indexOf('const draw = (t: number): void => {'));
  const CALLS: Record<string, string> = {
    'globe': 'globe.drawGrid();', 'world.drawSurface': 'world.drawSurface();', 'marks0': 'globe.drawMarks(0, marks.cutA);', 'pins': 'globe.drawPins(', 'world.drawTiles': 'world.drawTiles(',
    'marks1': 'globe.drawMarks(marks.cutA, marks.cutB);', 'nav.draw': 'nav.draw(navFrame);', 'orbits.draw': 'orbits.draw(w, h, globeBands, drive.rms);', 'agents.draw': 'agents.draw(wallFrame, globe.orb.drive, workbench.sim);',
    'since.draw': 'since.draw(wallFrame, globe.orb.drive, workbench.sim);', 'ring.draw': 'ringLayer.draw(w, h);', 'marks2': 'globe.drawMarks(marks.cutB, marks.n);', 'hud': 'hud.draw(', 'scene.draw': 'scene.draw({',
    'world.drawOverlay': 'world.drawOverlay('
  };

  it('the frame makes its calls in the order that is written down, each once', () => {
    expect(DRAW_ORDER.map((d) => d.by)).toEqual(Object.keys(CALLS));
    let last = -1;
    for (const step of DRAW_ORDER) {
      const call = CALLS[step.by]!;
      const at = body.indexOf(call);
      expect(at, `${step.by}: ${call}`).toBeGreaterThan(last);
      expect(body.split(call).length - 1, call).toBe(1);
      last = at;
    }
    // Everything that is light is drawn before the post pass; the two that are not, after it.
    const post = body.indexOf('post.draw(target.texture');
    for (const step of DRAW_ORDER) expect(body.indexOf(CALLS[step.by]!) < post, step.by).toBe(step.pass === 'light');
  });

  it('the layers that are drawn in the light hand what they cover to the world layer, whose plates (drawn last) keep off it', () => {
    const order = ['world.clearReserved();', 'agents.draw(', 'world.reserve(r[o]!', 'since.draw(', 'world.reserve(since.rect[0]!', 'ringLayer.draw(', 'world.reserve(ringRect[0]!', 'world.drawOverlay('];
    let last = -1;
    for (const call of order) { const at = body.indexOf(call); expect(at, call).toBeGreaterThan(last); last = at; }
    const world = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    // A reservation is a claim (the plates and the lens keep off it) and a plate (an idle card under it gives way).
    expect(world).toContain('this.heldClaims = this.claimCount;');
    expect(world).toContain('const lies = this.claimed(cx, cy, plateW, plateH) ? 2 : this.lies(cx, cy, plateW, plateH, k, h);');
    // Nothing of wave 3 runs at rest outside: all of it is behind the Workbench's own guard.
    expect(body).toContain('const wallOn = engaged && globe.lastFrame !== null;');
    for (const call of ['nav.draw(navFrame);', 'agents.draw(wallFrame', 'ringLayer.draw(w, h);']) {
      const at = body.indexOf(call);
      expect(body.lastIndexOf('if (wallOn) {', at)).toBeGreaterThan(body.lastIndexOf('if (orbitsOn)', at) > at ? -1 : body.indexOf('const wallOn'));
    }
    // The old eight arcs are not drawn under the ring, round a pin or round a card.
    expect(renderer).toContain('workbench.marks.ringLayer = true;');
    const wb = new WorkbenchController();
    wb.marks.ringLayer = true;
    expect(wb.ringAtCard).toBe(false);
  });

  it('the map has one way in, and every layer that places things on it is told from there', () => {
    expect(renderer).toContain('world.onMap = (snapshot, same) => {');
    const told = renderer.slice(renderer.indexOf('world.onMap = (snapshot, same) => {'), renderer.indexOf('workbench.orbs = agents;'));
    for (const call of ['agents.setSnapshot(snapshot);', 'since.setSnapshot(snapshot);', 'workbench.setMap(snapshot);']) expect(told).toContain(call);
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    expect(page.match(/\.setSnapshot\(/g)).toHaveLength(2);
    expect(page).not.toMatch(/agents\.setSnapshot|since\.setSnapshot|workbench\.setMap/);
  });
});
