import { WB_CAMERA } from './workbench-camera.js';
import { WB_CONTROL, type PickIndex, type Pickable } from './workbench-control.js';

/**
 * Snap and detent (docs/14-WORKBENCH-IDEAS § 20): the two things that give a hand in the air a
 * surface to feel. Pointing at a wall of files, the ray SETTLES on a pin instead of trembling
 * between two; turning the globe, a grid line passing the middle of the view is a DETENT, felt in
 * the picture and (workbench-ticks.ts) on the wrist.
 *
 * ── SNAP: `SnapIndex` ────────────────────────────────────────────────────────────────────────────
 *
 * What the ray is on is the nearest pin within `WB_CONTROL.pickDeg` of it (workbench-control.ts
 * `pickRay`). That answer has two edges a still hand trembles across: the line midway between two
 * pins, and the rim of one pin's reach. A still hand's ray wanders a few tenths of a degree of arc
 * (docs/14); a pin 3 degrees from its neighbour flips several times a second when the ray rests
 * between them, and whatever is then tapped is a coin's toss.
 *
 * So the pin the ray has TAKEN is kept, and given up only for a reason a tremor cannot make:
 *
 *   - for ANOTHER pin, when that one is nearer by more than the BAND;
 *   - for NOTHING, when the ray is more than the band past the taken pin's reach.
 *
 * THE BAND is the hand's own measured steadiness: `bandJitters` times the ray's wander at rest
 * (`HandsFeel.jitter`, an RMS measured by workbench-hands.ts on this hand, in this sitting), never
 * under half a degree nor over two. It is the WIDTH of the loop: the other pin is taken half a band
 * past the midway line and given back half a band before it, so a tremor whose whole swing is
 * narrower than the band cannot flip it, wherever it rests. And it FADES WITH THE RAY'S SPEED, to
 * nothing at `goneSpeed`: a deliberate move is answered at once, exactly as the bare pick would.
 *
 * WHAT IT IS NOT: a cure for a hand that DRIFTS. A hand "held still" carries its ray a few degrees in
 * a couple of seconds (the tracked generic hand session's still hand does: test/workbench-reach.test.ts
 * holds its spread); that is movement, slow, and it is followed. The band stops the flicker; the globe
 * turning to bring a thing to the middle, and the lens, are what make a crowded wall pointable.
 *
 * WHAT IT CANNOT DO, by construction (test/workbench-detent.test.ts holds each):
 *
 *   - It never names a pin the ray is not within reach of: what is kept is within `pickDeg` plus the
 *     band, and the band is at most two degrees, half a pin's own reach.
 *   - It never names a pin the bare pick did not itself name first: it only KEEPS.
 *   - It moves no ray. It answers "which pin", and the ray stays where the hand put it; the drawing
 *     (presence-layer.ts) shows the taken pin AND, when they are apart, where the ray truly lands.
 *   - FOR THE MOUSE AND THE KEYS IT IS NOT THERE AT ALL: with no hand on the ray the answer is the
 *     bare pick's, call for call, and nothing is remembered. So is it while the globe is being turned.
 *
 * It is a `PickIndex` that stands in front of another (the world layer's lattice) or, with none,
 * looks through the scene's own pins exactly as `pickRay` does. The controller is handed it in place
 * of the index it had; nothing else changes.
 *
 * ── DETENT: `TurnDetents` ────────────────────────────────────────────────────────────────────────
 *
 * The wall is a 15 degree grid. While a hand turns the globe, each grid line that passes the MIDDLE
 * OF THE VIEW is one detent: the place under the middle of the view goes from one cell to the next.
 * With hysteresis, so a hand holding the globe on a line does not purr; one at most per step, so a
 * fast spin is a steady run of them and the rate cap downstream makes it a purr, not a buzz; and no
 * meridians near the poles, where they crowd together and mean nothing.
 *
 * Pure, timerless, and allocating nothing: both run in the frame loop.
 *
 * WHERE IT GOES (for whoever wires it; the app does not call the snap yet):
 *   src/renderer/hologram/renderer.ts, beside the other layers:
 *     const snap = new SnapIndex(workbench.motion.input);
 *   and where the ray is resolved, in place of the index it hands on today:
 *     const items = worldOn ? world.items() : scene.items();
 *     workbench.resolve(globe.orientation, items, snap.over(items, worldOn ? world : null));
 *   It reads `motion.input.jitter`, which `senseHand` writes (workbench-motion.ts): without that call
 *   the band is its narrowest, half a degree.
 *   The detents need nothing: the presence layer measures the middle of the view as it draws and the
 *   engine counts them; whoever ticks the wrist asks `motion.takeDetents()` once a frame
 *   (workbench-ticks.ts has the rest).
 */

