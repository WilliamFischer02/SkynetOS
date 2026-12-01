import { AGE_FILL, ageStepAt, type AgeClock } from '@shared/workbench-age.js';
import { slotFacts, type WorldMap } from '@shared/workbench-borders.js';
import { createPick, pickRay, type Pick } from '@shared/workbench-control.js';
import {
  BROKEN_X, BROKEN_Y, EXTRA_Y, FONT_ADVANCE, FONT_CAP, FONT_CELL_BASE, FONT_CELL_H, FONT_CELL_W, FONT_FIRST, FONT_LAST, FONT_LINE, FONT_PER_ROW, FONT_Y, ICON, ICON_PER_ROW,
  ICON_PITCH, ICON_Y, SWATCHES, TOUCH, TOUCH_SIGNS
} from '@shared/workbench-icons.js';
import {
  LB, LENS, LENS_EMPTY, LENS_FPS, LENS_PLATE_SPOTS, LENS_RING_VERTS, LG, LP, LS, LensSet, createLensRows, createLensSpring, cutCode, lensBasis, lensEdge, lensFollow,
  lensLayout, lensLines, lensName, lensPinLine, lensPlateSpot, lensRing, lensRowLine, spanCut, type LensLine
} from '@shared/workbench-lens.js';
import type { SlotGraph } from '@shared/workbench-slots.js';
import type { WorldFrame } from './world-layer.js';

/**
 * THE LENS, drawn (docs/14-WORKBENCH-IDEAS.md § 6; the arithmetic and the reasons are
 * packages/shared/workbench-lens.ts). It lives INSIDE the world layer: the world layer owns the
 * buffers, the atlas and the frame's order, and calls this at three moments of its own frame.
 *
 *   begin     before anything is drawn: the lens follows the ray on the simulation's clock, the files
 *             inside the region are found by walking the lattice, and the ring is cut for the wall;
 *   (ring)    the world layer draws `ring` ON the surface with its own borders, UNDER the tiles, so
 *             the ring never covers a pin and dithers onto the palette with everything else;
 *   overlay   after the post pass, at the canvas's own resolution, in exact palette colours and
 *             whole-pixel type from the one atlas: the rows of names beside the region, each tied to
 *             its pin by a leader that is cut at every tile it meets, and the plate of facts for the
 *             file under the ray.
 *
 * OFF, IT COSTS NOTHING: the world layer asks `on` (one boolean) and calls none of this.
 * WHAT IT NEVER COVERS: anything inside the region. The rows and the plate stand outside it; the
 * leaders pass behind the region's tiles; the ring is under them.
 * THE RAY arrives one way for a mouse, a key and a hand: the frame's `pointing`, `pointX`, `pointY`
 * (the simulation's; with no pointer, the middle of the view).
 *
 * The frame loop here allocates nothing in steady state: every array is made once, every number
 * passed between functions is a whole one. A file's name is made into a string the first time it is
 * shown and kept; the plate's lines are made when the file under the ray changes or the slow clock
 * ticks. No file is read: every word is from the map (names, who, when, how many).
 */

/** What the lens borrows from the world layer: where a tile is, what the map says of a slot, and the label batch. Canvas pixels, y up. */
export interface LensHost {
  /** Slot's tile on the canvas into `out`: its left, its bottom, its side. False when it is not on the picture. */
  locate(slot: number, out: Int32Array): boolean;
  /** The slot's glyph (its index in the atlas) and its `TOUCH` bits. */
  glyphOf(slot: number): number;
  bitsOf(slot: number): number;
  rect(x: number, y: number, w: number, h: number, ink: number): void;
  quad(x: number, y: number, w: number, h: number, u: number, v: number, uw: number, vh: number, ink: number): void;
  /** How a rectangle lies with the cards: 0 clear, 1 on idle cards only (they give way), 2 on one that does not. */
  against(x: number, y: number, w: number, h: number): number;
  /** This rectangle is the lens's now: idle cards under it give way, and the chosen file's plate keeps off it. */
  claim(x: number, y: number, w: number, h: number): void;
  /** The card at a point of the canvas into `out` (x, y, w, h); false when there is none. */
  cardUnder(x: number, y: number, out: Int32Array): boolean;
}

