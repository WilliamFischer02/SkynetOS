/**
 * The pointer transfer function, driven by a palm that moves in metres at sixty frames a second.
 *
 * docs/13-GESTURE.md § The pointer, one sentence per describe block: the palm in the desk frame;
 * relative, with a clutch; the sigmoid gain with its start values; One Euro in metres before the
 * gain; a 200 ms ring for the click rewind. And the part the document leaves to this file: three
 * displays, one portrait and LEFT of the primary, a virtual desktop with a negative origin and
 * holes in it, and a cursor that must never be sent into a hole or made to jump by a clamp.
 */

import { describe, expect, it } from 'vitest';
import type { Vec3Tuple } from '@shared/hand-frame.js';
import type { DisplayRect, VirtualDesktop } from '@shared/os-command.js';
import { mulberry32, gaussian } from '@shared/hand-synth.js';
import {
  DEFAULT_POINTER_CONFIG,
  POINTER_GAP_MS,
  clampToDesktop,
  createCursorRing,
  createPointer,
  onDesktop,
  pointerGain,
  type OsPointer,
  type Point
} from '@shared/os-pointer.js';

/** Sixty frames a second, as the Gemini delivers. */
const FRAME = 1000 / 60;

const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const RIGHT: DisplayRect = { x: 1920, y: 0, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -720, y: -100, width: 720, height: 1280, primary: false };
/** William's desk: the portrait panel left of the primary and 100 px higher. Holes above and below both landscape panels. */
const DESK: VirtualDesktop = { x: -720, y: -100, width: 4560, height: 1280, displays: [PORTRAIT, PRIMARY, RIGHT] };
const SINGLE: VirtualDesktop = { x: 0, y: 0, width: 1920, height: 1080, displays: [PRIMARY] };

const centre = (d: DisplayRect): Point => ({ x: d.x + Math.floor(d.width / 2), y: d.y + Math.floor(d.height / 2) });

interface Clock {
  at: number;
}

/** Move the palm in a straight line from `from` to `to` over `ms`, following every frame. Returns every commanded position. */
function sweep(pointer: OsPointer, clock: Clock, from: Vec3Tuple, to: Vec3Tuple, ms: number, desktop = DESK, follow = true): Point[] {
  const out: Point[] = [];
  const frames = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= frames; i++) {
    const t = i / frames;
    clock.at += FRAME;
    pointer.observe([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t], 'desk', clock.at);
    const step = follow ? pointer.follow(desktop, clock.at) : pointer.hold(clock.at);
    if (step) out.push({ x: step.x, y: step.y });
  }
  return out;
}

/** A pointer with its filter warm on a still palm at `palm`, clutched in at `cursor`. */
function engaged(cursor: Point, palm: Vec3Tuple = [0, 0, 0], desktop = DESK): { pointer: OsPointer; clock: Clock } {
  const pointer = createPointer();
  const clock = { at: 0 };
  for (let i = 0; i < 12; i++) {
    clock.at += FRAME;
    pointer.observe(palm, 'desk', clock.at);
  }
  pointer.clutchIn(cursor, desktop, clock.at);
  return { pointer, clock };
}

