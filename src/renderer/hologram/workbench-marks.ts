import { latLonInto } from '@shared/workbench-camera.js';

/**
 * The Workbench's marks on the globe (docs/14-WORKBENCH.md § The ray): what the ray is on, drawn as
 * light ON the surface, in the body's own frame, so the globe's shader turns, flips, displaces and
 * dithers them exactly as it does the grid and the pins. GL_LINES, four floats a vertex (unit x, y,
 * z and a weight), written into one array the controller owns: nothing here allocates.
 *
 *   the reticle        a small ring where the ray meets the sphere
 *   the cell           the outline of the 15 degree grid cell it is in
 *   a hovered pin      a ring round the pin the ray is nearest
 *   the selected pin   a double ring, and (until the ring layer is wired: `ringLayer`) the context
 *                      ring: eight arcs that open out round it
 *
 * No colour is chosen here. A weight is an intensity; post.ts turns it into one of the six blues.
 *
 * THREE LAYERS, ONE ARRAY (2026-11-30, when the layers met). What is written is drawn in three goes,
 * and where a mark is written decides what may cover it:
 *
 *   0 .. cutA      UNDER the world's tiles: the grid's own cell swelling under the ray and its
 *                  neighbours giving way. It is the grid moving, and a file's tile stands on the grid.
 *   cutA .. cutB   OVER the tiles, UNDER the cards: what marks a place on the wall (a tap's ripple, the
 *                  ring round what the ray is on, the selection's rings, the options ring). A card in
 *                  front of the wall covers it, as anything nearer covers anything farther.
 *   cutB .. n      OVER EVERYTHING: the reticle, the grab's brackets and its tension, the hands' own
 *                  strokes, the fist's ring, the glyph that says what the hands are. They are the
 *                  pointer, and a pointer that a card or a tile can hide is a pointer that is lost.
 *
 * The writer of each layer sets the cut when it has finished (`cutA`, `cutB`); `reset` puts both at 0.
 */

const DEG = Math.PI / 180;
/**
 * Enough for the selection's rings and the context ring's arcs, and for everything the presence layer
 * draws at once (presence-layer.ts: six cells with their neighbours, the reticle, the hand's strokes,
 * the tension, the dwell ring, three ripples). A mark that does not fit is not drawn; nothing overruns.
 */
export const MARK_VERTICES = 4096;
export const MARK_FLOATS = MARK_VERTICES * 4;

export const MARK = Object.freeze({
  reticleDeg: 1.5,
  hoverDeg: 2.6,
  selectDeg: 2.6,
  selectOuterDeg: 3.6,
  contextFromDeg: 3.6,
  contextToDeg: 8,
  contextArcs: 8,
  reticleWeight: 0.95,
  cellWeight: 0.5,
  hoverWeight: 0.9,
  selectWeight: 1.25,
  contextWeight: 1.1
});

export class MarkWriter {
  /** Floats written. */
  n = 0;
  /** Where the layer under the tiles ends, and where the layer over everything begins: floats, as `n`. */
  cutA = 0;
  cutB = 0;
  private readonly d = new Float64Array(3);
  private readonly u = new Float64Array(3);
  private readonly v = new Float64Array(3);
  /**
   * The numbers of the next `...P` shape. The presence layer draws every frame and may allocate
   * nothing, and a number passed to a function that was not inlined is boxed on the heap: so its
   * shapes are called with their numbers here and whole numbers only as arguments.
   */
  readonly p = new Float64Array(8);
  /**
   * The options ring has a layer of its own (./ring-layer.ts: eight sectors with their signs, drawn
   * where the ray was). Set once by whoever makes that layer; `context` then writes nothing, so the
   * old eight arcs round the pin are not drawn under the new ring. False: `context` is as it always was.
   */
  ringLayer = false;
  private readonly e = new Float64Array(4);
  constructor(readonly data: Float32Array = new Float32Array(MARK_FLOATS)) {}

  reset(): void { this.n = 0; this.cutA = 0; this.cutB = 0; }
  get vertices(): number { return this.n / 4; }