export interface LensStats {
  on: boolean;
  /** Files inside the region; how many of them are on the picture; rows drawn for them; files inside that had no row (the farthest, when there are more than twelve). */
  inside: number;
  seen: number;
  rows: number;
  dropped: number;
  /** Columns or a plate that had nowhere to go that is not on a card that does not yield. */
  held: number;
  plate: boolean;
  /** The characters a name was given. */
  chars: number;
  /** Where the lens is on the picture (NDC), and how far the ring has opened (0..3). */
  x: number;
  y: number;
  open: number;
}

/** Palette indices (hologram.ts `HOLOGRAM_PALETTE`), and the bit that draws a bitmap as half of itself. */
const INK = Object.freeze({ ground: 0, rule: 3, dim: 3, text: 4, bright: 5, white: 6, half: 8 });
const DEG = Math.PI / 180;
const NO_ITEMS: readonly never[] = [];
/** How far to the side the two rays that find "right" and "up" on the wall are cast, NDC. */
const NUDGE = 0.02;
/** The most stretches a leader is cut into. */
const SPANS = 16;

export class LensLayer {
  private wanted = false;
  /** `prefers-reduced-motion`: the lens is where the ray is, the ring is open, a name is whole. */
  reduced = false;
  /** The ring for this frame: line segments on the unit sphere, the body's frame, four floats a vertex. */
  readonly ring = new Float32Array(LENS_RING_VERTS * 4);
  ringVerts = 0;

  private readonly spring = createLensSpring();
  private set: LensSet | null = null;
  private readonly rows = createLensRows();
  private readonly box = new Int32Array(LB.SIZE);
  private readonly spot = new Int32Array(LP.SIZE);
  private readonly at = new Int32Array(4);
  private readonly loc = new Int32Array(3);
  private readonly geo = new Float64Array(LG.SIZE);
  private readonly right = new Float64Array(3);
  private readonly up = new Float64Array(3);
  private readonly edge = new Float64Array(3);
  private readonly ray = new Float64Array(2);
  private readonly pick: Pick = createPick();
  private readonly spans = new Int32Array(SPANS * 2);
  /**
   * Every tile found on the picture, in the region and near it: its left, bottom and side on the
   * canvas. The first `rowTiles` of them are the region's (each has a row; `rank` is which of the set
   * it is); all of them are what a leader is cut at.
   */
  private readonly tx = new Int32Array(LENS.near);
  private readonly ty = new Int32Array(LENS.near);
  private readonly tsz = new Int32Array(LENS.near);
  private readonly rank = new Int32Array(LENS.rows);
  private tiles = 0;
  /** By slot: the step of the clock its file came into the region (-1: not inside), and its name once made. */
  private arrive = new Int32Array(0);
  private names: (string | null)[] = [];
  private readonly prev = new Int32Array(LENS.rows);
  private prevCount = 0;

  /** The lens was turned on, or has nothing to follow from: the next frame puts it at the ray. */
  private cut = true;
  private onTick = 0;
  private tick = 0;
  private open = 0;
  /** The ray is on the wall (not on a card, not off the globe): there is a region. */
  private live = false;
  /** The plate's lines, and what they were made for. */
  private lines: LensLine[] = [];
  private linesFor = -2;
  private linesRev = -1;
  private linesAge = -1;
  private linesFill = 0;
  private readonly empty: LensLine[] = [{ kind: 'unknown', text: LENS_EMPTY }];
  private rowsDrawn = 0;
  private located = 0;
  private held = 0;
  private plateDrawn = false;
  private chars = 0;

  get on(): boolean { return this.wanted; }

  /** Turn the lens on or off. On, it opens at the ray (it does not fly in from where it last was); off, it is gone in one step. */
  setOn(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    this.cut = true;
    this.rest();
  }

  /** The map is another map: the names kept for its slots are not this one's. */
  forget(): void {
    this.names.fill(null);
    this.linesFor = -2;
  }

  /** Nothing to draw this frame (off, or the Workbench is not inside): the ring goes, and whatever was in the region has left it. */
  rest(): void {
    this.ringVerts = 0;
    this.live = false;
    this.leave();
    if (this.set) { this.set.count = 0; this.set.inside = 0; }
    this.rowsDrawn = 0;
    this.plateDrawn = false;
  }

  private leave(): void {
    for (let i = 0; i < this.prevCount; i++) this.arrive[this.prev[i]!] = -1;
    this.prevCount = 0;
  }

