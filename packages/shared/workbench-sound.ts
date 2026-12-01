import type { HandPoseV2 } from './hand-vocab.js';
import { WB_CAMERA } from './workbench-camera.js';

/**
 * The Workbench's sound (docs/14-WORKBENCH.md; William, 2026-11-30: "Sound: yes, subtle, for
 * Workbench motion and actions"). This is the pure half: the sound LANGUAGE, as numbers, and the
 * deterministic mapping from what the Workbench measures to "voices to start or to bend". The half
 * that makes air move is src/renderer/hologram/sound.ts, which does what this says and decides
 * nothing.
 *
 * NOT YET HEARD BY ANYONE. Every sound has been rendered offline and measured
 * (tools/workbench-sound-probe.mjs: its figures are in private/workbench-sound/report.json), and
 * none has come out of a loudspeaker. Every level, length and pitch below is a *start*, and the
 * previews exist so William can say which are wrong.
 *
 * THE LANGUAGE
 *
 * It is the audible twin of docs/02: six blues, ordered dither, no blur.
 *
 *   SIX PITCHES, ONE RATIO. The picture has a ground and six blues, dark to light. The sound has
 *     silence and six pitches, low to high, each a pure fifth (3:2) above the last: 196, 294, 441,
 *     661.5, 992.25 and 1488.4 Hz (P1..P6). Nothing tonal is ever off them. The ticks sit one and
 *     two fifths above P6 (2233 and 3349 Hz), and the band of noise in every struck sound is centred
 *     on the same lattice. A stack of fifths has no third in it, so it is neither glad nor sad; it
 *     is open, like a blueprint.
 *   WHOLE STEPS, NEVER A GLIDE. A quantity that changes smoothly (the way in, the sphere's radius,
 *     the fist's dwell) is not played as a sweep. It is quantised: a note or a tick each time the
 *     MEASURED value crosses a fixed step, as the dither puts continuous light onto six colours.
 *     Turn the motion round mid-flight and the notes come back down the same stairs.
 *   NOISE IS THE DITHER. The one sound that is noise (the globe turning) is noise because what it
 *     reports has no steps: an angular speed. Its level and its brightness ARE that speed.
 *   NO BLUR. No reverb, no delay, no chorus, no pitch bend. Every envelope is an attack and one
 *     exponential fall; the lengths below are the time to fall 60 dB, and then it is silence, which
 *     is this palette's ground.
 *   A CLICK MEANS HIS HAND TOUCHED SOMETHING. Sounds his hand causes begin with a tick (a contact).
 *     Sounds the world makes (an agent's file, a refusal, someone waiting, the camera's own flight)
 *     have soft attacks and no tick.
 *   ONE NOTE: HE DID IT. THE SAME NOTE TWICE: NO. TWO NOTES IN A ROW, RISING: SOMEONE ELSE WANTS
 *     HIM. A note may carry the fifth above it, struck with it; that is its colour, not a second
 *     note. Only one sound in the family is a melody, and it is the only one he did not cause.
 *   NOTHING THAT IS NOT HAPPENING. Most of these are not played because something CALLED for them;
 *     they are played because a measured quantity crossed a line (`quantities`). A press that never
 *     moved the globe is not a grab; a ray that crossed a pin without stopping did not settle; a cell
 *     that passed under a still ray because JARVIS turned the globe is not his doing, and is silent.
 *     At rest the Workbench makes no sound at all: there is no bed, no room tone, no idle.
 *
 * THE FAMILY. `dB` is the recipe's level against the tap (0 dB, the loudest thing he does
 * routinely); `ms` is the time to -60 dB; `subtle` plays everything not marked FULL.
 *
 *   sound       driven by                                    ms   Hz                 dB    why
 *   cell        the ray is on a new 15 degree cell, by HIS   16   2233 (a parallel   -15   pointing in the air has no surface; this is one. Never
 *               motion (the ray moved, or he turned the           crossed: 3349)   to -23  more than one in 60 ms; closer than 220 ms and each is
 *               globe)                                                                     quieter, so a sweep is a texture and not a machine gun.
 *   settle      the ray has stayed on one pin for 90 ms     124   661.5              -11   "a tap would take THIS": the tap's own pitch, its shadow.
 *   tension     the fingers CLOSING: how far, times how     live  441, beating       -16   roughness that rises as they close (3 to 16 beats a
 *               fast                                                                       second) and is gone 40 ms after they stop. It only confirms.
 *   tap         a select landed on a pin; how sharp it was  192   661.5 + 992          0   the contact, and that the system took it. The reference.
 *   tap-empty   a select landed on empty map                112   294                 -5   the tap was seen and found nothing: lower, duller, shorter.
 *   refuse      something he asked for is not allowed       195   294, twice          -3   the same note twice: no. Soft, no tick, no buzz.
 *   grab        the globe MOVED in his hand (half a degree) 133   294                 -4   weight taken. Never on a press alone.
 *   air         the globe's measured angular speed, in the  live  noise, 420 to      -16   the drag and the inertia are ONE sound: as loud and as
 *               hand or coasting                                  2400             at 8    bright as the globe is fast, and it runs down as the globe
 *                                                                                  rad/s   does. (The cells passing under the ray tick as they pass.)
 *   release     the hand let go of a globe it had moved      82   441                -10   weight given back: lighter and higher than the grab.
 *   dwell       the fist's dwell passing 1/4, 1/2, 3/4       46   441                -10   a count of three, and he can open his hand before the
 *                                                                                  to -5   third.
 *   ring        the options ring opened                     262   992 + 1488          -3   what the count was for. One step above the tap.
 *   detent      the sphere's radius crossing a step of 15 %  62   196 to 1488        -12   two hands in the air feel no resistance; a ratchet gives
 *                                                                 (larger: lower)          them one, and its pitch is the size of the hall.
 *   limit       the radius arrived at 0.72 or at 2.5        173   196 + 294           -4   the end stop. Once: pushing on it afterwards is silent.
 *   step        the way in crossing 12, 34, 56, 78 %        430   196, 294, 441,      -9   the one longer gesture, at the camera's own pace. Going in
 *                                                                 661.5, each with         is the whole palette low to high: four steps, then the
 *                                                                 its fifth                glass. Coming out is the same, backwards.
 *   glass       the eye passed through the sphere's surface 261   1488 + 992          -3   the wall of the globe, once each way.
 *   needs-you   an agent began waiting on him               692   441, then 661.5     -3   the only melody. It waits while JARVIS speaks or listens;
 *                                                                                          one wait is one sign; if the wait ends first, none.
 *   thin        tracking confidence under 0.75 for 150 ms   255   noise at 3349      -16   said once. Meanwhile EVERY sound loses its body (a
 *                                                                                          high-pass that follows the confidence): a thinning.
 *   lift        FULL. a file left the wall for its orbit    200   992                -15   the world's own motion, for whoever wants to hear it.
 *   return      FULL. a file came back down to its place    200   441                -15
 *   ring-close  FULL. the options ring closed                73   992                -15
 *
 * AS RENDERED, at the default setting (`subtle`, level 0.8), peaks in dBFS: the tap -29, the ring and
 * the glass -32, "needs you" and the refusal -34, the grab and the end stop -35, a stair note -37,
 * the release -39, a dwell tick and the settle -42, a cell and a detent -44; the air between
 * nothing and -35 at the simulation's top speed. `full` at level 1 is 8 dB above all of these.
 *
 * SILENT, ON PURPOSE
 *
 *   - Everything outside the globe, and the Workbench at rest inside it.
 *   - Everything while the microphone is open for a sentence, and for 1.5 s after the wake word: a
 *     tone into an open capture spoils the sentence, and the wake acknowledgement is JARVIS's.
 *   - Under JARVIS's voice: every texture (cells, settle, tension, air, dwell, detents). What his
 *     hand DID still confirms, 6 to 12 dB down; "needs you" waits for the end of the line.
 *   - Fingers meeting the thumb: his own skin tells him. The tap sounds when it LANDS.
 *   - A press that did not move the globe, and a hand lost mid-grab (the thinning already said so).
 *   - The ray leaving a pin or the canvas; a hand seen, lost or found again; tracking recovering.
 *   - The fist let go early; a second push on a radius already at its limit.
 *   - Cells that pass because JARVIS turned the globe; agents' ordinary reads and writes, always.
 *   - In `subtle`: files lifting and returning, and the ring closing. `subtle` is what his hand
 *     does, the way in and out, and the one sign that needs him; `full` adds the world's own motion
 *     and plays everything 6 dB up.
 *
 * LOUDNESS, AND WHY NOTHING CAN BE LOUD. A 0 dB layer is `ref` (-20 dBFS) before the limiter; the
 * limiter is the identity below -18 dBFS and nothing leaves it above -12 dBFS, whatever is asked
 * (`limit`); after it comes the master: `subtle` halves, and the level setting scales. So the ceiling
 * at the default (`subtle`, 0.8) is -20 dBFS, and at the loudest setting there is, -12.
 *
 * HOUSE RULES, as every pure module here: it owns no clock and starts no timer; every decision is
 * made from the `t` it is given (milliseconds on the Workbench's one clock, workbench-sim.ts `time`);
 * the same inputs give the same voices; and a frame of it allocates nothing (`frame` and its
 * triggers are made once and refilled: read them at once).
 */

