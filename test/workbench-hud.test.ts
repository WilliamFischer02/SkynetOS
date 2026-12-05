import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOLOGRAM_FAULT_PALETTE, HOLOGRAM_PALETTE } from '../packages/shared/hologram.js';
import { FAULT } from '../packages/shared/palette.js';
import { drawLens, lensDotRadius, lensOverhang, lensRim } from '../packages/shared/matrix-lens.js';
import { layoutGraph } from '../packages/shared/vault-graph.js';
import { PixelFrame, neighboursOf, pixelOf, rasteriseCloud, type CloudPalette, type CloudScene } from '../packages/shared/vault-raster.js';
import { VOICE_GLOBE_DOTS, VOICE_OUT, rasteriseVoiceGlobe } from '../packages/shared/voice-globe.js';
import type { WorkbenchAction } from '../packages/shared/workbench-control.js';
import { HUD, HUD_ROUTE, HudRouter, hudCaptionMax, hudReserve, hudZoneAt, ndcToClient, planHud, turnFor, type HudWhere } from '../packages/shared/workbench-hud.js';

/**
 * THE MATRIX BESIDE THE GLOBE, AND THE VIEW'S HUD (William, 2026-12-05). Where the pieces sit (whole
 * device pixels, the bottom-right corner, never over the window's controls), what a point is on, what
 * a HAND's action means when its ray is on the HUD, and the voice globe's pixels.
 */

const read = (path: string): string => readFileSync(path, 'utf8');

describe('where it sits: the stage\'s bottom-right corner, in whole device pixels', () => {
  for (const dpr of [1, 1.25, 1.5, 2]) {
    it(`at a device pixel ratio of ${dpr}`, () => {
      const stage = { x: 0.4, y: 37.6, w: 480, h: 401.2 };
      for (const inside of [false, true]) {
        const plan = planHud(stage, dpr, inside)!;
        expect(plan).not.toBeNull();
        expect(Number.isInteger(plan.unit) && plan.unit >= 2).toBe(true);
        // Every edge lands on a whole device pixel of the client space, every size is picture pixels times the unit.
        const edge = (css: number, origin: number): number => (css + origin) * dpr;
        for (const p of [plan.matrix, plan.voice].filter((x) => x !== null)) {
          expect(Math.abs(edge(p.left, stage.x) - Math.round(edge(p.left, stage.x)))).toBeLessThan(1e-6);
          expect(Math.abs(edge(p.top, stage.y) - Math.round(edge(p.top, stage.y)))).toBeLessThan(1e-6);
          expect(p.css * dpr).toBeCloseTo(p.side * plan.unit, 6);
          // Inside the stage, off its top (the corner readouts) and in its right half (the Workbench's readout is bottom-left).
          expect(p.left).toBeGreaterThanOrEqual(0);
          expect(p.top).toBeGreaterThan(stage.h / 3);
          expect(p.left + p.css).toBeLessThanOrEqual(stage.w);
          expect(p.top + p.css).toBeLessThanOrEqual(stage.h);
        }
        expect(plan.matrix.left).toBeGreaterThan(stage.w / 2);
        if (inside) {
          expect(plan.voice).not.toBeNull();
          expect(plan.voice!.left + plan.voice!.css).toBeLessThanOrEqual(plan.matrix.left);
          expect(plan.voice!.top + plan.voice!.css).toBeCloseTo(plan.matrix.top + plan.matrix.css, 6);
        } else expect(plan.voice).toBeNull();
      }
    });
  }

  it('is a part of the stage, within bounds, and nothing at all when there is no room', () => {
    const small = planHud({ x: 0, y: 0, w: 480, h: 300 }, 1, false)!;
    expect(small.matrix.css).toBeGreaterThanOrEqual(HUD.outsideMinCss);
    expect(small.matrix.css).toBeLessThanOrEqual(HUD.outsideMaxCss);
    const big = planHud({ x: 0, y: 0, w: 1920, h: 1010 }, 1, true)!;
    expect(big.matrix.css).toBeLessThanOrEqual(HUD.insideMaxCss);
    expect(big.matrix.css).toBeGreaterThan(250);
    expect(planHud({ x: 0, y: 0, w: 200, h: 600 }, 1, false)).toBeNull();
    expect(planHud({ x: 0, y: 0, w: Number.NaN, h: 600 }, 1, false)).toBeNull();
  });
});

