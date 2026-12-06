/**
 * The link, as the JARVIS window draws it (docs/15-LINK.md; docs/11 § The link on the globe).
 *
 * William, 2026-12-05: "I want the laptop to appear as the largest other planet / moon in JARVIS' ui
 * globe, and the connection between the laptop and the PC to be visually represented ... My laptop
 * SkynetOS should be aware that it is the moon and should center the moon in the graphic, whereas on
 * my PC the graphic remains as the main globe."
 *
 * Every DECISION of that picture is here, pure: which body the other machine is and where it orbits
 * (`LINK_MOON`, `LINK_GLOBE`, `peerSpec`), which grid the centre wears (`centreGrid`), where the
 * ribbon of light between the two starts and ends (`linkSpan`), what the ribbon looks like for a
 * state, a flow and a moment (`linkRibbon`, `ribbonLight`, `dashSpan`), which states are broken
 * (`isBroken`), how bright the other body is (`peerGain`), and the words and where they sit
 * (`peerLabel`, `selfLabel`, `placeLabel`). No DOM, no GL: src/renderer/hologram/globe.ts draws what
 * this says, and src/renderer/ui/HologramApp.tsx places the words.
 *
 * THE FIRST RULE: a solo machine (`view.peer === null`) gets nothing from this file. `peerSpec` is
 * null, the centre's grid is the globe's, the ribbon reaches nowhere, both labels are empty.
 *
 * THE SECOND: a link that is not there is never drawn as one. `offline`, `refused` and `unpaired`
 * are broken: the other body is a ghost and the ribbon stops short of it, or is not there at all.
 */

import { peerLine, type LinkPeerState, type LinkView } from './link.js';

/* ────────────────────────── the two bodies ────────────────────────── */

/**
 * A body on an orbit round the centre, in globe radii: the numbers globe.ts's `MoonSpec` takes, less
 * the id (the four moons hold files by id; this one holds none), and which grid it is drawn with.
 */
export interface LinkBodySpec {
  /** Orbit radius, in globe radii. */
  distance: number;
  /** The body's own radius, in globe radii. */
  radius: number;
  /** Orbit inclination (about x) and the turn of its ascending node (about y), radians. */
  incl: number;
  node: number;
  /** Orbit speed, radians per ms, and where it starts. */
  speed: number;
  phase: number;
  /** Its own spin, radians per ms, about a pole tilted by `tilt`. */
  spin: number;
  tilt: number;
  /** `moon`: the moons' sparse 30 degree grid. `globe`: the globe's own 15 degree grid. */
  grid: 'moon' | 'globe';
}

/**
 * On the PC: the laptop, the largest moon. A fifth of the globe where the four moons are a tenth to
 * an eighth. Its orbit is as far out as a body this size can go and still be whole in the square
 * window from any side (globe.ts `moonExtent` under 1 / GLOBE_R, held by test/hologram-globe.test.ts):
 * 1.41 radii, which leaves a fifth of a radius of sky between the two surfaces for the ribbon. A lap
 * takes 105 seconds: the largest is the slowest.
 */
export const LINK_MOON: LinkBodySpec = {
  distance: 1.41, radius: 0.2, incl: -0.42, node: 1.25, speed: 0.00006, phase: 1.1, spin: 0.0002, tilt: 0.2, grid: 'moon'
};

/**
 * On the laptop: the PC, the globe seen from its moon. The biggest body that still fits the window
 * and clears the centre: 0.26 of the centre's radius, 1.35 radii out (0.09 of a radius of sky). Drawn
 * with the globe's own dense grid, so it reads as the main globe and not as a fifth moon.
 */
export const LINK_GLOBE: LinkBodySpec = {
  distance: 1.35, radius: 0.26, incl: 0.26, node: 2.9, speed: 0.00005, phase: 0.4, spin: 0.00012, tilt: 0.38, grid: 'globe'
};

type Linked = Pick<LinkView, 'role' | 'peer'>;

/** The other machine's body for this view, or null: a solo machine draws nothing it did not draw before. */
export function peerSpec(view: Linked): LinkBodySpec | null {
  if (!view.peer) return null;
  if (view.role === 'primary') return LINK_MOON;
  if (view.role === 'satellite') return LINK_GLOBE;
  return null;
}

