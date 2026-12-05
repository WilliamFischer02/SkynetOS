import { VIEW_DISTANCE, projectCloud, scaleTop, type VaultNode } from './vault-graph.js';

/**
 * The vault matrix drawn into whole pixels: pure, no DOM, no React, no CSS. The console's chat
 * window draws it (src/renderer/ui/console/vault-matrix.tsx), and any other window can (the JARVIS
 * hologram, the Workbench HUD) by giving it a buffer, a rotation and a palette.
 *
 * Anti-mush by construction (docs/02): the buffer is 32-bit pixels and every pixel written is one of
 * the palette's colours, whole. Dots are round dots of a whole-pixel diameter, links are one-pixel
 * Bresenham lines, and every "opacity" is a darker colour of the same palette or an ordered dither
 * of the dot's own pixels, never alpha. The caller scales the buffer up a whole number of times with
 * smoothing off.
 *
 * CLARITY (William, 2026-12-05: "make unconnected or exterior dots half opacity and smaller, vary
 * the scale of all dots to a higher degree ... lowers opacity at the parts of the dot matrix closest
 * to user ... and farthest from the user ... with the innermost dots remaining closes to 100
 * opacity"). Three rules, each pure and exported:
 * - DEPTH (`depthVisibility`): a dot in the middle band of the cloud's depth is at full; toward the
 *   front and the back it falls to DEPTH_FLOOR. Measured against the cloud's own radius, so it is
 *   the same at every turn of the same cloud, and it changes as the cloud turns.
 * - OUTSIDE THE CORE (`classifyCloud`): a note with no link in or out (UNCONNECTED, the layout's
 *   halo) and the outermost fifth of the linked notes by distance from the centre (EXTERIOR) are
 *   drawn at half the visibility and smaller (`outerDiameter`). Distances from the centre do not
 *   change with a turn, so neither does the rule.
 * - SIZE (`dotDiameter`): a whole-pixel diameter from 1 (never used) up to the picture's largest, on
 *   a log scale of opens and reads, so the long tail of a real vault's counts is spread out.
 * Visibility becomes pixels in `dotShade`: the step of the dot's own colour ramp, at full or at half
 * of its pixels, whose brightness (read from the palette itself) is nearest. The dot in focus, the
 * chosen dot, the marked file, the notes linked to the focus and an unreadable note are never dimmed.
 */

/** A #rrggbb as the 32-bit little-endian pixel ImageData stores (ABGR), opaque. */
export function pixelOf(hex: string): number {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return (0xff000000 | ((n & 0xff) << 16) | (n & 0xff00) | ((n >> 16) & 0xff)) >>> 0;
}

/** The nine colours the cloud uses, as pixels (`pixelOf`). The console passes its --cx-* colours. */
export interface CloudPalette {
  /** The ground, when the cloud clears its buffer. */
  bg: number;
  /** Links, and cloud-only notes at the back. */
  line: number;
  /** Notes at the back; cloud-only notes at the front. */
  dim: number;
  /** Notes at the front; the links of the note in focus. */
  ink: number;
  /** The note in focus. */
  bright: number;
  /** The notes linked to the note in focus; the ring of a chosen note not in focus. */
  text: number;
  /** Attachments at the front, and at the back. */
  copper: number;
  copperDark: number;
  /** A note that could not be read. */
  fault: number;
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Whether this pixel is lit at this density, 0 to 1, by the ordered dither. */
const lit = (x: number, y: number, level: number): boolean => level * 16 > BAYER[((y & 3) << 2) | (x & 3)]!;

/** A buffer of whole pixels. `data` may be an ImageData's own buffer viewed as Uint32Array. */
export class PixelFrame {
  readonly data: Uint32Array;

  constructor(readonly width: number, readonly height: number, data?: Uint32Array) {
    this.data = data ?? new Uint32Array(width * height);
    if (this.data.length < width * height) throw new Error('PixelFrame: the buffer is smaller than width × height');
  }

  clear(colour: number): void {
    this.data.fill(colour, 0, this.width * this.height);
  }

  set(x: number, y: number, colour: number): void {
    if (x >= 0 && y >= 0 && x < this.width && y < this.height) this.data[y * this.width + x] = colour;
  }

