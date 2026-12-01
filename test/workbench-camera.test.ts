import { describe, expect, it } from 'vitest';
import {
  WB_CAMERA, WB_DEPTH, WB_GLOBE_R, WB_OUTSIDE_EYE_Z, angleBetweenDeg, arcballDelta, cameraPose, clampRadius, createPose, latLonInto, mat4LookAt,
  mat4Mul, mat4Perspective, pointerRay, projectPoint, quatAngleOf, quatAxisAngleInto, quatBetweenInto, quatIdentity, quatIsIdentity, quatMulInto,
  quatRotateInto, quatSlerpInto, sphereHit, worldToLatLon
} from '../packages/shared/workbench-camera.js';
import { ORB_EYE_Z } from '../packages/shared/orb.js';
import { DEPTH, GLOBE_R, globeScale, latLonToXyz, project, quatAxisAngle, quatBetween, quatMul, quatRotate, quatSlerp, type Quat } from '../src/renderer/hologram/gl.js';

/**
 * The Workbench's camera (docs/14-WORKBENCH.md § The camera; packages/shared/workbench-camera.ts).
 *
 * What is held here: that OUTSIDE is the projection the hologram has always had, to the last
 * figure; that the matrices are a real view and projection; that the rig goes in through the
 * surface with the field of view widening and flips longitude exactly as the eye crosses; that
 * the ray, the arcball and the map under the ray agree with the projection they are the inverse of;
 * and that the flip really does keep east on the right.
 */

const A = new Float64Array(3);
const B = new Float64Array(3);
const Q = new Float64Array(4);
const LL = new Float64Array(2);

describe('the camera at rest outside is the projection the hologram has always had', () => {
  it('shares its constants with the renderer and the orb', () => {
    expect(WB_DEPTH).toBe(DEPTH);
    expect(WB_GLOBE_R).toBe(GLOBE_R);
    expect(WB_OUTSIDE_EYE_Z).toBe(1 / DEPTH);
    expect(WB_OUTSIDE_EYE_Z).toBeCloseTo(ORB_EYE_Z, 12);
  });

  it('projects every point where gl.ts project() puts it, at any canvas shape', () => {
    for (const [w, h] of [[480, 480], [1920, 1080], [720, 1280], [640, 900]] as const) {
      const pose = cameraPose(0, 1, w / h, createPose());
      const scale = globeScale(w, h);
      expect(pose.eye[2]).toBe(WB_OUTSIDE_EYE_Z);
      expect(pose.inside).toBe(false);
      expect(pose.mirror).toBe(1);
      expect(pose.sphere).toBe(1);
      expect(pose.orbitFade).toBe(1);
      expect(pose.insideMix).toBe(0);
      // The point-size factor is the old `k` at z = 0, and the glass disc is the old radius.
      expect(pose.pointK).toBeCloseTo(WB_OUTSIDE_EYE_Z, 12);
      expect(pose.disc).toBeCloseTo(scale, 12);
      for (let i = 0; i < 200; i++) {
        const x = Math.sin(i * 1.3) * 1.8, y = Math.cos(i * 0.7) * 1.8, z = Math.sin(i * 2.1) * 1.8;
        const old = project([x, y, z], scale, w / h);
        expect(projectPoint(pose, x, y, z, A)).toBe(true);
        expect(A[0]).toBeCloseTo(old[0], 6);
        expect(A[1]).toBeCloseTo(old[1], 6);
        // w is the distance down the view axis, and the old k is eye / w.
        expect(WB_OUTSIDE_EYE_Z / A[2]!).toBeCloseTo(1 / (1 - z * DEPTH), 6);
      }
    }
  });
});

describe('a real view and projection matrix', () => {
  it('look-at puts the eye at the origin looking down -z, and the perspective divides by depth', () => {
    const eye = new Float64Array([1, 2, 5]);
    const view = mat4LookAt(eye, 1, 2, 0, 0, 1, 0, new Float32Array(16));
    const proj = mat4Perspective(2, 3, 0.05, new Float32Array(16));
    const vp = mat4Mul(proj, view, new Float32Array(16));
    const at = (x: number, y: number, z: number): number[] => [0, 1, 2, 3].map((r) => vp[r]! * x + vp[4 + r]! * y + vp[8 + r]! * z + vp[12 + r]!);
    // A point 4 ahead, 1 to the right and 1 up of the eye.
    const c = at(2, 3, 1);
    expect(c[3]).toBeCloseTo(4, 6);
    expect(c[0]! / c[3]!).toBeCloseTo((1 * 2) / 4, 6);
    expect(c[1]! / c[3]!).toBeCloseTo((1 * 3) / 4, 6);
    // On the near plane z_clip = -w: the GPU clips exactly there. Further away it is inside.
    const near = at(1, 2, 5 - 0.05);
    expect(near[2]).toBeCloseTo(-near[3]!, 6);
    const far = at(1, 2, -1000);
    expect(far[2]!).toBeLessThan(far[3]!);
    expect(far[2]!).toBeGreaterThan(-far[3]!);
  });

  it('the pose carries the product, and refuses what is nearer than the near plane or behind the eye', () => {
    const pose = cameraPose(1, 1, 16 / 9, createPose());
    const ez = pose.eye[2]!;
    expect(ez).toBeCloseTo(WB_CAMERA.insideEyeZ, 12);
    expect(projectPoint(pose, 0, 0, ez - 1, A)).toBe(true);
    expect(A[2]).toBeCloseTo(1, 6);
    expect(projectPoint(pose, 0.3, 0.2, ez + 0.5, A)).toBe(false);
    expect(projectPoint(pose, 0, 0, ez - pose.near * 0.5, A)).toBe(false);
    // The clip multipliers are the matrix's.
    expect(pose.viewProj[0]).toBeCloseTo(pose.fx, 6);
    expect(pose.viewProj[5]).toBeCloseTo(pose.fy, 6);
  });
});