/**
 * The grid the CENTRE wears. On the satellite this machine is the moon, so the centre is drawn with
 * the moons' sparse grid; everywhere else it is the globe it always was. (The centre keeps its size
 * and its surface: pins, the land and the Workbench are placed on it either way.)
 */
export function centreGrid(view: Linked): 'globe' | 'moon' {
  return view.peer && view.role === 'satellite' ? 'moon' : 'globe';
}

/* ────────────────────────── broken, and how bright ────────────────────────── */

/** The link is not there: paired and unreachable, refused, or never paired. Drawn broken, never healthy. */
export function isBroken(state: LinkPeerState): boolean {
  return state === 'offline' || state === 'refused' || state === 'unpaired';
}

/** How much of its light a broken link's body keeps: a ghost. */
export const LINK_GHOST = 0.3;
/** The most a busy peer brightens: its CPU, 0..1, adds up to this much. */
export const LINK_LOAD_LIFT = 0.2;

/**
 * The other body's brightness against a moon's: a ghost when the link is broken, dimmer while it is
 * still being dialled or is too old to share work, whole when linked, and a little brighter with the
 * peer's own CPU when that was read (nothing is invented when it was not).
 */
export function peerGain(view: Pick<LinkView, 'peer'>): number {
  const peer = view.peer;
  if (!peer) return 0;
  if (isBroken(peer.state)) return LINK_GHOST;
  if (peer.state === 'linking') return 0.7;
  if (peer.state === 'old') return 0.85;
  return 1 + LINK_LOAD_LIFT * (peer.cpu ?? 0);
}

/* ────────────────────────── the ribbon ────────────────────────── */

/** One pulse crosses the ribbon in this long. */
export const LINK_PULSE_MS = 1600;
/** An idle link breathes once in this long. */
export const LINK_BREATH_MS = 3600;
/** A dash of a link being dialled moves one whole period outward in this long. */
export const LINK_MARCH_MS = 900;
/** How far a broken link's stub reaches from the centre, as a share of the way to the other body. */
export const LINK_STUB = 0.3;
/** A dialling link: this many dashes fit the way across, each lit for this share of its period. */
export const LINK_DASH = 0.25;
export const LINK_DUTY = 0.5;
/** A pulse: how much light it adds at its middle, and its half-width as a share of the ribbon. */
export const LINK_PULSE_GAIN = 0.5;
export const LINK_PULSE_W = 0.12;
/** A ribbon that stops short trails off over this share of what it did not reach. */
export const LINK_TAIL = 0.25;

/** What the ribbon is this frame. Positions run 0 (this machine's surface) to 1 (the other body's). */
export interface LinkRibbon {
  /** How far it reaches. 1 touches the other body; `LINK_STUB` is a broken link's stub; 0 draws nothing. */
  reach: number;
  /** Its steady light before depth, 0..1. */
  light: number;
  /** Dashes: the period as a share of the whole way (0: one unbroken ribbon), and the share of a period that is lit. */
  dash: number;
  duty: number;
  /** How far the dashes have marched outward, in periods, 0..1. */
  march: number;
  /** Where the travelling pulses are; the first `pulseCount` are this frame's. */
  pulses: Float32Array;
  pulseCount: number;
}

export function newLinkRibbon(): LinkRibbon {
  return { reach: 0, light: 0, dash: 0, duty: 1, march: 0, pulses: new Float32Array(2), pulseCount: 0 };
}

const frac = (x: number): number => x - Math.floor(x);

/**
 * The ribbon for a view at time `now` (ms), into `out` (nothing is allocated when one is passed).
 *
 *   linked    whole and steady. Pulses travel the way work is moving: `out` from this machine to the
 *             other, `in` from the other to this one, `both` one each way; `idle` none, and the
 *             ribbon breathes slowly instead.
 *   old       whole and steady, a little dimmer, and it never pulses: nothing is shared across it.
 *   linking   dashes marching outward from the centre.
 *   offline, refused   a short dim stub that trails off: the line is cut.
 *   unpaired  nothing: there never was a line.
 *
 * Reduced motion: nothing travels, marches or breathes. The state still reads from the stillness:
 * whole (linked, old), dashed (linking), a stub or nothing (broken).
 */