  /** Bresenham, whole pixels, optionally dithered to a density. */
  line(x0: number, y0: number, x1: number, y1: number, colour: number, level = 1): void {
    let x = Math.round(x0);
    let y = Math.round(y0);
    const xe = Math.round(x1);
    const ye = Math.round(y1);
    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(xe), Math.abs(ye)) > 20000) return;
    const dx = Math.abs(xe - x);
    const dy = -Math.abs(ye - y);
    const sx = x < xe ? 1 : -1;
    const sy = y < ye ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 40000; guard++) {
      if (level >= 1 || lit(x, y, level)) this.set(x, y, colour);
      if (x === xe && y === ye) return;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }

  /**
   * A round dot of a whole-pixel diameter, 1 up: an odd one is centred on (cx, cy) and is exactly
   * `disc((d - 1) / 2)`; an even one is centred on the corner below and to the right of it. At a
   * `density` under 1, only that part of its pixels is lit, by the ordered dither anchored to the
   * dot itself (so the pattern does not crawl as the dot moves), and its centre always is.
   */
  dot(cx: number, cy: number, diameter: number, colour: number, density = 1): void {
    const d = diameter >= 1 ? Math.floor(diameter) : 1;
    if (d === 1) {
      this.set(cx, cy, colour);
      return;
    }
    const lo = -((d - 1) >> 1);
    const c = lo + (d - 1) / 2;
    const limit = (d * d) / 4 - 0.25;
    const full = density >= 1;
    for (let j = 0; j < d; j++) {
      const dy = lo + j;
      const ey = dy - c;
      for (let i = 0; i < d; i++) {
        const dx = lo + i;
        const ex = dx - c;
        if (ex * ex + ey * ey > limit) continue;
        if (!full && (dx !== 0 || dy !== 0) && !lit(i, j, density)) continue;
        this.set(cx + dx, cy + dy, colour);
      }
    }
  }

  /** A filled disc of whole-number radius; radius 0 is one pixel. */
  disc(cx: number, cy: number, r: number, colour: number): void {
    if (r <= 0) {
      this.set(cx, cy, colour);
      return;
    }
    const limit = r * r + r;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= limit) this.set(cx + dx, cy + dy, colour);
  }

  /** A one-pixel ring, by the midpoint circle. */
  ring(cx: number, cy: number, r: number, colour: number): void {
    let x = r;
    let y = 0;
    let err = 1 - r;
    while (x >= y) {
      this.set(cx + x, cy + y, colour);
      this.set(cx + y, cy + x, colour);
      this.set(cx - y, cy + x, colour);
      this.set(cx - x, cy + y, colour);
      this.set(cx - x, cy - y, colour);
      this.set(cx - y, cy - x, colour);
      this.set(cx + y, cy - x, colour);
      this.set(cx + x, cy - y, colour);
      y++;
      if (err < 0) err += 2 * y + 1;
      else {
        x--;
        err += 2 * (y - x) + 1;
      }
    }
  }
}

/** Each node's linked nodes, both ways. A link to a node that is not there is left out. */
export function neighboursOf(count: number, edges: readonly (readonly [number, number])[]): number[][] {
  const out: number[][] = Array.from({ length: count }, () => []);
  for (const [a, b] of edges) {
    if (a < 0 || b < 0 || a >= count || b >= count || a === b) continue;
    out[a]!.push(b);
    out[b]!.push(a);
  }
  return out;
}

/** What to draw: the nodes (kind and state), where each is (x, y, z, the unit ball), the links, and how much each was used. */
export interface CloudScene {
  nodes: readonly Pick<VaultNode, 'kind' | 'state'>[];
  positions: ArrayLike<number>;
  edges: readonly (readonly [number, number])[];
  /** Opens and reads together, per node: the dot's size. */
  used: ArrayLike<number>;
  /** The top of the size scale; `scaleTop(used)` when left out. */
  top?: number;
  /** `neighboursOf(nodes.length, edges)`, when the caller keeps it between frames. */
  neighbours?: readonly (readonly number[])[];
}

/** How to look at it. */
export interface CloudView {
  yaw: number;
  pitch: number;
  /** The biggest dot's radius in pixels: its diameter, 2r + 1, is the top of the size scale. */
  maxRadius: number;
  /** The note in focus (hovered or chosen): bright, ringed, its links in ink. */
  focus: number | null;
  /** The chosen note, ringed when it is not the one in focus. Never dimmed. */
  selected: number | null;
  /** A note marked by the caller (the file in focus elsewhere): drawn whole, never dimmed. */
  marked?: number | null;
  /** Clear to this first; `undefined` is the palette's ground, `null` draws over what is in the buffer. */
  background?: number | null;
}

