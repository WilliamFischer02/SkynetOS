import { describe, expect, it } from 'vitest';
import {
  AXIS_Y, GLOBE_R, apply3, latLonToXyz, mat3FromQuat, mul3, quatAngle, quatAxisAngle, quatBetween, quatFromMat3, quatMul,
  quatRotate, quatSlerp, rotationX, rotationY, rotationZ, twistAngle, type Quat, type Vec3
} from '../src/renderer/hologram/gl.js';
import {
  BEHIND_GHOST, FACE_FRONT, Facing, ITEM_TRAIL_I, LightWriter, MOON_FRONT, MOON_SPECS, MoonBody, RELEASE_MS, TENDRIL_SEGMENTS, TRAIL_DEG,
  TRAIL_FADE_DEG, TURN_MS, dashStep, distortSurface, faceOrientation, globeOcclusion, moonExtent, moonSpec, nearness, pushRibbon,
  pushTrail, swingPoint, tendrilSpine, trailAlpha, trailDashes
} from '../src/renderer/hologram/globe.js';
import { orbitAt, orbitFor } from '../src/renderer/hologram/wisps.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GLSL_SIMPLEX3 } from '../src/renderer/hologram/gl.js';
import { GLOBE_PROGRAMS, ORB_GLSL } from '../src/renderer/hologram/globe.js';
import { ORB_FIELD, orbDisplacement, type OrbDrive } from '../packages/shared/orb.js';
import { LINK_GLOBE, LINK_MOON } from '../packages/shared/link-globe.js';

/**
 * The globe as a map (2026-11-11): it turns the short way to face a pin, holds, and rejoins its
 * spin; moons hold the files that do not belong on the terrain; trails show the path an orbit has
 * travelled; tendrils reach round the globe, never through it; and the globe hides what passes
 * behind it. All of it is maths the GPU never sees until it is right, so it is tested here.
 */

const DEG = Math.PI / 180;
const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) < eps;
const near3 = (a: Readonly<Vec3>, b: Readonly<Vec3>, eps = 1e-4): void => {
  expect(Math.abs(a[0] - b[0])).toBeLessThan(eps);
  expect(Math.abs(a[1] - b[1])).toBeLessThan(eps);
  expect(Math.abs(a[2] - b[2])).toBeLessThan(eps);
};
/** The renderer's idle orientation: rotationZ(0.12) · rotationX(0.38) · rotationY(angle). */
const idleAt = (angle: number): Quat => quatFromMat3(mul3(rotationZ(0.12), mul3(rotationX(0.38), rotationY(angle))));

describe('quaternions agree with the matrices', () => {
  it('round-trips a rotation and rotates vectors as apply3 does', () => {
    const m = mul3(rotationZ(0.3), mul3(rotationX(-1.1), rotationY(2.4)));
    const q = quatFromMat3(m);
    const back = mat3FromQuat(q);
    for (let i = 0; i < 9; i++) expect(close(back[i]!, m[i]!, 1e-5)).toBe(true);
    const v: Vec3 = [0.3, -0.7, 0.2];
    near3(quatRotate(q, v), apply3(m, v));
  });

  it('builds rotationY from an axis and an angle, and composes like mul3', () => {
    const a = quatAxisAngle(AXIS_Y, 0.9);
    const m = mat3FromQuat(a);
    const r = rotationY(0.9);
    for (let i = 0; i < 9; i++) expect(close(m[i]!, r[i]!, 1e-6)).toBe(true);
    const b = quatFromMat3(rotationX(0.4));
    const v: Vec3 = [1, 2, 3];
    near3(quatRotate(quatMul(a, b), v), apply3(mul3(rotationY(0.9), rotationX(0.4)), v));
  });

  it('finds the shortest arc between two directions, antipodes included', () => {
    const from: Vec3 = [1, 0, 0];
    near3(quatRotate(quatBetween(from, [0, 0, 1]), from), [0, 0, 1]);
    near3(quatRotate(quatBetween(from, [-1, 0, 0]), from), [-1, 0, 0]);
    expect(quatAngle(quatBetween(from, [0, 1, 0]), [0, 0, 0, 1])).toBeCloseTo(Math.PI / 2, 5);
  });

  it('slerps between the ends the short way, and reads a twist about an axis', () => {
    const a = idleAt(0.2);
    const b = idleAt(1.4);
    expect(quatAngle(quatSlerp(a, b, 0), a)).toBeLessThan(1e-4);
    expect(quatAngle(quatSlerp(a, b, 1), b)).toBeLessThan(1e-4);
    expect(quatAngle(quatSlerp(a, b, 0.5), a)).toBeCloseTo(quatAngle(a, b) / 2, 4);
    expect(twistAngle(quatAxisAngle(AXIS_Y, 0.7), AXIS_Y)).toBeCloseTo(0.7, 6);
  });
});

