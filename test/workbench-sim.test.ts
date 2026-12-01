import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { WB_CAMERA, WB_OUTSIDE_EYE_Z, cameraPose, createPose, projectPoint, quatAngleOf, quatIsIdentity, quatRotateInto, sphereHit } from '../packages/shared/workbench-camera.js';
import { WB_BUDGET, budgetLine, checkBudget } from '../packages/shared/workbench-budget.js';
import { WB_MAX_FRAME_MS, WB_MOTION, WB_STEP_MS, WorkbenchSim } from '../packages/shared/workbench-sim.js';

/**
 * The Workbench's simulation (docs/14-WORKBENCH.md § Engine rules; packages/shared/workbench-sim.ts).
 *
 * No test here waits for real time: the clock is the simulation's own, stepped, paused and
 * scrubbed. What is held: the way in takes about 900 ms, eased, and can be turned round mid-flight
 * with no jump in position or speed; the frame rate changes nothing; rest outside is EXACT, which
 * is what lets the renderer draw today's picture with today's shader; the arcball follows the
 * pointer, coasts when thrown and not when set down; and a step allocates nothing and costs
 * microseconds.
 */

const Q = (sim: WorkbenchSim): Float64Array => sim.state.subarray(sim.quatOffset, sim.quatOffset + 4);
const enter = (t = 0) => ({ kind: 'enter' as const, t });
const leave = (t = 0) => ({ kind: 'leave' as const, t });

describe('the way in', () => {
  it('takes about 900 ms, starts and ends gently, and ends exactly inside', () => {
    const sim = new WorkbenchSim();
    expect(sim.rest).toBe('outside');
    expect(sim.atRest).toBe(true);
    sim.apply(enter());
    expect(sim.rest).toBe('entering');
    sim.scrubTo(100);
    // Eased: a ninth of the time is nowhere near a ninth of the way.
    expect(sim.enter).toBeGreaterThan(0);
    expect(sim.enter).toBeLessThan(0.2);
    sim.scrubTo(450);
    expect(sim.enter).toBeGreaterThan(0.75);
    expect(sim.enter).toBeLessThan(0.95);
    sim.scrubTo(WB_MOTION.enterMs);
    expect(sim.enter).toBeGreaterThan(0.985);
    expect(sim.enter).toBeLessThan(1);
    sim.scrubTo(2000);
    expect(sim.enter).toBe(1);
    expect(sim.rest).toBe('inside');
    expect(sim.atRest).toBe(false);
  });

  it('never overshoots and never goes backwards on the way', () => {
    const sim = new WorkbenchSim();
    sim.apply(enter());
    let last = 0;
    let biggest = 0;
    for (let i = 0; i < 300; i++) {
      sim.advance(WB_STEP_MS);
      expect(sim.enter).toBeGreaterThanOrEqual(last);
      expect(sim.enter).toBeLessThanOrEqual(1);
      biggest = Math.max(biggest, sim.enter - last);
      last = sim.enter;
    }
    // The fastest it ever moves in one step: no jump.
    expect(biggest).toBeLessThan(0.03);
  });

  it('turns round mid-flight with no jump in position and none in speed', () => {
    const sim = new WorkbenchSim();
    sim.apply(enter());
    sim.scrubTo(250);
    const before = sim.enter;
    sim.advance(WB_STEP_MS);
    const speedIn = sim.enter - before;
    expect(speedIn).toBeGreaterThan(0);
    sim.apply(leave());
    expect(sim.rest).toBe('leaving');
    // The very next step still carries most of the speed it had: it slows, stops, and comes back.
    const at = sim.enter;
    sim.advance(WB_STEP_MS);
    const speedAfter = sim.enter - at;
    expect(speedAfter).toBeGreaterThan(0);
    expect(speedAfter).toBeLessThan(speedIn);
    expect(speedAfter).toBeGreaterThan(speedIn * 0.6);
    let peak = sim.enter;
    for (let i = 0; i < 400; i++) { sim.advance(WB_STEP_MS); peak = Math.max(peak, sim.enter); }
    expect(peak).toBeLessThan(1);
    expect(sim.enter).toBe(0);
    expect(sim.rest).toBe('outside');
    expect(sim.atRest).toBe(true);
    // And back in again from a leave, the same way.
    sim.apply(enter());
    sim.scrubTo(sim.time + 300);
    sim.apply(leave());
    sim.apply(enter());
    sim.scrubTo(sim.time + 2000);
    expect(sim.enter).toBe(1);
  });

  it('is a cut under reduced motion, in and out', () => {
    const sim = new WorkbenchSim();
    sim.setReducedMotion(true);
    sim.apply(enter());
    sim.advance(WB_STEP_MS);
    expect(sim.enter).toBe(1);
    sim.apply(leave());
    sim.advance(WB_STEP_MS);
    sim.advance(WB_STEP_MS);
    expect(sim.enter).toBe(0);
    expect(sim.atRest).toBe(true);
  });

  it('carries the camera with it: through the surface, the view widening, to the eye inside', () => {
    const sim = new WorkbenchSim();
    const pose = createPose();
    sim.setAspect(16 / 9);
    sim.pose(pose);
    expect(pose.eye[2]).toBe(WB_OUTSIDE_EYE_Z);
    sim.apply(enter());
    let crossedAt = -1;
    for (let ms = 0; ms <= 1500; ms += WB_STEP_MS) {
      sim.advance(WB_STEP_MS);
      sim.pose(pose);
      if (crossedAt < 0 && pose.inside) crossedAt = sim.time;
    }
    // It passes through the surface in the second half of the flight, not at the start.
    expect(crossedAt).toBeGreaterThan(250);
    expect(crossedAt).toBeLessThan(WB_MOTION.enterMs);
    expect(pose.eye[2]).toBeCloseTo(WB_CAMERA.insideEyeZ, 9);
    expect(pose.mirror).toBe(-1);
  });
});