/** Arrays kept between frames so a frame allocates nothing. `flags` and `radii` are made when left out. */
export interface CloudScratch {
  projected: Float32Array;
  order: Uint32Array;
  /** One per node: LOOSE, EXTERIOR and the raster's own marks. */
  flags?: Uint8Array;
  /** One per node: the linked notes' distances from the centre, for the exterior's cut. */
  radii?: Float32Array;
}

/* ────────────────────────── depth ────────────────────────── */

/** Half the cloud's depth either side of its middle stays at full, as a part of its radius. */
export const DEPTH_CORE = 0.3;
/** What is left at the very front and the very back. */
export const DEPTH_FLOOR = 0.4;

/**
 * How visible a dot is for its depth, 0..1. `z` is its place along the view, from -1 (the back of
 * the cloud's sphere) through 0 (its middle) to 1 (the front): full within DEPTH_CORE, then down by a
 * smoothstep to DEPTH_FLOOR at the sphere's front and back, the same both ways.
 */
export function depthVisibility(z: number): number {
  if (Number.isNaN(z)) return 1;
  const a = z < 0 ? -z : z;
  if (a <= DEPTH_CORE) return 1;
  const t = a >= 1 ? 1 : (a - DEPTH_CORE) / (1 - DEPTH_CORE);
  return 1 - (1 - DEPTH_FLOOR) * t * t * (3 - 2 * t);
}

/** A link whose middle is this visible or more is drawn whole; dimmer than that, at half its pixels. */
export const LINK_FULL = 0.75;

/* ────────────────────────── outside the core ────────────────────────── */

/** A note with no link in or out: the layout's halo. */
export const LOOSE = 1;
/** One of the outermost linked notes. */
export const EXTERIOR = 2;
/** The raster's own marks, in the same flags. */
const NEAR_FOCUS = 4;
const LINKED = 8;
/** The part of the linked notes, furthest from the centre, that is EXTERIOR. */
export const SHELL_PART = 0.2;
/** Fewer linked notes than this make no core to set an outside against: none is EXTERIOR. */
export const SHELL_MIN_LINKED = 10;
/** How visible an unconnected or exterior dot is, against a linked inner one at the same depth. */
export const OUTER_VISIBILITY = 0.5;

/** The k-th smallest of a[0..count), in place (Hoare's selection). */
function selectNth(a: Float32Array, count: number, k: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i]! < pivot) i++;
      while (a[j]! > pivot) j--;
      if (i <= j) {
        const t = a[i]!;
        a[i] = a[j]!;
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k]!;
  }
  return a[k]!;
}

/**
 * Mark each node LOOSE (no link in or out; a link to itself or to a node that is not there is no
 * link) or EXTERIOR (among the linked notes, one of the SHELL_PART furthest from the centre), into
 * `flags`. Both only when there is a core to set them against: at least SHELL_MIN_LINKED linked
 * notes. A repo's markdown hardly links (this one: 3 of 392), and halving every dot of a cloud that
 * is all halo would only darken the picture and hide its sizes. `radii` is scratch, one per node.
 * Returns the cloud's radius, the furthest any note lies from the centre: what depth is measured in.
 * Reads only where the notes sit, so a turn of the cloud changes nothing here.
 */
export function classifyCloud(positions: ArrayLike<number>, n: number, edges: readonly (readonly [number, number])[], flags: Uint8Array, radii: Float32Array): number {
  flags.fill(0, 0, n);
  for (const [a, b] of edges) {
    if (a === b || !(a >= 0 && b >= 0 && a < n && b < n)) continue;
    flags[a] = LINKED;
    flags[b] = LINKED;
  }
  let far = 0;
  let m = 0;
  for (let i = 0; i < n; i++) {
    const px = positions[i * 3] ?? 0;
    const py = positions[i * 3 + 1] ?? 0;
    const pz = positions[i * 3 + 2] ?? 0;
    const r = Math.sqrt(px * px + py * py + pz * pz);
    if (r > far) far = r;
    if (flags[i]! & LINKED) radii[m++] = r;
  }
  if (m >= SHELL_MIN_LINKED) {
    const cut = selectNth(radii, m, Math.ceil(m * (1 - SHELL_PART)) - 1);
    for (let i = 0; i < n; i++) {
      if (!(flags[i]! & LINKED)) {
        flags[i] = LOOSE;
        continue;
      }
      const px = positions[i * 3] ?? 0;
      const py = positions[i * 3 + 1] ?? 0;
      const pz = positions[i * 3 + 2] ?? 0;
      // Compared as the cut was stored, so the note at the cut is never on both sides of it.
      if (Math.fround(Math.sqrt(px * px + py * py + pz * pz)) > cut) flags[i] = LINKED | EXTERIOR;
    }
  }
  return far;
}