describe('the rig: in through the surface, the field of view widening', () => {
  it('dollies the eye from 4.545 to its place inside, monotonically, and widens the view as it goes', () => {
    const pose = createPose();
    let lastZ = Infinity;
    let lastFocal = Infinity;
    for (let i = 0; i <= 100; i++) {
      cameraPose(i / 100, 1, 16 / 9, pose);
      expect(pose.eye[2]!).toBeLessThan(lastZ);
      expect(pose.focal).toBeLessThanOrEqual(lastFocal);
      lastZ = pose.eye[2]!;
      lastFocal = pose.focal;
    }
    expect(lastZ).toBeCloseTo(WB_CAMERA.insideEyeZ, 12);
    // Half the field of view across the shorter side: 20.8 degrees outside, 42 inside.
    expect((Math.atan(1 / cameraPose(0, 1, 1, pose).focal) * 180) / Math.PI).toBeCloseTo(20.77, 1);
    expect((Math.atan(1 / cameraPose(1, 1, 1, pose).focal) * 180) / Math.PI).toBeCloseTo(WB_CAMERA.insideHalfFovDeg, 6);
  });

  it('measures the field of view on the shorter side, so a portrait display sees as much as a landscape one', () => {
    const wide = cameraPose(1, 1, 16 / 9, createPose());
    const tall = cameraPose(1, 1, 9 / 16, createPose());
    // Landscape: the shorter side is the height. Portrait: the width.
    expect(wide.fy).toBeCloseTo(wide.focal, 12);
    expect(tall.fx).toBeCloseTo(tall.focal, 12);
    expect(wide.fy).toBeCloseTo(tall.fx, 12);
  });

  it('flips longitude at the instant the eye is inside the sphere, and not before', () => {
    const pose = createPose();
    let flips = 0;
    let was = 1;
    for (let i = 0; i <= 2000; i++) {
      cameraPose(i / 2000, 1, 1, pose);
      expect(pose.inside).toBe(pose.eye[2]! < pose.sphere);
      expect(pose.mirror).toBe(pose.inside ? -1 : 1);
      if (pose.mirror !== was) { flips++; was = pose.mirror; }
    }
    expect(flips).toBe(1);
    expect(cameraPose(1, 1, 1, pose).mirror).toBe(-1);
  });

  it('fades the orbit out before the eye has moved far, and scales the sphere only after', () => {
    const pose = createPose();
    for (let i = 0; i <= 100; i++) {
      cameraPose(i / 100, 2.5, 1, pose);
      // Nothing outside ever rides a scaled world: while any of the orbit shows, the sphere is 1.
      if (pose.orbitFade > 0) expect(pose.sphere).toBe(1);
      // And the eye is still well clear of everything that orbits (the furthest is under 1.9 radii).
      if (pose.orbitFade > 0) expect(pose.eye[2]!).toBeGreaterThan(2.4);
    }
    expect(cameraPose(1, 2.5, 1, pose).sphere).toBeCloseTo(2.5, 12);
    expect(cameraPose(1, 2.5, 1, pose).orbitFade).toBe(0);
  });

  it('grows the glass disc with the silhouette until it is the whole canvas, and never shrinks it on the way', () => {
    const pose = createPose();
    let last = 0;
    for (let i = 0; i <= 200; i++) {
      cameraPose(i / 200, 1, 16 / 9, pose);
      expect(pose.disc).toBeGreaterThanOrEqual(last - 1e-9);
      last = pose.disc;
    }
    // Inside: past the canvas's corners (the half-diagonal, in half-heights).
    expect(last).toBeGreaterThan(Math.hypot(1, 16 / 9));
  });

  it('keeps the radius within limits that leave the eye inside the sphere', () => {
    expect(clampRadius(0.1)).toBe(WB_CAMERA.radiusMin);
    expect(clampRadius(99)).toBe(WB_CAMERA.radiusMax);
    expect(clampRadius(Number.NaN)).toBe(WB_CAMERA.radiusDefault);
    expect(WB_CAMERA.radiusMin).toBeGreaterThan(WB_CAMERA.insideEyeZ + 2 * WB_CAMERA.near);
    expect(cameraPose(1, WB_CAMERA.radiusMin, 1, createPose()).inside).toBe(true);
  });
});