describe('one clock: fixed steps, drawn by interpolation, paused and scrubbed', () => {
  it('reaches the same state whatever the frame rate', () => {
    const run = (frameMs: number): number[] => {
      const sim = new WorkbenchSim();
      sim.apply(enter());
      sim.apply({ kind: 'rotate', phase: 'nudge', yaw: 0.4, pitch: -0.2, t: 0 });
      sim.apply({ kind: 'expand', factor: 1.6, t: 0 });
      let t = 0;
      while (t + frameMs <= 600) { sim.advance(frameMs); t += frameMs; }
      sim.advance(600 - t);
      return [sim.enter, sim.radius, ...Q(sim)];
    };
    const a = run(1000 / 60);
    for (const frameMs of [1000 / 144, 1000 / 30, 7.3, 50]) {
      const b = run(frameMs);
      for (let i = 0; i < a.length; i++) expect(b[i], `frame ${frameMs} ms, value ${i}`).toBeCloseTo(a[i]!, 6);
    }
  });

  it('draws between steps: the view is the last two steps blended, so a frame between them moves', () => {
    const sim = new WorkbenchSim();
    sim.apply(enter());
    sim.advance(WB_STEP_MS * 10);
    const whole = sim.enter;
    sim.advance(WB_STEP_MS * 0.5);
    const half = sim.enter;
    sim.advance(WB_STEP_MS * 0.5);
    const next = sim.enter;
    expect(half).toBeGreaterThan(whole);
    expect(half).toBeLessThan(next);
    expect(sim.steps).toBe(11);
  });

  it('holds still while paused, runs slow at a rate, and treats a stall as one long frame', () => {
    const sim = new WorkbenchSim();
    sim.apply(enter());
    sim.scrubTo(200);
    const held = sim.enter;
    sim.pause();
    expect(sim.advance(500)).toBe(0);
    expect(sim.enter).toBe(held);
    expect(sim.time).toBeCloseTo(200, 0);
    sim.resume();
    sim.rate = 0.5;
    sim.advance(100);
    // Half speed: 50 ms of simulation, to within the one step the remainder may be holding.
    expect(sim.time).toBeGreaterThan(250 - WB_STEP_MS - 1e-6);
    expect(sim.time).toBeLessThan(250 + 1e-6);
    sim.rate = 1;
    // A five second stall is not replayed as a sprint.
    const before = sim.time;
    sim.advance(5000);
    expect(sim.time - before).toBeLessThanOrEqual(WB_MAX_FRAME_MS + WB_STEP_MS);
  });

  it('scrubs to a time exactly, and goes back by loading a saved state', () => {
    const a = new WorkbenchSim();
    a.apply(enter());
    a.scrubTo(300);
    const b = new WorkbenchSim();
    b.apply(enter());
    for (let i = 0; i < Math.floor(300 / WB_STEP_MS + 1e-9); i++) b.advance(WB_STEP_MS);
    expect(a.enter).toBeCloseTo(b.enter, 12);
    const saved = a.save();
    const at300 = a.enter;
    a.scrubTo(700);
    expect(a.enter).toBeGreaterThan(at300);
    expect(() => a.scrubTo(100)).toThrow(/FORWARD/);
    a.load(saved);
    expect(a.enter).toBe(at300);
    a.scrubTo(700);
    const again = a.enter;
    a.load(saved);
    a.scrubTo(700);
    expect(a.enter).toBe(again);
  });
});