/* ────────────────────────── size ────────────────────────── */

/**
 * A dot's diameter in whole pixels: 1 for a note never opened or read; otherwise from 2 up to
 * `maxDiameter` at the top of the scale (and beyond it), by the log of its count. A log, because a
 * real vault's counts are a long tail: one note read a dozen times, most once or twice. On the old
 * area scale those few were all the same small dot; here 1, 2, 3, 4, 6 and 12 of a top of 12 are
 * six different sizes in a picture whose largest dot is 7 pixels across.
 */
export function dotDiameter(count: number, top: number, maxDiameter: number): number {
  const most = maxDiameter >= 1 ? Math.floor(maxDiameter) : 1;
  if (!(count > 0) || !(top > 0) || most <= 1) return 1;
  const level = Math.min(1, Math.log1p(count) / Math.log1p(top));
  return Math.min(most, 2 + Math.round(level * (most - 2)));
}

/** An unconnected or exterior dot's diameter, against a linked inner one's. */
export const OUTER_SIZE = 0.7;

/** Smaller (by OUTER_SIZE, at least a pixel from 3 up), and a note that was used never as small as one never used. */
export function outerDiameter(diameter: number, count: number): number {
  if (!(diameter > 1)) return 1;
  const smaller = Math.min(diameter - 1, Math.round(diameter * OUTER_SIZE));
  return Math.max(count > 0 ? 2 : 1, smaller);
}

/* ────────────────────────── visibility in whole pixels ────────────────────────── */

/**
 * A dot this many pixels across or more may be drawn at half its pixels; a smaller one only takes a
 * darker colour (a dithered 3 or 4 is a scatter, not a dot).
 */
export const DITHER_MIN = 5;

const luminance = (p: number): number => 0.2126 * (p & 0xff) + 0.7152 * ((p >>> 8) & 0xff) + 0.0722 * ((p >>> 16) & 0xff);

/** How bright a palette colour is over the ground, as a part of `top`'s: 1 for `top`, 0 for the ground. */
export function relativeBrightness(colour: number, ground: number, top: number): number {
  const span = luminance(top) - luminance(ground);
  if (!(span > 0)) return 1;
  return (luminance(colour) - luminance(ground)) / span;
}

/**
 * The pixels for a visibility, 0..1: which step of a colour ramp (`rel`, each step's brightness, the
 * first the brightest) at full or at half of the dot's pixels, whichever is nearest. As a code:
 * step × 2, plus 1 for half. `ditherable` false (a small dot): full pixels only, a darker step.
 */
export function dotShade(visibility: number, rel: ArrayLike<number>, steps: number, ditherable: boolean): number {
  let best = 0;
  let gap = Infinity;
  for (let s = 0; s < steps; s++) {
    const full = rel[s]!;
    const d = Math.abs(full - visibility);
    if (d < gap) { gap = d; best = s * 2; }
    if (!ditherable) continue;
    const h = Math.abs(full * 0.5 - visibility);
    if (h < gap) { gap = h; best = s * 2 + 1; }
  }
  return best;
}

/** The three ramps' brightness, refilled each call: notes (ink, dim, line), notes in the cloud (dim, line), attachments (copper, copperDark). */
const NOTE_REL = new Float64Array(3);
const CLOUD_REL = new Float64Array(2);
const FILE_REL = new Float64Array(2);

/**
 * Draw the cloud into `frame`. Returns where each dot landed (x, y and depth, in frame pixels): what
 * `nearestPoint` and `stepInScreen` pick from.
 */
