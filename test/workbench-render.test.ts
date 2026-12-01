import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HoloItem } from '../packages/shared/holo-scene.js';
import { HOLOGRAM_CONTROLS, describeControl, type HologramControl } from '../packages/shared/hologram-control.js';
import { controlTargets, resolveIntent, sayForControl, type IntentContext } from '../packages/shared/intent.js';
import { AGENT_METHODS, CHANNELS, EVENTS, HOLOGRAM_ALLOWED, REMOTE_METHODS, VISION_METHODS, VISION_SHARED, VOICE_METHODS, WORKBENCH_EVENTS, WORKBENCH_METHODS } from '../packages/shared/ipc.js';
import { angleBetweenDeg, cameraPose, createPose, projectPoint } from '../packages/shared/workbench-camera.js';
import { WB_CONTROL } from '../packages/shared/workbench-control.js';
import type { WorkbenchHand } from '../packages/shared/workbench-hands.js';
import { controlEffect } from '../src/renderer/hologram/controls.js';
import { latLonToXyz, quatAxisAngle, quatRotate } from '../src/renderer/hologram/gl.js';
import { GLOBE_PROGRAMS, ORB_GLSL, ORB_GLSL_CAM } from '../src/renderer/hologram/globe.js';
import { UPSCALE_PROGRAM } from '../src/renderer/hologram/post.js';
import { WorkbenchController } from '../src/renderer/hologram/workbench.js';
import { MARK, MARK_FLOATS, MarkWriter } from '../src/renderer/hologram/workbench-marks.js';
import { ARMED_ASKS, ARMED_DOES_NOT_ASK, ARMED_EXEMPT } from '../src/renderer/ui/armedConfirm.js';

/**
 * The Workbench in the renderer and at its edges (docs/14-WORKBENCH.md): what a test can hold
 * without a GPU. The picture itself is held elsewhere, by a captured comparison (docs/14 § Proof);
 * here it is the things that comparison rests on, and everything round the picture:
 *
 *   - the first globe program is still the fixed projection, and the camera lives in a second one;
 *   - the pass that draws a fraction to the canvas samples nothing and filters nothing;
 *   - the renderer still computes every number at rest by the expression it always did;
 *   - the marks are on the sphere; the controller takes every input through one door;
 *   - a sentence, the palette and a button reach the Workbench as a VIEW and nothing else;
 *   - the one new channel is the user's alone.
 */

const read = (file: string): string => readFileSync(file, 'utf8');
const globeSource = read('src/renderer/hologram/globe.ts');
const rendererSource = read('src/renderer/hologram/renderer.ts');