describe('the globe turns to face a pin', () => {
  it('brings the pin straight at the viewer, the pole still leaning up', () => {
    const idle = idleAt(1.3);
    for (const [lat, lon] of [[40, -120], [-65, 33], [0, 179], [79, 0]] as const) {
      const pin = latLonToXyz(lat, lon);
      const q = faceOrientation(idle, { dir: pin, front: FACE_FRONT }, idle);
      near3(quatRotate(q, pin), FACE_FRONT, 1e-4);
      // North stays up on screen: the pole's screen direction leans the way the idle pole does.
      const pole = quatRotate(q, AXIS_Y);
      const idlePole = quatRotate(idle, AXIS_Y);
      const a = Math.atan2(pole[0], pole[1]);
      const b = Math.atan2(idlePole[0], idlePole[1]);
      expect(Math.abs(a - b)).toBeLessThan(1e-3);
    }
  });

  it('eases in 600 ms, holds, then rejoins the idle spin with the pole righted', () => {
    const f = new Facing();
    const t0 = 1000;
    const pin = latLonToXyz(-30, 140);
    f.update(idleAt(0), t0 - 16, false);
    f.request({ dir: pin, front: FACE_FRONT }, t0);
    const start = f.update(idleAt(0), t0, false);
    expect(quatAngle(start, idleAt(0))).toBeLessThan(1e-4);
    expect(f.doneAt).toBe(t0 + TURN_MS);
    // Halfway through an ease-in-out it is about halfway round.
    const end = faceOrientation(idleAt(0), { dir: pin, front: FACE_FRONT }, idleAt(0));
    const mid = f.update(idleAt(0.05), t0 + TURN_MS / 2, false);
    expect(quatAngle(mid, idleAt(0))).toBeCloseTo(quatAngle(end, idleAt(0)) / 2, 2);
    // Done, and held whatever the renderer's spin does meanwhile.
    const held = f.update(idleAt(0.4), t0 + TURN_MS + 1, false);
    near3(quatRotate(held, pin), FACE_FRONT, 1e-3);
    const later = f.update(idleAt(2.4), t0 + 9000, false);
    expect(quatAngle(held, later)).toBeLessThan(1e-6);
    // Released: it starts where it was, and ends on the idle spin (pole exactly the idle pole).
    f.request(null, t0 + 9000);
    const r0 = f.update(idleAt(2.4), t0 + 9000, false);
    expect(quatAngle(r0, held)).toBeLessThan(1e-4);
    const rest = f.update(idleAt(2.7), t0 + 9000 + RELEASE_MS + 1, false);
    near3(quatRotate(rest, AXIS_Y), quatRotate(idleAt(2.7), AXIS_Y), 1e-4);
    // And spins with the renderer from then on.
    const after = f.update(idleAt(2.9), t0 + 9000 + RELEASE_MS + 500, false);
    expect(quatAngle(after, rest)).toBeCloseTo(0.2, 3);
  });

  it('goes pin to pin from wherever it is, and cuts straight there with reduced motion', () => {
    const f = new Facing();
    const a = latLonToXyz(10, 20);
    const b = latLonToXyz(-50, -100);
    f.update(idleAt(0), 0, false);
    f.request({ dir: a, front: FACE_FRONT }, 0);
    f.update(idleAt(0), 0, false);
    f.update(idleAt(0), 300, false);
    f.request({ dir: b, front: FACE_FRONT }, 300);
    f.update(idleAt(0), 300, false);
    near3(quatRotate(f.update(idleAt(0), 300 + TURN_MS, false), b), FACE_FRONT, 1e-3);
    const g = new Facing();
    g.update(idleAt(0), 0, true);
    g.request({ dir: b, front: FACE_FRONT }, 0);
    near3(quatRotate(g.update(idleAt(0), 0, true), b), FACE_FRONT, 1e-3);
    expect(g.doneAt).toBe(0);
  });
});