describe('the gain: G(v) = Gmin + (Gmax − Gmin) / (1 + exp(−(v − v0) / w))', () => {
  it('uses the start values in docs/13', () => {
    expect(DEFAULT_POINTER_CONFIG.gainMin).toBe(0.6);
    expect(DEFAULT_POINTER_CONFIG.gainMax).toBe(3.0);
    expect(DEFAULT_POINTER_CONFIG.gainMidSpeed).toBe(0.25);
    expect(DEFAULT_POINTER_CONFIG.gainWidth).toBe(0.08);
    expect(DEFAULT_POINTER_CONFIG.pxPerMetre).toBeCloseTo(1920 / 0.3, 9);
    expect(DEFAULT_POINTER_CONFIG.ringMs).toBe(200);
  });

  it('is halfway at v0, near Gmin at rest and near Gmax flat out', () => {
    expect(pointerGain(0.25)).toBeCloseTo(1.8, 9);
    // At rest the sigmoid has not quite reached its floor: 0.6 + 2.4 / (1 + e^3.125) = 0.7010.
    expect(pointerGain(0)).toBeCloseTo(0.6 + 2.4 / (1 + Math.exp(3.125)), 9);
    expect(pointerGain(0)).toBeLessThan(0.71);
    expect(pointerGain(1)).toBeGreaterThan(2.99);
    expect(pointerGain(100)).toBeLessThanOrEqual(3.0);
  });

  it('never falls as the hand speeds up, and never leaves [Gmin, Gmax]', () => {
    let previous = 0;
    for (let v = 0; v <= 2; v += 0.005) {
      const g = pointerGain(v);
      expect(g).toBeGreaterThanOrEqual(previous);
      expect(g).toBeGreaterThanOrEqual(0.6);
      expect(g).toBeLessThanOrEqual(3.0);
      previous = g;
    }
  });

  it('answers Gmin, not NaN, for a speed that is not a speed', () => {
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) expect(pointerGain(v)).toBe(0.6);
  });

  it('a slow stroke and a fast stroke of the SAME length travel very different distances', () => {
    const slow = engaged(centre(PRIMARY));
    const slowEnd = sweep(slow.pointer, slow.clock, [0, 0, 0], [0.06, 0, 0], 2000).at(-1)!;
    const fast = engaged(centre(PRIMARY));
    const fastEnd = sweep(fast.pointer, fast.clock, [0, 0, 0], [0.06, 0, 0], 100).at(-1)!;
    const slowPx = slowEnd.x - centre(PRIMARY).x;
    const fastPx = fastEnd.x - centre(PRIMARY).x;
    // 6 cm at 0.03 m/s: gain about 0.74, so about 285 px. The same 6 cm at 0.6 m/s arrives with the
    // filter still catching up, so only the part already delivered is counted, and it is already more.
    expect(slowPx).toBeGreaterThan(240);
    expect(slowPx).toBeLessThan(330);
    expect(fastPx).toBeGreaterThan(slowPx * 1.5);
  });
});

describe('relative, with a clutch', () => {
  it('moves nothing until the clutch closes', () => {
    const pointer = createPointer();
    const clock = { at: 0 };
    expect(pointer.clutched).toBe(false);
    expect(sweep(pointer, clock, [0, 0, 0], [0.2, 0.1, 0], 500)).toEqual([]);
    expect(pointer.position()).toBeNull();
    expect(pointer.follow(DESK, clock.at)).toBeNull();
  });

  it('engaging moves nothing: the cursor starts exactly where Windows says it is', () => {
    const { pointer, clock } = engaged({ x: 1234, y: 567 }, [0.11, -0.04, 0.02]);
    expect(pointer.position()).toEqual({ x: 1234, y: 567 });
    // A palm that then stays still keeps it there, wherever in the box the palm happens to be.
    const held = sweep(pointer, clock, [0.11, -0.04, 0.02], [0.11, -0.04, 0.02], 300);
    for (const p of held) expect(p).toEqual({ x: 1234, y: 567 });
  });

  it('follows the palm: right is right, and UP in the desk frame is up the screen', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    const right = sweep(pointer, clock, [0, 0, 0], [0.05, 0, 0], 400).at(-1)!;
    expect(right.x).toBeGreaterThan(centre(PRIMARY).x + 100);
    expect(right.y).toBe(centre(PRIMARY).y);
    const up = sweep(pointer, clock, [0.05, 0, 0], [0.05, 0.05, 0], 400).at(-1)!;
    expect(up.y).toBeLessThan(right.y - 100);
  });

  it('lifting the mouse: the hand can leave, come back somewhere else, and the cursor has not moved', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    const end = sweep(pointer, clock, [0, 0, 0], [0.05, 0.02, 0], 400).at(-1)!;
    pointer.clutchOut();
    // Carried 20 cm back while disengaged, then held there: observed every frame, followed by nothing.
    sweep(pointer, clock, [0.05, 0.02, 0], [-0.15, -0.05, 0], 500);
    sweep(pointer, clock, [-0.15, -0.05, 0], [-0.15, -0.05, 0], 500);
    expect(pointer.position()).toBeNull();
    pointer.clutchIn(end, DESK, clock.at);
    expect(pointer.position()).toEqual(end);
    // None of the 20 cm is replayed: a still palm after the clutch closes leaves the cursor where it was.
    const next = sweep(pointer, clock, [-0.15, -0.05, 0], [-0.15, -0.05, 0], 200);
    for (const p of next) {
      expect(Math.abs(p.x - end.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(p.y - end.y)).toBeLessThanOrEqual(2);
    }
  });

  it('a frozen frame discards its movement: nothing is owed when the cursor is released', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    const frozen = sweep(pointer, clock, [0, 0, 0], [0.08, 0, 0], 300, DESK, false);
    for (const p of frozen) expect(p).toEqual(centre(PRIMARY));
    const after = sweep(pointer, clock, [0.08, 0, 0], [0.08, 0, 0], 300).at(-1)!;
    // The filter is still settling onto the palm for a few frames; the 8 cm travelled while frozen is not replayed.
    expect(Math.abs(after.x - centre(PRIMARY).x)).toBeLessThan(40);
  });

  it('the depth axis is not a button and not a direction: pushing toward the screen moves nothing', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    for (const p of sweep(pointer, clock, [0, 0, 0.1], [0, 0, -0.1], 400)) expect(p).toEqual(centre(PRIMARY));
  });

  it('in the camera frame, before calibration, the cursor still goes the way the hand goes', () => {
    // The camera faces William: his hand moving to HIS right moves toward the camera's -x. And camera y is down.
    const pointer = createPointer();
    let at = 0;
    for (let i = 0; i < 12; i++) pointer.observe([0, 0, 0.6], 'camera', (at += FRAME));
    pointer.clutchIn(centre(PRIMARY), DESK, at);
    let last: Point = centre(PRIMARY);
    for (let i = 1; i <= 24; i++) {
      pointer.observe([-0.05 * (i / 24), 0.03 * (i / 24), 0.6], 'camera', (at += FRAME));
      last = pointer.follow(DESK, at)!;
    }
    expect(last.x).toBeGreaterThan(centre(PRIMARY).x + 80);
    expect(last.y).toBeGreaterThan(centre(PRIMARY).y + 40);
  });

  it('a calibration arriving mid-stream (camera frame becomes desk frame) does not throw the cursor', () => {
    const pointer = createPointer();
    let at = 0;
    for (let i = 0; i < 12; i++) pointer.observe([0.2, 0.1, 0.6], 'camera', (at += FRAME));
    pointer.clutchIn(centre(PRIMARY), DESK, at);
    pointer.observe([-0.05, 0.02, 0.1], 'desk', (at += FRAME));
    expect(pointer.follow(DESK, at)).toMatchObject(centre(PRIMARY));
  });
});

