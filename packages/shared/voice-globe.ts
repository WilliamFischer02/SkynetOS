import { LEVEL_BANDS } from './speech-levels.js';
import type { CloudPalette, PixelFrame } from './vault-raster.js';

/**
 * JARVIS'S VOICE AS A SMALL GLOBE (William, 2026-12-05): inside the Workbench "his voice could be
 * moved into the workbench / a smaller voice specific (not the main file globe) globe that reacts to
 * his voice waveform", pinned to the view.
 *
 * Pure: a buffer of whole pixels in, nothing else touched. The levels are the ones the orb itself
 * reacts to (packages/shared/holo-reaction.ts `ReactionFrame`: JARVIS's own bands and the
 * microphone's, each smoothed), so the small globe and the big one never disagree about what is
 * being heard. Each latitude is one band, low at the south pole to high at the north: JARVIS's
 * voice pushes its ring of dots OUT, the microphone draws it IN, as the orb's own shader does.
 *
 * Anti-mush (docs/02), as packages/shared/vault-raster.ts: every pixel written is a palette colour,
 * whole; dots are single pixels or 2 x 2 squares; the back of the globe is a darker colour of the
 * same palette and an ordered dither, never alpha. Pixels it does not write stay as they were (the
 * caller clears to transparent: the glass disc is drawn here, the rest of the box is left clear).
 * No allocation per frame: the points are made once.
 */

/** Latitude rings, south to north: one band each (LEVEL_BANDS of them), and the two poles. */
const RINGS = LEVEL_BANDS;
/** Dots on the equator; fewer toward the poles, in proportion to the ring's length. */
const EQUATOR_DOTS = 28;

/** Unit vectors of every dot, x y z, and the band of each: made once. */
const POINTS: { xyz: Float32Array; band: Uint8Array; count: number } = (() => {
  const xyz: number[] = [];
  const band: number[] = [];
  for (let r = 0; r < RINGS; r++) {
    // Latitudes evenly between -70 and +70 degrees: the poles are drawn as their own two dots.
    const lat = ((-70 + (140 * r) / (RINGS - 1)) * Math.PI) / 180;
    const n = Math.max(6, Math.round(EQUATOR_DOTS * Math.cos(lat)));
    for (let k = 0; k < n; k++) {
      const lon = (2 * Math.PI * (k + (r % 2) * 0.5)) / n;
      xyz.push(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
      band.push(r);
    }
  }
  xyz.push(0, -1, 0, 0, 1, 0);
  band.push(0, RINGS - 1);
  return { xyz: Float32Array.from(xyz), band: Uint8Array.from(band), count: band.length };
})();

/** How many dots the globe has: the same every frame. */
export const VOICE_GLOBE_DOTS = POINTS.count;

/** How far a band at full level moves its ring, as a part of the radius. */
export const VOICE_OUT = 0.32;
export const VOICE_IN = 0.22;
const TILT = 0.42;

export interface VoiceGlobeView {
  /** The globe's turn about its axis, radians: the caller advances it on its own clock. */
  spin: number;
  /** JARVIS's voice, LEVEL_BANDS values 0..1, low to high (`ReactionFrame.outBands`). */
  outBands: ArrayLike<number>;
  /** The microphone, the same (`ReactionFrame.inBands`). Pass zeros when the LISTENING light is off. */
  inBands: ArrayLike<number>;
  /** 0..1, both together (`ReactionFrame.energy`): the rim brightens with it. */
  energy: number;
  /** The pointer or a hand's ray is on it: the rim is drawn bright, so he can see what a select would do. */
  hover: boolean;
  /** The microphone is open (the LISTENING light): a second, inner rim, in the palette's `text` colour. */
  listening: boolean;
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const lit = (x: number, y: number, level: number): boolean => level * 16 > BAYER[((y & 3) << 2) | (x & 3)]!;

/** A band's level, finite and in 0..1; a missing band is silence. */
function level(bands: ArrayLike<number>, i: number): number {
  const v = bands[i];
  return typeof v === 'number' && v > 0 ? (v < 1 ? v : 1) : 0;
}

/**
 * Draw the voice globe into the middle of `frame`: a glass disc of the ground colour with a rim,
 * and every dot where JARVIS's voice and the microphone have moved it. The globe's resting radius is
 * a little under a third of the frame's shorter side, so a full push stays inside the frame.
 */
export function rasteriseVoiceGlobe(frame: PixelFrame, view: VoiceGlobeView, palette: CloudPalette): void {
  const side = Math.min(frame.width, frame.height);
  const cx = Math.floor(frame.width / 2);
  const cy = Math.floor(frame.height / 2);
  const rim = Math.max(3, Math.floor(side / 2) - 1);
  const radius = Math.max(2, Math.floor(rim / (1 + VOICE_OUT) - 1));
  const energy = view.energy > 0 ? (view.energy < 1 ? view.energy : 1) : 0;

  // The glass: the ground colour inside the rim, so the dots never mix with the picture behind.
  frame.disc(cx, cy, rim, palette.bg);
  frame.ring(cx, cy, rim, view.hover ? palette.bright : energy > 0.35 ? palette.ink : palette.line);
  // LISTENING: a second rim inside the first, in a colour no dot is drawn in, so it is never read as the voice.
  if (view.listening) frame.ring(cx, cy, rim - 2, palette.text);

  const cs = Math.cos(view.spin);
  const ss = Math.sin(view.spin);
  const ct = Math.cos(TILT);
  const st = Math.sin(TILT);
  const xyz = POINTS.xyz;
  const band = POINTS.band;
  // Two passes: the back first, so the front covers it.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < POINTS.count; i++) {
      const b = band[i]!;
      const push = 1 + VOICE_OUT * level(view.outBands, b) - VOICE_IN * level(view.inBands, b);
      const x0 = xyz[i * 3]! * push;
      const y0 = xyz[i * 3 + 1]! * push;
      const z0 = xyz[i * 3 + 2]! * push;
      // Turn about the vertical, then tip toward him.
      const x1 = x0 * cs + z0 * ss;
      const z1 = -x0 * ss + z0 * cs;
      const y2 = y0 * ct - z1 * st;
      const z2 = y0 * st + z1 * ct;
      const front = z2 >= 0;
      if (front !== (pass === 1)) continue;
      const px = Math.round(cx + x1 * radius);
      const py = Math.round(cy - y2 * radius);
      if (!front) {
        // The back: half the dots, in the darker colour.
        if (lit(px, py, 0.5)) frame.set(px, py, palette.line);
        continue;
      }
      const loud = level(view.outBands, b) + level(view.inBands, b);
      const colour = loud > 0.55 ? palette.bright : loud > 0.2 || z2 > 0.6 ? palette.ink : palette.dim;
      frame.set(px, py, colour);
      // A loud ring's dots are 2 x 2: the waveform reads at a glance.
      if (loud > 0.4) {
        frame.set(px + 1, py, colour);
        frame.set(px, py + 1, colour);
        frame.set(px + 1, py + 1, colour);
      }
    }
  }
}