  /** One segment between two body-frame unit vectors. False when the array is full. */
  segment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, weight: number): boolean {
    if (this.n + 8 > this.data.length) return false;
    const o = this.data;
    o[this.n++] = ax; o[this.n++] = ay; o[this.n++] = az; o[this.n++] = weight;
    o[this.n++] = bx; o[this.n++] = by; o[this.n++] = bz; o[this.n++] = weight;
    return true;
  }

  /** A ring of `radiusDeg` round the body-frame direction (x, y, z), which need not be unit. */
  ringAt(x: number, y: number, z: number, radiusDeg: number, weight: number, segments = 32): void {
    const p = this.p;
    p[0] = x; p[1] = y; p[2] = z; p[3] = radiusDeg; p[4] = weight;
    this.ringP(segments);
  }

  /** `ringAt`, its numbers in `p`: the direction (0, 1, 2), the radius in degrees (3), the weight (4). */
  ringP(segments: number): void {
    const p = this.p;
    const l = Math.sqrt(p[0]! * p[0]! + p[1]! * p[1]! + p[2]! * p[2]!) || 1;
    const d = this.d;
    d[0] = p[0]! / l; d[1] = p[1]! / l; d[2] = p[2]! / l;
    this.tangents();
    this.circle(segments);
  }

  /** A ring round a place of the map, its numbers in `p`: latitude (0), longitude (1), the radius in degrees (2), the weight (3). */
  pinRingP(): void {
    const p = this.p;
    const la = p[0]! * DEG, lo = p[1]! * DEG;
    const d = this.d;
    d[0] = Math.cos(la) * Math.sin(lo); d[1] = Math.sin(la); d[2] = Math.cos(la) * Math.cos(lo);
    this.tangents();
    p[4] = p[3]!; p[3] = p[2]!;
    this.circle(24);
  }

  /** The small circle of p[3] degrees round the direction in the scratch, weight p[4]. */
  private circle(segments: number): void {
    const p = this.p;
    const d = this.d, u = this.u, v = this.v;
    const o = this.data;
    const weight = p[4]!;
    const c = Math.cos(p[3]! * DEG), s = Math.sin(p[3]! * DEG);
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= segments; i++) {
      const a = (Math.PI * 2 * i) / segments;
      const ca = Math.cos(a) * s, sa = Math.sin(a) * s;
      const qx = d[0]! * c + u[0]! * ca + v[0]! * sa;
      const qy = d[1]! * c + u[1]! * ca + v[1]! * sa;
      const qz = d[2]! * c + u[2]! * ca + v[2]! * sa;
      if (i > 0) {
        if (this.n + 8 > o.length) return;
        o[this.n++] = px; o[this.n++] = py; o[this.n++] = pz; o[this.n++] = weight;
        o[this.n++] = qx; o[this.n++] = qy; o[this.n++] = qz; o[this.n++] = weight;
      }
      px = qx; py = qy; pz = qz;
    }
  }

  /**
   * The outline of the grid cell whose south-west corner is (lat, lon), `step` degrees a side, scaled
   * about its own centre and moved by (shiftLat, shiftLon) degrees: a cell that swells, or yields.
   */
  cellScaled(lat: number, lon: number, step: number, scale: number, shiftLat: number, shiftLon: number, weight: number): void {
    const p = this.p;
    p[0] = lat; p[1] = lon; p[2] = step; p[3] = scale; p[4] = shiftLat; p[5] = shiftLon; p[6] = weight;
    this.cellP();
  }

  /** `cellScaled`, its numbers in `p`, in the order of its arguments. */
  cellP(): void {
    const p = this.p;
    const e = this.e;
    const cLat = p[0]! + p[2]! / 2 + p[4]!, cLon = p[1]! + p[2]! / 2 + p[5]!;
    const half = (p[2]! / 2) * p[3]!;
    const la0 = cLat - half < -89.9 ? -89.9 : cLat - half, la1 = cLat + half > 89.9 ? 89.9 : cLat + half;
    const lo0 = cLon - half, lo1 = cLon + half;
    e[0] = la0; e[1] = lo0; e[2] = la0; e[3] = lo1; this.edgeP(6);
    e[0] = la1; e[1] = lo0; e[2] = la1; e[3] = lo1; this.edgeP(6);
    e[0] = la0; e[1] = lo0; e[2] = la1; e[3] = lo0; this.edgeP(4);
    e[0] = la0; e[1] = lo1; e[2] = la1; e[3] = lo1; this.edgeP(4);
  }

  /** A line of the map from (e[0], e[1]) to (e[2], e[3]), degrees, in `n` pieces, weight p[6]. */
  private edgeP(n: number): void {
    const e = this.e;
    const o = this.data;
    const weight = this.p[6]!;
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= n; i++) {
      const la = (e[0]! + ((e[2]! - e[0]!) * i) / n) * DEG, lo = (e[1]! + ((e[3]! - e[1]!) * i) / n) * DEG;
      const qx = Math.cos(la) * Math.sin(lo), qy = Math.sin(la), qz = Math.cos(la) * Math.cos(lo);
      if (i > 0) {
        if (this.n + 8 > o.length) return;
        o[this.n++] = px; o[this.n++] = py; o[this.n++] = pz; o[this.n++] = weight;
        o[this.n++] = qx; o[this.n++] = qy; o[this.n++] = qz; o[this.n++] = weight;
      }
      px = qx; py = qy; pz = qz;
    }
  }

  private push(x: number, y: number, z: number, w: number): boolean {
    if (this.n + 4 > this.data.length) return false;
    const o = this.data;
    o[this.n++] = x; o[this.n++] = y; o[this.n++] = z; o[this.n++] = w;
    return true;
  }

  /** The body-frame direction of (lat, lon), and two unit tangents to it, into the scratch. */
  private basis(lat: number, lon: number): void {
    latLonInto(lat, lon, this.d);
    this.tangents();
  }

  /** Two unit tangents to the direction in the scratch. */
  private tangents(): void {
    const d = this.d;
    // Any vector not parallel to d; then Gram-Schmidt.
    const ax = Math.abs(d[1]!) < 0.9 ? 0 : 1;
    const ay = Math.abs(d[1]!) < 0.9 ? 1 : 0;
    let ux = ay * d[2]! - 0 * d[1]!, uy = 0 * d[0]! - ax * d[2]!, uz = ax * d[1]! - ay * d[0]!;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    this.u[0] = ux; this.u[1] = uy; this.u[2] = uz;
    this.v[0] = d[1]! * uz - d[2]! * uy; this.v[1] = d[2]! * ux - d[0]! * uz; this.v[2] = d[0]! * uy - d[1]! * ux;
  }

  /** An arc of a small circle of `radiusDeg` round (lat, lon), from angle a0 to a1 (radians round the circle). */
  arc(lat: number, lon: number, radiusDeg: number, a0: number, a1: number, segments: number, weight: number): void {
    this.basis(lat, lon);
    const d = this.d, u = this.u, v = this.v;
    const c = Math.cos(radiusDeg * DEG), s = Math.sin(radiusDeg * DEG);
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= segments; i++) {
      const a = a0 + ((a1 - a0) * i) / segments;
      const ca = Math.cos(a) * s, sa = Math.sin(a) * s;
      const x = d[0]! * c + u[0]! * ca + v[0]! * sa;
      const y = d[1]! * c + u[1]! * ca + v[1]! * sa;
      const z = d[2]! * c + u[2]! * ca + v[2]! * sa;
      if (i > 0) { if (!this.push(px, py, pz, weight) || !this.push(x, y, z, weight)) return; }
      px = x; py = y; pz = z;
    }
  }

  ring(lat: number, lon: number, radiusDeg: number, weight: number, segments = 24): void {
    this.arc(lat, lon, radiusDeg, 0, Math.PI * 2, segments, weight);
  }

  /** The outline of the grid cell whose south-west corner is (lat, lon), `step` degrees a side. */
  cell(lat: number, lon: number, step: number, weight: number): void {
    this.edge(lat, lon, lat, lon + step, 6, weight);
    this.edge(lat + step, lon, lat + step, lon + step, 6, weight);
    this.edge(lat, lon, lat + step, lon, 4, weight);
    this.edge(lat, lon + step, lat + step, lon + step, 4, weight);
  }

  /** A line of the map from one coordinate to another, in `n` pieces so it follows the sphere. */
  private edge(la0: number, lo0: number, la1: number, lo1: number, n: number, weight: number): void {
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= n; i++) {
      const p = latLonInto(la0 + ((la1 - la0) * i) / n, lo0 + ((lo1 - lo0) * i) / n, this.d);
      if (i > 0) { if (!this.push(px, py, pz, weight) || !this.push(p[0]!, p[1]!, p[2]!, weight)) return; }
      px = p[0]!; py = p[1]!; pz = p[2]!;
    }
  }

  /**
   * The context ring as phase 1 drew it: `arcs` arcs with gaps between, opening from the selection's
   * ring out to its full radius. Nothing while `ringLayer` is set: the ring layer draws the ring then.
   */
  context(lat: number, lon: number, open: number, weight: number): void {
    if (open <= 0.01 || this.ringLayer) return;
    const r = MARK.contextFromDeg + (MARK.contextToDeg - MARK.contextFromDeg) * Math.min(1, open);
    const each = (Math.PI * 2) / MARK.contextArcs;
    for (let k = 0; k < MARK.contextArcs; k++) this.arc(lat, lon, r, k * each + each * 0.12, (k + 1) * each - each * 0.12, 4, weight * Math.min(1, open * 1.5));
  }
}