describe('integer pixels, accumulated from fractions', () => {
  it('commands whole pixels only', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    for (const p of sweep(pointer, clock, [0, 0, 0], [0.0317, -0.0123, 0], 700)) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
      expect(Object.is(p.x, -0) || Object.is(p.y, -0)).toBe(false);
    }
  });

  it('a hand moving a third of a pixel a frame still gets there', () => {
    // 5 mm in two seconds is 2.5 mm/s: about 0.26 px a frame at the resting gain. Rounding each step would stall at zero.
    const { pointer, clock } = engaged(centre(PRIMARY));
    const path = sweep(pointer, clock, [0, 0, 0], [0.005, 0, 0], 2000);
    const travelled = path.at(-1)!.x - centre(PRIMARY).x;
    expect(travelled).toBeGreaterThanOrEqual(15);
    expect(travelled).toBeLessThanOrEqual(26);
    // And it got there a pixel at a time.
    let previous = centre(PRIMARY).x;
    for (const p of path) {
      expect(p.x - previous).toBeGreaterThanOrEqual(0);
      expect(p.x - previous).toBeLessThanOrEqual(1);
      previous = p.x;
    }
  });

  it('says whether the pixel changed, so a still hand sends no moves', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    let moves = 0;
    for (let i = 0; i < 60; i++) {
      clock.at += FRAME;
      pointer.observe([0, 0, 0], 'desk', clock.at);
      if (pointer.follow(DESK, clock.at)!.moved) moves += 1;
    }
    expect(moves).toBe(0);
  });
});