describe('the moons', () => {
  it('are two to four, small, farther out than the icons, and fit the square window', () => {
    expect(MOON_SPECS.length).toBeGreaterThanOrEqual(2);
    expect(MOON_SPECS.length).toBeLessThanOrEqual(4);
    const incl = new Set(MOON_SPECS.map((m) => m.incl));
    expect(incl.size).toBe(MOON_SPECS.length);
    for (const m of MOON_SPECS) {
      expect(m.radius).toBeLessThan(0.2);
      expect(m.distance - m.radius).toBeGreaterThan(1.3);
      expect(moonExtent(m)).toBeLessThan(1 / GLOBE_R);
      // A lap takes most of a minute or more.
      expect((2 * Math.PI) / Math.abs(m.speed)).toBeGreaterThan(50_000);
    }
  });

  it('the link\'s two bodies (2026-12-05, docs/15) are held to the same window: the laptop the largest moon, the PC larger again', () => {
    // On the PC the laptop is one more moon, and the largest; on the laptop the PC is the globe beside the moon at the centre.
    for (const body of [LINK_MOON, LINK_GLOBE]) {
      // Whole in the square window from any side: the same limit the four moons are held to above.
      expect(moonExtent(body)).toBeLessThan(1 / GLOBE_R);
      // Clear of the centre's surface, with sky left over for the ribbon between the two.
      expect(body.distance - body.radius).toBeGreaterThan(1.05);
      // Slow: slower than any of the four.
      expect((2 * Math.PI) / Math.abs(body.speed)).toBeGreaterThan(50_000);
      for (const m of MOON_SPECS) {
        expect(body.radius).toBeGreaterThan(m.radius);
        expect(Math.abs(body.speed)).toBeLessThan(Math.abs(m.speed));
        expect(body.incl).not.toBe(m.incl);
      }
      // A MoonBody carries it, as it carries a moon: on its orbit, at its distance.
      const b = new MoonBody(body);
      b.update([0, 0, 0, 1], 1000, 1000, false, false);
      expect(Math.hypot(b.centre[0], b.centre[1], b.centre[2])).toBeCloseTo(body.distance, 5);
      expect(b.phase).toBeCloseTo(body.phase + body.speed * 1000, 9);
    }
    expect(LINK_MOON.radius).toBeCloseTo(0.2, 5);
    expect(LINK_GLOBE.radius).toBeGreaterThan(LINK_MOON.radius);
  });

  it('knows its own ids and nothing else', () => {
    expect(moonSpec('media')?.id).toBe('media');
    expect(moonSpec('nonsense')).toBeUndefined();
    expect(moonSpec(undefined)).toBeUndefined();
  });

  it('stops on its orbit while its item is focused, and turns that pin to the viewer', () => {
    const m = new MoonBody(MOON_SPECS[0]!);
    const g: Quat = [0, 0, 0, 1];
    m.update(g, 0, 0, false, false);
    m.update(g, 1000, 1000, false, false);
    const moved = m.phase;
    expect(moved).not.toBe(MOON_SPECS[0]!.phase);
    const pin = latLonToXyz(20, 60);
    m.facing.request({ dir: pin, front: FACE_FRONT }, 1000);
    m.update(g, 1000, 0, false, true);
    m.update(g, 1000 + TURN_MS + 1, TURN_MS + 1, false, true);
    expect(m.phase).toBe(moved);
    near3(quatRotate(m.orient, pin), FACE_FRONT, 1e-3);
  });

  it('is brought to the front left of the globe, clear of the centre', () => {
    expect(MOON_FRONT[0]).toBeLessThan(-0.4);
    expect(MOON_FRONT[2]).toBeGreaterThan(0.5);
  });
});