  /**
   * Once a frame, before anything is drawn, while the lens is on and the eye is inside: follow the
   * ray, find the region and what is in it, cut the ring. `taken[slot] >= 0` is a slot with a file.
   * `onCard`: the ray is on a card in orbit, which stops it: the wall behind does not answer.
   */
  begin(f: WorldFrame, g: SlotGraph, taken: ArrayLike<number>, onCard: boolean): void {
    if (!this.set || this.set.graph !== g) {
      this.set = new LensSet(g);
      this.arrive = new Int32Array(g.n).fill(-1);
      this.names = new Array<string | null>(g.n).fill(null);
      this.prevCount = 0;
    }
    const set = this.set;
    const sp = this.spring;
    // The simulation's clock when the frame carries it; the frame's own time until it does.
    const now = f.sim !== undefined ? f.sim : f.now;
    sp[LS.NOW] = now;
    sp[LS.TO_X] = f.pointing ? f.pointX : 0;
    sp[LS.TO_Y] = f.pointing ? f.pointY : 0;
    lensFollow(sp, this.cut || this.reduced ? 1 : 0);
    // `lensTick(now)`, written out: a fraction handed to a function is put in a box.
    const tick = Math.floor((Math.max(0, now) * LENS_FPS) / 1000);
    if (this.cut || tick < this.onTick) { this.onTick = tick; this.cut = false; }
    this.tick = tick;
    this.open = this.reduced ? LENS.ringSteps : Math.min(LENS.ringSteps, tick - this.onTick + 1);

    // Where the lens is on the wall, and which way is right and up there, as seen.
    const pick = this.pick, ray = this.ray, geo = this.geo;
    ray[0] = sp[LS.X]!; ray[1] = sp[LS.Y]!;
    pickRay(f.pose, f.quat, 0, NO_ITEMS, ray, pick, 15, null);
    this.live = pick.hit && !onCard;
    if (!this.live) { this.ringVerts = 0; set.count = 0; set.inside = 0; this.leave(); return; }
    let la = pick.lat * DEG, lo = pick.lon * DEG, cl = Math.cos(la);
    geo[0] = cl * Math.sin(lo); geo[1] = Math.sin(la); geo[2] = cl * Math.cos(lo);
    ray[0] = sp[LS.X]! + NUDGE;
    pickRay(f.pose, f.quat, 0, NO_ITEMS, ray, pick, 15, null);
    la = pick.lat * DEG; lo = pick.lon * DEG; cl = Math.cos(la);
    this.right[0] = cl * Math.sin(lo); this.right[1] = Math.sin(la); this.right[2] = cl * Math.cos(lo);
    let based = pick.hit;
    ray[0] = sp[LS.X]!; ray[1] = sp[LS.Y]! + NUDGE;
    pickRay(f.pose, f.quat, 0, NO_ITEMS, ray, pick, 15, null);
    la = pick.lat * DEG; lo = pick.lon * DEG; cl = Math.cos(la);
    this.up[0] = cl * Math.sin(lo); this.up[1] = Math.sin(la); this.up[2] = cl * Math.cos(lo);
    based = based && pick.hit && lensBasis(geo, this.right, this.up);
    this.ringVerts = based ? lensRing(geo, this.open, this.ring) : 0;

    // What is inside; who has just come in, who has left.
    set.collect(geo, taken);
    const arrive = this.arrive, prev = this.prev;
    for (let i = 0; i < this.prevCount; i++) {
      const s = prev[i]!;
      let still = false;
      for (let j = 0; j < set.inside; j++) if (set.slots[j] === s) { still = true; break; }
      if (!still) arrive[s] = -1;
    }
    for (let j = 0; j < set.inside; j++) {
      const s = set.slots[j]!;
      if (arrive[s]! < 0) arrive[s] = tick;
      prev[j] = s;
    }
    this.prevCount = set.inside;
  }

  /** A point of the unit sphere (the body's frame, as the map has it) onto the canvas, into `at[0..1]`; false behind the eye. No displacement: for measuring the ring. */
  private project(d: Float64Array, f: WorldFrame, w: number, h: number): boolean {
    const m = f.rot, pose = f.pose, vp = pose.viewProj;
    const dx = d[0]! * pose.mirror, dy = d[1]!, dz = d[2]!;
    const wx = (m[0]! * dx + m[3]! * dy + m[6]! * dz) * pose.sphere;
    const wy = (m[1]! * dx + m[4]! * dy + m[7]! * dz) * pose.sphere;
    const wz = (m[2]! * dx + m[5]! * dy + m[8]! * dz) * pose.sphere;
    const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
    if (cw < pose.near) return false;
    this.at[0] = Math.round((((vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!) / cw) * 0.5 + 0.5) * w);
    this.at[1] = Math.round((((vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!) / cw) * 0.5 + 0.5) * h);
    return true;
  }