describe('rest outside is exact', () => {
  it('is at rest before anything, and again after going in, turning, resizing and coming out', () => {
    const sim = new WorkbenchSim();
    expect(sim.atRest).toBe(true);
    // Asked to go in, it has the camera from that frame on, though it has not moved yet.
    sim.apply(enter());
    expect(sim.atRest).toBe(false);
    expect(sim.enter).toBe(0);
    sim.advance(WB_STEP_MS);
    expect(sim.atRest).toBe(false);
    sim.scrubTo(1500);
    sim.apply({ kind: 'rotate', phase: 'nudge', yaw: 1.2, pitch: 0.5, t: 0 });
    sim.apply({ kind: 'expand', factor: 2, t: 0 });
    sim.apply({ kind: 'context', open: true, t: 0 });
    sim.scrubTo(3000);
    expect(quatAngleOf(Q(sim))).toBeGreaterThan(1);
    sim.apply(leave());
    sim.scrubTo(6500);
    // Not nearly: exactly. The arcball's turn is the identity, the way in is 0, nothing is moving.
    expect(sim.enter).toBe(0);
    expect(quatIsIdentity(Q(sim))).toBe(true);
    expect(sim.context).toBe(0);
    expect(sim.spin).toBe(0);
    expect(sim.atRest).toBe(true);
    // The radius is remembered for next time; outside it is not used (the sphere is 1 until the orbit has faded).
    expect(sim.radiusTarget).toBe(2);
    expect(cameraPose(0, sim.radius, 1, createPose()).sphere).toBe(1);
  });
});