/* ────────────────────────── the setting ────────────────────────── */

export type SoundMode = 'off' | 'subtle' | 'full';
export const SOUND_MODES: readonly SoundMode[] = ['off', 'subtle', 'full'];

/** `hologram.workbench.sound` and `hologram.workbench.soundLevel` in settings.json. */
export interface SoundSettings {
  mode: SoundMode;
  /** The master level, 0..1. */
  level: number;
}

export const WB_SOUND = Object.freeze({
  /** The amplitude of a 0 dB layer before the limiter: -20 dBFS. Every level is measured from it. */
  ref: 0.1,
  /** The limiter: the identity below `knee` (-18 dBFS), and nothing above `ceiling` (-12 dBFS), ever. */
  knee: 0.125,
  ceiling: 0.25,
  /** After the limiter: `subtle` is half of `full`; the level setting scales both. */
  subtleTrim: 0.5,
  fullTrim: 1,
  defaultLevel: 0.8,
  /** One-shot voices at once. */
  polyphony: 6,
  /** Each voice already sounding takes this much off a new one: gain / sqrt(1 + density x n). */
  density: 0.5,
  /** How far a sound is panned by where on the canvas it happened: the right edge is this far right. */
  pan: 0.4,

  /** Cells closer together than this are each quieter, down to `cellDense`. */
  cellSparseMs: 220,
  cellDense: 0.4,
  /** A cell or a pin that arrives within this of HIS last motion is his doing. */
  hisMs: 50,
  /** The ray on one pin this long has settled on it. */
  settleMs: 90,

  /** The way in, 0..1: a note as it crosses each of these. A jump this large in one frame is a cut, and has no stair. */
  steps: [0.12, 0.34, 0.56, 0.78] as readonly number[],
  cutEnter: 0.5,

  /** The radius: a detent every time it has grown or shrunk by this factor (one press of + or -). */
  detentRatio: 1.15,
  detentHyst: 0.08,
  /** Within this share of a limit, the radius has arrived at it. */
  limitEps: 0.004,

  /** The turn: smoothing of the measured angular speed, where the air begins (rad/s) and where it is full (the simulation's own cap). */
  omegaTauMs: 45,
  airFloor: 0.06,
  airFull: 8,
  airDb: -16,
  /** Coasting, the air is this much of what it is in the hand. */
  airCoast: 0.8,
  airLoHz: 420,
  airHiHz: 2400,
  /** The band, and above it a low-pass at `airTop` times its centre: wind, not hiss. */
  airQ: 1.1,
  airTop: 1.6,
  /** The globe has turned this far in the hand (radians: half a degree) before it has been grabbed. */
  grabAngle: 0.0087,

  /**
   * The fingers closing: the aperture range the tension lives in; the closing rate (per second) below
   * which there is none and at which it is full; and the rate's smoothing, slower up than down, so a
   * hand that stops is silent in about 40 ms and a jitter in the aperture errs toward silence.
   */
  tensionDb: -16,
  tensionFrom: 0.15,
  tensionTo: 0.85,
  tensionFloor: 0.25,
  tensionRate: 1.5,
  closingTauMs: 25,
  closingFallMs: 12,
  tensionHz: 441,
  beatLoHz: 3,
  beatHiHz: 16,

  /** The fist's dwell, 0..1: a tick at each of these, each this much louder than the last. */
  dwellAt: [0.25, 0.5, 0.75] as readonly number[],
  dwellStepDb: 2.5,

  /** Tracking confidence, 0..1: below `unsureBelow` for `unsureMs` it is unsure; the body comes back above `sureAbove`. */
  unsureBelow: 0.75,
  sureAbove: 0.9,
  unsureMs: 150,
  /** The thinning: a high-pass from `thinLoHz` (confident) to `thinHiHz` (confidence down by `thinSpan`). */
  thinLoHz: 20,
  thinHiHz: 900,
  thinSpan: 0.6,

  /** JARVIS's voice: levels older than this are stale; quieter than `speechFloor` is silence; the duck holds this long after the last of it. */
  levelsFreshMs: 250,
  speechFloor: 0.02,
  speechTailMs: 180,
  /** Under his voice, what the hand did plays at this (quiet speech) down to this (loud speech). */
  duckSoft: 0.5,
  duckDeep: 0.25,
  /** After the wake word, nothing for this long: the acknowledgement is his. */
  wakeHoldMs: 1500,
  /** "Needs you" waits this long after the room has gone quiet, and this long after the camera has arrived inside. */
  messageGraceMs: 400,
  messageSettleMs: 600,
  /** How many waiting agents are remembered by name. */
  waitingMax: 8,
  /** A file lifting and a file returning share one gap. */
  liftGapMs: 1200
});

export const DEFAULT_SOUND: SoundSettings = Object.freeze({ mode: 'subtle', level: WB_SOUND.defaultLevel });

export function clampSoundLevel(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : WB_SOUND.defaultLevel;
}

function readMode(value: unknown): SoundMode | null {
  if (value === true) return 'subtle';
  if (value === false) return 'off';
  return typeof value === 'string' && (SOUND_MODES as readonly string[]).includes(value) ? (value as SoundMode) : null;
}

/**
 * The setting as it is in the file, made safe. Takes whatever it is handed: `hologram.workbench`
 * itself (`{ sound: 'full', soundLevel: 0.5 }`), a status that carries those two, a bare mode, or
 * `{ mode, level }`. Anything it cannot read is the default (`subtle`), never a silent failure and
 * never a loud one: a hand-typed "LOUD" or a level of 11 is `subtle` at the default level.
 */