export function rasteriseCloud(frame: PixelFrame, scene: CloudScene, view: CloudView, palette: CloudPalette, scratch?: CloudScratch): Float32Array {
  const n = scene.nodes.length;
  const projected = scratch && scratch.projected.length >= n * 3 ? scratch.projected : new Float32Array(n * 3);
  const order = scratch && scratch.order.length >= n ? scratch.order : new Uint32Array(n);
  if (view.background !== null) frame.clear(view.background ?? palette.bg);
  if (n === 0) return projected;
  const flags = scratch?.flags && scratch.flags.length >= n ? scratch.flags : new Uint8Array(n);
  const radii = scratch?.radii && scratch.radii.length >= n ? scratch.radii : new Float32Array(n);

  projectCloud(scene.positions, view.yaw, view.pitch, frame, projected);
  const extent = classifyCloud(scene.positions, n, scene.edges, flags, radii) || 1;
  const x = (i: number): number => Math.round(projected[i * 3]!);
  const y = (i: number): number => Math.round(projected[i * 3 + 1]!);
  /** -1 the back of the cloud's sphere, 1 its front. */
  const along = (i: number): number => (VIEW_DISTANCE - projected[i * 3 + 2]!) / extent;
  const top = scene.top ?? scaleTop(Array.from(scene.used));
  const most = 2 * Math.max(0, Math.floor(view.maxRadius)) + 1;
  const diameter = (i: number): number => dotDiameter(scene.used[i] ?? 0, top, most);

  NOTE_REL[0] = 1;
  NOTE_REL[1] = relativeBrightness(palette.dim, palette.bg, palette.ink);
  NOTE_REL[2] = relativeBrightness(palette.line, palette.bg, palette.ink);
  CLOUD_REL[0] = NOTE_REL[1];
  CLOUD_REL[1] = NOTE_REL[2];
  FILE_REL[0] = 1;
  FILE_REL[1] = relativeBrightness(palette.copperDark, palette.bg, palette.copper);

  // Every link, whole through the middle of the cloud and at half its pixels toward the front and back.
  for (const [a, b] of scene.edges) {
    if (a >= n || b >= n) continue;
    frame.line(x(a), y(a), x(b), y(b), palette.line, depthVisibility((along(a) + along(b)) / 2) >= LINK_FULL ? 1 : 0.5);
  }
  const focus = view.focus !== null && view.focus < n ? view.focus : null;
  if (focus !== null) {
    const around = scene.neighbours?.[focus] ?? neighboursOf(n, scene.edges)[focus] ?? [];
    for (const other of around) {
      if (other < 0 || other >= n) continue;
      flags[other] = flags[other]! | NEAR_FOCUS;
      frame.line(x(focus), y(focus), x(other), y(other), palette.ink);
    }
  }
  const selected = view.selected !== null && view.selected < n ? view.selected : null;
  const marked = view.marked !== null && view.marked !== undefined && view.marked < n ? view.marked : null;

  // The dots, the furthest first so the nearer cover them.
  const count = Math.min(n, order.length);
  for (let i = 0; i < count; i++) order[i] = i;
  const sorted = order.subarray(0, count).sort((a, b) => projected[b * 3 + 2]! - projected[a * 3 + 2]!);
  for (const i of sorted) {
    const node = scene.nodes[i]!;
    const mark = flags[i]!;
    let d = diameter(i);
    // Never dimmed: what he is looking at, what is linked to it, and a note that could not be read.
    if (mark & NEAR_FOCUS) {
      frame.dot(x(i), y(i), d, palette.text);
      continue;
    }
    if (node.kind !== 'attachment' && node.state === 'unreadable') {
      frame.dot(x(i), y(i), d, palette.fault);
      continue;
    }
    const kept = i === selected || i === marked || i === focus;
    const outside = !kept && (mark & (LOOSE | EXTERIOR)) !== 0;
    if (outside) d = outerDiameter(d, scene.used[i] ?? 0);
    const visibility = kept ? 1 : depthVisibility(along(i)) * (outside ? OUTER_VISIBILITY : 1);
    const ditherable = d >= DITHER_MIN;
    if (node.kind === 'attachment') {
      const code = dotShade(visibility, FILE_REL, 2, ditherable);
      frame.dot(x(i), y(i), d, code >> 1 ? palette.copperDark : palette.copper, code & 1 ? 0.5 : 1);
    } else if (node.state === 'cloud') {
      const code = dotShade(visibility, CLOUD_REL, 2, ditherable);
      frame.dot(x(i), y(i), d, code >> 1 ? palette.line : palette.dim, code & 1 ? 0.5 : 1);
    } else {
      const code = dotShade(visibility, NOTE_REL, 3, ditherable);
      const step = code >> 1;
      frame.dot(x(i), y(i), d, step === 0 ? palette.ink : step === 1 ? palette.dim : palette.line, code & 1 ? 0.5 : 1);
    }
  }

  if (selected !== null && selected !== focus) frame.ring(x(selected), y(selected), (diameter(selected) >> 1) + 2, palette.text);
  if (focus !== null) {
    const d = diameter(focus);
    frame.dot(x(focus), y(focus), d, palette.bright);
    frame.ring(x(focus), y(focus), (d >> 1) + 2, palette.bright);
  }
  return projected;
}