describe('trails', () => {
  it('are whole to 270°, fade over the next 50°, and cut cleanly with reduced motion', () => {
    expect(trailAlpha(0.1, false)).toBe(1);
    expect(trailAlpha(TRAIL_DEG * DEG, false)).toBe(1);
    expect(trailAlpha((TRAIL_DEG + TRAIL_FADE_DEG / 2) * DEG, false)).toBeCloseTo(0.5, 5);
    expect(trailAlpha((TRAIL_DEG + TRAIL_FADE_DEG) * DEG, false)).toBeCloseTo(0, 9);
    expect(trailAlpha((TRAIL_DEG + 1) * DEG, true)).toBe(0);
  });

  it('start short, grow with the path travelled, and hold at three quarters of the orbit', () => {
    const step = dashStep(1.4);
    const span = (born: number, now: number): number => {
      let lo = Infinity;
      let hi = -Infinity;
      trailDashes(now, born, step, false, (a0, a1) => { lo = Math.min(lo, a0); hi = Math.max(hi, a1); });
      return hi > lo ? hi - lo : 0;
    };
    expect(span(0, 0.05)).toBe(0);
    const short = span(0, 1);
    const longer = span(0, 3);
    expect(longer).toBeGreaterThan(short);
    expect(span(0, 30)).toBeLessThanOrEqual((TRAIL_DEG + TRAIL_FADE_DEG) * DEG + 1e-9);
    expect(span(0, 30)).toBeGreaterThan(TRAIL_DEG * DEG * 0.95);
    // Backwards orbits trail the other way.
    expect(Math.abs(span(0, -3) - longer)).toBeLessThan(step);
  });

  it('pins its dashes to the orbit, so they never crawl, and never draws before the start', () => {
    const step = dashStep(1.4);
    const dashes = (now: number): number[] => {
      const out: number[] = [];
      trailDashes(now, 2, step, false, (a0, a1) => { if (a1 - a0 > step * 0.49) out.push(a0); });
      return out;
    };
    const a = dashes(4);
    const b = dashes(4.03);
    const shared = a.filter((x) => b.some((y) => close(x, y, 1e-9)));
    expect(shared.length).toBeGreaterThan(a.length - 3);
    trailDashes(4, 2, step, false, (a0) => expect(a0).toBeGreaterThanOrEqual(2));
  });

  it('writes whole quads only, all on the orbit, thicker and brighter on the near side', () => {
    const out = new LightWriter(16);
    // An orbit tilted toward the viewer, so no part of it crosses the middle of the screen.
    const m = rotationX(0.6);
    const proj = { scale: 0.58, aspect: 1, width: 480, height: 480 };
    const n = pushTrail(out, proj, m, [0, 0, 0], 1.4, 0.9, 9, 0, false, ITEM_TRAIL_I);
    expect(n).toBeGreaterThan(20);
    expect(out.vertices).toBe(n * 6);
    const d = out.view();
    let maxI = 0;
    for (let i = 0; i < out.vertices; i++) {
      const x = d[i * 4]!;
      const y = d[i * 4 + 1]!;
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      // Every vertex sits out on the ring, none at the centre where an unwritten slot would.
      expect(Math.hypot(x, y)).toBeGreaterThan(0.1);
      expect(Math.hypot(x, y)).toBeLessThan(1.5);
      maxI = Math.max(maxI, d[i * 4 + 2]!);
    }
    expect(maxI).toBeGreaterThan(0.35);
    expect(maxI).toBeLessThanOrEqual(ITEM_TRAIL_I + 1e-6);
    // Nothing left over from a longer frame is drawn: reset means empty.
    out.reset();
    expect(out.vertices).toBe(0);
  });

  it("follows the same ellipse as wisps.ts's orbitAt", () => {
    const o = orbitFor(777);
    const t = 123456;
    const p = orbitAt(o, t, 1);
    const a = o.phase + o.speed * t;
    const local: Vec3 = [Math.cos(a) * o.radius, 0, Math.sin(a) * o.radius * o.squash];
    near3(apply3(o.tilt, local), p, 1e-9);
  });
});

