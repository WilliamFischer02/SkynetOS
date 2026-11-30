import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { desktopScript, type DesktopState } from '../packages/shared/desktop.js';
import type { HoloCarousel } from '../packages/shared/holo-content.js';
import {
  CAROUSEL_GROW_MS,
  CAROUSEL_LAPS,
  CAROUSEL_OVERSHOOT,
  CAROUSEL_SETTLE_MS,
  CAROUSEL_SPIN_MS,
  CENTRE_ARRIVE_MAX_MS,
  CENTRE_OPEN_MS,
  CENTRE_REACH_MS,
  CENTRE_TRAVEL_MS,
  KEYS_LEAD_MS,
  KEYS_PACE_MS,
  TYPE_HOLD_MS,
  TYPE_MAX_CHARS,
  TYPE_MAX_TAIL_MS,
  arrivalAt,
  cardEmphasis,
  carouselGrow,
  carouselStrip,
  carouselTravel,
  desktopCue,
  dissolveAt,
  envelope,
  localStart,
  maskTyped,
  mediaHead,
  orbitPoint,
  parallax,
  ringGlow,
  typedCount,
  typingOutAt,
  typingTokens
} from '../src/renderer/hologram/actions.js';
import {
  CENTRE_DISSOLVE_MS,
  CENTRE_EMPTY_MS,
  CENTRE_GHOST_ALPHA,
  CENTRE_OUT_MS,
  CONTENT_W,
  MATERIALISE_MS,
  PANEL_H,
  PAPER_H,
  ghostPose,
  materialisePose,
  panelRect,
  snapScale
} from '../src/renderer/hologram/content.js';

const carousel: HoloCarousel = {
  entries: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((name) => ({ name })),
  target: 6
};

describe('the carousel spins, decelerates, stops on the program and enlarges it', () => {
  it('lays out whole turns and then the turn it stops in', () => {
    const strip = carouselStrip(carousel);
    expect(strip.cards).toHaveLength(9 * (CAROUSEL_LAPS + 1));
    expect(strip.stop).toBe(9 * CAROUSEL_LAPS + 6);
    expect(strip.cards[strip.stop]?.name).toBe('g');
    expect(carouselStrip(carousel, 0)).toEqual({ cards: carousel.entries, stop: 6 });
    expect(carouselStrip({ entries: [], target: 0 }).stop).toBe(-1);
  });

  it('starts at the first card, decelerates past the stop, and settles exactly on it', () => {
    const stop = 24;
    expect(carouselTravel(0, stop)).toBe(0);
    let last = 0;
    let lastStep = Infinity;
    for (let t = 50; t < CAROUSEL_SPIN_MS; t += 50) {
      const x = carouselTravel(t, stop);
      expect(x).toBeGreaterThanOrEqual(last);
      // Deceleration: each 50 ms covers no more than the 50 ms before it.
      expect(x - last).toBeLessThanOrEqual(lastStep + 1e-9);
      lastStep = x - last;
      last = x;
    }
    expect(carouselTravel(CAROUSEL_SPIN_MS - 1, stop)).toBeGreaterThan(stop);
    expect(carouselTravel(CAROUSEL_SPIN_MS - 1, stop)).toBeLessThanOrEqual(stop + CAROUSEL_OVERSHOOT);
    expect(carouselTravel(CAROUSEL_SPIN_MS + CAROUSEL_SETTLE_MS, stop)).toBe(stop);
    expect(carouselTravel(60_000, stop)).toBe(stop);
    // Reduced motion: no spin, already there.
    expect(carouselTravel(0, stop, 0, 0)).toBe(stop);
  });

  it('grows the stopped card with a small pop and lands on exactly the whole zoom', () => {
    const begin = CAROUSEL_SPIN_MS + CAROUSEL_SETTLE_MS;
    expect(carouselGrow(begin - 1)).toBe(0);
    expect(carouselGrow(begin + CAROUSEL_GROW_MS)).toBe(1);
    let peak = 0;
    for (let t = begin; t <= begin + CAROUSEL_GROW_MS; t += 5) peak = Math.max(peak, carouselGrow(t));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.2);
    expect(carouselGrow(0, 0, 0, 0)).toBe(1);
  });

  it('lights the card under the reticle and dims its neighbours', () => {
    expect(cardEmphasis(0)).toBe(1);
    expect(cardEmphasis(1)).toBeLessThan(1);
    expect(cardEmphasis(-3)).toBe(0);
  });

  it('holds until the step ends, at least a moment, at most eight seconds', () => {
    expect(dissolveAt(1000, null, 600, 8000)).toBe(9000);
    expect(dissolveAt(1000, 1200, 600, 8000)).toBe(1600);
    expect(dissolveAt(1000, 5000, 600, 8000)).toBe(5000);
  });
});