describe('the ray, and the arcball', () => {
  it('the ray through a point of the canvas meets the sphere where that point projects from', () => {
    for (const enter of [0, 0.4, 1]) {
      for (const radius of [1, 2]) {
        const pose = cameraPose(enter, radius, 16 / 9, createPose());
        for (const [x, y] of [[0, 0], [0.2, -0.1], [-0.3, 0.25], [0.05, 0.4]] as const) {
          const hit = sphereHit(pose, x, y, A);
          expect(hit, `enter ${enter} at ${x},${y}`).toBe(true);
          expect(Math.hypot(A[0]!, A[1]!, A[2]!)).toBeCloseTo(pose.sphere, 9);
          expect(projectPoint(pose, A[0]!, A[1]!, A[2]!, B)).toBe(true);
          expect(B[0]).toBeCloseTo(x, 6);
          expect(B[1]).toBeCloseTo(y, 6);
        }
      }
    }
  });

  it('from outside it is the near face, from inside the wall ahead; past the limb it is the limb', () => {
    const outside = cameraPose(0, 1, 1, createPose());
    sphereHit(outside, 0, 0, A);
    expect(A[2]).toBeCloseTo(1, 9);
    const inside = cameraPose(1, 1, 1, createPose());
    sphereHit(inside, 0, 0, A);
    expect(A[2]).toBeCloseTo(-1, 9);
    // Outside, the corner of the canvas misses the globe: the nearest point of the sphere to the ray, on the sphere.
    expect(sphereHit(outside, 0.99, 0.99, A)).toBe(false);
    expect(Math.hypot(A[0]!, A[1]!, A[2]!)).toBeCloseTo(1, 9);
    expect(A[0]!).toBeGreaterThan(0.5);
    // Inside, every ray meets the wall.
    for (const [x, y] of [[0.99, 0.99], [-1, 0], [0, -1]] as const) expect(sphereHit(inside, x, y, A)).toBe(true);
  });

  it('the grabbed point follows the pointer, outside and inside', () => {
    for (const enter of [0, 1]) {
      const pose = cameraPose(enter, 1, 16 / 9, createPose());
      const [x0, y0, x1, y1] = [0.1, 0.05, -0.2, 0.3];
      sphereHit(pose, x0, y0, A);
      const dq = arcballDelta(pose, x0, y0, x1, y1, Q);
      const moved = quatRotateInto(dq, 0, A[0]!, A[1]!, A[2]!, B);
      expect(projectPoint(pose, moved[0]!, moved[1]!, moved[2]!, A)).toBe(true);
      expect(A[0]).toBeCloseTo(x1, 6);
      expect(A[1]).toBeCloseTo(y1, 6);
    }
    // No movement is no turn.
    expect(quatAngleOf(arcballDelta(cameraPose(1, 1, 1, createPose()), 0.2, 0.2, 0.2, 0.2, Q))).toBeLessThan(1e-9);
  });

  it('gives the unit direction of the ray, down -z through the middle of the canvas', () => {
    const pose = cameraPose(1, 1, 1, createPose());
    const d = pointerRay(pose, 0, 0, A);
    expect([d[0], d[1], d[2]]).toEqual([0, 0, -1]);
    const e = pointerRay(pose, 1, 0, A);
    expect(Math.hypot(e[0]!, e[1]!, e[2]!)).toBeCloseTo(1, 12);
    // The edge of the shorter side is the half field of view from the axis.
    expect((Math.atan2(e[0]!, -e[2]!) * 180) / Math.PI).toBeCloseTo(WB_CAMERA.insideHalfFovDeg, 6);
  });
});