describe('the globe hides what passes behind it', () => {
  it('hides a point straight behind, keeps one in front or beside', () => {
    expect(globeOcclusion(0, 0, -1.4)).toBeCloseTo(BEHIND_GHOST, 6);
    expect(globeOcclusion(0, 0, 1.4)).toBe(1);
    expect(globeOcclusion(1.5, 0, -0.5)).toBe(1);
    expect(globeOcclusion(0, 1.3, 0)).toBe(1);
    // Soft across the limb.
    const limb = globeOcclusion(1.25, 0, -1.2);
    expect(limb).toBeGreaterThan(BEHIND_GHOST);
    expect(limb).toBeLessThan(1);
  });

  it('reads near and far by depth', () => {
    expect(nearness(-1.5)).toBe(0);
    expect(nearness(1.5)).toBe(1);
    expect(nearness(0)).toBe(0.5);
  });
});

describe('tendrils and the pull', () => {
  it('swings an icon round the globe rather than through it', () => {
    const a: Vec3 = [0.1, 0.2, -1.45];
    const b: Vec3 = [0, 0, 1.3];
    near3(swingPoint(a, b, 0), a);
    near3(swingPoint(a, b, 1), b);
    for (let e = 0; e <= 1; e += 0.05) {
      const p = swingPoint(a, b, e);
      expect(Math.hypot(p[0], p[1], p[2])).toBeGreaterThan(1.25);
    }
  });

  it('runs from the pin to the item, out of the surface and round it', () => {
    const root = latLonToXyz(0, 0);
    const tip: Vec3 = [-1.2, 0.4, -0.6];
    const spine = tendrilSpine(root, tip, [0, 0, 0], 0, 1, 1);
    near3([spine[0]!, spine[1]!, spine[2]!], root, 1e-6);
    const e = TENDRIL_SEGMENTS * 3;
    near3([spine[e]!, spine[e + 1]!, spine[e + 2]!], tip, 1e-6);
    for (let s = 1; s < TENDRIL_SEGMENTS; s++) {
      expect(Math.hypot(spine[s * 3]!, spine[s * 3 + 1]!, spine[s * 3 + 2]!)).toBeGreaterThan(0.99);
    }
  });

  it('draws only as far as it has grown, as whole triangles', () => {
    const spine = tendrilSpine(latLonToXyz(10, 10), [0.8, 0.9, 0.9], [0, 0, 0], 0, 0, 0);
    const proj = { scale: 0.58, aspect: 1, width: 480, height: 480 };
    const none = new LightWriter(4);
    pushRibbon(none, proj, spine, 0, { i0: 1, i1: 0.7, w0: 2.6, w1: 1.3, pulse: -1 });
    expect(none.vertices).toBe(0);
    const half = new LightWriter(4);
    pushRibbon(half, proj, spine, 0.5, { i0: 1, i1: 0.7, w0: 2.6, w1: 1.3, pulse: 0.3 });
    const whole = new LightWriter(4);
    pushRibbon(whole, proj, spine, 1, { i0: 1, i1: 0.7, w0: 2.6, w1: 1.3, pulse: -1 });
    expect(half.vertices % 3).toBe(0);
    expect(whole.vertices).toBe(TENDRIL_SEGMENTS * 6);
    expect(half.vertices).toBeLessThan(whole.vertices);
  });

  it('roots on the pin as the bands deform it, and leaves it alone at rest', () => {
    const p = latLonToXyz(30, 40);
    near3(distortSurface(p, [0, 0, 0, 0, 0, 0, 0, 0], 0), p, 1e-12);
    const loud = distortSurface(p, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], 0.2);
    expect(Math.hypot(loud[0], loud[2])).toBeCloseTo(Math.hypot(p[0], p[2]) * 1.12, 6);
    expect(loud[1]).toBeCloseTo(p[1] * 1.032, 6);
  });
});