describe('One Euro in metres, before the gain', () => {
  it('a held-still palm with 2 mm of jitter keeps the cursor within a few pixels', () => {
    const rng = mulberry32(335);
    const pointer = createPointer();
    let at = 0;
    const noisy = (): Vec3Tuple => [gaussian(rng) * 0.002, gaussian(rng) * 0.002, 0];
    for (let i = 0; i < 30; i++) pointer.observe(noisy(), 'desk', (at += FRAME));
    pointer.clutchIn(centre(PRIMARY), DESK, at);
    let worst = 0;
    let sumSq = 0;
    const frames = 600;
    for (let i = 0; i < frames; i++) {
      pointer.observe(noisy(), 'desk', (at += FRAME));
      const p = pointer.follow(DESK, at)!;
      const d = Math.hypot(p.x - centre(PRIMARY).x, p.y - centre(PRIMARY).y);
      worst = Math.max(worst, d);
      sumSq += d * d;
    }
    const rms = Math.sqrt(sumSq / frames);
    // Unfiltered, 2 mm at the resting gain would be 2 mm x 6400 px/m x 0.7 = 9 px rms on each axis.
    expect(rms).toBeLessThan(6);
    expect(worst).toBeLessThan(16);
  });

  it('does not lag a brisk sweep by more than a few frames of travel', () => {
    // 0.4 m/s for half a second. Compare with the same stroke through an unfiltered pointer of the same gain.
    const { pointer, clock } = engaged(centre(PRIMARY));
    const filtered = sweep(pointer, clock, [0, 0, 0], [0.2, 0, 0], 500).at(-1)!;
    const ideal = pointerGain(0.4) * DEFAULT_POINTER_CONFIG.pxPerMetre * 0.2;
    const got = filtered.x - centre(PRIMARY).x;
    expect(got).toBeLessThanOrEqual(ideal + 1);
    expect(got).toBeGreaterThan(ideal * 0.8);
  });

  it('a palm unseen for longer than the gap starts a new stroke: its first sample moves nothing', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    clock.at += POINTER_GAP_MS + 50;
    const sample = pointer.observe([0.15, 0.1, 0], 'desk', clock.at);
    expect(sample.dx).toBe(0);
    expect(sample.dy).toBe(0);
    expect(pointer.follow(DESK, clock.at)).toMatchObject(centre(PRIMARY));
  });

  it('the same stamp twice moves nothing', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    clock.at += FRAME;
    pointer.observe([0.01, 0, 0], 'desk', clock.at);
    const once = pointer.follow(DESK, clock.at)!;
    const again = pointer.observe([0.05, 0, 0], 'desk', clock.at);
    expect(again.dx).toBe(0);
    expect(pointer.follow(DESK, clock.at)).toMatchObject({ x: once.x, y: once.y, moved: false });
  });
});