export const WB_SNAP = Object.freeze({
  /** *start*. The band, in the ray's own wanders at rest (RMS): a tremor's whole swing is five or six of them. */
  bandJitters: 5,
  /** *start*. The band is never narrower nor wider than this, degrees of arc. */
  bandMinDeg: 0.5,
  bandMaxDeg: 2,
  /** The ray's speed, NDC a second, at which the band is gone (the pull of workbench-motion.ts fades by the same). */
  goneSpeed: 0.6,
  /**
   * Degrees of arc on the wall for one NDC unit of the canvas's shorter side, at the middle of the view
   * and the default radius: the eye sits `insideEyeZ` behind the centre, so the wall ahead is that much
   * further than a radius, and an angle at the eye is a larger one at the centre. It turns the ray's
   * wander (NDC) into the band (degrees); a sphere at its smallest or largest is within a fifth of it.
   */
  degPerNdc: (Math.tan((WB_CAMERA.insideHalfFovDeg * Math.PI) / 180) * (WB_CAMERA.radiusDefault + WB_CAMERA.insideEyeZ) * 180) / (WB_CAMERA.radiusDefault * Math.PI)
});

/** What the snap reads of the ray, every call: the animation engine's `input` is one (workbench-motion.ts `MotionInput`). */
export interface SnapSource {
  /** The ray is a hand's. False: the mouse's, or the keyboard's in the middle of the view. */
  hand: boolean;
  /** The globe is in the hand: pins pass under a ray that is held still, and none is kept. */
  dragging: boolean;
  /** The ray's speed, NDC a second. */
  vx: number;
  vy: number;
  /** The ray's wander on this hand at rest, NDC (RMS). */
  jitter: number;
}

const RAD = Math.PI / 180;
const PICK_COS = Math.cos(WB_CONTROL.pickDeg * RAD);
const NO_ITEMS: readonly Pickable[] = [];

export class SnapIndex implements PickIndex {
  /** The pin the ray has taken: an index into the items last given to `over`. -1: none. */
  held = -1;
  /** The band in force at the last call, degrees. 0 for the mouse, while turning, and at speed. */
  band = 0;
  /** How far the ray was from the taken pin at the last call, degrees. */
  heldDeg = 0;
  private heldId: string | null = null;
  private hx = 0;
  private hy = 0;
  private hz = 1;
  private items: readonly Pickable[] = NO_ITEMS;
  private inner: PickIndex | null = null;

  constructor(private readonly source: SnapSource) {}

  /** This frame's pins, and the index that finds the nearest of them (null: they are looked through here). Returns itself: it IS the index to hand on. */
  over(items: readonly Pickable[], inner: PickIndex | null): this {
    this.items = items;
    this.inner = inner;
    return this;
  }

  forget(): void {
    this.held = -1;
    this.heldId = null;
    this.band = 0;
  }