/* ────────────────────────── the orb (2026-11-11) ────────────────────────── */

describe('the orb on the globe', () => {
  const rot = mul3(rotationZ(0.12), mul3(rotationX(0.38), rotationY(0.8)));

  it('moves a pin along its normal first, then the bands push its latitude, as the shader does', () => {
    const p = latLonToXyz(30, 40);
    const bands = [0.2, 0.1, 0, -0.1, 0.3, 0, 0, 0.1];
    const zero: OrbDrive = { t: 0, fineT: 0, amp: 0, turb: 0, fine: 0, twist: 0, bias: 0, pull: 0, rim: 0, rimPower: 2.5 };
    near3(distortSurface(p, bands, 0.1, { drive: zero, rot }), distortSurface(p, bands, 0.1), 1e-12);
    const d: OrbDrive = { t: 5.2, fineT: 9, amp: 0.04, turb: 0.02, fine: 0.01, twist: 1.1, bias: 0.5, pull: 0.03, rim: 0.5, rimPower: 2.5 };
    const k = 1 + orbDisplacement(p, apply3(rot, p), d);
    const plain = distortSurface(p, bands, 0.1);
    near3(distortSurface(p, bands, 0.1, { drive: d, rot }), [plain[0] * k, plain[1] * k, plain[2] * k], 1e-12);
    expect(Math.abs(k - 1)).toBeGreaterThan(1e-4);
  });
});