export function readSoundSettings(raw: unknown): SoundSettings {
  const bare = readMode(raw);
  if (bare) return { mode: bare, level: WB_SOUND.defaultLevel };
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SOUND };
  const o = raw as Record<string, unknown>;
  const inner = o['sound'] && typeof o['sound'] === 'object' ? (o['sound'] as Record<string, unknown>) : null;
  const mode = readMode(o['sound']) ?? readMode(inner?.['mode']) ?? readMode(o['mode']) ?? DEFAULT_SOUND.mode;
  const level = [o['soundLevel'], inner?.['level'], o['level']].find((v) => typeof v === 'number' && Number.isFinite(v));
  return { mode, level: clampSoundLevel(level) };
}

/* ────────────────────────── the palette, and the limiter ────────────────────────── */

const FIFTH = 1.5;
/** P1..P6: six pitches, each a pure fifth above the last. */
export const SOUND_PITCH: readonly number[] = Object.freeze([196, 294, 441, 661.5, 992.25, 1488.375]);
/** The tick: one fifth above P6. A parallel crossed is one more. */
export const SOUND_TICK_HZ = 1488.375 * FIFTH;

export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (gain: number): number => (gain > 0 ? 20 * Math.log10(gain) : Number.NEGATIVE_INFINITY);

/**
 * The limiter, as a function of one sample: the identity up to `knee`, then a curve that approaches
 * `ceiling` and never reaches past it. It has no memory, so it adds no delay and cannot be caught
 * out by a fast attack; the audio half plays the sum through exactly this (`limiterCurve`).
 */
export function limit(x: number): number {
  const a = Math.abs(x);
  if (!(a > WB_SOUND.knee)) return Number.isFinite(x) ? x : 0;
  const room = WB_SOUND.ceiling - WB_SOUND.knee;
  return Math.sign(x) * (WB_SOUND.knee + room * Math.tanh((a - WB_SOUND.knee) / room));
}

/** `limit` sampled over -1..1 for a WaveShaperNode, which clamps anything beyond its ends to them. An odd count, so zero is a sample. */
export function limiterCurve(samples = 4097) {
  const n = Math.max(3, samples | 1);
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = limit((i / (n - 1)) * 2 - 1);
  return curve;
}

/* ────────────────────────── the recipes ────────────────────────── */

export type SoundCue =
  | 'cell' | 'settle' | 'tap' | 'tap-empty' | 'refuse' | 'grab' | 'release' | 'dwell' | 'ring' | 'ring-close'
  | 'detent' | 'limit' | 'step' | 'glass' | 'lift' | 'return' | 'needs-you' | 'thin';

export const SOUND_CUES: readonly SoundCue[] = [
  'cell', 'settle', 'tap', 'tap-empty', 'refuse', 'grab', 'release', 'dwell', 'ring', 'ring-close',
  'detent', 'limit', 'step', 'glass', 'lift', 'return', 'needs-you', 'thin'
];

/**
 * `feel` confirms what his hand did; `texture` is the surface under it; `message` is the one thing
 * he did not cause. The room treats them differently (`WorkbenchSoundMap`, the room).
 */
export type SoundClass = 'feel' | 'texture' | 'message';

/** One layer of a sound: a tone or a band of noise, with an attack, a hold and one exponential fall. Times in ms. */
export interface SoundLayer {
  src: 'tone' | 'noise';
  hz: number;
  /** Noise: the band's Q. */
  q?: number;
  wave?: 'sine' | 'triangle';
  /** Against the sound's own level. A noise layer is scaled so its RMS is a tone's at the same figure. */
  db: number;
  /** When it starts, after the sound does. */
  at: number;
  attack: number;
  hold: number;
  /** The fall: time to -60 dB. */
  t60: number;
  /** Scaled by how sharp the event was. */
  bright?: boolean;
}

export interface SoundRecipe {
  cls: SoundClass;
  /** Against the tap. */
  db: number;
  /** Who keeps a voice when there are none left: the higher. */
  priority: number;
  /** Never twice within this, ms. */
  gapMs: number;
  /** Played only in `full`. */
  full?: boolean;
  /** At most two tones and one band of noise: what one voice of the pool is built from. */
  layers: readonly SoundLayer[];
}

const tone = (hz: number, db: number, at: number, attack: number, hold: number, t60: number, wave: 'sine' | 'triangle' = 'sine', bright = false): SoundLayer =>
  ({ src: 'tone', hz, db, at, attack, hold, t60, wave, ...(bright ? { bright } : {}) });
const noise = (hz: number, q: number, db: number, attack: number, t60: number, hold = 0, bright = false): SoundLayer =>
  ({ src: 'noise', hz, q, db, at: 0, attack, hold, t60, ...(bright ? { bright } : {}) });

const [P1, P2, P3, P4, P5, P6] = SOUND_PITCH as [number, number, number, number, number, number];
const TICK = SOUND_TICK_HZ;

export const SOUND_RECIPES: Readonly<Record<SoundCue, SoundRecipe>> = Object.freeze({
  'cell': { cls: 'texture', db: -15, priority: 0, gapMs: 60, layers: [tone(TICK, 0, 0, 0.4, 0, 16), noise(TICK, 4, -8, 0.3, 8)] },
  'settle': { cls: 'texture', db: -11, priority: 1, gapMs: 150, layers: [tone(P4, 0, 0, 4, 0, 120), noise(TICK, 4, -14, 0.3, 8)] },
  'tap': { cls: 'feel', db: 0, priority: 3, gapMs: 60, layers: [noise(TICK, 2, -5, 0.3, 10, 0, true), tone(P4, 0, 0, 1.5, 0, 190), tone(P5, -9, 0, 1, 0, 90, 'sine', true)] },
  'tap-empty': { cls: 'feel', db: -5, priority: 3, gapMs: 60, layers: [noise(P6, 2, -10, 0.3, 10), tone(P2, 0, 0, 2, 0, 110, 'triangle')] },
  'refuse': { cls: 'feel', db: -3, priority: 3, gapMs: 400, layers: [tone(P2, 0, 0, 5, 20, 70, 'triangle'), tone(P2, 0, 100, 5, 20, 70, 'triangle')] },
  'grab': { cls: 'feel', db: -4, priority: 2, gapMs: 120, layers: [noise(P5, 2, -9, 1, 35), tone(P2, 0, 0, 3, 0, 130, 'triangle')] },
  'release': { cls: 'feel', db: -10, priority: 2, gapMs: 120, layers: [noise(P6, 2, -9, 1, 25), tone(P3, 0, 0, 2, 0, 80)] },
  'dwell': { cls: 'texture', db: -10, priority: 1, gapMs: 30, layers: [tone(P3, 0, 0, 1, 0, 45), noise(TICK, 4, -10, 0.3, 8)] },
  'ring': { cls: 'feel', db: -3, priority: 3, gapMs: 150, layers: [noise(TICK, 2, -8, 0.3, 10), tone(P5, 0, 0, 2, 0, 260), tone(P6, -12, 0, 1, 0, 110)] },
  'ring-close': { cls: 'texture', db: -15, priority: 1, gapMs: 150, full: true, layers: [tone(P5, 0, 0, 3, 0, 70)] },
  'detent': { cls: 'texture', db: -12, priority: 1, gapMs: 20, layers: [tone(P1, 0, 0, 1.5, 0, 60, 'triangle'), noise(P6, 3, -12, 0.3, 10)] },
  'limit': { cls: 'feel', db: -4, priority: 2, gapMs: 300, layers: [tone(P1, 0, 0, 3, 0, 170, 'triangle'), tone(P2, -6, 0, 3, 0, 120, 'triangle'), noise(P3, 1, -12, 1, 40)] },
  'step': { cls: 'feel', db: -9, priority: 2, gapMs: 20, layers: [tone(P1, 0, 0, 10, 0, 420), tone(P2, -8, 0, 10, 0, 260)] },
  'glass': { cls: 'feel', db: -3, priority: 3, gapMs: 200, layers: [noise(TICK * FIFTH, 5, -6, 0.3, 14), tone(P6, 0, 0, 1, 0, 200), tone(P5, -8, 0, 1, 0, 260)] },
  'lift': { cls: 'texture', db: -15, priority: 1, gapMs: 1200, full: true, layers: [tone(P5, 0, 0, 15, 15, 170)] },
  'return': { cls: 'texture', db: -15, priority: 1, gapMs: 1200, full: true, layers: [tone(P3, 0, 0, 15, 15, 170)] },
  'needs-you': { cls: 'message', db: -3, priority: 4, gapMs: 2000, layers: [tone(P3, 0, 0, 12, 60, 240), tone(P4, 0, 180, 12, 80, 420)] },
  'thin': { cls: 'texture', db: -16, priority: 1, gapMs: 4000, layers: [noise(TICK * FIFTH, 2, 0, 25, 200, 30)] }
});