describe('the virtual desktop: three displays, a negative origin, and holes', () => {
  it('knows a hole from glass', () => {
    expect(onDesktop({ x: 0, y: 0 }, DESK)).toBe(true);
    expect(onDesktop({ x: -720, y: -100 }, DESK)).toBe(true);
    expect(onDesktop({ x: -1, y: 1179 }, DESK)).toBe(true);
    expect(onDesktop({ x: 3839, y: 1079 }, DESK)).toBe(true);
    // Inside the bounding box, on no monitor: above and below the landscape panels.
    expect(onDesktop({ x: 500, y: -50 }, DESK)).toBe(false);
    expect(onDesktop({ x: 500, y: 1100 }, DESK)).toBe(false);
    expect(onDesktop({ x: 3000, y: 1179 }, DESK)).toBe(false);
    expect(onDesktop({ x: 3840, y: 500 }, DESK)).toBe(false);
  });

  it('can be commanded to all four corners of all three displays, exactly', () => {
    for (const d of DESK.displays) {
      const corners: Point[] = [
        { x: d.x, y: d.y },
        { x: d.x + d.width - 1, y: d.y },
        { x: d.x, y: d.y + d.height - 1 },
        { x: d.x + d.width - 1, y: d.y + d.height - 1 }
      ];
      for (const corner of corners) {
        const { pointer, clock } = engaged(centre(d));
        expect(pointer.place(corner, DESK, clock.at)).toMatchObject(corner);
        expect(clampToDesktop(centre(d), corner, DESK)).toEqual(corner);
      }
    }
  });

  it('pushed hard into each outer corner, the hand arrives at that corner pixel and stops', () => {
    const cases: { from: DisplayRect; push: Vec3Tuple; corner: Point }[] = [
      { from: PORTRAIT, push: [-1, 1, 0], corner: { x: -720, y: -100 } },
      { from: PORTRAIT, push: [-1, -1, 0], corner: { x: -720, y: 1179 } },
      { from: PORTRAIT, push: [1, 1, 0], corner: { x: -1, y: -100 } },
      { from: PORTRAIT, push: [1, -1, 0], corner: { x: -1, y: 1179 } },
      { from: RIGHT, push: [1, 1, 0], corner: { x: 3839, y: 0 } },
      { from: RIGHT, push: [1, -1, 0], corner: { x: 3839, y: 1079 } }
    ];
    for (const { from, push, corner } of cases) {
      // Start beside the corner so the stroke meets its two walls and not a neighbouring display.
      const start = { x: corner.x + (push[0] > 0 ? -40 : 40), y: corner.y + (push[1] > 0 ? 40 : -40) };
      expect(onDesktop(start, DESK)).toBe(true);
      const { pointer, clock } = engaged(start);
      const end = sweep(pointer, clock, [0, 0, 0], [push[0] * 0.3, push[1] * 0.3, 0], 600).at(-1)!;
      expect({ from: from.x, end }).toEqual({ from: from.x, end: corner });
    }
  });

  it('never commands a pixel in a hole, and no clamp moves the cursor further than the hand asked', () => {
    const rng = mulberry32(13);
    for (let walk = 0; walk < 40; walk++) {
      const home = DESK.displays[walk % 3]!;
      let exact: Point = centre(home);
      for (let i = 0; i < 400; i++) {
        // Steps up to 400 px: a fast hand at full gain covers 320 px in one frame.
        const size = rng() < 0.2 ? 400 : 40;
        const step = { x: (rng() * 2 - 1) * size, y: (rng() * 2 - 1) * size };
        const target = { x: exact.x + step.x, y: exact.y + step.y };
        const next = clampToDesktop(exact, target, DESK);
        expect(onDesktop(next, DESK)).toBe(true);
        const asked = Math.hypot(step.x, step.y);
        const moved = Math.hypot(next.x - exact.x, next.y - exact.y);
        expect(moved).toBeLessThanOrEqual(asked + 1e-9);
        exact = next;
      }
    }
  });

  it('the same holds for the whole pointer, driven by a random palm: every commanded pixel is on glass', () => {
    const rng = mulberry32(99);
    const { pointer, clock } = engaged(centre(PORTRAIT));
    let palm: Vec3Tuple = [0, 0, 0];
    let previous = centre(PORTRAIT);
    for (let i = 0; i < 6000; i++) {
      const stride = rng() < 0.1 ? 0.02 : 0.004;
      palm = [palm[0] + (rng() * 2 - 1) * stride, palm[1] + (rng() * 2 - 1) * stride, 0];
      clock.at += FRAME;
      const sample = pointer.observe(palm, 'desk', clock.at);
      const asked = pointerGain(sample.speed) * DEFAULT_POINTER_CONFIG.pxPerMetre * Math.hypot(sample.dx, sample.dy);
      const p = pointer.follow(DESK, clock.at)!;
      expect(onDesktop(p, DESK)).toBe(true);
      // Rounding to pixels can add at most a pixel on each axis to what the hand asked for.
      expect(Math.hypot(p.x - previous.x, p.y - previous.y)).toBeLessThanOrEqual(asked + 1.5);
      previous = p;
    }
  });

  it('sliding along the bottom of the portrait panel does not leap up onto the primary', () => {
    // y = 1150 is below the primary's last row (1079): everything right of x = -1 down here is a hole.
    let exact: Point = { x: -200, y: 1150 };
    const path: Point[] = [];
    for (let i = 0; i < 80; i++) {
      exact = clampToDesktop(exact, { x: exact.x + 12, y: exact.y }, DESK);
      path.push(exact);
    }
    // It reaches the portrait panel's right edge and stays there: a wall, not a teleport.
    expect(path.at(-1)).toEqual({ x: -1, y: 1150 });
    for (const p of path) expect(p.y).toBe(1150);
    // Raise the hand until the row exists on the primary, and the same rightward push now crosses.
    exact = clampToDesktop(exact, { x: exact.x, y: 1070 }, DESK);
    exact = clampToDesktop(exact, { x: exact.x + 12, y: exact.y }, DESK);
    expect(exact).toEqual({ x: 11, y: 1070 });
  });

  it('crosses a seam where there is glass on both sides, with no sticking', () => {
    let exact: Point = { x: 30, y: 500 };
    exact = clampToDesktop(exact, { x: -30, y: 500 }, DESK);
    expect(exact).toEqual({ x: -30, y: 500 });
    exact = clampToDesktop({ x: 1900, y: 500 }, { x: 1940, y: 500 }, DESK);
    expect(exact).toEqual({ x: 1940, y: 500 });
  });

  it('pushing into a wall stores nothing: reversing responds at once', () => {
    const start = { x: 3800, y: 500 };
    const { pointer, clock } = engaged(start);
    const pinned = sweep(pointer, clock, [0, 0, 0], [0.3, 0, 0], 600).at(-1)!;
    expect(pinned.x).toBe(3839);
    // The palm overshot the wall by thousands of pixels' worth. Coming back 2 cm must move the cursor now.
    const back = sweep(pointer, clock, [0.3, 0, 0], [0.28, 0, 0], 300).at(-1)!;
    expect(back.x).toBeLessThan(3839 - 40);
  });

  it('a cursor stranded off every display (the layout changed) comes back to the nearest one', () => {
    expect(clampToDesktop({ x: 9000, y: 500 }, { x: 9010, y: 500 }, DESK)).toEqual({ x: 3839, y: 500 });
    expect(clampToDesktop(null, { x: 500, y: -60 }, DESK)).toEqual({ x: 500, y: 0 });
    expect(onDesktop(clampToDesktop(null, { x: -5000, y: -5000 }, DESK), DESK)).toBe(true);
  });

  it('survives a report with no displays, a degenerate one, and a target that is not a number', () => {
    const bare: VirtualDesktop = { x: 0, y: 0, width: 1920, height: 1080, displays: [] };
    expect(clampToDesktop({ x: 10, y: 10 }, { x: 5000, y: -5 }, bare)).toEqual({ x: 1919, y: 0 });
    const none: VirtualDesktop = { x: 0, y: 0, width: 0, height: 0, displays: [] };
    expect(clampToDesktop({ x: 10, y: 10 }, { x: 50, y: 50 }, none)).toEqual({ x: 10, y: 10 });
    expect(clampToDesktop({ x: 10, y: 10 }, { x: Number.NaN, y: 50 }, DESK)).toEqual({ x: 10, y: 10 });
    expect(clampToDesktop({ x: 10, y: 10 }, { x: Number.POSITIVE_INFINITY, y: 50 }, SINGLE)).toEqual({ x: 10, y: 10 });
  });
});