  /** `pickRay`'s own search, for a scene with no index: the nearest within reach, the later of two equally near. */
  private scan(dir: Float64Array): number {
    const items = this.items;
    let best = PICK_COS;
    let at = -1;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.moon) continue;
      const la = item.lat * RAD, lo = item.lon * RAD;
      const cl = Math.cos(la);
      const d = cl * Math.sin(lo) * dir[0]! + Math.sin(la) * dir[1]! + cl * Math.cos(lo) * dir[2]!;
      if (d >= best) { best = d; at = i; }
    }
    return at;
  }

  private take(index: number): number {
    const item = this.items[index]!;
    const la = item.lat * RAD, lo = item.lon * RAD;
    const cl = Math.cos(la);
    this.held = index;
    this.heldId = item.id;
    this.hx = cl * Math.sin(lo); this.hy = Math.sin(la); this.hz = cl * Math.cos(lo);
    return index;
  }

  nearest(dir: Float64Array): number {
    const raw = this.inner ? this.inner.nearest(dir) : this.scan(dir);
    const s = this.source;
    // The mouse and the keys: the bare pick, and nothing remembered.
    if (!s.hand) { this.held = -1; this.heldId = null; this.band = 0; return raw; }
    // The map changed under it: what was taken may be somewhere else now, or nowhere.
    if (this.held >= 0) {
      const still = this.items[this.held];
      if (!still || still.id !== this.heldId) { this.held = -1; this.heldId = null; }
    }
    if (this.held < 0) { this.band = 0; this.heldDeg = 0; return raw >= 0 ? this.take(raw) : -1; }
    if (raw === this.held) return raw;

    // The band: this hand's own wander, fading as the ray moves. Nothing is kept while the globe turns.
    const speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
    let band = 0;
    if (!s.dragging && speed < WB_SNAP.goneSpeed) {
      band = WB_SNAP.bandJitters * s.jitter * WB_SNAP.degPerNdc;
      band = (band < WB_SNAP.bandMinDeg ? WB_SNAP.bandMinDeg : band > WB_SNAP.bandMaxDeg ? WB_SNAP.bandMaxDeg : band) * (1 - speed / WB_SNAP.goneSpeed);
    }
    this.band = band;
    const dh = dir[0]! * this.hx + dir[1]! * this.hy + dir[2]! * this.hz;
    const heldDeg = Math.acos(dh > 1 ? 1 : dh < -1 ? -1 : dh) / RAD;
    this.heldDeg = heldDeg;
    // Past its reach by more than the band: it is let go, whatever else is there.
    const kept = heldDeg <= WB_CONTROL.pickDeg + band;
    if (raw < 0) {
      if (kept && band > 0) return this.held;
      this.held = -1; this.heldId = null;
      return -1;
    }
    if (kept && band > 0) {
      const item = this.items[raw]!;
      const la = item.lat * RAD, lo = item.lon * RAD;
      const cl = Math.cos(la);
      const dn = dir[0]! * cl * Math.sin(lo) + dir[1]! * Math.sin(la) + dir[2]! * cl * Math.cos(lo);
      const rawDeg = Math.acos(dn > 1 ? 1 : dn < -1 ? -1 : dn) / RAD;
      // The other is nearer, and not by enough that a tremor could not have done it.
      if (rawDeg + band >= heldDeg) return this.held;
    }
    return this.take(raw);
  }
}

/* ────────────────────────── detents ────────────────────────── */

export const WB_DETENT = Object.freeze({
  /** A detent every grid line: the wall's own 15 degrees. */
  stepDeg: 15,
  /** *start*. A line counts once the middle of the view is this far past it; and to count again going back it must be this far past it the other way. A held globe trembles half a degree. */
  hystDeg: 1,
  /** Nearer a pole than this, meridians do not count. */
  poleDeg: 75
});

/** Which lines passed, as `TurnDetents.step` answers: bits. */
export const DETENT_MERIDIAN = 1;
export const DETENT_PARALLEL = 2;

export class TurnDetents {
  /** The place of the map under the middle of the view, degrees: latitude, longitude. Written by the caller before `step`. */
  readonly at = new Float64Array(2);
  /** The cell that place was last counted in (its row and its column of the grid), and whether there is one. Exposed so a caller that saves its own state can save this. */
  readonly zone = new Float64Array(3);

  /** Not turning: the next `step` only takes the place, and counts nothing. */
  reset(): void { this.zone[2] = 0; }

  /** One look. 0: nothing; else `DETENT_MERIDIAN`, `DETENT_PARALLEL`, or both. At most one of each a call, however far it turned. */
  step(): number {
    const z = this.zone;
    const step = WB_DETENT.stepDeg;
    const lat = this.at[0]!, lon = this.at[1]!;
    if (!(lat >= -90 && lat <= 90) || !Number.isFinite(lon)) return 0;
    if (z[2]! < 0.5) {
      z[0] = Math.floor(lat / step); z[1] = Math.floor(lon / step); z[2] = 1;
      return 0;
    }
    let crossed = 0;
    // How far the place is from the middle of the cell it was counted in.
    const dLat = lat - (z[0]! + 0.5) * step;
    if (dLat > step / 2 + WB_DETENT.hystDeg || dLat < -step / 2 - WB_DETENT.hystDeg) {
      z[0] = Math.floor(lat / step);
      crossed |= DETENT_PARALLEL;
    }
    let dLon = lon - (z[1]! + 0.5) * step;
    dLon -= Math.round(dLon / 360) * 360;
    if (dLon > step / 2 + WB_DETENT.hystDeg || dLon < -step / 2 - WB_DETENT.hystDeg) {
      z[1] = Math.floor(lon / step);
      // Near a pole every meridian is a step away: they are followed, and not counted.
      if (lat < WB_DETENT.poleDeg && lat > -WB_DETENT.poleDeg) crossed |= DETENT_MERIDIAN;
    }
    return crossed;
  }
}