/** How long a sound lasts, to -60 dB, ms. */
export function recipeMs(recipe: SoundRecipe): number {
  let end = 0;
  for (const l of recipe.layers) end = Math.max(end, l.at + l.attack + l.hold + l.t60);
  return end;
}

/** The language, as rows: what drives each sound and why it exists. The previews' index page and the header above are this. */
export const SOUND_LANGUAGE: readonly { sound: SoundCue | 'air' | 'tension'; drives: string; why: string }[] = Object.freeze([
  { sound: 'cell', drives: 'the ray is on a new 15 degree cell, by his own motion', why: 'pointing in the air has no surface; this is one' },
  { sound: 'settle', drives: 'the ray has stayed on one pin for 90 ms', why: 'a tap would take this: the pitch of the tap, quieter' },
  { sound: 'tension', drives: 'the fingers closing: the aperture, times how fast it is closing', why: 'roughness that rises as they close and is gone 40 ms after they stop' },
  { sound: 'tap', drives: 'a select landed on a pin; how sharp the tap was', why: 'the contact, and that the system took it. The reference level' },
  { sound: 'tap-empty', drives: 'a select landed on empty map', why: 'the tap was seen and found nothing' },
  { sound: 'refuse', drives: 'something he asked for is not allowed', why: 'the same note twice: no. No buzz' },
  { sound: 'grab', drives: 'the globe has moved half a degree in his hand', why: 'weight taken; never on a press alone' },
  { sound: 'air', drives: 'the measured angular speed of the globe, in the hand or coasting', why: 'the drag and the inertia are one sound, as loud and as bright as the globe is fast' },
  { sound: 'release', drives: 'the hand let go of a globe it had moved', why: 'weight given back' },
  { sound: 'dwell', drives: 'the dwell of the fist passing a quarter, a half, three quarters', why: 'a count of three he can stop before the third' },
  { sound: 'ring', drives: 'the options ring opened', why: 'what the count was for' },
  { sound: 'detent', drives: 'the radius of the sphere crossing a step of 15 %; pitch is the radius', why: 'a ratchet for two hands that feel no resistance' },
  { sound: 'limit', drives: 'the radius arrived at its smallest or its largest', why: 'the end stop, once' },
  { sound: 'step', drives: 'the way in crossing 12, 34, 56 and 78 %', why: 'the one longer gesture: going in is the whole palette low to high, four steps and then the glass; coming out is the same, backwards' },
  { sound: 'glass', drives: 'the eye passed through the surface of the sphere', why: 'the wall of the globe, once each way' },
  { sound: 'needs-you', drives: 'an agent began waiting on him', why: 'the only melody in the family, and the only sound he did not cause' },
  { sound: 'thin', drives: 'tracking confidence under 0.75 for 150 ms', why: 'said once; meanwhile every sound loses its body' },
  { sound: 'lift', drives: 'a file left the wall for its orbit (full only)', why: 'the motion of the world itself' },
  { sound: 'return', drives: 'a file came back to its place (full only)', why: 'the motion of the world itself' },
  { sound: 'ring-close', drives: 'the options ring closed (full only)', why: 'the ring going back' }
]);

/* ────────────────────────── what comes in ────────────────────────── */

/**
 * What the Workbench measured this frame. ONE object, made once (`createSoundQuantities`) and
 * refilled: most of the family is decided from these and from nothing else.
 */
export interface SoundQuantities {
  /** Milliseconds on the Workbench's one clock: `WorkbenchSim.time`. */
  t: number;
  /** That clock is paused. */
  paused: boolean;
  /** The way in, 0 outside .. 1 inside, as drawn (`WorkbenchSim.enter`). */
  enter: number;
  /** The eye is within the sphere (`CameraPose.inside`). */
  inside: boolean;
  /** The sphere's radius, as drawn (`WorkbenchSim.radius`). */
  radius: number;
  /** HIS turn of the globe, the arcball's own quaternion (`WorkbenchSim.state` at `quatOffset`): never JARVIS's turn to a focus. */
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** The globe is held (`WorkbenchSim.grabbed`). */
  grabbed: boolean;
  /** There is a ray and it meets the sphere (`Pick.hit`). */
  ray: boolean;
  /** Where the ray is on the canvas, NDC. */
  x: number;
  y: number;
  /** The grid cell the ray is in (`Pick.cellLat`, `Pick.cellLon`). */
  cellLat: number;
  cellLon: number;
  /** The pin under the ray, by id, or null. */
  hover: string | null;
  /** The options ring is open (`WorkbenchSelection.context`). */
  context: boolean;
  /** A HAND has the ray (`HandsFeel.state === 'engaged'`). False for the mouse and the keys, and then the four below are ignored. */
  hand: boolean;
  pose: HandPoseV2;
  /** The two fingers' aperture, 0 open .. 1 on the thumb (`HandsFeel.closing`). */
  closing: number;
  /** The fist's dwell, 0..1 (`HandsFeel.dwell`). */
  dwell: number;
  /** How sure the tracking is, 0..1 (`HandsFeel.trust`). */
  trust: number;
}

export function createSoundQuantities(): SoundQuantities {
  return {
    t: 0, paused: false, enter: 0, inside: false, radius: WB_CAMERA.radiusDefault, qx: 0, qy: 0, qz: 0, qw: 1, grabbed: false,
    ray: false, x: 0, y: 0, cellLat: 0, cellLon: 0, hover: null, context: false, hand: false, pose: 'other', closing: 0, dwell: 0, trust: 1
  };
}