  /** The name a row shows for the file in `slot`: made the first time, kept after. */
  private nameOf(map: WorldMap, slot: number): string {
    let name = this.names[slot];
    if (name === null || name === undefined) {
      const path = map.entries[map.entryAt[slot]!]!.path;
      name = lensName(path.slice(path.lastIndexOf('/') + 1) || path);
      this.names[slot] = name;
    }
    return name;
  }

  /** `text` cut to `chars`, the bottom of its capitals at `y`, from `x` rightwards. */
  private text(host: LensHost, text: string, chars: number, x: number, y: number, s: number, ink: number): void {
    const quadY = y - (FONT_CELL_H - 1 - FONT_CELL_BASE) * s;
    for (let i = 0; i < chars; i++) {
      const code = cutCode(text, chars, i);
      if (code < 0) break;
      if (code === 32) continue;
      const c = code >= FONT_FIRST && code <= FONT_LAST ? code - FONT_FIRST : 63 - FONT_FIRST;
      host.quad(x + i * FONT_ADVANCE * s, quadY, FONT_CELL_W * s, FONT_CELL_H * s, (c % FONT_PER_ROW) * FONT_CELL_W, FONT_Y + Math.floor(c / FONT_PER_ROW) * FONT_CELL_H, FONT_CELL_W, FONT_CELL_H, ink);
    }
  }

  /** The signs a file's `TOUCH` bits ask for, as ticks round a glyph drawn at (gx, gy), `ICON * 2 * s` across: where they are on a pin, twice the size. */
  private signs(host: LensHost, bits: number, gx: number, gy: number, s: number, ink: number): void {
    const side = ICON * 2 * s;
    for (let n = 0; n < TOUCH_SIGNS.length; n++) {
      const sign = TOUCH_SIGNS[n]!;
      if ((bits & sign.bit) === 0) continue;
      const rightward = sign.corner[0] > 5, upward = sign.corner[1] < 5;
      // The corner pixel of the ring round the glyph, then its two arms: none for the older of two touches.
      const x = rightward ? gx + side : gx - s, y = upward ? gy + side : gy - s;
      const arm = (bits & sign.older) !== 0 ? 0 : sign.arms.length * s;
      host.rect(rightward ? x - arm : x, y, arm + s, s, ink);
      if (arm) host.rect(x, upward ? y - arm : y, s, arm + s, ink);
    }
  }