export function linkRibbon(view: Pick<LinkView, 'peer' | 'flow'>, now: number, reduced: boolean, out: LinkRibbon = newLinkRibbon()): LinkRibbon {
  out.reach = 0; out.light = 0; out.dash = 0; out.duty = 1; out.march = 0; out.pulseCount = 0;
  const peer = view.peer;
  if (!peer) return out;
  switch (peer.state) {
    case 'linked': {
      out.reach = 1;
      if (reduced) { out.light = 0.7; return out; }
      if (view.flow === 'idle') {
        out.light = 0.62 + 0.14 * Math.sin((now / LINK_BREATH_MS) * 2 * Math.PI);
        return out;
      }
      out.light = 0.7;
      const t = frac(now / LINK_PULSE_MS);
      if (view.flow === 'out' || view.flow === 'both') out.pulses[out.pulseCount++] = t;
      // The one coming in is half a crossing behind the one going out, so the two pass each other and never start together.
      if (view.flow === 'in' || view.flow === 'both') out.pulses[out.pulseCount++] = 1 - frac(t + (view.flow === 'both' ? 0.5 : 0));
      return out;
    }
    case 'old':
      out.reach = 1; out.light = 0.55;
      return out;
    case 'linking':
      out.reach = 1; out.light = 0.6; out.dash = LINK_DASH; out.duty = LINK_DUTY;
      out.march = reduced ? 0 : frac(now / LINK_MARCH_MS);
      return out;
    case 'offline':
    case 'refused':
      out.reach = LINK_STUB; out.light = 0.4;
      return out;
    default:
      return out;
  }
}

/**
 * The ribbon's light at `u` (0 this machine .. 1 the other body), before depth: its steady light,
 * each pulse a bump, nothing past its reach, and a ribbon that stops short trails off to nothing at
 * its end so a stub reads as cut and not as a short whole link. Dashes are not in here: the gaps are
 * geometry (`dashSpan`).
 */
export function ribbonLight(r: Readonly<LinkRibbon>, u: number): number {
  if (u < 0 || u > r.reach) return 0;
  let i = r.light;
  for (let k = 0; k < r.pulseCount; k++) {
    const d = (u - r.pulses[k]!) / LINK_PULSE_W;
    i += LINK_PULSE_GAIN * Math.exp(-d * d);
  }
  const tail = LINK_TAIL * (1 - r.reach);
  if (tail > 1e-4) i *= Math.min(1, (r.reach - u) / tail);
  return i;
}

/** How many dashes can show at once: the periods in its reach, and one more for the dash marching in at the root. */
export function dashCount(r: Readonly<LinkRibbon>): number {
  return r.dash > 0 && r.reach > 0 ? Math.ceil(r.reach / r.dash) + 1 : 0;
}

/**
 * Dash `k`'s two ends along the ribbon into `out[0]`, `out[1]`, cut to what the ribbon reaches; false
 * when nothing of it is left. Dash 0 is the one entering at the centre; as `march` goes 0 to 1 every
 * dash moves one period OUTWARD and lands where the next one started, so the march never jumps.
 */
export function dashSpan(r: Readonly<LinkRibbon>, k: number, out: Float64Array | Float32Array | number[]): boolean {
  if (r.dash <= 0) return false;
  const start = (k - 1 + r.march) * r.dash;
  const u0 = Math.max(0, start);
  const u1 = Math.min(r.reach, start + r.dash * r.duty);
  if (u1 - u0 <= 1e-4) return false;
  out[0] = u0; out[1] = u1;
  return true;
}

/**
 * The ribbon's two ends in view space, into `out` (root x, y, z, then tip x, y, z): from the point of
 * the centre's surface that faces the other body (radius `surface` about the origin) straight to the
 * other body's near surface. Both are on the line of centres, so the ribbon never passes through
 * either body. False when the two surfaces touch or overlap: there is no sky to cross.
 */
export function linkSpan(cx: number, cy: number, cz: number, peerRadius: number, surface: number, out: Float64Array | Float32Array | number[]): boolean {
  const d = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (!(d - peerRadius > surface + 1e-6)) return false;
  const nx = cx / d, ny = cy / d, nz = cz / d;
  const tip = d - peerRadius;
  out[0] = nx * surface; out[1] = ny * surface; out[2] = nz * surface;
  out[3] = nx * tip; out[4] = ny * tip; out[5] = nz * tip;
  return true;
}

/* ────────────────────────── the words ────────────────────────── */