/** What cannot be read off a quantity: it happened, once, and somebody has to say so. `t` as `SoundQuantities.t`. */
export type SoundEvent =
  /** A select landed. `strength` is how sharp the tap was (`HandsFeel.tap`, 0.4 slow .. 1 quick; a click is 0.7). */
  | { kind: 'tap'; t: number; target: 'pin' | 'empty'; strength?: number; x?: number }
  /** Something he asked for inside the globe is not allowed. */
  | { kind: 'refuse'; t: number }
  /** A file left the wall for its orbit, or came back down. `x`: where on the canvas, NDC. */
  | { kind: 'lift'; t: number; x?: number }
  | { kind: 'return'; t: number; x?: number }
  /** An agent began (`on`) or stopped waiting on him. `id`: which, so one wait is one sign. */
  | { kind: 'waiting'; t: number; id: string; on: boolean };

/** The room the sound shares: JARVIS's voice and the microphone. `t` as `SoundQuantities.t`. */
export type VoiceInput =
  /** A frame of `speech:levels`: its `rms`, 0..1. */
  | { kind: 'levels'; t: number; rms: number }
  /** `speech:state`: a line is being said. */
  | { kind: 'speaking'; t: number; on: boolean }
  /** The microphone is open for a sentence (`VoicePhase` `listening`). */
  | { kind: 'listening'; t: number; on: boolean }
  /** `voice:wake`. */
  | { kind: 'wake'; t: number };

/* ────────────────────────── what goes out ────────────────────────── */

/** A voice to start now. */
export interface SoundTrigger {
  cue: SoundCue;
  /** Which voice of the pool plays it. */
  slot: number;
  /** Against `WB_SOUND.ref`: the recipe's level, the event's own, and the crowd's. */
  gain: number;
  /** Every tone's pitch is multiplied by this: a power of 1.5, so it stays on the lattice. A band of noise stays where it is. */
  rate: number;
  /** 0..1: how much of the `bright` layers. */
  bright: number;
  /** -1 left .. 1 right. */
  pan: number;
  /** The voice was still sounding and is taken over. */
  steal: boolean;
}

/** What the audio half does next. ONE object per map, refilled by every call: read it at once. */
export interface SoundFrame {
  /**
   * Voices to start now: the first `count` of `triggers`. The array is a fixed pool and never changes
   * length (emptying and refilling an array would allocate); `count` is 0 far more often than not.
   */
  triggers: readonly SoundTrigger[];
  count: number;
  /** The air: against `ref`, and the band's centre. */
  airGain: number;
  airHz: number;
  /** The tension: against `ref`, and how many beats a second. */
  tensionGain: number;
  tensionBeatHz: number;
  /** The thinning: a high-pass over everything, here. */
  thinHz: number;
  /** The room: everything is multiplied by this (1 alone, less under his voice, 0 while he listens). */
  duck: number;
  /** After the limiter: the level setting and the mode's trim; 0 when nothing may sound. */
  master: number;
}

export interface SoundCounts {
  played: number;
  /** Not played, and why: too soon after the last of its kind; no voice left; the room; the Workbench not in a state to sound. */
  rate: number;
  cap: number;
  room: number;
  muted: number;
}

const CUE_INDEX: Readonly<Record<SoundCue, number>> = Object.freeze(Object.fromEntries(SOUND_CUES.map((c, i) => [c, i])) as Record<SoundCue, number>);
/** Each sound's length and level, and the few other gains the frame loop needs, worked out once: it calls nothing that returns a fraction. */
const CUE_MS = Float64Array.from(SOUND_CUES, (cue) => recipeMs(SOUND_RECIPES[cue]));
const CUE_GAIN = Float64Array.from(SOUND_CUES, (cue) => dbToGain(SOUND_RECIPES[cue].db));
const DWELL_GAIN = Float64Array.from(WB_SOUND.dwellAt, (_at, i) => dbToGain(i * WB_SOUND.dwellStepDb));
const AIR_GAIN = dbToGain(WB_SOUND.airDb);
const TENSION_GAIN = dbToGain(WB_SOUND.tensionDb);
const LOG_DETENT = Math.log(WB_SOUND.detentRatio);
const LOG_RANGE = Math.log(WB_CAMERA.radiusMax / WB_CAMERA.radiusMin);
const LOG_FROM_MIN = Math.log(WB_CAMERA.radiusDefault / WB_CAMERA.radiusMin);
/** Triggers in one call: more than this in one frame is a fault upstream, and the rest are dropped. */
const TRIGGER_POOL = 8;
const NEVER = Number.NEGATIVE_INFINITY;

/** Which of P1..P6 a radius sounds at: the smallest sphere the highest, the largest the lowest. */
export function radiusPitch(radius: number): number {
  const u = Math.min(1, Math.max(0, Math.log(Math.max(1e-6, radius) / WB_CAMERA.radiusMin) / LOG_RANGE));
  return Math.round((1 - u) * (SOUND_PITCH.length - 1));
}

/* ────────────────────────── the map ────────────────────────── */

/*
 * How the frame loop is written, and why. Three things box a number in V8 (sixteen bytes of garbage
 * each): a fraction handed to, or returned by, a function that was not inlined; `a ? x : 0`, which
 * joins a fraction and a whole number; and Math.hypot, which gathers its arguments into an array. So
 * `quantities` and what it calls take and return no fractions (the next sound's numbers are fields),
 * every "this or nothing" is a product with 0 or 1, the two helpers below are min and max and small
 * enough to be inlined, and every gain is a table made once. Measured with a sampling heap
 * profiler: 22 bytes a frame before, none after.
 */
const unit = (x: number): number => Math.min(1, Math.max(0, x));
const ease = (a: number, b: number, x: number): number => { const u = unit((x - a) / (b - a)); return u * u * (3 - 2 * u); };
/** Where on the canvas (NDC x) becomes how far left or right. */
const panAt = (x: number): number => Math.min(1, Math.max(-1, x)) * WB_SOUND.pan;

export class WorkbenchSoundMap {
  /** Refilled by every call below, and returned by it. */
  readonly frame: SoundFrame;
  readonly counts: SoundCounts = { played: 0, rate: 0, cap: 0, room: 0, muted: 0 };

  private mode: SoundMode;
  private level: number;
  private hidden = false;

  private readonly pool: SoundTrigger[] = [];
  private readonly cueAt = new Float64Array(SOUND_CUES.length).fill(NEVER);
  private readonly slotEnd = new Float64Array(WB_SOUND.polyphony).fill(NEVER);
  private readonly slotPriority = new Int8Array(WB_SOUND.polyphony);

  /**
   * The time of the call being handled, and the next sound's own numbers. They are fields, not
   * arguments, on purpose: a fraction handed to a function that is not inlined is boxed, and
   * `quantities` runs in the frame loop, where nothing is allocated. `emit` puts the four back.
   */
  private now = 0;
  private nextGain = 1;
  private nextRate = 1;
  private nextBright = 0;
  private nextPan = 0;

  // ── the Workbench, as of the last frame ──
  private primed = false;
  private t = 0;
  private paused = false;
  private enter = 0;
  private inside = false;
  private goingOut = false;
  private arrivedAt = -1;
  private radius: number = WB_CAMERA.radiusDefault;
  private zone = 0;
  private atLimit = false;
  private qx = 0;
  private qy = 0;
  private qz = 0;
  private qw = 1;
  /** How far his turn of the globe went this frame, radians (`turned`). */
  private swept = 0;
  private omega = 0;
  private grabbed = false;
  private grabPending = false;
  private grabMoved = false;
  private grabAngle = 0;
  private ray = false;
  private x = 0;
  private y = 0;
  private cellLat = 0;
  private cellLon = 0;
  private hisAt = NEVER;
  private hover: string | null = null;
  private hoverAt = 0;
  private hoverDone = true;
  private context = false;
  private closing = 0;
  private closingRate = 0;
  private dwell = 0;
  private unsureAt = -1;
  private thinArmed = true;
  private air = 0;
  private airHz: number = WB_SOUND.airLoHz;
  private tension = 0;