describe('two programs: the fixed eye untouched, the camera beside it', () => {
  it('the first program is still the projection the hologram has always had', () => {
    const { vertex, fragment } = GLOBE_PROGRAMS.globe;
    expect(vertex).toContain('float k = 1.0 / (1.0 - v.z * 0.22);');
    expect(vertex).toContain('gl_Position = vec4(xy, 0.0, 1.0);');
    expect(vertex).toContain('vec3 e = vec3(0.0, 0.0, 4.5454545);');
    expect(vertex).toContain(ORB_GLSL);
    for (const name of ['uViewProj', 'uEye', 'uCam', 'uInside', 'vHead']) {
      expect(vertex, name).not.toContain(name);
      expect(fragment, name).not.toContain(name);
    }
    expect(GLOBE_PROGRAMS.globe.uniforms).toContain('uScale');
    expect(GLOBE_PROGRAMS.globe.uniforms).toContain('uAspect');
  });

  it('the second projects through the view and projection matrix, and lets the GPU clip at the near plane', () => {
    const { vertex, fragment } = GLOBE_PROGRAMS.globeCam;
    expect(vertex).toContain('vec4 clip = uViewProj * vec4(v, 1.0);');
    expect(vertex).toContain('gl_Position = clip;');
    // No divide in the shader, no fixed perspective, no fixed eye in the orb.
    expect(vertex).not.toContain('* 0.22');
    expect(vertex).not.toContain('uScale');
    expect(vertex).not.toContain('uAspect');
    expect(ORB_GLSL_CAM).not.toContain('4.5454545');
    expect(ORB_GLSL_CAM).toContain('(uEye / uCam.y) - v');
    // The flip is the first thing done to the position, before the displacement samples it.
    const main = vertex.slice(vertex.indexOf('void main()'));
    expect(main.indexOf('p.x *= uCam.x;')).toBeGreaterThan(0);
    expect(main.indexOf('p.x *= uCam.x;')).toBeLessThan(main.indexOf('orbDisplace(q, nv)'));
    // The sphere's radius scales the world; points are sized by depth and capped; light fades up to the near plane.
    expect(vertex).toContain('vec3 v = (r + uOffset) * uCam.y;');
    expect(vertex).toMatch(/gl_PointSize = min\(uPointSize \* uCam\.w \/ max\(clip\.w, uCam\.z\), uPointSize \* 3\.0\);/);
    expect(vertex).toMatch(/vI = aWeight \* smoothstep\(uCam\.z, uCam\.z \* 6\.0, clip\.w\);/);
    // Inside, what is looked at is lit, and there is no limb to rim.
    expect(fragment).toContain('mix(0.35 + 0.65 * (vZ * 0.5 + 0.5), vHead, uInside)');
    expect(fragment).toContain('* (1.0 - uInside)');
    // A uniform read by both stages has one precision.
    expect(vertex).toContain('precision highp float;');
    expect(fragment).toContain('precision highp float;');
  });

  it('every camera uniform globe.ts sets is one the camera program looks up, with the type the call implies', () => {
    const uniformsOf = (src: string): Map<string, string> => new Map([...src.matchAll(/^\s*uniform\s+(\w+)\s+(\w+)(\[\d+\])?\s*;/gm)].map((m) => [m[2]!, m[1]! + (m[3] ?? '')]));
    const TYPE: Record<string, RegExp> = { '1f': /^float$/, '3f': /^vec3$/, '4f': /^vec4$/, Matrix4fv: /^mat4$/ };
    const prog = GLOBE_PROGRAMS.globeCam;
    const declared = new Map([...uniformsOf(prog.vertex), ...uniformsOf(prog.fragment)]);
    const set = [...globeSource.matchAll(/gl\.uniform(\w+)\(c\.uniforms\['(\w+)'\]/g)];
    expect(set.map((m) => m[2]).sort()).toEqual(['uCam', 'uEye', 'uInside', 'uViewProj']);
    for (const m of set) {
      expect(prog.uniforms as readonly string[]).toContain(m[2]);
      expect(declared.get(m[2]!), m[2]).toMatch(TYPE[m[1]!]!);
    }
    // `c` is the camera program and nothing else; `p` is still always `this.program`.
    for (const m of globeSource.matchAll(/const c = this\.(\w+);/g)) expect(m[1]).toBe('camera');
    // The camera's five, and the fixed program's two it has no use for.
    const camOnly = prog.uniforms.filter((u) => !(GLOBE_PROGRAMS.globe.uniforms as readonly string[]).includes(u));
    expect([...camOnly].sort()).toEqual(['uCam', 'uEye', 'uInside', 'uViewProj']);
    expect(GLOBE_PROGRAMS.globe.uniforms.filter((u) => !(prog.uniforms as readonly string[]).includes(u))).toEqual(['uScale', 'uAspect']);
  });

  it('the camera program is chosen only while a camera is set, and a shader that fails is a reason, not a crash', () => {
    expect(globeSource).toContain('this.program = cam && this.camera ? this.camera : this.fixed;');
    expect(globeSource).toMatch(/try \{\s*camera = createProgram\(gl, P\.globeCam\.vertex/);
    expect(globeSource).toContain('cameraError = (err as Error).message;');
    expect(rendererSource).toContain('if (globe.cameraError) workbench.unavailable =');
    // A model at the centre is placed on the canvas: always the fixed program.
    expect(globeSource).toMatch(/useModel\(u: GlobeUniforms\): void \{[^}]*this\.program = this\.fixed;/);
  });
});

describe('at a fraction: whole blocks, no filter', () => {
  it('the upscale pass fetches one texel by integer division and does nothing else', () => {
    const { fragment } = UPSCALE_PROGRAM;
    expect(fragment).toContain('o = texelFetch(uTex, ivec2(gl_FragCoord.xy) / uN, 0);');
    expect(fragment).toContain('uniform int uN;');
    for (const banned of ['texture(', 'mix(', 'fract(', 'smoothstep(', 'blur', 'vUv']) expect(fragment, banned).not.toContain(banned);
  });

  it('the renderer renders both passes at the fraction, draws the overlay at the canvas, and skips the third pass at 1', () => {
    expect(rendererSource).toContain('const w = fraction > 1 ? Math.ceil(cw / fraction) : cw;');
    expect(rendererSource).toContain('const h = fraction > 1 ? Math.ceil(ch / fraction) : ch;');
    expect(rendererSource).toContain('gl.bindFramebuffer(gl.FRAMEBUFFER, fraction > 1 && low ? low.framebuffer : null);');
    expect(rendererSource).toMatch(/if \(fraction > 1 && low\) \{[\s\S]*?gl\.viewport\(0, 0, cw, ch\);\s*upscale\.draw\(low\.texture, fraction\);/);
    expect(rendererSource).toMatch(/scene\.draw\(\{\s*rot, scale: fraction > 1 \? globeScale\(cw, ch\) : scale, aspect: fraction > 1 \? cw \/ ch : aspect, width: cw, height: ch/);
  });
});

describe('at rest outside the renderer computes what it always did', () => {
  it('every changed expression reduces to the old one when the Workbench is not engaged', () => {
    // The idle spin, the post pass's radius, the HUD's scale and alpha: the old operand, in the old order.
    expect(rendererSource).toContain('angle += dt * 0.00022 * (engaged ? speed * (1 - pose.enter) : speed);');
    expect(rendererSource).toContain('radius: (engaged ? pose.disc : scale) * h * 0.5 * rf.radius * (1 + 0.12 * drive.mean),');
    expect(rendererSource).toContain('const hudScale = engaged ? Math.min(pose.disc, scale * 2) : scale;');
    expect(rendererSource).toContain('const orbit = engaged ? pose.orbitFade : 1;');
    expect(rendererSource).toContain('globe.setCamera(engaged ? pose : null, workbench.sim.state, workbench.sim.quatOffset);');
    expect(rendererSource).toContain('cam: engaged ? pose : null, fade: orbit');
    // The marks and the ray are the Workbench's alone. Since 2026-11-30 the ray is resolved ONCE a frame for every
    // layer (the world's items and its lattice when the world is on the sphere, else the scene's own pins), and the
    // marks are drawn in three layers (workbench-marks.ts): each of the three behind the same guard.
    expect(rendererSource).toMatch(/if \(engaged\) \{[^}]*workbench\.resolve\(globe\.orientation, worldOn \? world\.items\(\) : scene\.items\(\), worldOn \? world : null\);[^}]*globe\.setMarks/);
    expect(rendererSource.match(/workbench\.resolve\(/g)?.length).toBe(1);
    expect(rendererSource.match(/globe\.drawMarks\(/g)?.length).toBe(3);
    expect(rendererSource.match(/if \(engaged\) globe\.drawMarks\(/g)?.length).toBe(3);
    expect(rendererSource).toContain('if (engaged) globe.drawMarks(0, marks.cutA);');
    expect(rendererSource).toContain('if (engaged) globe.drawMarks(marks.cutA, marks.cutB);');
    expect(rendererSource).toContain('if (engaged) globe.drawMarks(marks.cutB, marks.n);');
    // ...and the globe draws none without a camera, whoever asks.
    expect(read('src/renderer/hologram/globe.ts')).toMatch(/drawMarks\(from: number, to: number\): void \{\s*if \(!this\.cam\) return;/);
  });

  it('the loop still stops when the window is hidden, and a manual caller draws only when it asks', () => {
    expect(rendererSource).toContain("if (document.hidden) { paused = true; raf = 0; lastT = 0; return; }");
    expect(rendererSource).toContain('if (!manual) raf = requestAnimationFrame(frame);');
    expect(rendererSource).toContain('renderFrame(t) { draw(t); }');
    // Waiting for the GPU is for measuring: one read-back per pass in `measure`, or one at the end of the frame
    // in `measure: 'frame'` (2026-11-30), and never otherwise. Both are options only a probe passes.
    expect(rendererSource.match(/gl\.readPixels\(/g)?.length).toBe(1);
    expect(rendererSource).toContain('if (measure || (measureFrame && slot === 4)) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, onePixel);');
    expect(rendererSource).toContain('const measure = options.measure === true;');
    expect(rendererSource).toContain("const measureFrame = options.measure === 'frame';");
  });
});

describe('the marks are light on the sphere', () => {
  const pairs = (m: MarkWriter): [number[], number[]][] => {
    const out: [number[], number[]][] = [];
    for (let i = 0; i + 8 <= m.n; i += 8) out.push([[...m.data.subarray(i, i + 4)], [...m.data.subarray(i + 4, i + 8)]]);
    return out;
  };
  const latLonOf = (v: number[]): [number, number] => [(Math.asin(v[1]!) * 180) / Math.PI, (Math.atan2(v[0]!, v[2]!) * 180) / Math.PI];

  it('a ring is a closed loop of unit vectors, each its radius from the centre', () => {
    const m = new MarkWriter();
    m.ring(34, -118, MARK.hoverDeg, 0.9, 24);
    expect(m.vertices).toBe(48);
    const segs = pairs(m);
    for (const [a, b] of segs) {
      for (const v of [a, b]) {
        expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeCloseTo(1, 5);
        expect(angleBetweenDeg(34, -118, ...latLonOf(v))).toBeCloseTo(MARK.hoverDeg, 3);
        expect(v[3]).toBeCloseTo(0.9, 6);
      }
    }
    // Each segment starts where the last one ended, and the last ends where the first began.
    for (let i = 1; i < segs.length; i++) expect(segs[i]![0].slice(0, 3)).toEqual(segs[i - 1]![1].slice(0, 3));
    for (let k = 0; k < 3; k++) expect(segs[segs.length - 1]![1][k]).toBeCloseTo(segs[0]![0][k]!, 5);
    // At a pole too.
    m.reset();
    m.ring(90, 0, 2, 1);
    for (const [a] of pairs(m)) expect(angleBetweenDeg(90, 0, ...latLonOf(a))).toBeCloseTo(2, 3);
  });

  it('a cell is four edges along its own latitudes and longitudes', () => {
    const m = new MarkWriter();
    m.cell(15, 30, 15, 0.5);
    expect(m.vertices).toBe((6 + 6 + 4 + 4) * 2);
    for (const [a, b] of pairs(m)) {
      for (const v of [a, b]) {
        const [lat, lon] = latLonOf(v);
        const onEdge = [15, 30].some((x) => Math.abs(lat - x) < 1e-3) || [30, 45].some((x) => Math.abs(lon - x) < 1e-3);
        expect(onEdge, `${lat}, ${lon}`).toBe(true);
        expect(lat).toBeGreaterThan(15 - 1e-3);
        expect(lat).toBeLessThan(30 + 1e-3);
      }
    }
  });

  it('the context ring opens out in arcs with gaps, and is nothing while closed', () => {
    const m = new MarkWriter();
    m.context(0, 0, 0, 1);
    expect(m.n).toBe(0);
    m.context(0, 0, 0.5, 1);
    const half = pairs(m);
    expect(half.length).toBe(MARK.contextArcs * 4);
    const rHalf = angleBetweenDeg(0, 0, ...latLonOf(half[0]![0]));
    m.reset();
    m.context(0, 0, 1, 1);
    const rFull = angleBetweenDeg(0, 0, ...latLonOf(pairs(m)[0]![0]));
    expect(rHalf).toBeGreaterThan(MARK.contextFromDeg);
    expect(rFull).toBeCloseTo(MARK.contextToDeg, 3);
    expect(rFull).toBeGreaterThan(rHalf);
    // Gaps: consecutive arcs do not touch.
    const segs = pairs(m);
    expect(segs[3]![1].slice(0, 3)).not.toEqual(segs[4]![0].slice(0, 3));
  });

  it('never writes past its array, and always whole segments', () => {
    const m = new MarkWriter(new Float32Array(8 * 5));
    for (let i = 0; i < 10; i++) m.ring(i * 7, i * 31, 3, 1, 24);
    expect(m.n).toBeLessThanOrEqual(40);
    expect(m.n % 8).toBe(0);
    expect(new MarkWriter().data.length).toBe(MARK_FLOATS);
  });
});

describe('the controller: one door for every input', () => {
  const ITEMS: HoloItem[] = [
    { id: 'c:/dev/a.ts', path: 'C:/dev/a.ts', name: 'a.ts', kind: 'code', lat: 10, lon: 20, priority: 1, lastSeen: 0 },
    { id: 'c:/dev/b.md', path: 'C:/dev/b.md', name: 'b.md', kind: 'doc', lat: -30, lon: 100, priority: 1, lastSeen: 0 },
    { id: 'c:/dev/out/x.jar', path: 'C:/dev/out/x.jar', name: 'x.jar', kind: 'other', lat: 10, lon: 20, priority: 1, lastSeen: 0, moon: 'build' }
  ];
  /** The globe's orientation that puts item 0, as drawn inside, a little off the middle of the far wall. */
  const Q = quatAxisAngle([0, 1, 0], Math.PI + 0.25);

  function inside(): WorkbenchController {
    const wb = new WorkbenchController();
    wb.setCanvas(1920, 1080);
    expect(wb.step(16, 16 / 9)).toBe(false);
    expect(wb.enter(0)).toEqual({ ok: true });
    for (let i = 0; i < 200; i++) wb.step(1000 / 60, 16 / 9);
    wb.resolve(Q, ITEMS);
    return wb;
  }
  const ndcOf = (wb: WorkbenchController, item: HoloItem): [number, number] => {
    const b = latLonToXyz(item.lat, item.lon);
    const w = quatRotate(Q, [b[0] * wb.pose.mirror, b[1], b[2]]);
    const out = new Float64Array(3);
    projectPoint(wb.pose, w[0] * wb.pose.sphere, w[1] * wb.pose.sphere, w[2] * wb.pose.sphere, out);
    return [out[0]!, out[1]!];
  };

  it('at rest it does not have the camera, and the picture is rendered at the canvas size', () => {
    const wb = new WorkbenchController();
    wb.setCanvas(480, 480);
    for (let i = 0; i < 10; i++) expect(wb.step(1000 / 60, 1)).toBe(false);
    wb.resolve([0, 0, 0, 1], ITEMS);
    expect(wb.marks.n).toBe(0);
    expect(wb.fraction).toBe(1);
    // The fraction is the Workbench layout's, clamped; without the layout it is 1 whatever was asked.
    wb.setLayout(false, 3);
    expect(wb.fraction).toBe(1);
    wb.setLayout(true, 3);
    expect(wb.fraction).toBe(3);
    wb.setLayout(true, 99);
    expect(wb.fraction).toBe(4);
    expect(wb.readout()).toMatchObject({ rest: 'outside', hit: false, hover: null, selected: null, context: false });
  });

  it('refuses to go inside when the canvas is too small or the shader failed, and says which', () => {
    const small = new WorkbenchController();
    small.setCanvas(330, 330);
    const r = small.enter(0);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(`NEEDS ${WB_CONTROL.minSide}`);
    small.act({ kind: 'enter', t: 0 });
    expect(small.step(1000 / 60, 1)).toBe(false);
    const broken = new WorkbenchController();
    broken.setCanvas(1920, 1080);
    broken.unavailable = "THE WORKBENCH'S SHADER DID NOT COMPILE — x";
    expect(broken.enter(0)).toEqual({ ok: false, reason: "THE WORKBENCH'S SHADER DID NOT COMPILE — x" });
    expect(broken.step(1000 / 60, 16 / 9)).toBe(false);
    expect(broken.readout().unavailable).toMatch(/SHADER/);
  });

  it('inside: the ray finds a pin, a select chooses it, the ring opens on it, and the marks are drawn for each', () => {
    const wb = inside();
    expect(wb.readout().rest).toBe('inside');
    // With no pointer the ray is the middle of the view.
    expect(wb.readout().hit).toBe(true);
    const reticleOnly = wb.marks.n;
    expect(reticleOnly).toBeGreaterThan(0);
    const [x, y] = ndcOf(wb, ITEMS[0]!);
    wb.act({ kind: 'point', x, y, t: 1 });
    expect(wb.readout().hover?.id).toBe('c:/dev/a.ts');
    // The marks are sprung now (workbench-motion.ts): the pin's ring and the cell swell over the next frames, as the loop runs.
    for (let i = 0; i < 30; i++) { wb.step(1000 / 60, 16 / 9); wb.resolve(Q, ITEMS); }
    const withHover = wb.marks.n;
    expect(withHover).toBeGreaterThan(reticleOnly);
    wb.act({ kind: 'select', t: 2 });
    expect(wb.readout().selected?.id).toBe('c:/dev/a.ts');
    wb.act({ kind: 'context', t: 3 });
    expect(wb.readout().context).toBe(true);
    for (let i = 0; i < 60; i++) wb.step(1000 / 60, 16 / 9);
    wb.resolve(Q, ITEMS);
    expect(wb.sim.context).toBe(1);
    expect(wb.marks.n).toBeGreaterThan(withHover);
    // The item on a moon at the same coordinate is never what the ray finds.
    expect(wb.readout().hover?.moon).toBeUndefined();
    // On empty map a select clears, and the ring with it.
    wb.act({ kind: 'point', x: -0.6, y: 0.6, t: 4 });
    wb.act({ kind: 'select', t: 5 });
    expect(wb.readout()).toMatchObject({ selected: null, context: false });
  });

  it('a key turning the globe puts the ray back in the middle of the view', () => {
    const wb = inside();
    wb.act({ kind: 'point', x: 0.4, y: 0.3, t: 1 });
    expect(wb.sim.pointing).toBe(true);
    wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.2, pitch: 0, t: 2 });
    expect(wb.sim.pointing).toBe(false);
    expect(wb.sim.spin).toBeGreaterThan(0);
  });

  it('leaving takes it back to rest, exactly, and the camera is given up', () => {
    const wb = inside();
    wb.act({ kind: 'rotate', phase: 'nudge', yaw: 1, pitch: 0.4, t: 1 });
    wb.leave(2);
    let engaged = true;
    for (let i = 0; i < 400; i++) engaged = wb.step(1000 / 60, 16 / 9);
    expect(engaged).toBe(false);
    expect(wb.readout().rest).toBe('outside');
  });

  it('live hands: a sample in, the same actions out; outside the globe hands do nothing here', () => {
    // The vocabulary of 2026-11-30 (packages/shared/workbench-hands.ts): open is the ray, two fingers held and moved is the drag.
    const reading = (pose: 'open' | 'point2'): WorkbenchHand['reading'] => ({
      pose, confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.12, pointing: null,
      curl: pose === 'open' ? { index: 0.05, middle: 0.05, ring: 0.05, little: 0.05 } : { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }
    });
    const palm = (x: number, pose: 'open' | 'point2' = 'open'): WorkbenchHand[] => [{ id: 1, side: 'right', palm: [x, 0, 0], normal: [0, 0, -1], conf: 0.95, reading: reading(pose) }];
    let seq = 0;
    const feed = (wb: WorkbenchController, from: number, ms: number, at: (elapsed: number) => WorkbenchHand[]): number => {
      for (let t = 0; t < ms; t += 16) wb.hand({ t: from + t, seq: seq++, frame: 'desk', presence: true, hands: at(t), pipelineMs: 2 });
      return from + ms;
    };
    const wb = inside();
    let t = feed(wb, 1000, 400, () => palm(0.1));
    expect(wb.sim.pointing).toBe(true);
    // The ray appears where the hand is in its box: 0.1 m of 0.3.
    expect(wb.sim.pointX).toBeCloseTo(1 / 3, 6);
    expect(wb.readout().hands).toMatchObject({ phase: 'pointing' });
    // Two fingers, held, then carried: the globe is in the hand and turns.
    t = feed(wb, t, 200, () => palm(0.1, 'point2'));
    expect(wb.sim.grabbed).toBe(false);
    t = feed(wb, t, 300, (ms) => palm(0.1 + ms * 0.0003, 'point2'));
    expect(wb.sim.grabbed).toBe(true);
    expect(wb.readout().hands.phase).toBe('dragging');
    // Let go of the pose while still moving: released, and thrown.
    t = feed(wb, t, 100, (ms) => palm(0.19 + ms * 0.0003));
    expect(wb.sim.grabbed).toBe(false);
    wb.step(1000 / 60, 16 / 9);
    expect(wb.sim.spin).toBeGreaterThan(0);
    // What the hand measured reached the animation engine: the ray is a hand's, and the release kicked.
    expect(wb.motion.input.hand).toBe(true);
    // Outside (not going in), the same stream moves nothing.
    const out = new WorkbenchController();
    out.setCanvas(1920, 1080);
    feed(out, 1000, 600, () => palm(0.1));
    expect(out.sim.pointing).toBe(false);
    expect(out.step(16, 16 / 9)).toBe(false);
  });
});

describe('a sentence, the palette and a button: a view, and nothing else', () => {
  const ctx: IntentContext = { boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice' };
  const workbench = (phrase: string): boolean | null => {
    const out = resolveIntent(phrase, ctx);
    return out.kind === 'hologram' && out.control.op === 'workbench' ? out.control.on : null;
  };

  it('goes inside on the words for it', () => {
    for (const phrase of [
      'workbench', 'Jarvis, workbench', 'the workbench', 'workbench mode', 'open the workbench', 'enter the workbench', 'go to the workbench', 'show me the workbench',
      'enter the globe', 'go inside', 'Jarvis, go inside the globe', 'go into the globe', 'step inside', 'step into the sphere', 'take me inside', 'inside',
      'go in', 'get inside the orb', 'dive into the globe', 'let\'s go inside'
    ]) expect(workbench(phrase), phrase).toBe(true);
  });

  it('comes back out on the words for that', () => {
    for (const phrase of [
      'leave the globe', 'step out', 'outside', 'Jarvis, step out', 'exit the globe', 'leave the workbench', 'close the workbench', 'get out of the globe',
      'step out of the globe', 'come out', 'go outside', 'come back out', 'back outside', 'take me out', 'exit workbench mode'
    ]) expect(workbench(phrase), phrase).toBe(false);
  });

  it('leaves the neighbours alone: the MATRIX, closing the window, going back, and ordinary sentences', () => {
    const matrix = resolveIntent('enter the matrix', ctx);
    expect(matrix.kind === 'view' && matrix.action.type === 'matrix').toBe(true);
    expect(resolveIntent('leave the matrix', ctx).kind).toBe('view');
    const close = resolveIntent('close', ctx);
    expect(close.kind === 'hologram' && close.control.op).toBe('close');
    const back = resolveIntent('go back', ctx);
    expect(back.kind === 'hologram' && back.control.op).toBe('panel');
    for (const phrase of ['what is inside the box', 'it is cold outside', 'open the workbench folder', 'think outside the box', 'go inside the house', 'the globe is spinning', 'step out of line', 'enter', 'leave']) {
      expect(workbench(phrase), phrase).toBeNull();
    }
  });

  it('is a control of the JARVIS window with an id, a caption and a line, and its effect names no channel', () => {
    expect(HOLOGRAM_CONTROLS).toContain('btn-workbench');
    for (const on of [true, false]) {
      const control: HologramControl = { op: 'workbench', on };
      expect(controlTargets(control)).toEqual(['btn-workbench']);
      expect(controlEffect(control)).toEqual({ kind: 'workbench', on });
      expect(describeControl(control)).toBe(on ? 'GOING INSIDE' : 'COMING BACK OUT');
      expect(sayForControl(control)).toBe(on ? 'Going inside.' : 'Stepping out.');
    }
    // The window carries the button, and the palette offers both directions through the same control.
    const app = read('src/renderer/ui/HologramApp.tsx');
    expect(app).toContain('data-control="btn-workbench"');
    const palette = read('src/renderer/ui/CommandPalette.tsx');
    expect(palette).toContain("id: on ? 'act.workbench.enter' : 'act.workbench.leave'");
    expect(palette).toContain("window.skynet['hologram:control']({ op: 'workbench', on })");
  });

  it('Escape is the stop first and the way out second; the gesture indicator is never taken off the page', () => {
    const app = read('src/renderer/ui/HologramApp.tsx');
    const escape = app.slice(app.indexOf("if (event.key !== 'Escape') return;"));
    // RESTATED 2026-11-30 (wave 3): the stop is still first, always. What follows it is the Workbench's own `escape`
    // (useWorkbench.ts), which closes an open options ring and otherwise IS the way out: `comeOut`, as before.
    expect(escape).toContain('try { halt(); } finally { benchEscape(); }');
    expect(app).toContain('escape: benchEscape');
    const page = read('src/renderer/hologram/useWorkbench.ts');
    const way = page.slice(page.indexOf('const escape = useCallback('), page.indexOf('const said = useCallback('));
    expect(way).toMatch(/r\.workbench\.escape\(performance\.now\(\)\)\) return;\s*comeOut\(\);/);
    // The ring's own keys never take Escape for themselves: it reaches the stop.
    expect(read('src/renderer/hologram/workbench.ts')).toContain("if (!this.ring.isOpen || e.key === 'Escape') return false;");
    // The indicator's row is mounted whatever the Workbench is doing, and the stylesheet lifts it over the canvas.
    expect(app).toMatch(/<GestureRow compact=\{frame\.nav\.rows === 2\} \/>/);
    expect(app).not.toMatch(/bench\.on \? null : <GestureRow/);
    const css = read('src/renderer/ui/hologram.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.holo-root\.workbench \.holo-gest,\s*\.holo-root\.workbench \.holo-turn \{ z-index: 1; \}/);
    expect(css).toMatch(/\.holo-root\.workbench \.holo-canvas \{[^}]*position: fixed;[^}]*width: 100vw;[^}]*height: 100vh;/);
    // Nothing of the Workbench's chrome moves, fades or scales.
    for (const rule of css.matchAll(/([^{}]*(?:\.workbench|\.holo-bench)[^{}]*)\{([^{}]*)\}/g)) expect(rule[2], rule[1]).not.toMatch(/\b(?:transition|animation|transform|filter|opacity)\b/);
  });
});

describe('the Workbench\'s channels are the JARVIS window\'s alone', () => {
  /*
   * REWRITTEN 2026-11-30 (wave 3). This test used to hold "one channel, the layout, and two events".
   * The truth changed, and is stated whole here and not dodged by a name: what the JARVIS window may
   * ASK main for on the Workbench's behalf is exactly three channels, named `hologram:*` like its
   * others; what main SENDS for the Workbench is exactly four events, named `workbench:*`. Who may
   * call and who is sent to is held in test/workbench-seam.test.ts and test/workbench-feed.test.ts.
   */
  it('hologram:setWorkbench, hologram:deed, hologram:tick: that window may call them; an agent, a phone, the capture and vision windows may not', () => {
    expect([...WORKBENCH_METHODS]).toEqual(['hologram:setWorkbench', 'hologram:deed', 'hologram:tick']);
    for (const channel of WORKBENCH_METHODS) {
      expect(CHANNELS).toContain(channel);
      expect(HOLOGRAM_ALLOWED as readonly string[]).toContain(channel);
      for (const list of [AGENT_METHODS, REMOTE_METHODS, VOICE_METHODS, VISION_METHODS, VISION_SHARED] as readonly (readonly string[])[]) expect(list, channel).not.toContain(channel);
    }
    // No channel is named for the Workbench besides the layout, and none is a `workbench:*`: those are events.
    expect((CHANNELS as readonly string[]).filter((c) => /workbench/i.test(c))).toEqual(['hologram:setWorkbench']);
    // Four events, pushed to the JARVIS window alone, which nothing can ask for (test/workbench-feed.test.ts).
    expect([...WORKBENCH_EVENTS]).toEqual(['workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents']);
    expect((EVENTS as readonly string[]).filter((e) => /workbench/i.test(e))).toEqual([...WORKBENCH_EVENTS]);
  });

  it('is decided in the armed-hands policy as a view: it asks nothing and grants nothing', () => {
    expect((ARMED_EXEMPT as Record<string, string>)['hologram:setWorkbench']).toMatch(/^view: /);
    expect(ARMED_ASKS as Record<string, string>).not.toHaveProperty('hologram:setWorkbench');
    expect(ARMED_DOES_NOT_ASK as Record<string, string>).not.toHaveProperty('hologram:setWorkbench');
  });

  it('main lays out the window and writes two view preferences, the display and the sound; it never assumes the primary display for the Workbench', () => {
    const main = read('src/main/services/hologram-window.ts');
    const block = main.slice(main.indexOf('WORKBENCH layout (2026-11-30, docs/14-WORKBENCH.md) ──'), main.indexOf('the public surface'));
    expect(block).toContain('pickWorkbenchDisplay(readWorkbenchSettings(getSettings().hologram.workbench).display, all, win.getBounds())');
    // The only mention of the primary display is where the window goes BACK to when its own place has gone.
    expect(block.match(/getPrimaryDisplay/g)?.length).toBe(1);
    expect(block).toMatch(/restoreBounds\(was\.before, workbenchDisplays\(\), screen\.getPrimaryDisplay\(\)\.workArea, MARGIN\)/);
    // A display that goes away: the window is put back and the page is told to come out.
    expect(block).toContain("screen.on('display-removed', check);");
    expect(block).toMatch(/WAS DISCONNECTED — THE WORKBENCH CLOSED, BACK IN THE WINDOW/);
    expect(block).toContain("sendToHologram('hologram:control', { op: 'workbench', on: false } satisfies HologramControl);");
    // It writes the display and (2026-11-30) the sound, and nothing else; a smoke capture writes nothing at all.
    expect(block.match(/write\w+\(/g)).toEqual(['writeWorkbenchDisplay(', 'writeWorkbenchSound(']);
    expect(block).toContain('smoke ? { ok: true } : writeWorkbenchDisplay(display)');
    expect(block).toContain('smoke ? { ok: true } : writeWorkbenchSound({');
    // The window is entered or left only for a request that asks for the layout: a sound or an `inside` alone moves nothing.
    expect(block).toMatch(/if \(workbenchRequestLaysOut\(want\)\) \{\s+const on = want\.on \?\? workbench !== null;\s+if \(on\) enterWorkbench\(\);\s+else leaveWorkbench\(\);\s+\}/);
    expect(block.match(/enterWorkbench\(\);/g)).toHaveLength(1);
    expect(block.match(/leaveWorkbench\(\);/g)).toHaveLength(1);
  });
});