  /**
   * After the post pass, onto the canvas: the rows, the leaders and the plate. `hover` is the slot of
   * the file under the ray (-1: none); `s` is the label's pixel in device pixels.
   * `rev` changes whenever the map's times or flags do.
   */
  overlay(host: LensHost, map: WorldMap, f: WorldFrame, hover: number, selected: number, onCard: boolean, w: number, h: number, s: number, age: AgeClock, rev: number): void {
    this.rowsDrawn = 0;
    this.located = 0;
    this.held = 0;
    this.plateDrawn = false;
    this.chars = 0;
    const set = this.set;
    if (!this.wanted || !set) return;
    const sp = this.spring;
    const cx = Math.round(((sp[LS.X]! * 0.5 + 0.5) * w) / s) * s, cy = Math.round(((sp[LS.Y]! * 0.5 + 0.5) * h) / s) * s;
    const spot = this.spot, at = this.at;
    // What the lens covers so far: a point, then the ring, then the columns.
    let x0 = cx - 4 * s, x1 = cx + 4 * s, y0 = cy - 4 * s, y1 = cy + 4 * s;
    if (onCard && host.cardUnder(cx, cy, at)) { x0 = at[0]!; y0 = at[1]!; x1 = x0 + at[2]!; y1 = y0 + at[3]!; }
    const stage = this.reduced ? LENS.ringSteps + LENS.nameSteps : this.tick - this.onTick;

    if (this.live) {
      // How far the region reaches on the canvas: the ring's four sides, and every tile inside it.
      let reach = 4 * s;
      for (let q = 0; q < 4; q++) {
        lensEdge(this.geo, q, this.edge);
        if (!this.project(this.edge, f, w, h)) continue;
        reach = Math.max(reach, Math.abs(at[0]! - cx), Math.abs(at[1]! - cy));
      }
      const rows = this.rows, tx = this.tx, ty = this.ty, tsz = this.tsz, rank = this.rank, loc = this.loc;
      // The region's files first (nearest first: each gets a row), then the ones near it (a leader is cut at their tiles too).
      let n = 0, want = 0, tiles = 0;
      for (let j = 0; j < set.count && tiles < tx.length; j++) {
        const slot = set.slots[j]!;
        if (!host.locate(slot, loc)) continue;
        tx[tiles] = loc[0]!; ty[tiles] = loc[1]!; tsz[tiles] = loc[2]!;
        tiles++;
        if (j >= set.inside) continue;
        rank[n] = j;
        const half = (loc[2]! + 1) >> 1;
        rows.ax[n] = loc[0]! + (loc[2]! >> 1); rows.ay[n] = loc[1]! + (loc[2]! >> 1); rows.half[n] = half;
        reach = Math.max(reach, Math.abs(rows.ax[n]! - cx) + half, Math.abs(rows.ay[n]! - cy) + half);
        rows.len[n] = this.nameOf(map, slot).length;
        want = Math.max(want, rows.len[n]!);
        n++;
      }
      this.tiles = tiles;
      this.located = n;
      reach = Math.ceil(reach / s) * s;
      x0 = cx - reach; x1 = cx + reach; y0 = cy - reach; y1 = cy + reach;
      // The region is the lens's: an idle card drifting over it gives way, and no other plate is put on it.
      host.claim(x0, y0, 2 * reach, 2 * reach);
      rows.n = stage >= LENS.ringSteps ? n : 0;
      if (rows.n > 0) {
        const box = this.box;
        box[LB.CX] = cx; box[LB.CY] = cy; box[LB.R] = reach; box[LB.W] = w; box[LB.H] = h; box[LB.S] = s; box[LB.WANT] = want;
        // A column that would stand on a card that does not yield goes to the other side; with both held there are no rows.
        let allow = 3;
        for (let attempt = 0; attempt < 3; attempt++) {
          box[LB.ALLOW] = allow;
          lensLayout(rows, box);
          let blocked = 0;
          for (let side = 0; side < 2; side++) {
            const o = side * 4;
            if (rows.cols[o + 2]! > 0 && host.against(rows.cols[o]!, rows.cols[o + 1]!, rows.cols[o + 2]!, rows.cols[o + 3]!) >= 2) blocked |= 1 << side;
          }
          if (blocked === 0) break;
          allow &= ~blocked;
          if (allow === 0) { rows.chars = 0; rows.cols.fill(0); rows.side.fill(0); break; }
        }
        if (rows.chars === 0) this.held++;
        else this.drawRows(host, map, n, hover, selected, s);
        for (let side = 0; side < 2; side++) {
          const o = side * 4;
          if (rows.cols[o + 2]! <= 0) continue;
          x0 = Math.min(x0, rows.cols[o]!); x1 = Math.max(x1, rows.cols[o]! + rows.cols[o + 2]!);
          y0 = Math.min(y0, rows.cols[o + 1]!); y1 = Math.max(y1, rows.cols[o + 1]! + rows.cols[o + 3]!);
        }
      }
    }

    // The plate: the facts of the file under the ray; over empty ground, that there is no file here.
    let lines: LensLine[] | null = null;
    let slot = -1;
    if (stage < LENS.ringSteps) return;
    if (hover >= 0 && map.entryAt[hover]! >= 0) {
      if (this.linesFor !== hover || this.linesRev !== rev || this.linesAge !== age.made) {
        const facts = slotFacts(map, hover);
        this.lines = facts ? lensLines(facts, age.now) : [];
        // The fill it has on the wall, for the legend beside when it was used: found with the lines, not every frame.
        this.linesFill = facts ? AGE_FILL[ageStepAt(facts.lastUsed, age.cuts)]! : 0;
        this.linesFor = hover; this.linesRev = rev; this.linesAge = age.made;
      }
      lines = this.lines;
      slot = hover;
    } else if (this.live && set.inside === 0) lines = this.empty;
    if (!lines || lines.length === 0) return;

    const pad = 4 * s, lineH = FONT_LINE * s, capH = FONT_CAP * s;
    const iconPx = slot >= 0 ? ICON * 2 * s : 0;
    const legend = (ICON + 2) * s;
    let widest = 0;
    for (let i = 0; i < lines.length; i++) {
      const kind = lines[i]!.kind;
      const lead = kind === 'used' || kind === 'agent' || kind === 'you' || kind === 'node' ? legend : 0;
      widest = Math.max(widest, lead + lines[i]!.text.length * FONT_ADVANCE * s);
    }
    const plateW = pad + (iconPx ? iconPx + pad : 0) + widest + pad;
    const plateH = Math.max(iconPx, (lines.length - 1) * lineH + capH + 2 * s) + 2 * pad;
    spot[LP.X0] = x0; spot[LP.Y0] = y0; spot[LP.X1] = x1; spot[LP.Y1] = y1; spot[LP.PW] = plateW; spot[LP.PH] = plateH;
    spot[LP.W] = w; spot[LP.H] = h; spot[LP.S] = s; spot[LP.CX] = cx; spot[LP.CY] = cy;
    let px = 0, py = 0, found = 3;
    for (let n = 0; n < LENS_PLATE_SPOTS && found > 0; n++) {
      if (!lensPlateSpot(n, spot, at)) continue;
      const lies = host.against(at[0]!, at[1]!, plateW, plateH);
      if (lies < found) { found = lies; px = at[0]!; py = at[1]!; }
    }
    // Nowhere that is on the canvas and off every card that does not yield: no plate. The corner's readout has the name.
    if (found >= 2) { this.held++; return; }
    host.claim(px, py, plateW, plateH);
    this.plateDrawn = true;
    const missing = slot >= 0 && (host.bitsOf(slot) & TOUCH.missing) !== 0;
    host.rect(px, py, plateW, plateH, INK.bright);
    host.rect(px + s, py + s, plateW - 2 * s, plateH - 2 * s, INK.ground);
    let tx0 = px + pad;
    if (iconPx) {
      const glyph = host.glyphOf(slot);
      const gx = px + pad, gy = py + plateH - pad - iconPx;
      host.quad(gx, gy, iconPx, iconPx, (glyph % ICON_PER_ROW) * ICON_PITCH, ICON_Y + Math.floor(glyph / ICON_PER_ROW) * ICON_PITCH, ICON, ICON, missing ? INK.dim : INK.bright);
      if (missing) host.quad(gx, gy, iconPx, iconPx, BROKEN_X, BROKEN_Y, ICON, ICON, INK.white);
      tx0 += iconPx + pad;
    }
    const bits = slot >= 0 ? host.bitsOf(slot) : 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const y = py + plateH - pad - capH - i * lineH;
      let x = tx0;
      let ink: number = INK.text;
      if (line.kind === 'title') ink = INK.white;
      else if (line.kind === 'fault') ink = INK.bright;
      else if (line.kind === 'unknown') ink = INK.dim;
      else if (line.kind !== 'place') {
        // The legend beside the words: the fill as it is on the pin; the sign where it sits on the pin.
        let u = 0;
        if (line.kind === 'used') u = Math.min(SWATCHES - 1, this.linesFill) * ICON_PITCH;
        else {
          const n = line.kind === 'agent' ? 0 : line.kind === 'you' ? 1 : 2;
          u = (SWATCHES + n) * ICON_PITCH;
          // The older of two touches is said in the dimmer ink, as it is the smaller sign on the pin.
          if ((bits & TOUCH_SIGNS[n]!.older) !== 0) ink = INK.dim;
        }
        host.quad(x, y, ICON * s, ICON * s, u, EXTRA_Y, ICON, ICON, ink === INK.dim ? INK.dim : INK.bright);
        x += legend;
      }
      this.text(host, line.text, line.text.length, x, y, s, ink);
    }
  }

  /** The two columns: their grounds, each file's glyph, signs and name, and its leader back to its pin. */
  private drawRows(host: LensHost, map: WorldMap, n: number, hover: number, selected: number, s: number): void {
    const set = this.set!;
    const rows = this.rows, tx = this.tx, ty = this.ty, tsz = this.tsz, spans = this.spans;
    const chars = rows.chars;
    this.chars = chars;
    for (let side = 0; side < 2; side++) {
      const o = side * 4;
      if (rows.cols[o + 2]! <= 0) continue;
      const x = rows.cols[o]!, y = rows.cols[o + 1]!, cw = rows.cols[o + 2]!, ch = rows.cols[o + 3]!;
      host.claim(x, y, cw, ch);
      host.rect(x, y, cw, ch, INK.rule);
      host.rect(x + s, y + s, cw - 2 * s, ch - 2 * s, INK.ground);
    }
    const glyphPx = LENS.glyph * s, pad = LENS.pad * s;
    const first = this.onTick + LENS.ringSteps;
    for (let i = 0; i < n; i++) {
      const side = rows.side[i]!;
      if (side === 0) continue;
      const j = this.rank[i]!;
      const slot = set.slots[j]!;
      const since = this.reduced ? LENS.nameSteps : this.tick - Math.max(this.arrive[slot]!, first);
      if (since < 0) continue;
      const half = since < LENS.nameSteps ? INK.half : 0;
      const bits = host.bitsOf(slot);
      const missing = (bits & TOUCH.missing) !== 0;
      const under = slot === hover;
      const strength = set.strength[j]!;
      const ink = under ? INK.white : strength === 2 ? INK.bright : strength === 1 ? INK.text : INK.dim;
      const colX = rows.cols[side > 0 ? 4 : 0]!, colW = rows.cols[side > 0 ? 6 : 2]!;
      const rowY = rows.rowY[i]!;
      const mid = lensRowLine(rowY, s);
      // The glyph nearest the lens, the name beyond it: mirrored on the left.
      const gx = side > 0 ? colX + pad : colX + colW - pad - glyphPx;
      const gy = rowY + s;
      const glyph = host.glyphOf(slot);
      host.quad(gx, gy, glyphPx, glyphPx, (glyph % ICON_PER_ROW) * ICON_PITCH, ICON_Y + Math.floor(glyph / ICON_PER_ROW) * ICON_PITCH, ICON, ICON, (missing ? INK.dim : ink) | half);
      if (missing) host.quad(gx, gy, glyphPx, glyphPx, BROKEN_X, BROKEN_Y, ICON, ICON, ink | half);
      if (bits > TOUCH.missing) this.signs(host, bits, gx, gy, s, INK.white);
      const name = this.nameOf(map, slot);
      const shown = name.length < chars ? name.length : chars;
      const nameX = side > 0 ? gx + glyphPx + pad : gx - pad - shown * FONT_ADVANCE * s;
      this.text(host, name, chars, nameX, rowY + 4 * s, s, (missing && !under ? INK.dim : ink) | half);
      // Under the ray: a bar at the lens's side of its row. Chosen: a square at the far end.
      if (under) host.rect(side > 0 ? colX + s : colX + colW - 2 * s, rowY + 2 * s, s, (LENS.rowH - 4) * s, INK.white);
      if (slot === selected) host.rect(side > 0 ? colX + colW - 4 * s : colX + s, rowY + 6 * s, 3 * s, 3 * s, INK.bright);

      // The leader: level from the pin, up or down its own run, level into the row. Cut at every tile it meets.
      const run = rows.track[i]!;
      const yl = lensPinLine(rows.ay[i]!, s);
      spans[0] = side > 0 ? tx[i]! + tsz[i]! : run + s;
      spans[1] = side > 0 ? run : tx[i]!;
      let pieces = spans[1]! > spans[0]! ? 1 : 0;
      // Every tile it meets, the region's and its neighbours': the leader shows only in the ground between them.
      for (let m = 0; m < this.tiles && pieces > 0; m++) {
        if (m === i || yl >= ty[m]! + tsz[m]! || yl + s <= ty[m]!) continue;
        pieces = spanCut(spans, pieces, tx[m]!, tx[m]! + tsz[m]!);
      }
      const line = under ? INK.white : strength === 0 ? INK.dim : INK.text;
      for (let p = 0; p < pieces; p++) host.rect(spans[p * 2]!, yl, spans[p * 2 + 1]! - spans[p * 2]!, s, line);
      host.rect(run, Math.min(yl, mid), s, Math.abs(mid - yl) + s, line);
      if (side > 0) host.rect(run, mid, colX - run, s, line);
      else host.rect(colX + colW, mid, run - (colX + colW) + s, s, line);
      this.rowsDrawn++;
    }
  }

  stats(): LensStats {
    return {
      on: this.wanted, inside: this.set?.inside ?? 0, seen: this.located, rows: this.rowsDrawn, dropped: this.set?.dropped ?? 0, held: this.held, plate: this.plateDrawn, chars: this.chars,
      x: this.spring[LS.X]!, y: this.spring[LS.Y]!, open: this.wanted ? this.open : 0
    };
  }
}