describe('the arcball', () => {
  const inside = (): WorkbenchSim => {
    const sim = new WorkbenchSim();
    sim.setAspect(16 / 9);
    sim.apply(enter());
    sim.scrubTo(2000);
    return sim;
  };

  it('the point under the pointer follows it through a drag', () => {
    const sim = inside();
    const pose = sim.pose(createPose());
    const hit = new Float64Array(3);
    const out = new Float64Array(3);
    sphereHit(pose, 0.1, 0.1, hit);
    sim.apply({ kind: 'rotate', phase: 'grab', x: 0.1, y: 0.1, t: 0 });
    const path: [number, number][] = [[0.15, 0.12], [0.22, 0.18], [0.3, 0.2], [0.28, 0.35]];
    path.forEach(([x, y], i) => sim.apply({ kind: 'rotate', phase: 'drag', x, y, t: 16 * (i + 1) }));
    sim.advance(WB_STEP_MS);
    sim.advance(WB_STEP_MS);
    const moved = quatRotateInto(Q(sim), 0, hit[0]!, hit[1]!, hit[2]!, out);
    const ndc = new Float64Array(3);
    expect(projectPoint(pose, moved[0]!, moved[1]!, moved[2]!, ndc)).toBe(true);
    expect(ndc[0]).toBeCloseTo(0.28, 5);
    expect(ndc[1]).toBeCloseTo(0.35, 5);
    expect(sim.grabbed).toBe(true);
  });

  it('thrown, it coasts and comes to rest; set down, it stays where it was put', () => {
    const thrown = inside();
    thrown.apply({ kind: 'rotate', phase: 'grab', x: 0, y: 0, t: 0 });
    for (let i = 1; i <= 6; i++) thrown.apply({ kind: 'rotate', phase: 'drag', x: i * 0.04, y: 0, t: i * 16 });
    thrown.apply({ kind: 'rotate', phase: 'release', x: 0.24, y: 0, t: 100 });
    thrown.advance(WB_STEP_MS);
    const atRelease = quatAngleOf(Q(thrown));
    expect(thrown.spin).toBeGreaterThan(0.3);
    expect(thrown.spin).toBeLessThanOrEqual(WB_MOTION.maxSpin);
    let last = thrown.spin;
    for (let i = 0; i < 60; i++) { thrown.advance(WB_STEP_MS); expect(thrown.spin).toBeLessThanOrEqual(last); last = thrown.spin; }
    thrown.scrubTo(thrown.time + 6000);
    expect(thrown.spin).toBe(0);
    expect(quatAngleOf(Q(thrown))).toBeGreaterThan(atRelease + 0.05);

    // The same drag, but the hand stopped for a quarter of a second before letting go.
    const set = inside();
    set.apply({ kind: 'rotate', phase: 'grab', x: 0, y: 0, t: 0 });
    for (let i = 1; i <= 6; i++) set.apply({ kind: 'rotate', phase: 'drag', x: i * 0.04, y: 0, t: i * 16 });
    set.apply({ kind: 'rotate', phase: 'release', x: 0.24, y: 0, t: 96 + 250 });
    set.advance(WB_STEP_MS);
    const put = quatAngleOf(Q(set));
    expect(set.spin).toBe(0);
    set.scrubTo(set.time + 2000);
    expect(quatAngleOf(Q(set))).toBeCloseTo(put, 12);
  });

  it('a cancel lets go without a throw, and a drag with nothing grabbed does nothing', () => {
    const sim = inside();
    expect(sim.apply({ kind: 'rotate', phase: 'drag', x: 0.3, y: 0, t: 5 })).toBe(false);
    expect(quatIsIdentity(Q(sim))).toBe(true);
    sim.apply({ kind: 'rotate', phase: 'grab', x: 0, y: 0, t: 0 });
    for (let i = 1; i <= 6; i++) sim.apply({ kind: 'rotate', phase: 'drag', x: i * 0.04, y: 0, t: i * 16 });
    expect(sim.apply({ kind: 'rotate', phase: 'cancel', t: 100 })).toBe(true);
    expect(sim.grabbed).toBe(false);
    expect(sim.spin).toBe(0);
    expect(sim.apply({ kind: 'rotate', phase: 'release', x: 0, y: 0, t: 101 })).toBe(false);
  });

  it('an arrow key turns the view by the angle asked, the way the arrow points', () => {
    const turn = (yaw: number, pitch: number): { q: Float64Array; ahead: Float64Array } => {
      const sim = inside();
      sim.apply({ kind: 'rotate', phase: 'nudge', yaw, pitch, t: 0 });
      sim.scrubTo(sim.time + 6000);
      // Where the point that WAS straight ahead (the far wall's middle) is now.
      return { q: Q(sim), ahead: quatRotateInto(Q(sim), 0, 0, 0, -1, new Float64Array(3)) };
    };
    const step = (7.5 * Math.PI) / 180;
    const right = turn(step, 0);
    expect(quatAngleOf(right.q)).toBeGreaterThan(step * 0.96);
    expect(quatAngleOf(right.q)).toBeLessThan(step * 1.04);
    // Looking right: what was ahead is now to the LEFT.
    expect(right.ahead[0]!).toBeLessThan(-0.1);
    expect(Math.abs(right.ahead[1]!)).toBeLessThan(1e-9);
    // Looking up: what was ahead is now BELOW.
    const up = turn(0, step);
    expect(up.ahead[1]!).toBeLessThan(-0.1);
    expect(Math.abs(up.ahead[0]!)).toBeLessThan(1e-9);
    // Held down, the presses add up, and the spin is capped.
    const held = inside();
    for (let i = 0; i < 40; i++) held.apply({ kind: 'rotate', phase: 'nudge', yaw: step, pitch: 0, t: i * 33 });
    expect(held.spin).toBeLessThanOrEqual(WB_MOTION.maxSpin + 1e-9);
  });
});