describe('its own area: the readout keeps left of the strip the HUD keeps (2026-12-05)', () => {
  it('the reserve covers the matrix, the voice globe and the words over the matrix, plus a margin', () => {
    for (const [stage, dpr] of [[{ x: 0, y: 92, w: 1900, h: 640 }, 1], [{ x: 10, y: 60, w: 1260, h: 520 }, 1.5], [{ x: 0, y: 0, w: 900, h: 1400 }, 2]] as const) {
      const plan = planHud(stage, dpr, true)!;
      const reserve = hudReserve(plan, stage.w);
      const right = plan.matrix.left + plan.matrix.css;
      expect(Number.isInteger(reserve)).toBe(true);
      // Everything the HUD draws lies within the reserve, a margin clear of where the readout may end.
      expect(stage.w - reserve).toBeLessThanOrEqual(plan.voice!.left - HUD.marginCss);
      expect(stage.w - reserve).toBeLessThanOrEqual(plan.matrix.left - HUD.marginCss);
      expect(stage.w - reserve).toBeLessThanOrEqual(right - hudCaptionMax(plan) - HUD.marginCss);
      // And no more than it needs: one pixel of rounding up.
      const left = Math.min(plan.voice!.left, plan.matrix.left, right - hudCaptionMax(plan));
      expect(reserve - (stage.w - left + HUD.marginCss)).toBeLessThan(1);
    }
  });

  it('outside, the matrix and its words alone; nothing shown, nothing kept; never more than the stage', () => {
    const stage = { x: 0, y: 0, w: 460, h: 300 };
    const plan = planHud(stage, 1, false)!;
    expect(hudReserve(plan, stage.w)).toBe(Math.ceil(stage.w - (plan.matrix.left + plan.matrix.css - hudCaptionMax(plan)) + HUD.marginCss));
    expect(hudReserve(null, 1920)).toBe(0);
    expect(hudReserve(planHud({ x: 0, y: 0, w: 230, h: 230 }, 1, true), 230)).toBeLessThanOrEqual(230);
  });

  it('the page reads it: the readout\'s width, the matrix sets it, and the hints beyond one line wait for H', () => {
    const css = readFileSync('src/renderer/ui/hologram.css', 'utf8');
    expect(css).toMatch(/\.holo-bench\s*\{[^}]*max-width:\s*min\(calc\(100% - var\(--hud-reserve, 0px\)\)/);
    const front = readFileSync('src/renderer/hologram/matrix-front.ts', 'utf8');
    expect(front).toContain("stage.style.setProperty('--hud-reserve', `${hudReserve(plan, s.width)}px`)");
    expect(front).toContain("stage.style.removeProperty('--hud-reserve')");
    const hud = readFileSync('src/renderer/hologram/WorkbenchHud.tsx', 'utf8');
    expect(hud).toContain('{KEYS_LINE}</div>');
    expect(hud).toContain('{inside && help ? <div className="holo-bench-line holo-bench-keys">{KEYS_LINE_2}</div> : null}');
    expect(hud).toMatch(/inside && help && readout\.hands\.state !== 'switch-off' \? <div className="holo-bench-line holo-bench-keys">\{HANDS_LINE\}/);
  });
});

describe('what a point is on', () => {
  it('maps the canvas\'s NDC to client pixels', () => {
    const out = new Float64Array(2);
    expect([...ndcToClient(-1, 1, { x: 10, y: 20, w: 200, h: 100 }, out)]).toEqual([10, 20]);
    expect([...ndcToClient(1, -1, { x: 10, y: 20, w: 200, h: 100 }, out)]).toEqual([210, 120]);
    expect([...ndcToClient(0, 0, { x: 0, y: 0, w: 200, h: 100 }, out)]).toEqual([100, 50]);
  });

  it('the voice globe is a disc: its box\'s corners are not it', () => {
    const matrix = { x: 300, y: 300, w: 100, h: 100 };
    const voice = { x: 240, y: 340, w: 60, h: 60 };
    expect(hudZoneAt(350, 350, matrix, voice)).toBe('matrix');
    expect(hudZoneAt(270, 370, matrix, voice)).toBe('voice');
    expect(hudZoneAt(241, 341, matrix, voice)).toBeNull();
    expect(hudZoneAt(100, 100, matrix, voice)).toBeNull();
    expect(hudZoneAt(350, 350, null, null)).toBeNull();
  });
});

describe('a hand\'s action, when its ray is on the HUD', () => {
  // A 1000 x 500 window; the matrix in its bottom-right, the voice globe beside it.
  const where: HudWhere = { canvas: { x: 0, y: 0, w: 1000, h: 500 }, matrix: { x: 800, y: 300, w: 190, h: 190 }, voice: { x: 690, y: 395, w: 95, h: 95 } };
  // NDC for a client point.
  const nx = (x: number): number => (x / 1000) * 2 - 1;
  const ny = (y: number): number => 1 - (y / 500) * 2;
  const point = (x: number, y: number, t = 0): WorkbenchAction => ({ kind: 'point', x: nx(x), y: ny(y), t });

  it('a point on the HUD is the HUD\'s; off it, the controller\'s, and the HUD is told once', () => {
    const r = new HudRouter();
    expect(r.route(point(100, 100), 'hand', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route(point(900, 400), 'hand', where, false)).toBe(HUD_ROUTE.hover);
    expect(r.zone).toBe('matrix');
    expect([Math.round(r.x), Math.round(r.y)]).toEqual([900, 400]);
    expect(r.route(point(737, 442), 'hand', where, false)).toBe(HUD_ROUTE.hover);
    expect(r.zone).toBe('voice');
    expect(r.route(point(100, 100), 'hand', where, false)).toBe(HUD_ROUTE.unhover);
    expect(r.route(point(100, 120), 'hand', where, false)).toBe(HUD_ROUTE.scene);
  });

  it('a select on the matrix picks; on the voice globe it talks; anywhere else it is the controller\'s', () => {
    const r = new HudRouter();
    r.route(point(900, 400), 'hand', where, false);
    expect(r.route({ kind: 'select', t: 1 }, 'hand', where, false)).toBe(HUD_ROUTE.pick);
    r.route(point(737, 442), 'hand', where, false);
    expect(r.route({ kind: 'select', t: 2 }, 'hand', where, false)).toBe(HUD_ROUTE.talk);
    r.route(point(100, 100), 'hand', where, false);
    expect(r.route({ kind: 'select', t: 3 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
  });

  it('a grab that begins on the matrix turns the matrix until it is let go; one that begins elsewhere turns the globe, even across the HUD', () => {
    const r = new HudRouter();
    expect(r.route({ kind: 'rotate', phase: 'grab', x: nx(850), y: ny(350), t: 0 }, 'hand', where, false)).toBe(HUD_ROUTE.turnStart);
    expect(r.route({ kind: 'rotate', phase: 'drag', x: nx(870), y: ny(340), t: 1 }, 'hand', where, false)).toBe(HUD_ROUTE.turn);
    expect([Math.round(r.dx), Math.round(r.dy)]).toEqual([20, -10]);
    // Out past the HUD's edge, it is still the matrix's turn.
    expect(r.route({ kind: 'rotate', phase: 'drag', x: nx(200), y: ny(100), t: 2 }, 'hand', where, false)).toBe(HUD_ROUTE.turn);
    expect(r.route({ kind: 'rotate', phase: 'release', x: nx(200), y: ny(100), t: 3 }, 'hand', where, false)).toBe(HUD_ROUTE.turnEnd);
    expect(r.turning).toBe(false);
    expect(r.route({ kind: 'rotate', phase: 'grab', x: nx(100), y: ny(100), t: 4 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'rotate', phase: 'drag', x: nx(900), y: ny(400), t: 5 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'rotate', phase: 'release', x: nx(900), y: ny(400), t: 6 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    // A grab on the voice globe is the globe's too: there is nothing on it to turn.
    expect(r.route({ kind: 'rotate', phase: 'grab', x: nx(737), y: ny(442), t: 7 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    // A hand lost mid-turn: the turn ends.
    r.route({ kind: 'rotate', phase: 'grab', x: nx(850), y: ny(350), t: 8 }, 'hand', where, false);
    expect(r.route({ kind: 'rotate', phase: 'cancel', t: 9 }, 'hand', where, false)).toBe(HUD_ROUTE.turnEnd);
  });

  it('the mouse, the keys, the open ring and a HUD not shown leave everything to the controller', () => {
    const r = new HudRouter();
    expect(r.route(point(900, 400), 'mouse', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'select', t: 0 }, 'key', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route(point(900, 400), 'hand', where, true)).toBe(HUD_ROUTE.scene);
    expect(r.route(point(900, 400), 'hand', null, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'context', t: 1 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'expand', factor: 1.2, t: 1 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    expect(r.route({ kind: 'rotate', phase: 'nudge', yaw: 0.1, pitch: 0, t: 1 }, 'hand', where, false)).toBe(HUD_ROUTE.scene);
    // Leaving the globe forgets the hand.
    r.route(point(900, 400), 'hand', where, false);
    r.route({ kind: 'rotate', phase: 'grab', x: nx(850), y: ny(350), t: 2 }, 'hand', where, false);
    expect(r.route({ kind: 'leave', t: 3 }, 'key', where, false)).toBe(HUD_ROUTE.scene);
    expect([r.zone, r.turning]).toEqual([null, false]);
  });

  it('a drag across the matrix turns it half a turn', () => {
    const out = new Float64Array(2);
    turnFor(190, 0, 190, out);
    expect(out[0]).toBeCloseTo(Math.PI, 9);
    turnFor(0, -95, 190, out);
    expect(out[1]).toBeCloseTo(-Math.PI / 2, 9);
  });
});

describe('the voice globe: the orb\'s own levels, whole pixels, the window\'s palette', () => {
  const palette = (): CloudPalette => ({
    bg: pixelOf(HOLOGRAM_PALETTE[0]), line: pixelOf(HOLOGRAM_PALETTE[2]), dim: pixelOf(HOLOGRAM_PALETTE[3]), ink: pixelOf(HOLOGRAM_PALETTE[4]),
    bright: pixelOf(HOLOGRAM_PALETTE[6]), text: pixelOf(HOLOGRAM_PALETTE[5]), copper: pixelOf(HOLOGRAM_FAULT_PALETTE[3]), copperDark: pixelOf(HOLOGRAM_FAULT_PALETTE[2]), fault: pixelOf(FAULT)
  });
  const quiet = new Array<number>(8).fill(0);
  const draw = (out: number[], inn: number[], hover = false): PixelFrame => {
    const f = new PixelFrame(48, 48);
    f.clear(0);
    // Energy 0: the rim stays in its quiet colour, so what `reach` measures is the dots alone.
    rasteriseVoiceGlobe(f, { spin: 0.3, outBands: out, inBands: inn, energy: 0, hover, listening: inn.some((v) => v > 0) }, palette());
    return f;
  };
  /** How far the lit dots reach from the centre, in pixels (the glass disc and its rim apart). */
  const reach = (f: PixelFrame): number => {
    const p = palette();
    let far = 0;
    for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) {
      const c = f.data[y * f.width + x]!;
      if (c === p.ink || c === p.bright || c === p.dim) far = Math.max(far, Math.hypot(x - 24, y - 24));
    }
    return far;
  };

  it('writes only palette colours, or nothing', () => {
    const p = palette();
    const allowed = new Set([0, p.bg, p.line, p.dim, p.ink, p.bright, p.text]);
    for (const f of [draw(quiet, quiet), draw([1, 0.8, 0.6, 0.4, 0.3, 0.2, 0.1, 0], quiet, true), draw(quiet, [0.9, 0.9, 0.5, 0.5, 0.2, 0.2, 0, 0])]) {
      for (const c of f.data) expect(allowed.has(c), c.toString(16)).toBe(true);
    }
    expect(VOICE_GLOBE_DOTS).toBeGreaterThan(100);
  });

  it('JARVIS\'s voice pushes the dots out; the microphone draws them in; silence is a sphere', () => {
    const rest = reach(draw(quiet, quiet));
    const loud = reach(draw(new Array<number>(8).fill(1), quiet));
    const heard = reach(draw(quiet, new Array<number>(8).fill(1)));
    expect(loud).toBeGreaterThan(rest + 2);
    expect(heard).toBeLessThan(rest - 1);
    // A full push stays inside the glass.
    expect(loud).toBeLessThan(24);
    expect(VOICE_OUT).toBeGreaterThan(0);
  });

  it('the rim is bright under the pointer or a hand, so he sees what a select would do', () => {
    const p = palette();
    const lit = (f: PixelFrame): number => f.data.filter((c) => c === p.bright).length;
    expect(lit(draw(quiet, quiet, true))).toBeGreaterThan(lit(draw(quiet, quiet, false)));
  });
});

describe('the matrix\'s glass: the cloud fills the lens, in the frame\'s own whole pixels', () => {
  const palette = (): CloudPalette => ({
    bg: pixelOf(HOLOGRAM_PALETTE[0]), line: pixelOf(HOLOGRAM_PALETTE[2]), dim: pixelOf(HOLOGRAM_PALETTE[3]), ink: pixelOf(HOLOGRAM_PALETTE[4]),
    bright: pixelOf(HOLOGRAM_PALETTE[6]), text: pixelOf(HOLOGRAM_PALETTE[5]), copper: pixelOf(HOLOGRAM_FAULT_PALETTE[3]), copperDark: pixelOf(HOLOGRAM_FAULT_PALETTE[2]), fault: pixelOf(FAULT)
  });
  // Sixty notes in a chain with a few cross links, laid out by the console's own layout.
  const n = 60;
  const paths = Array.from({ length: n }, (_, i) => `n${String(i).padStart(2, '0')}.md`);
  const edges: [number, number][] = [];
  for (let i = 1; i < n; i++) edges.push([i - 1, i]);
  for (let i = 0; i + 7 < n; i += 7) edges.push([i, i + 7]);
  const scene: CloudScene = {
    nodes: paths.map(() => ({ kind: 'note' as const, state: 'read' as const })),
    positions: layoutGraph(paths, edges),
    edges,
    used: Float32Array.from({ length: n }, (_, i) => (i % 9 === 0 ? 6 : i % 4)),
    neighbours: neighboursOf(n, edges)
  };
  const side = 75;
  const view = { yaw: 0.7, pitch: 0.38, maxRadius: lensDotRadius(side), focus: 3, selected: 3, marked: 20, rim: palette().line };
  const reachOf = (f: PixelFrame, colours: Set<number>): number => {
    let far = 0;
    for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) if (colours.has(f.data[y * f.width + x]!)) far = Math.max(far, Math.hypot(x - (f.width >> 1), y - (f.height >> 1)));
    return far;
  };

  it('writes only palette colours, nothing outside the glass, and the cloud nearer its rim than the plain raster puts it', () => {
    const p = palette();
    const f = new PixelFrame(side, side);
    drawLens(f, scene, view, p);
    const allowed = new Set([0, ...Object.values(p)]);
    const rim = lensRim(side);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const c = f.data[y * side + x]!;
      expect(allowed.has(c)).toBe(true);
      if (Math.hypot(x - (side >> 1), y - (side >> 1)) > rim + 0.5) expect(c).toBe(0);
    }
    const dots = new Set([p.ink, p.dim, p.text, p.bright]);
    const plain = new PixelFrame(side, side);
    rasteriseCloud(plain, scene, { ...view, background: null }, p);
    const lens = reachOf(f, dots);
    // 75 pixels a side: the cloud is laid out in a 95-pixel square, so it reaches about 95/75 as far.
    expect(lens).toBeGreaterThan(reachOf(plain, dots) * 1.15);
    expect(lens).toBeLessThanOrEqual(rim);
    expect(Number.isInteger(lensOverhang(side, view.maxRadius)) && lensOverhang(side, view.maxRadius) > 0).toBe(true);
  });

  it('says where each dot landed in the frame\'s own pixels: a pointer is matched where the dot is drawn', () => {
    const p = palette();
    const f = new PixelFrame(side, side);
    const projected = drawLens(f, scene, { ...view, focus: null, selected: null, marked: null }, p);
    // The nearest dot is drawn last: its own pixel is a dot's colour.
    let near = 0;
    for (let i = 1; i < n; i++) if (projected[i * 3 + 2]! < projected[near * 3 + 2]!) near = i;
    const at = f.data[Math.round(projected[near * 3 + 1]!) * side + Math.round(projected[near * 3]!)]!;
    expect([p.ink, p.dim, p.text]).toContain(at);
  });

  it('an empty glass is the ground and its rim, and no more', () => {
    const p = palette();
    const f = new PixelFrame(40, 40);
    drawLens(f, null, { ...view, rim: p.fault }, p);
    expect(new Set(f.data)).toEqual(new Set([0, p.bg, p.fault]));
  });
});

describe('house rules', () => {
  it('the HUD is the JARVIS window\'s own page: no console import, no clock or timer of its own, the probe untouched', () => {
    const page = read('src/renderer/hologram/matrix-front.ts');
    expect(page).not.toMatch(/ui\/console/);
    expect(page).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|Date\.now|performance\.now/);
    // No bridge with the channel: nothing is made at all.
    expect(page).toContain("if (!api || typeof api['vault:matrix'] !== 'function' || !stage || typeof document === 'undefined') return INERT;");
    // MIC ON from here waits for a pause while hands are armed, exactly as the MIC button does; a hand never switches it on.
    expect(page).toMatch(/if \(by === 'hand'\) \{[\s\S]{0,300}return;\s*\}\s*if \(gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}/);
    // Opening a note is the wall's own deed, by whoever asked; main checks the path.
    expect(page).toContain("workbench.perform({ deed: 'open-in-editor', path: `${focus.root}/${node.path}` }, by);");
    const renderer = read('src/renderer/hologram/renderer.ts');
    expect(renderer).toContain('const matrixFront = mountMatrixFront(canvas, workbench);');
    expect(renderer).toContain('matrixFront.frame(t, engaged, rf, mood, reduced);');
    expect(renderer).toContain('matrixFront.destroy();');
    // The globe's own picture is drawn before it, and nothing of it is drawn into the WebGL canvas.
    const body = renderer.slice(renderer.indexOf('const draw = (t: number): void => {'));
    expect(body.indexOf('matrixFront.frame(')).toBeGreaterThan(body.indexOf('lap(4);'));
    expect(page).not.toMatch(/getContext\('webgl/);
  });
});