describe('the shaders hold to what the code sets (no WebGL in a test)', () => {
  const source = readFileSync(resolve(__dirname, '../src/renderer/hologram/globe.ts'), 'utf8');
  const BUILTINS = new Set([
    'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'uvec2', 'uvec3', 'mat3', 'int', 'uint', 'float', 'bool', 'abs', 'asin', 'atan', 'clamp', 'cos', 'sin',
    'dot', 'cross', 'exp', 'floor', 'fract', 'length', 'max', 'min', 'mix', 'mod', 'normalize', 'pow', 'sign', 'smoothstep', 'sqrt', 'step',
    'texture', 'if', 'for', 'while', 'return', 'main'
  ]);
  const uniformsOf = (src: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of src.matchAll(/^\s*uniform\s+(\w+)\s+(\w+)(\[\d+\])?\s*;/gm)) out.set(m[2]!, m[1]! + (m[3] ?? ''));
    return out;
  };
  const varyings = (src: string, kw: 'in' | 'out'): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of src.matchAll(new RegExp(`^\\s*${kw}\\s+(\\w+)\\s+(\\w+)\\s*;`, 'gm'))) out.set(m[2]!, m[1]!);
    return out;
  };
  const balanced = (src: string): boolean => {
    for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']] as const) {
      let depth = 0;
      for (const ch of src) {
        if (ch === open) depth++;
        else if (ch === close && --depth < 0) return false;
      }
      if (depth !== 0) return false;
    }
    return true;
  };

  for (const [name, prog] of Object.entries(GLOBE_PROGRAMS)) {
    it(`${name}: GLSL ES 3.00, balanced, every uniform it looks up declared, every input a matching output`, () => {
      for (const src of [prog.vertex, prog.fragment]) {
        expect(src.startsWith('#version 300 es\n')).toBe(true);
        expect(balanced(src)).toBe(true);
        expect(src).not.toMatch(/blur/i);
        // Every template hole was filled.
        expect(src).not.toContain('${');
      }
      const vu = uniformsOf(prog.vertex);
      const fu = uniformsOf(prog.fragment);
      for (const u of prog.uniforms) {
        const inV = vu.get(u);
        const inF = fu.get(u);
        expect(inV ?? inF, `${name} looks up ${u}, which neither shader declares`).toBeDefined();
        if (inV && inF) expect(inV).toBe(inF);
      }
      // And nothing is declared that the program never looks up (it would never be set).
      for (const u of [...vu.keys(), ...fu.keys()]) expect(prog.uniforms as readonly string[]).toContain(u);
      const outs = varyings(prog.vertex, 'out');
      for (const [v, type] of varyings(prog.fragment, 'in')) expect(outs.get(v), `${name}: fragment input ${v}`).toBe(type);
      const attribs = varyings(prog.vertex, 'in');
      for (const a of prog.attribs) expect(attribs.has(a), `${name}: attribute ${a}`).toBe(true);
      // Every function called is a builtin or defined in the source, exactly once.
      for (const raw of [prog.vertex, prog.fragment]) {
        const src = raw.replace(/\/\/.*$/gm, '');
        const defined = new Map<string, number>();
        for (const m of src.matchAll(/^\s*(?:float|vec2|vec3|vec4|void)\s+(\w+)\s*\(/gm)) defined.set(m[1]!, (defined.get(m[1]!) ?? 0) + 1);
        for (const [fn, n] of defined) expect(n, `${name}: ${fn} defined ${n} times`).toBe(1);
        for (const m of src.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
          const fn = m[1]!;
          if (!BUILTINS.has(fn)) expect(defined.has(fn), `${name}: calls ${fn}, never defined`).toBe(true);
        }
      }
    });
  }

  it('every uniform globe.ts sets is one its program looks up, with the type the call implies', () => {
    // Every `p` that holds a program in globe.ts is the globe program.
    for (const m of source.matchAll(/const p = this\.(\w+);/g)) expect(m[1]).toBe('program');
    const TYPE: Record<string, RegExp> = {
      '1f': /^float$/, '2f': /^vec2$/, '3f': /^vec3$/, '4f': /^vec4$/, '1fv': /^float\[\d+\]$/, 'Matrix3fv': /^mat3$/, '1i': /^(int|sampler2D)$/
    };
    let calls = 0;
    for (const m of source.matchAll(/gl\.uniform(\w+)\((p|this\.disc|this\.program)\.uniforms\['(\w+)'\]/g)) {
      const method = m[1]!;
      const prog = m[2] === 'this.disc' ? GLOBE_PROGRAMS.disc : GLOBE_PROGRAMS.globe;
      const name = m[3]!;
      expect(prog.uniforms as readonly string[], `globe.ts sets ${name}`).toContain(name);
      const type = uniformsOf(prog.vertex).get(name) ?? uniformsOf(prog.fragment).get(name);
      expect(TYPE[method], `no type rule for uniform${method}`).toBeDefined();
      expect(type, `${name} via uniform${method}`).toMatch(TYPE[method]!);
      calls++;
    }
    expect(calls).toBeGreaterThan(40);
    // The orb's three are set with every upload.
    for (const u of ['uOrbA', 'uOrbB', 'uOrbRim']) expect(source).toMatch(new RegExp(`uniform\\w+\\(p\\.uniforms\\['${u}'\\]`));
  });

  it('the globe draws the orb: noise and displacement in its vertex shader, the rim in its fragment shader', () => {
    const { vertex, fragment } = GLOBE_PROGRAMS.globe;
    expect(vertex).toContain(GLSL_SIMPLEX3);
    expect(vertex).toContain(ORB_GLSL);
    expect(vertex).toContain('precision highp int;');
    expect(vertex).toMatch(/p \*= 1\.0 \+ orbDisplace\(aPos, nv\);/);
    expect(ORB_GLSL).toContain(`q * ${ORB_FIELD.lowFreq.toFixed(4)}`);
    expect(ORB_GLSL).toContain(`q * ${ORB_FIELD.midFreq.toFixed(4)}`);
    expect(ORB_GLSL).toContain(`n * ${ORB_FIELD.fineFreq.toFixed(4)}`);
    expect(fragment).toMatch(/pow\(limb, uOrbRim\.y\)/);
    // The moons, the wisps and the wireframe (uDistort 0) are neither displaced nor rimmed.
    expect(vertex).toMatch(/vRim = 0\.0;\s*\n\s*if \(uDistort > 0\.5\)/);
  });
});