describe('the radius, the ray and the ring', () => {
  it('resizes the sphere on a spring, within its limits', () => {
    const sim = new WorkbenchSim();
    sim.apply(enter());
    sim.scrubTo(2000);
    expect(sim.apply({ kind: 'expand', factor: 1.5, t: 0 })).toBe(true);
    sim.advance(WB_STEP_MS * 3);
    expect(sim.radius).toBeGreaterThan(1);
    expect(sim.radius).toBeLessThan(1.5);
    sim.scrubTo(sim.time + 1000);
    expect(sim.radius).toBe(1.5);
    for (let i = 0; i < 20; i++) sim.apply({ kind: 'expand', factor: 1.5, t: 0 });
    expect(sim.radiusTarget).toBe(WB_CAMERA.radiusMax);
    expect(sim.apply({ kind: 'expand', factor: 1.5, t: 0 })).toBe(false);
    for (let i = 0; i < 40; i++) sim.apply({ kind: 'expand', factor: 0.7, t: 0 });
    expect(sim.radiusTarget).toBe(WB_CAMERA.radiusMin);
    for (const bad of [0, -2, Number.NaN, Infinity]) expect(sim.apply({ kind: 'expand', factor: bad, t: 0 })).toBe(false);
    sim.scrubTo(sim.time + 2000);
    // At every radius it allows, the eye is inside the sphere.
    expect(sim.pose(createPose()).inside).toBe(true);
  });

  it('holds where the ray points, and opens and closes the ring', () => {
    const sim = new WorkbenchSim();
    expect(sim.pointing).toBe(false);
    sim.apply({ kind: 'point', x: 0.25, y: -0.5, t: 0 });
    expect([sim.pointing, sim.pointX, sim.pointY]).toEqual([true, 0.25, -0.5]);
    sim.apply({ kind: 'point', on: false, t: 0 });
    expect(sim.pointing).toBe(false);
    sim.apply(enter());
    sim.scrubTo(2000);
    sim.apply({ kind: 'context', open: true, t: 0 });
    sim.scrubTo(sim.time + 60);
    expect(sim.context).toBeGreaterThan(0);
    expect(sim.context).toBeLessThan(1);
    sim.scrubTo(sim.time + 1000);
    expect(sim.context).toBe(1);
    // Leaving closes it.
    sim.apply(leave());
    sim.scrubTo(sim.time + 4000);
    expect(sim.context).toBe(0);
  });
});

describe('the engine rules: nothing for the collector, microseconds a step', () => {
  it('allocates nothing in the frame loop', () => {
    const sim = new WorkbenchSim();
    const pose = createPose();
    sim.setAspect(16 / 9);
    sim.apply(enter());
    const loop = (frames: number): void => {
      for (let i = 0; i < frames; i++) {
        // Keep everything moving: the worst case for a step.
        if (i % 600 === 0) sim.apply({ kind: 'rotate', phase: 'nudge', yaw: 0.9, pitch: 0.3, t: 0 });
        sim.advance(1000 / 60);
        sim.pose(pose);
      }
    };
    loop(20_000);
    // Three tries: a collection can only make the number smaller, never larger.
    let least = Infinity;
    for (let k = 0; k < 3; k++) {
      const before = getHeapStatistics().used_heap_size;
      loop(60_000);
      least = Math.min(least, getHeapStatistics().used_heap_size - before);
    }
    // 60,000 frames is 120,000 steps: one small array each would be megabytes.
    expect(least).toBeLessThan(96 * 1024);
  });

  it('a frame of simulation is far inside its line of the budget', () => {
    const sim = new WorkbenchSim();
    const pose = createPose();
    sim.apply(enter());
    for (let i = 0; i < 5000; i++) { sim.advance(1000 / 60); sim.pose(pose); }
    const times: number[] = [];
    for (let k = 0; k < 40; k++) {
      sim.apply({ kind: 'rotate', phase: 'nudge', yaw: 0.9, pitch: 0.3, t: 0 });
      const a = performance.now();
      for (let i = 0; i < 1000; i++) { sim.advance(1000 / 60); sim.pose(pose); }
      times.push((performance.now() - a) / 1000);
    }
    times.sort((x, y) => x - y);
    const median = times[times.length >> 1]!;
    // Two steps and a pose: measured near a microsecond; the budget's line is 500.
    expect(median).toBeLessThan(WB_BUDGET.simMs / 10);
  });

  it('the budget table adds up to 60 frames a second with 8 ms to spare, and names the line that breaks it', () => {
    expect(WB_BUDGET.totalMs).toBeCloseTo(1000 / 60 - 8, 9);
    expect(WB_BUDGET.simMs + WB_BUDGET.intensityMs + WB_BUDGET.postMs + WB_BUDGET.upscaleMs + WB_BUDGET.overlayMs).toBeCloseTo(WB_BUDGET.totalMs, 2);
    // The worst frame measured on this desk (docs/14: 720 x 1280 at 1/2, outside, GPU waited for).
    const measured = { sim: 0.1, intensity: 2.3, post: 0.6, upscale: 0.6, overlay: 0.7, total: 3.9 };
    expect(checkBudget(measured)).toEqual({ ok: true, over: [] });
    const slow = checkBudget({ ...measured, post: 4.5, total: 9.2 });
    expect(slow.ok).toBe(false);
    expect(slow.over.map((o) => o.pass)).toEqual(['post', 'total']);
    expect(budgetLine(measured)).toBe('FRAME 3.9 MS OF 8.7 · SIM 0.1 · LIGHT 2.3 · DITHER 0.6 · BLOCKS 0.6 · ICONS 0.7');
  });
});