  // ── the room ──
  private rms = 0;
  private levelsAt = NEVER;
  private speaking = false;
  private listening = false;
  private wakeAt = NEVER;
  private speechAt = NEVER;
  private busy = false;
  private clearAt = NEVER;
  private duckFeel = 1;
  private duckTexture = 1;

  // ── who is waiting ──
  private readonly waiting: string[] = [];
  private owed = false;

  constructor(settings: Partial<SoundSettings> = {}) {
    this.mode = readMode(settings.mode) ?? DEFAULT_SOUND.mode;
    this.level = clampSoundLevel(settings.level);
    for (let i = 0; i < TRIGGER_POOL; i++) this.pool.push({ cue: 'cell', slot: 0, gain: 0.5, rate: 1.5, bright: 0.5, pan: 0.5, steal: false });
    this.frame = { triggers: this.pool, count: 0, airGain: 0, airHz: WB_SOUND.airLoHz, tensionGain: 0, tensionBeatHz: WB_SOUND.beatLoHz, thinHz: WB_SOUND.thinLoHz, duck: 1, master: 0 };
  }

  get settings(): SoundSettings { return { mode: this.mode, level: this.level }; }

  /** Sound is allowed at all: the setting is on, the window is shown and the clock runs. */
  private get open(): boolean {
    return this.mode !== 'off' && !this.hidden && !this.paused && this.primed;
  }

  /** Something may START: sound is allowed, and the Workbench is engaged (on the way in, inside, or on the way out). */
  get live(): boolean {
    return this.open && this.enter > 0;
  }

  /** A voice started earlier is still falling. */
  private sounding(): boolean {
    for (let i = 0; i < this.slotEnd.length; i++) if (this.slotEnd[i]! > this.now) return true;
    return false;
  }

  setMode(mode: SoundMode): SoundFrame { this.begin(); this.mode = readMode(mode) ?? this.mode; return this.finish(); }
  setLevel(level: number): SoundFrame { this.begin(); this.level = clampSoundLevel(level); return this.finish(); }
  /** The window is hidden or minimised: nothing sounds, and nothing is owed for what was missed. */
  setHidden(hidden: boolean): SoundFrame { this.begin(); this.hidden = hidden; return this.finish(); }

  /** Forget the Workbench and the room (not the setting): the next frame is a new beginning, and makes no sound. */
  reset(): void {
    this.primed = false;
    this.paused = false;
    this.enter = 0;
    this.inside = false;
    this.omega = 0;
    this.air = 0;
    this.tension = 0;
    this.closingRate = 0;
    this.cueAt.fill(NEVER);
    this.slotEnd.fill(NEVER);
    this.rms = 0;
    this.levelsAt = NEVER;
    this.speaking = false;
    this.listening = false;
    this.wakeAt = NEVER;
    this.speechAt = NEVER;
    this.busy = false;
    this.clearAt = NEVER;
    this.waiting.length = 0;
    this.owed = false;
    this.now = 0;
    this.begin();
    this.finish();
  }

  /* ────────────────────────── the room ────────────────────────── */

  /** JARVIS's voice and the microphone: what gets out of whose way. */
  voice(v: VoiceInput): SoundFrame {
    this.begin();
    this.now = v.t;
    switch (v.kind) {
      case 'levels': this.rms = Number.isFinite(v.rms) ? unit(v.rms) : 0; this.levelsAt = v.t; break;
      case 'speaking': this.speaking = v.on; break;
      case 'listening': this.listening = v.on; break;
      case 'wake': this.wakeAt = v.t; break;
    }
    this.room();
    return this.finish();
  }

  /**
   * The room, now. While he LISTENS (the microphone open for a sentence, or just woken): nothing at
   * all. While he SPEAKS, and for a moment after: no texture, no message; what the hand did, quieter
   * the louder he is. `clearAt` is when it last fell quiet, for the message that waited.
   */
  private room(): void {
    const S = WB_SOUND;
    const t = this.now;
    const speech = this.speaking || (t - this.levelsAt <= S.levelsFreshMs && this.rms > S.speechFloor);
    if (speech) this.speechAt = t;
    const tail = t - this.speechAt < S.speechTailMs;
    const hold = this.listening || t - this.wakeAt < S.wakeHoldMs;
    const busy = hold || speech || tail;
    if (this.busy && !busy) this.clearAt = t;
    this.busy = busy;
    const under = S.duckSoft + (S.duckDeep - S.duckSoft) * this.rms;
    this.duckFeel = (hold ? 0 : 1) * (under + (1 - under) * (speech || tail ? 0 : 1));
    this.duckTexture = busy ? 0 : 1;
  }

  /* ────────────────────────── events ────────────────────────── */

  /** Something that happened once. It sounds only if the Workbench is in a state where it could have. */
  event(e: SoundEvent): SoundFrame {
    this.begin();
    this.now = e.t;
    this.room();
    const S = WB_SOUND;
    switch (e.kind) {
      case 'tap': {
        if (!this.inside) { this.counts.muted++; break; }
        const sharp = unit(((typeof e.strength === 'number' && Number.isFinite(e.strength) ? e.strength : 0.7) - 0.4) / 0.6);
        this.nextGain = dbToGain(-6 + 6 * sharp);
        this.nextBright = sharp;
        this.nextPan = this.panOf(e.x);
        this.emit(e.target === 'pin' ? 'tap' : 'tap-empty');
        break;
      }
      case 'refuse':
        if (!this.inside) { this.counts.muted++; break; }
        this.emit('refuse');
        break;
      case 'lift':
      case 'return': {
        if (!this.inside) { this.counts.muted++; break; }
        // One gap between them: a file up and a file down in the same breath is one event to the ear.
        const last = Math.max(this.cueAt[CUE_INDEX['lift']]!, this.cueAt[CUE_INDEX['return']]!);
        if (e.t - last < S.liftGapMs) { if (this.mode === 'full') this.counts.rate++; break; }
        this.nextPan = this.panOf(e.x);
        this.emit(e.kind);
        break;
      }
      case 'waiting': {
        const at = this.waiting.indexOf(e.id);
        if (e.on) {
          if (at < 0) {
            if (this.waiting.length >= S.waitingMax) this.waiting.shift();
            this.waiting.push(e.id);
            this.owed = true;
          }
        } else if (at >= 0) {
          this.waiting.splice(at, 1);
          // Nobody is waiting any more: a sign now would say something that is no longer true.
          if (this.waiting.length === 0) this.owed = false;
        }
        break;
      }
    }
    return this.finish();
  }

  /** An event's own place on the canvas, or with none the ray's, or with no ray the middle. */
  private panOf(x: number | undefined): number {
    return panAt(typeof x === 'number' && Number.isFinite(x) ? x : this.ray ? this.x : 0);
  }

  /* ────────────────────────── the frame ────────────────────────── */