describe('the typing fill keeps time with the helper', () => {
  it('uses the pace the helper types at (Type: one character, then Thread.Sleep)', () => {
    const type = /public static void Type\(string text\) \{[\s\S]*?Thread\.Sleep\((\d+)\)/.exec(desktopScript());
    expect(type, 'the helper has a Type method that sleeps between characters').not.toBeNull();
    expect(Number(type![1])).toBe(KEYS_PACE_MS);
  });

  it('types nothing before the lead, then one character a pace, never past the end', () => {
    expect(typedCount(0, 10)).toBe(0);
    expect(typedCount(KEYS_LEAD_MS - 1, 10)).toBe(0);
    expect(typedCount(KEYS_LEAD_MS, 10)).toBe(1);
    expect(typedCount(KEYS_LEAD_MS + 4 * KEYS_PACE_MS, 10)).toBe(5);
    expect(typedCount(KEYS_LEAD_MS + 9 * KEYS_PACE_MS, 10)).toBe(10);
    expect(typedCount(60_000, 10)).toBe(10);
    expect(typedCount(60_000, 0)).toBe(0);
  });

  it('holds the finished text for the step delay or a moment, and gives up on a step that never reports', () => {
    expect(typingOutAt(0, 10, 2000)).toBe(2000 + TYPE_HOLD_MS);
    expect(typingOutAt(0, 10, 2000, 1500)).toBe(3500);
    expect(typingOutAt(0, 10, null)).toBe(KEYS_LEAD_MS + 10 * KEYS_PACE_MS + TYPE_MAX_TAIL_MS);
  });

  it('shows only the shape of the text in stream mode, and keeps words whole', () => {
    expect(maskTyped('hi there\nok')).toBe('•• •••••\n••');
    expect(typingTokens('hi  there\nok')).toEqual([
      { text: 'hi', space: false },
      { text: '  ', space: true },
      { text: 'there', space: false },
      { text: '\n', space: true },
      { text: 'ok', space: false }
    ]);
  });
});

describe('what a desktop:state starts', () => {
  const base: DesktopState = { busy: true, index: 1, total: 3, startedAt: 1_000, stepDelayMs: 250 };

  it('a carousel for a launch or a focus that brought one, labelled as the strip labels the step', () => {
    const cue = desktopCue({ ...base, step: { kind: 'launch', app: 'firefox', monitor: 2 }, carousel });
    expect(cue?.kind).toBe('carousel');
    expect(cue && cue.kind === 'carousel' ? cue.label : '').toBe('LAUNCH FIREFOX ON TWO');
    expect(desktopCue({ ...base, step: { kind: 'focus', window: 'notepad' }, carousel })?.kind).toBe('carousel');
    expect(desktopCue({ ...base, step: { kind: 'launch', app: 'firefox' } })).toBeNull();
    expect(desktopCue({ ...base, step: { kind: 'launch', app: 'firefox' }, carousel: { entries: [], target: 0 } })).toBeNull();
  });

  it('a typing box for text, never for a chord, and nothing when idle', () => {
    const cue = desktopCue({ ...base, step: { kind: 'keys', text: 'x'.repeat(TYPE_MAX_CHARS + 50) } });
    expect(cue?.kind).toBe('typing');
    expect(cue && cue.kind === 'typing' ? cue.text.length : 0).toBe(TYPE_MAX_CHARS);
    expect(cue && cue.kind === 'typing' ? cue.stepDelayMs : 0).toBe(250);
    expect(desktopCue({ ...base, step: { kind: 'keys', combo: 'ctrl+s' } })).toBeNull();
    expect(desktopCue({ busy: false, message: 'done' })).toBeNull();
    expect(desktopCue({ ...base, step: { kind: 'wait', ms: 500 } })).toBeNull();
  });

  it('keys the same step the same way, and a new run differently', () => {
    const a = desktopCue({ ...base, step: { kind: 'keys', text: 'hi' } });
    const b = desktopCue({ ...base, step: { kind: 'keys', text: 'hi' } });
    const c = desktopCue({ ...base, startedAt: 2_000, step: { kind: 'keys', text: 'hi' } });
    expect(a?.key).toBe(b?.key);
    expect(a?.key).not.toBe(c?.key);
  });

  it('starts the animation when the step began, not when the event arrived, within reason', () => {
    expect(localStart(9_800, 500, 10_000)).toBe(300);
    expect(localStart(undefined, 500, 10_000)).toBe(500);
    expect(localStart(0, 5000, 10_000)).toBe(3000);
    expect(localStart(20_000, 500, 10_000)).toBe(500);
  });
});

describe('media holograms', () => {
  it('fades in, holds, and out', () => {
    expect(envelope(0, 300, 2000, 300)).toBe(0);
    expect(envelope(300, 300, 2000, 300)).toBe(1);
    expect(envelope(1500, 300, 2000, 300)).toBe(1);
    expect(envelope(2150, 300, 2000, 300)).toBeGreaterThan(0);
    expect(envelope(2300, 300, 2000, 300)).toBe(0);
  });

  it('sways layers by whole pixels, deeper ones further', () => {
    for (let t = 0; t < 3000; t += 137) expect(Number.isInteger(parallax(t, 1.3, 6))).toBe(true);
    expect(Math.abs(parallax(650, 1.8, 6))).toBeGreaterThan(Math.abs(parallax(650, 0.3, 6)));
  });

  it('orbits once a period, and lights the ring where the highlight is', () => {
    const a = orbitPoint(0, 2400);
    const b = orbitPoint(2400, 2400);
    expect(a.x).toBeCloseTo(b.x);
    expect(a.y).toBeCloseTo(b.y);
    expect(orbitPoint(600, 2400).near).toBeCloseTo(1);
    expect(ringGlow(1, 1)).toBe(1);
    expect(ringGlow(0, Math.PI)).toBe(0);
    expect(ringGlow(0.1, Math.PI * 2 - 0.1)).toBeGreaterThan(0.7);
  });

  it('names a model with its counts when there is geometry, and an image by its extension', () => {
    expect(mediaHead('model', 'cube.obj', { type: 'wire', title: 'cube.obj', verts: [[0, 0, 0], [1, 0, 0]], edges: [[0, 1]] })).toBe('MODEL · OBJ · 2 VERTICES · 1 EDGES');
    expect(mediaHead('model', 'scene.fbx', { type: 'none', title: 'scene.fbx' })).toBe('MODEL · FBX');
    expect(mediaHead('image', 'shot.png', null)).toBe('IMAGE · PNG');
  });
});

describe('the centre eases in and out and cross-fades through the old panel', () => {
  it('eases the old panel down to a ghost, holds it while the next travels in, and dissolves it as the next opens', () => {
    const opensAt = CENTRE_TRAVEL_MS;
    expect(ghostPose(0, opensAt)).toEqual({ alpha: 1, scale: 1 });
    const ghost = ghostPose(CENTRE_OUT_MS, opensAt)!;
    expect(ghost.alpha).toBeCloseTo(CENTRE_GHOST_ALPHA);
    expect(ghostPose(opensAt - 1, opensAt)?.alpha).toBeCloseTo(CENTRE_GHOST_ALPHA);
    expect(ghostPose(opensAt + CENTRE_DISSOLVE_MS / 2, opensAt)!.alpha).toBeLessThan(CENTRE_GHOST_ALPHA);
    expect(ghostPose(opensAt + CENTRE_DISSOLVE_MS, opensAt)).toBeNull();
    let last = 1;
    for (let t = 0; t < opensAt + CENTRE_DISSOLVE_MS; t += 10) {
      const pose = ghostPose(t, opensAt)!;
      expect(pose.alpha).toBeLessThanOrEqual(last + 1e-9);
      expect(pose.scale).toBeGreaterThan(0.9);
      last = pose.alpha;
    }
  });

  it('eases out to nothing when nothing follows, in the brief window', () => {
    expect(CENTRE_EMPTY_MS).toBeGreaterThanOrEqual(240);
    expect(CENTRE_EMPTY_MS).toBeLessThanOrEqual(360);
    expect(CENTRE_OUT_MS).toBeGreaterThanOrEqual(240);
    expect(CENTRE_DISSOLVE_MS).toBeLessThanOrEqual(360);
    expect(ghostPose(CENTRE_EMPTY_MS / 2, null)!.alpha).toBeGreaterThan(0);
    expect(ghostPose(CENTRE_EMPTY_MS, null)).toBeNull();
  });

  it('brings the new panel in with brackets that close onto it and one scan', () => {
    expect(materialisePose(-1)).toBeNull();
    expect(materialisePose(MATERIALISE_MS)).toBeNull();
    const peak = materialisePose(MATERIALISE_MS * 0.25)!;
    expect(peak.alpha).toBeCloseTo(1);
    expect(materialisePose(0)!.spread).toBeGreaterThan(materialisePose(MATERIALISE_MS * 0.7)!.spread);
    expect(materialisePose(MATERIALISE_MS - 1)!.scan).toBeGreaterThan(0.99);
  });

  it('finds the panel where scene.ts draws it: a whole multiple, a hair above the middle', () => {
    const small = panelRect(480, 480, 'terminal');
    expect(small).toEqual({ x: 144, y: 163, w: CONTENT_W, h: PANEL_H, scale: 1 });
    const big = panelRect(1600, 1600, 'paper');
    expect(big.scale).toBe(3);
    expect(big.h).toBe(PAPER_H * 3);
    expect(big.x * 2 + big.w).toBe(1600);
    const wire = panelRect(480, 480, 'wire');
    expect(wire.w).toBe(wire.h);
    expect(Math.abs(wire.x * 2 + wire.w - 480)).toBeLessThanOrEqual(1);
  });

  it('lets the next panel arrive when scene.ts first paints it, or by the clock when it has no canvas', () => {
    // A panel with a canvas: the moment of its first paint, never one from before it was chosen.
    expect(arrivalAt(1500, 1000, 1400, true)).toBe(1400);
    expect(arrivalAt(1500, 1000, 900, true)).toBeNull();
    expect(arrivalAt(1500, 1000, null, true)).toBeNull();
    // A wireframe: the shortest arrival, reach then pull.
    expect(arrivalAt(1000 + CENTRE_REACH_MS + CENTRE_TRAVEL_MS - 1, 1000, null, false)).toBeNull();
    expect(arrivalAt(1000 + CENTRE_REACH_MS + CENTRE_TRAVEL_MS + 40, 1000, null, false)).toBe(1000 + CENTRE_REACH_MS + CENTRE_TRAVEL_MS);
    // Never waits past the longest arrival.
    expect(arrivalAt(1000 + CENTRE_ARRIVE_MAX_MS, 1000, null, true)).toBe(1000 + CENTRE_ARRIVE_MAX_MS);
  });

  it('snaps a scale so the panel ends on whole pixels', () => {
    expect(snapScale(192, 0.96) * 192).toBeCloseTo(184, 9);
    const px = snapScale(576, 0.9731) * 576;
    expect(Math.abs(px - Math.round(px))).toBeLessThan(1e-9);
  });

  it('keeps step with scene.ts: its travel and open times, its panel fit and lift', () => {
    const scene = readFileSync(resolve(__dirname, '../src/renderer/hologram/scene.ts'), 'utf8');
    expect(Number(/export const TRAVEL_IN_MS = (\d+);/.exec(scene)?.[1])).toBe(CENTRE_TRAVEL_MS);
    expect(Number(/export const PANEL_OPEN_MS = (\d+);/.exec(scene)?.[1])).toBe(CENTRE_OPEN_MS);
    expect(Number(/export const REACH_MS = (\d+);/.exec(scene)?.[1])).toBe(CENTRE_REACH_MS);
    expect(scene).toContain('radiusPx * 1.3');
    expect(scene).toContain('drawSprite(panel.texture, 0, 0.02,');
  });
});