/**
 * The line beside the other body: `peerLine` (link.ts), the same words the LINK panel uses. In stream
 * mode the machine's name is left out (docs/07 § Streaming safety: a hostname is not for the stream)
 * and the line says PC or LAPTOP in its place. Empty on a solo machine.
 */
export function peerLabel(view: LinkView, streamMode = false): string {
  if (!view.peer) return '';
  return peerLine(streamMode ? { ...view, peer: { ...view.peer, name: '' } } : view);
}

/**
 * On the satellite only: one small line saying this machine is the moon. Empty on the PC and on a
 * solo machine, where the centre is the globe it always was and needs no caption.
 */
export function selfLabel(view: LinkView, streamMode = false): string {
  if (!view.peer || view.role !== 'satellite') return '';
  const name = streamMode ? '' : view.self.name.toUpperCase();
  return `${name || 'THIS MACHINE'} · THE MOON`;
}

/** Where the label may go, CSS pixels in the stage's own box. One object, refilled when the window is re-measured. */
export interface LabelRoom {
  /** The stage. */
  stageW: number;
  stageH: number;
  /** The label's own measured size. */
  w: number;
  h: number;
  /** Kept clear at the stage's top (the corner readouts) and at its foot (a caption that rises over it). */
  top: number;
  foot: number;
  /** The centre panel's box: its centre and half-size. While `panel` is true (something is at the centre) the label never touches it. */
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
  panel: boolean;
  /** Between the body's edge, or the panel's, and the label. */
  gap: number;
}

/**
 * The centre panel's largest box as scene.ts draws it, half-size in CSS pixels into `out` (half-width,
 * half-height): the content texture (`panelW` x `panelH` device pixels: content.ts CONTENT_W x
 * PAPER_H) in whole multiples, as many as fit 1.3 globe radii across and never fewer than one.
 * `radiusCss` is the globe's radius on screen.
 */
export function centreKeepOut(radiusCss: number, dpr: number, out: Float64Array | number[], panelW = 192, panelH = 256): void {
  const ratio = dpr > 0 ? dpr : 1;
  const times = Math.max(1, Math.floor((radiusCss * ratio * 1.3) / panelW));
  out[0] = Math.max(radiusCss * 0.75, (panelW * times) / 2 / ratio);
  out[1] = Math.max(radiusCss, (panelH * times) / 2 / ratio);
}

function hits(x: number, y: number, room: Readonly<LabelRoom>): boolean {
  return room.panel && x < room.cx + room.halfW && x + room.w > room.cx - room.halfW && y < room.cy + room.halfH && y + room.h > room.cy - room.halfH;
}

function tryLabel(bx: number, by: number, br: number, room: Readonly<LabelRoom>, below: boolean, out: Int32Array | number[]): boolean {
  const x = Math.round(Math.min(Math.max(0, room.stageW - room.w), Math.max(0, bx - room.w / 2)));
  let y = below ? by + br + room.gap : by - br - room.gap - room.h;
  // Over the centre panel's box: out past its edge on the same side, never across it.
  if (hits(x, y, room)) y = below ? room.cy + room.halfH + room.gap : room.cy - room.halfH - room.gap - room.h;
  const lo = room.top;
  const hi = room.stageH - room.foot - room.h;
  if (hi < lo) return false;
  y = Math.round(Math.min(hi, Math.max(lo, y)));
  if (hits(x, y, room)) return false;
  out[0] = x; out[1] = y;
  return true;
}

/**
 * Where the label's top-left corner goes for a body drawn at (`bx`, `by`) with radius `br` (CSS
 * pixels, the stage's box): centred under the body when the body is in the lower half of the picture
 * and over it when it is in the upper, so the words are always on the body's outer side; held inside
 * the stage, off the corner readouts and off the foot a caption rises over; and, while something is at
 * the centre (`room.panel`), never on the centre panel's box. Whole pixels into `out[0]`, `out[1]`.
 * False when there is no such place (the panel is open and the window too small to hold a line clear
 * of it): the label is then not shown, rather than shown over the panel. The body and the ribbon
 * still say what the link is.
 */
export function placeLabel(bx: number, by: number, br: number, room: Readonly<LabelRoom>, out: Int32Array | number[]): boolean {
  if (!(room.w > 0 && room.h > 0 && room.stageW > 0 && room.stageH > 0)) return false;
  const below = by >= room.cy;
  return tryLabel(bx, by, br, room, below, out) || tryLabel(bx, by, br, room, !below, out);
}