describe("William's desk as MEASURED on 2026-11-29: the exact layout, holes and all", () => {
  /*
   * Read off the machine by the injector's owner: virtual desktop x = -2640, y = 0, 4560 x 1433.
   *
   *     x: -2640      -1920                     0                     1920
   *   y: 0                                      ┌─────────────────────┐
   *     82            ┌─────────────────────────┤      PRIMARY        │
   *    153  ┌─────────┤          LEFT           │     1920 x 1080     │
   *         │PORTRAIT │       1920 x 1080       │                     │
   *   1080  │  720 x  │                         └─────────────────────┘
   *   1162  │  1280   └─────────────────────────┘
   *   1433  └─────────┘
   *
   * Holes inside the bounding box: above the left display (y < 82), above the portrait panel (y < 153),
   * below the primary (y > 1079) and below the left display (y > 1161).
   */
  const M_PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
  const M_LEFT: DisplayRect = { x: -1920, y: 82, width: 1920, height: 1080, primary: false };
  const M_PORTRAIT: DisplayRect = { x: -2640, y: 153, width: 720, height: 1280, primary: false };
  const REAL: VirtualDesktop = { x: -2640, y: 0, width: 4560, height: 1433, displays: [M_PORTRAIT, M_LEFT, M_PRIMARY] };

  it('the bounding box is exactly the three displays, and the holes are where they were measured', () => {
    expect(Math.min(...REAL.displays.map((d) => d.x))).toBe(REAL.x);
    expect(Math.min(...REAL.displays.map((d) => d.y))).toBe(REAL.y);
    expect(Math.max(...REAL.displays.map((d) => d.x + d.width)) - REAL.x).toBe(REAL.width);
    expect(Math.max(...REAL.displays.map((d) => d.y + d.height)) - REAL.y).toBe(REAL.height);
    const glass: Point[] = [{ x: 0, y: 0 }, { x: 1919, y: 1079 }, { x: -1, y: 82 }, { x: -1920, y: 1161 }, { x: -1921, y: 153 }, { x: -2640, y: 1432 }];
    for (const p of glass) expect({ p, on: onDesktop(p, REAL) }).toEqual({ p, on: true });
    const holes: Point[] = [
      { x: -1, y: 0 }, { x: -1000, y: 81 }, // above the left display
      { x: -1921, y: 82 }, { x: -2640, y: 0 }, { x: -2300, y: 152 }, // above the portrait panel
      { x: 0, y: 1080 }, { x: 1919, y: 1432 }, // below the primary
      { x: -1, y: 1162 }, { x: -1920, y: 1432 }, // below the left display
      { x: 1920, y: 500 }, { x: -2641, y: 500 }, { x: 0, y: -1 }, { x: 0, y: 1433 } // off the edge entirely
    ];
    for (const p of holes) expect({ p, on: onDesktop(p, REAL) }).toEqual({ p, on: false });
  });

  it('can be commanded to all four corners of all three displays, exactly', () => {
    for (const d of REAL.displays) {
      for (const corner of [{ x: d.x, y: d.y }, { x: d.x + d.width - 1, y: d.y }, { x: d.x, y: d.y + d.height - 1 }, { x: d.x + d.width - 1, y: d.y + d.height - 1 }]) {
        const { pointer, clock } = engaged(centre(d), [0, 0, 0], REAL);
        expect(pointer.place(corner, REAL, clock.at)).toMatchObject(corner);
      }
    }
  });

  it('a hand sweeps from the right edge of the primary to the left edge of the portrait panel, on glass the whole way', () => {
    // Start low enough on the primary (y = 600) that the row exists on all three displays.
    const { pointer, clock } = engaged({ x: 1919, y: 600 }, [0, 0, 0], REAL);
    const path = sweep(pointer, clock, [0, 0, 0], [-0.8, 0, 0], 1500, REAL);
    for (const p of path) expect(onDesktop(p, REAL)).toBe(true);
    expect(path.at(-1)).toEqual({ x: -2640, y: 600 });
    // It really crossed both seams rather than stopping at one.
    expect(path.some((p) => p.x >= 0)).toBe(true);
    expect(path.some((p) => p.x < 0 && p.x >= -1920)).toBe(true);
    expect(path.some((p) => p.x < -1920)).toBe(true);
  });

  it('leftward along the TOP of the primary meets a wall at x = 0: there is no glass beside it up there', () => {
    // y = 40 is above the left display's first row (82).
    let exact: Point = { x: 300, y: 40 };
    for (let i = 0; i < 60; i++) exact = clampToDesktop(exact, { x: exact.x - 15, y: exact.y }, REAL);
    expect(exact).toEqual({ x: 0, y: 40 });
    // Lower the hand to a row the left display has, and the same push crosses.
    exact = clampToDesktop(exact, { x: exact.x, y: 100 }, REAL);
    exact = clampToDesktop(exact, { x: exact.x - 15, y: exact.y }, REAL);
    expect(exact).toEqual({ x: -15, y: 100 });
    // And on along the top of the left display (y = 100) to the portrait panel, which starts lower still (153).
    for (let i = 0; i < 200; i++) exact = clampToDesktop(exact, { x: exact.x - 15, y: exact.y }, REAL);
    expect(exact).toEqual({ x: -1920, y: 100 });
  });

  it('downward off the bottom of the primary and of the left display stops at their last rows; only the portrait panel goes to 1432', () => {
    expect(clampToDesktop({ x: 900, y: 1000 }, { x: 900, y: 1300 }, REAL)).toEqual({ x: 900, y: 1079 });
    expect(clampToDesktop({ x: -900, y: 1100 }, { x: -900, y: 1400 }, REAL)).toEqual({ x: -900, y: 1161 });
    expect(clampToDesktop({ x: -2300, y: 1100 }, { x: -2300, y: 1400 }, REAL)).toEqual({ x: -2300, y: 1400 });
    expect(clampToDesktop({ x: -2300, y: 1400 }, { x: -2300, y: 1500 }, REAL)).toEqual({ x: -2300, y: 1432 });
    // Along the bottom of the portrait panel, below everything else: a wall at its right edge, not a leap up to the left display.
    let exact: Point = { x: -2200, y: 1400 };
    for (let i = 0; i < 80; i++) exact = clampToDesktop(exact, { x: exact.x + 12, y: exact.y }, REAL);
    expect(exact).toEqual({ x: -1921, y: 1400 });
  });

  it('a random palm never commands a pixel in a hole, and no clamp moves the cursor further than the hand asked', () => {
    const rng = mulberry32(1129);
    for (const start of REAL.displays) {
      const { pointer, clock } = engaged(centre(start), [0, 0, 0], REAL);
      let palm: Vec3Tuple = [0, 0, 0];
      let previous = centre(start);
      const visited = new Set<number>();
      for (let i = 0; i < 6000; i++) {
        const stride = rng() < 0.1 ? 0.03 : 0.005;
        palm = [palm[0] + (rng() * 2 - 1) * stride, palm[1] + (rng() * 2 - 1) * stride, 0];
        clock.at += FRAME;
        const sample = pointer.observe(palm, 'desk', clock.at);
        const asked = pointerGain(sample.speed) * DEFAULT_POINTER_CONFIG.pxPerMetre * Math.hypot(sample.dx, sample.dy);
        const p = pointer.follow(REAL, clock.at)!;
        expect(onDesktop(p, REAL)).toBe(true);
        expect(Math.hypot(p.x - previous.x, p.y - previous.y)).toBeLessThanOrEqual(asked + 1.5);
        visited.add(REAL.displays.findIndex((d) => p.x >= d.x && p.x < d.x + d.width && p.y >= d.y && p.y < d.y + d.height));
        previous = p;
      }
      // The walk is long enough to have wandered off the display it started on.
      expect(visited.size).toBeGreaterThan(1);
    }
  });
});