  /** Once a frame, with what the Workbench measured. Most of the family is decided here. */
  quantities(q: SoundQuantities): SoundFrame {
    this.begin();
    const S = WB_SOUND;
    const t = q.t;
    this.now = t;
    // The first frame, and a clock that went back (a scrub, a saved state loaded), are a beginning: nothing is compared with it.
    if (!this.primed || !(t >= this.t)) return this.baseline(q);
    const dt = Math.min(100, t - this.t);
    const dtS = dt / 1000;
    this.t = t;
    this.paused = q.paused;
    this.room();
    // Where a sound of the ray's is heard from: where the ray is on the canvas.
    const pan = Math.min(1, Math.max(-1, q.x)) * S.pan;

    // ── the way in: a stair of four notes, and the glass ──
    const was = this.enter;
    const now = unit(q.enter);
    const moved = now - was;
    this.enter = Math.max(was, now); // either end of the move makes it live: the last frame of a leave still sounds
    if (Math.abs(moved) < S.cutEnter && moved !== 0) {
      for (let i = 0; i < S.steps.length; i++) {
        const at = S.steps[i]!;
        if ((was < at && now >= at) || (was >= at && now < at)) { this.nextRate = Math.pow(FIFTH, i); this.emit('step'); }
      }
    }
    if (q.inside !== this.inside) { this.nextBright = 1; this.emit('glass'); }
    this.enter = now;
    this.inside = q.inside;
    if (moved < 0) this.goingOut = true;
    else if (moved > 0 || now === 0) this.goingOut = false;
    if (!q.inside) this.arrivedAt = -1;
    else if (this.arrivedAt < 0 && now > 0.98) this.arrivedAt = t;
    const inside = q.inside;

    // ── the sphere's size: a ratchet, and the end stop ──
    const radius = Number.isFinite(q.radius) && q.radius > 0 ? q.radius : this.radius;
    const steps = Math.log(radius / WB_CAMERA.radiusDefault) / LOG_DETENT;
    if (Math.abs(steps - this.zone) > 0.5 + S.detentHyst) {
      this.zone = Math.round(steps);
      // The pitch is the detent's own radius, not where this frame happened to find the sphere: the same at any frame rate.
      if (inside) {
        const u = Math.min(1, Math.max(0, (this.zone * LOG_DETENT + LOG_FROM_MIN) / LOG_RANGE));
        this.nextRate = Math.pow(FIFTH, Math.round((1 - u) * (SOUND_PITCH.length - 1)));
        this.emit('detent');
      }
    }
    const atEnd = radius <= WB_CAMERA.radiusMin * (1 + S.limitEps) || radius >= WB_CAMERA.radiusMax * (1 - S.limitEps);
    if (atEnd && !this.atLimit) {
      this.atLimit = true;
      if (inside && radius !== this.radius) this.emit('limit');
    } else if (!atEnd && radius > WB_CAMERA.radiusMin * 1.02 && radius < WB_CAMERA.radiusMax * 0.98) {
      this.atLimit = false;
    }
    this.radius = radius;

    // ── his turn of the globe: how far it went this frame, and so how fast ──
    this.turned(q);
    const angle = this.swept;
    if (dt > 0) {
      this.omega += (1 - Math.exp(-dt / S.omegaTauMs)) * (angle / dtS - this.omega);
      if (this.omega < 1e-3) this.omega = 0; // rest is exact: a globe that has stopped is silent, not nearly
    }
    if (inside && !this.goingOut && this.omega > S.airFloor) {
      const a = unit((this.omega - S.airFloor) / (S.airFull - S.airFloor));
      this.air = AIR_GAIN * Math.pow(a, 0.75) * (S.airCoast + (1 - S.airCoast) * (q.grabbed ? 1 : 0));
      this.airHz = S.airLoHz * Math.pow(S.airHiHz / S.airLoHz, Math.pow(a, 0.6));
    } else {
      this.air = 0;
    }

    // ── taking hold and letting go: only of a globe that moved ──
    if (q.grabbed && !this.grabbed) { this.grabPending = true; this.grabMoved = false; this.grabAngle = 0; }
    if (q.grabbed) {
      this.grabAngle += angle;
      if (this.grabPending && this.grabAngle > S.grabAngle) {
        this.grabPending = false;
        this.grabMoved = true;
        if (inside) { this.nextPan = pan; this.emit('grab'); }
      }
    } else if (this.grabbed) {
      if (this.grabMoved && inside) { this.nextPan = pan; this.emit('release'); }
      this.grabPending = false;
      this.grabMoved = false;
    }
    this.grabbed = q.grabbed;

    // ── the ray on the grid ──
    const ray = q.ray && inside;
    if ((ray && (!this.ray || Math.abs(q.x - this.x) + Math.abs(q.y - this.y) > 1e-5)) || angle > 1e-5) this.hisAt = t;
    const his = t - this.hisAt <= S.hisMs;
    if (ray && (!this.ray || q.cellLat !== this.cellLat || q.cellLon !== this.cellLon) && his) {
      const gap = SOUND_RECIPES['cell'].gapMs;
      const sparse = unit((t - this.cueAt[CUE_INDEX['cell']]! - gap) / (S.cellSparseMs - gap));
      this.nextGain = S.cellDense + (1 - S.cellDense) * sparse;
      // A parallel crossed is a fifth above a meridian: a diagonal sweep is two notes, not one repeated.
      if (this.ray && q.cellLat !== this.cellLat) this.nextRate = FIFTH;
      this.nextPan = pan;
      this.emit('cell');
    }
    this.ray = ray;
    this.x = q.x;
    this.y = q.y;
    this.cellLat = q.cellLat;
    this.cellLon = q.cellLon;

    // ── settling on a pin ──
    const hover = ray ? q.hover : null;
    if (hover !== this.hover) {
      this.hover = hover;
      this.hoverAt = t;
      // A pin that slid under a still ray was brought there by the world: it is not his.
      this.hoverDone = hover === null || !his;
    }
    if (!this.hoverDone && t - this.hoverAt >= S.settleMs) {
      this.hoverDone = true;
      this.nextPan = pan;
      this.emit('settle');
    }

    // ── the ring, and the fist's count toward it ──
    const hand = q.hand ? 1 : 0;
    const dwell = unit(q.dwell) * hand;
    const opened = q.context && !this.context;
    if (q.context !== this.context) {
      this.context = q.context;
      if (inside) { this.nextBright = 1; this.nextPan = pan; this.emit(q.context ? 'ring' : 'ring-close'); }
    }
    if (dwell > this.dwell && !opened && dwell < 1) {
      let hit = -1;
      for (let i = 0; i < S.dwellAt.length; i++) if (this.dwell < S.dwellAt[i]! && dwell >= S.dwellAt[i]!) hit = i;
      if (hit >= 0 && inside) { this.nextGain = DWELL_GAIN[hit]!; this.nextPan = pan; this.emit('dwell'); }
    }
    this.dwell = dwell;

    // ── the fingers closing toward a tap ──
    const closing = unit(q.closing) * hand;
    if (dt > 0) {
      const rate = (closing - this.closing) / dtS;
      this.closingRate += (1 - Math.exp(-dt / (rate > this.closingRate ? S.closingTauMs : S.closingFallMs))) * (rate - this.closingRate);
    }
    this.closing = closing;
    const toward = q.hand && inside && !q.grabbed && dwell <= 0 && q.pose !== 'fist' && q.pose !== 'point2';
    this.tension = TENSION_GAIN * ease(S.tensionFrom, S.tensionTo, closing) * unit((this.closingRate - S.tensionFloor) / (S.tensionRate - S.tensionFloor)) * (toward ? 1 : 0);
    this.frame.tensionBeatHz = S.beatLoHz + (S.beatHiHz - S.beatLoHz) * closing;

    // ── how sure the tracking is ──
    const trust = 1 - (1 - unit(q.trust)) * hand; // the mouse and the keys have no confidence to lose
    if (q.hand && trust < S.unsureBelow) {
      if (this.unsureAt < 0) this.unsureAt = t;
      if (this.thinArmed && t - this.unsureAt >= S.unsureMs) { this.thinArmed = false; this.emit('thin'); }
    } else {
      this.unsureAt = -1;
      if (trust >= S.sureAbove) this.thinArmed = true;
    }
    this.frame.thinHz = S.thinLoHz * Math.pow(S.thinHiHz / S.thinLoHz, unit((1 - trust) / S.thinSpan));

    return this.finish();
  }