describe('the map under the ray, and the flip that keeps it readable', () => {
  it('reads a latitude and longitude back through any orientation', () => {
    const q = quatAxisAngle([0.3, 0.8, -0.5].map((v, _i, a) => v / Math.hypot(...a)) as [number, number, number], 1.1);
    for (const [lat, lon] of [[0, 0], [34, -118], [-62, 151], [80, 10]] as const) {
      const body = latLonToXyz(lat, lon);
      const world = quatRotate(q, body);
      worldToLatLon(q, 0, 1, world[0], world[1], world[2], LL);
      expect(LL[0]).toBeCloseTo(lat, 6);
      expect(LL[1]).toBeCloseTo(lon, 6);
      // Inside, the body is drawn with x negated: the same world point is the mirrored longitude's.
      const flipped = quatRotate(q, [-body[0], body[1], body[2]]);
      worldToLatLon(q, 0, -1, flipped[0], flipped[1], flipped[2], LL);
      expect(LL[0]).toBeCloseTo(lat, 6);
      expect(LL[1]).toBeCloseTo(lon, 6);
    }
    expect(angleBetweenDeg(0, 0, 0, 90)).toBeCloseTo(90, 9);
    expect(angleBetweenDeg(10, 20, 10, 20)).toBeCloseTo(0, 4);
    expect([...latLonInto(0, 90, A)].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 0, 0]);
  });

  it('east stays on the right: outside looking at a pin, and inside looking at the same pin', () => {
    // Two pins, the second a little east of the first.
    const [lat, lon] = [10, 30];
    const outside = cameraPose(0, 1, 1, createPose());
    const inside = cameraPose(1, 1, 1, createPose());
    const screenX = (pose: typeof outside, front: [number, number, number], mirror: number, lo: number): number => {
      const pin = latLonToXyz(lat, lon);
      const drawn: [number, number, number] = [pin[0] * mirror, pin[1], pin[2]];
      // The orientation that brings the first pin, as drawn, to the front of this side.
      const q = quatBetween(drawn, front);
      const other = latLonToXyz(lat, lo);
      const w = quatRotate(q, [other[0] * mirror, other[1], other[2]]);
      projectPoint(pose, w[0] * pose.sphere, w[1] * pose.sphere, w[2] * pose.sphere, A);
      return A[0]!;
    };
    // Outside, the pin faces the viewer (+z); inside it is on the far wall (-z), drawn with longitude flipped.
    expect(screenX(outside, [0, 0, 1], 1, lon)).toBeCloseTo(0, 9);
    expect(screenX(outside, [0, 0, 1], 1, lon + 8)).toBeGreaterThan(0.01);
    expect(screenX(inside, [0, 0, -1], -1, lon)).toBeCloseTo(0, 9);
    expect(screenX(inside, [0, 0, -1], -1, lon + 8)).toBeGreaterThan(0.01);
    // Without the flip the inside is a mirror image: east would be on the LEFT.
    expect(screenX(inside, [0, 0, -1], 1, lon + 8)).toBeLessThan(-0.01);
  });
});

describe('the quaternions agree with gl.ts, without its allocations', () => {
  const a: Quat = quatAxisAngle([0, 1, 0], 0.7);
  const b: Quat = quatAxisAngle([1, 0, 0], -0.4);

  it('multiplies, rotates, slerps and finds the arc between two directions as gl.ts does', () => {
    const out = new Float64Array(4);
    quatMulInto(a, 0, b, 0, out);
    const want = quatMul(a, b);
    for (let i = 0; i < 4; i++) expect(out[i]).toBeCloseTo(want[i]!, 12);
    const r = quatRotateInto(a, 0, 0.2, -0.5, 0.9, new Float64Array(3));
    const rw = quatRotate(a, [0.2, -0.5, 0.9]);
    for (let i = 0; i < 3; i++) expect(r[i]).toBeCloseTo(rw[i]!, 12);
    quatSlerpInto(a, 0, b, 0, 0.3, out);
    const sw = quatSlerp(a, b, 0.3);
    for (let i = 0; i < 4; i++) expect(out[i]).toBeCloseTo(sw[i]!, 9);
    quatBetweenInto(0, 0, 2, 3, 0, 0, out);
    const bw = quatBetween([0, 0, 1], [1, 0, 0]);
    for (let i = 0; i < 4; i++) expect(out[i]).toBeCloseTo(bw[i]!, 12);
    quatAxisAngleInto(0, 2, 0, 0.7, out);
    for (let i = 0; i < 4; i++) expect(out[i]).toBeCloseTo(a[i]!, 12);
  });

  it('writes at an offset, may alias its inputs, and knows the identity exactly', () => {
    const s = new Float64Array(12);
    quatIdentity(s, 4);
    expect(quatIsIdentity(s, 4)).toBe(true);
    s.set(a, 4);
    quatMulInto(b, 0, s, 4, s, 4);
    const want = quatMul(b, a);
    for (let i = 0; i < 4; i++) expect(s[4 + i]).toBeCloseTo(want[i]!, 12);
    expect(quatIsIdentity(s, 4)).toBe(false);
    // Antipodes: a half turn about something perpendicular.
    quatBetweenInto(0, 0, 1, 0, 0, -1, s, 8);
    expect(quatAngleOf(s, 8)).toBeCloseTo(Math.PI, 9);
    const flipped = quatRotateInto(s, 8, 0, 0, 1, new Float64Array(3));
    expect(flipped[2]).toBeCloseTo(-1, 9);
  });
});