describe('the 200 ms ring the click rewind reads', () => {
  it('answers where the cursor was at a moment in the past', () => {
    const ring = createCursorRing(200);
    for (let i = 0; i <= 10; i++) ring.push(1000 + i * 10, 100 + i, 50);
    expect(ring.at(1050)).toEqual({ x: 105, y: 50 });
    // Between two entries: the one in force at that moment, not the next one.
    expect(ring.at(1057)).toEqual({ x: 105, y: 50 });
    expect(ring.at(5000)).toEqual({ x: 110, y: 50 });
    expect(ring.latest()).toEqual({ x: 110, y: 50 });
  });

  it('remembers 200 ms and no more, and answers the oldest it has for anything older', () => {
    const ring = createCursorRing(200);
    for (let i = 0; i <= 100; i++) ring.push(i * 10, i, 0);
    // Newest is at 1000. Exactly 200 ms back is still answerable, exactly.
    expect(ring.at(800)).toEqual({ x: 80, y: 0 });
    expect(ring.at(805)).toEqual({ x: 80, y: 0 });
    // Further back than memory: the oldest remembered, never null and never a guess.
    expect(ring.at(100)).toEqual({ x: 80, y: 0 });
    expect(ring.size()).toBeLessThanOrEqual(22);
  });

  it('is empty until something is pushed, and after clear', () => {
    const ring = createCursorRing(200);
    expect(ring.at(0)).toBeNull();
    expect(ring.latest()).toBeNull();
    ring.push(1, 2, 3);
    ring.clear();
    expect(ring.at(1)).toBeNull();
  });

  it('forgets rather than lies when time runs backwards', () => {
    const ring = createCursorRing(200);
    ring.push(1000, 1, 1);
    ring.push(1010, 2, 2);
    ring.push(500, 9, 9);
    expect(ring.size()).toBe(1);
    expect(ring.at(1010)).toEqual({ x: 9, y: 9 });
  });

  it('the pointer records every commanded position, frozen frames included', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    const start = clock.at;
    const moving = sweep(pointer, clock, [0, 0, 0], [0.03, 0, 0], 150);
    const frozenAt = clock.at;
    sweep(pointer, clock, [0.03, 0, 0], [0.05, 0, 0], 100, DESK, false);
    // 100 ms into the freeze, the cursor "100 ms ago" is where it stopped; 150 ms before that it was still on its way.
    expect(pointer.cursorAt(clock.at)).toEqual(moving.at(-1));
    expect(pointer.cursorAt(frozenAt)).toEqual(moving.at(-1));
    const earlier = pointer.cursorAt(frozenAt - 80)!;
    expect(earlier.x).toBeLessThan(moving.at(-1)!.x);
    expect(earlier.x).toBeGreaterThanOrEqual(centre(PRIMARY).x);
    // Older than the ring: the oldest it kept, which is not before the stroke began.
    expect(pointer.cursorAt(start - 5000)!.x).toBeGreaterThanOrEqual(centre(PRIMARY).x);
  });

  it('opening the clutch forgets the ring: a rewind cannot reach back across a lift', () => {
    const { pointer, clock } = engaged(centre(PRIMARY));
    sweep(pointer, clock, [0, 0, 0], [0.03, 0, 0], 150);
    pointer.clutchOut();
    expect(pointer.cursorAt(clock.at)).toBeNull();
    pointer.clutchIn({ x: 10, y: 10 }, DESK, clock.at);
    expect(pointer.cursorAt(clock.at - 100)).toEqual({ x: 10, y: 10 });
  });
});