  /** How far HIS turn of the globe went since the last frame, radians, into `swept`; and remember where it is. */
  private turned(q: SoundQuantities): void {
    this.swept = 0;
    // (Not Math.hypot: V8 gathers its arguments into an array, forty-eight bytes of it a frame.)
    const n = Math.sqrt(q.qx * q.qx + q.qy * q.qy + q.qz * q.qz + q.qw * q.qw);
    if (!(n > 1e-9)) return;
    const x = q.qx / n, y = q.qy / n, z = q.qz / n, w = q.qw / n;
    // The rotation from the last orientation to this one: this x conj(last). Its angle is twice atan2(|vector|, |scalar|).
    const dw = w * this.qw + x * this.qx + y * this.qy + z * this.qz;
    const dx = x * this.qw - w * this.qx - y * this.qz + z * this.qy;
    const dy = y * this.qw - w * this.qy - z * this.qx + x * this.qz;
    const dz = z * this.qw - w * this.qz - x * this.qy + y * this.qx;
    this.qx = x; this.qy = y; this.qz = z; this.qw = w;
    this.swept = 2 * Math.atan2(Math.sqrt(dx * dx + dy * dy + dz * dz), Math.abs(dw));
  }

  /** Take this frame as where things are, and compare nothing with it. */
  private baseline(q: SoundQuantities): SoundFrame {
    const back = this.primed;
    this.primed = true;
    this.t = q.t;
    this.paused = q.paused;
    this.enter = unit(q.enter);
    this.inside = q.inside;
    this.goingOut = false;
    this.arrivedAt = q.inside ? q.t : -1;
    this.radius = Number.isFinite(q.radius) && q.radius > 0 ? q.radius : WB_CAMERA.radiusDefault;
    this.zone = Math.round(Math.log(this.radius / WB_CAMERA.radiusDefault) / LOG_DETENT);
    this.atLimit = this.radius <= WB_CAMERA.radiusMin * (1 + WB_SOUND.limitEps) || this.radius >= WB_CAMERA.radiusMax * (1 - WB_SOUND.limitEps);
    this.turned(q);
    this.omega = 0;
    this.air = 0;
    this.grabbed = q.grabbed;
    this.grabPending = false;
    this.grabMoved = false;
    this.ray = q.ray && q.inside;
    this.x = q.x;
    this.y = q.y;
    this.cellLat = q.cellLat;
    this.cellLon = q.cellLon;
    this.hisAt = NEVER;
    this.hover = this.ray ? q.hover : null;
    this.hoverDone = true;
    this.context = q.context;
    this.closing = q.hand ? unit(q.closing) : 0;
    this.closingRate = 0;
    this.tension = 0;
    this.dwell = q.hand ? unit(q.dwell) : 0;
    this.unsureAt = -1;
    if (back) {
      // The clock went back: what was "a moment ago" is now in the future, and must hold nothing up.
      this.cueAt.fill(NEVER);
      this.slotEnd.fill(NEVER);
    }
    this.room();
    return this.finish();
  }

  /* ────────────────────────── voices ────────────────────────── */

  private begin(): void {
    this.frame.count = 0;
  }

  /** "Needs you", if it is owed and the room and the camera have both been still long enough; then the frame's levels. */
  private finish(): SoundFrame {
    const S = WB_SOUND;
    const t = this.now;
    if (this.owed && this.live && this.inside && !this.busy && this.arrivedAt >= 0 && t - this.arrivedAt >= S.messageSettleMs && t - this.clearAt >= S.messageGraceMs) {
      if (this.emit('needs-you')) this.owed = false;
    }
    const f = this.frame;
    const live = this.live;
    const texture = live && this.duckTexture > 0 ? 1 : 0;
    f.airGain = this.air * texture;
    f.airHz = this.airHz;
    f.tensionGain = this.tension * texture;
    f.duck = this.duckFeel;
    // Outside and at rest nothing may start, but what was already falling when the camera landed is let fall.
    const trim = S.subtleTrim + (S.fullTrim - S.subtleTrim) * (this.mode === 'full' ? 1 : 0);
    f.master = this.level * trim * (live || (this.open && this.sounding()) ? 1 : 0);
    return f;
  }

  /**
   * Start a voice now, with the numbers in `nextGain`, `nextRate`, `nextBright` and `nextPan` (each
   * at its default unless the caller set it), if it may be started: the Workbench is live, the mode
   * plays it, the room lets it, it is not too soon after the last of its kind, and there is a voice
   * to play it on (a free one, or one less important than this). True if it was started.
   */
  private emit(cue: SoundCue): boolean {
    const started = this.start(cue);
    this.nextGain = 1;
    this.nextRate = 1;
    this.nextBright = 0;
    this.nextPan = 0;
    return started;
  }

  private start(cue: SoundCue): boolean {
    const recipe = SOUND_RECIPES[cue];
    const t = this.now;
    if (recipe.full && this.mode !== 'full') return false;
    if (!this.live) { this.counts.muted++; return false; }
    if ((recipe.cls === 'texture' ? this.duckTexture : this.duckFeel) <= 0) { this.counts.room++; return false; }
    const index = CUE_INDEX[cue];
    if (t - this.cueAt[index]! < recipe.gapMs) { this.counts.rate++; return false; }

    let slot = -1;
    let sounding = 0;
    for (let i = 0; i < this.slotEnd.length; i++) {
      if (this.slotEnd[i]! <= t) { if (slot < 0) slot = i; } else sounding++;
    }
    let steal = false;
    if (slot < 0) {
      // Every voice is sounding: the least important gives way, and of those the one nearest its end.
      for (let i = 0; i < this.slotEnd.length; i++) {
        if (this.slotPriority[i]! >= recipe.priority) continue;
        if (slot < 0 || this.slotPriority[i]! < this.slotPriority[slot]! || (this.slotPriority[i]! === this.slotPriority[slot]! && this.slotEnd[i]! < this.slotEnd[slot]!)) slot = i;
      }
      if (slot < 0) { this.counts.cap++; return false; }
      steal = true;
      sounding--;
    }
    if (this.frame.count >= this.pool.length) { this.counts.cap++; return false; }

    this.cueAt[index] = t;
    this.slotEnd[slot] = t + CUE_MS[index]!;
    this.slotPriority[slot] = recipe.priority;
    const out = this.pool[this.frame.count++]!;
    out.cue = cue;
    out.slot = slot;
    out.gain = (CUE_GAIN[index]! * this.nextGain) / Math.sqrt(1 + WB_SOUND.density * sounding);
    out.rate = this.nextRate;
    out.bright = unit(this.nextBright);
    out.pan = this.nextPan;
    out.steal = steal;
    this.counts.played++;
    return true;
  }
}
