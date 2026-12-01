/*
 * tools/workbench-sound-probe.page.mjs — the page-side half of tools/workbench-sound-probe.mjs.
 *
 * Bundled by esbuild and loaded in an Electron window that is never shown. It renders the
 * Workbench's sounds OFFLINE: every scenario below drives the real map and the real synth
 * (src/renderer/hologram/sound.ts, packages/shared/workbench-sound.ts) into an
 * OfflineAudioContext, sixty frames a second, by stopping the render at each frame, feeding the
 * frame's quantities and events exactly as the window would, and letting it run on. What comes out
 * is what the window would play, sample for sample, and nothing reaches a loudspeaker.
 *
 * The visit, and going in and out, are driven by the real simulation (workbench-sim.ts) and the
 * real pick (workbench-control.ts), so their timing is the camera's own.
 */
import { createWorkbenchSound, WorkbenchSynth } from '../src/renderer/hologram/sound.ts';
import { SOUND_LANGUAGE, SOUND_RECIPES, WB_SOUND, recipeMs } from '@shared/workbench-sound.js';
import { fft } from '@shared/speech-levels.js';
import { WorkbenchSim } from '@shared/workbench-sim.js';
import { createPose } from '@shared/workbench-camera.js';
import { createPick, pickAt } from '@shared/workbench-control.js';

const SR = 48000;
const QUANTUM = 128;
const FRAME = 1000 / 60;
const DEFAULT = { sound: 'subtle' };
const FULL = { sound: 'full' };
const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/* ────────────────────────── rendering ────────────────────────── */

/**
 * Render `seconds` of sound. `script(api, i, ms)` runs before frame i's quantities are handed over:
 * it refills `api.q` and may call `api.sound.event` / `api.sound.voice`. Every voice the synth
 * starts is noted with the context's time, for the onset measurements.
 */
async function render(seconds, settings, script) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * seconds), SR);
  const sound = createWorkbenchSound({ context: ctx, settings });
  sound.resume();
  const q = sound.input;
  const api = { sound, q, ctx, state: {} };
  const starts = [];
  let started = 0;
  const frames = Math.floor(seconds * 60);
  const step = (i) => {
    const ms = i * FRAME;
    q.t = ms;
    script(api, i, ms);
    sound.quantities(q);
    const now = sound.stats().started;
    if (now > started) { starts.push({ at: ctx.currentTime, voices: now - started, ms }); started = now; }
  };
  for (let i = 1; i < frames; i++) {
    const at = (Math.round(((i / 60) * SR) / QUANTUM) * QUANTUM) / SR;
    if (at <= 0 || at >= seconds) continue;
    ctx.suspend(at).then(() => { step(i); return ctx.resume(); });
  }
  step(0);
  const buffer = await ctx.startRendering();
  const out = { left: buffer.getChannelData(0), right: buffer.getChannelData(1), starts, stats: sound.stats() };
  sound.dispose();
  return out;
}

/** The Workbench inside and at rest, as the first frame: where things are, and no sound. */
function atRest(q) {
  q.enter = 1; q.inside = true; q.radius = 1; q.qx = 0; q.qy = 0; q.qz = 0; q.qw = 1;
}
const turnTo = (q, angle) => { q.qy = Math.sin(angle / 2); q.qw = Math.cos(angle / 2); };

/* ────────────────────────── measuring ────────────────────────── */

function measure(r, from = 0) {
  const { left, right } = r;
  const n = left.length;
  let peak = 0;
  for (let i = from; i < n; i++) { const a = Math.max(Math.abs(left[i]), Math.abs(right[i])); if (a > peak) peak = a; }
  if (!(peak > 0)) return { peakDb: -Infinity, rmsDb: -Infinity, ms: 0, centroidHz: 0, first: -1, last: -1, peak: 0 };
  // The part that is heard: from the first sample within 40 dB of the peak to the last.
  const floor = peak * 0.01;
  let first = -1, last = -1;
  for (let i = from; i < n; i++) if (Math.max(Math.abs(left[i]), Math.abs(right[i])) >= floor) { if (first < 0) first = i; last = i; }
  let sq = 0;
  for (let i = first; i <= last; i++) sq += left[i] * left[i] + right[i] * right[i];
  const rms = Math.sqrt(sq / (2 * (last - first + 1)));
  return { peak, peakDb: db(peak), rmsDb: db(rms), ms: ((last - first + 1) / SR) * 1000, centroidHz: centroid(left, right, first, last), first, last };
}

/** Magnitude-weighted mean frequency of the heard part: Hann frames of 4096, half overlapped, powers averaged. */
function centroid(left, right, first, last) {
  const N = 4096;
  const power = new Float64Array(N / 2);
  const re = new Float32Array(N), im = new Float32Array(N);
  const span = last - first + 1;
  const hops = Math.max(1, Math.ceil((span - N) / (N / 2)) + 1);
  for (let h = 0; h < hops; h++) {
    const at = first + h * (N / 2);
    const len = Math.min(N, last + 1 - at);
    if (len <= 0) break;
    for (let i = 0; i < N; i++) {
      // A sound shorter than the frame is windowed over its own length, so the window does not weigh only its tail.
      const w = i < len ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, (span < N ? len : N) - 1)) : 0;
      re[i] = i < len ? 0.5 * (left[at + i] + right[at + i]) * w : 0;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
  }
  let num = 0, den = 0;
  for (let k = 1; k < N / 2; k++) { const mag = Math.sqrt(power[k]); num += mag * ((k * SR) / N); den += mag; }
  return den > 0 ? num / den : 0;
}

/** From the moment a voice was asked for to the first sample at a tenth of the sound's own peak, and to its peak, ms. */
function onset(r, start, windowMs) {
  const from = Math.round(start.at * SR);
  const to = Math.min(r.left.length, from + Math.round((windowMs / 1000) * SR));
  let peak = 0, peakAt = from;
  for (let i = from; i < to; i++) { const a = Math.max(Math.abs(r.left[i]), Math.abs(r.right[i])); if (a > peak) { peak = a; peakAt = i; } }
  let first = -1, tenth = -1;
  for (let i = from; i < to; i++) {
    const a = Math.max(Math.abs(r.left[i]), Math.abs(r.right[i]));
    if (first < 0 && a > 0) first = i;
    if (a >= peak * 0.1) { tenth = i; break; }
  }
  return { firstSampleMs: first < 0 ? null : ((first - from) / SR) * 1000, tenthMs: tenth < 0 ? null : ((tenth - from) / SR) * 1000, peakMs: ((peakAt - from) / SR) * 1000 };
}

function pack(r) {
  const n = r.left.length;
  const inter = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { inter[i * 2] = r.left[i]; inter[i * 2 + 1] = r.right[i]; }
  const bytes = new Uint8Array(inter.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ────────────────────────── the sounds, one at a time ────────────────────────── */

const AT = 6; // the frame a sound is caused on: 100 ms in

const ONE = [
  { name: 'cell', cue: 'cell', seconds: 0.35, what: 'One cell crossed, alone.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.ray = true; } if (i === AT) { q.x = 0.05; q.cellLon = 15; } } },
  { name: 'cell-parallel', cue: 'cell', seconds: 0.35, what: 'A parallel crossed: the same tick, a fifth up.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.ray = true; } if (i === AT) { q.y = 0.05; q.cellLat = 15; } } },
  { name: 'cell-sweep', cue: 'cell', seconds: 1.4, what: 'A fast sweep across the wall: a new cell every frame for 0.8 s, a parallel every fifth. A texture, not a machine gun.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.ray = true; q.x = -0.9; } if (i >= AT && i < AT + 48) { q.x = -0.9 + (i - AT) * 0.0375; q.cellLon = (i - AT) * 15; q.cellLat = Math.floor((i - AT) / 5) * 15; } } },
  { name: 'settle', cue: 'settle', seconds: 0.5, what: 'The ray comes to rest on a pin.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.ray = true; } if (i === AT) { q.x = 0.02; q.hover = 'pin'; } } },
  { name: 'tension-then-tap', cue: 'tap', seconds: 0.9, what: 'The fingers close over 150 ms (the tension), rest on the thumb for 100 ms (silence), and the tap lands as they open.',
    script: ({ q, sound }, i, ms) => {
      if (i === 0) { atRest(q); q.ray = true; q.hand = true; q.pose = 'open'; q.hover = 'pin'; }
      if (ms >= 100 && ms < 250) q.closing = (ms - 100) / 150;
      if (ms >= 250 && ms < 350) { q.closing = 1; q.pose = 'pinch2'; }
      if (i === 21) { q.closing = 0.2; q.pose = 'open'; sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 0.9 }); }
      if (i > 21) q.closing = 0;
    } },
  { name: 'tap', cue: 'tap', seconds: 0.5, what: 'A sharp tap on a pin (strength 1). The reference: 0 dB.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 1 }); } },
  { name: 'tap-slow', cue: 'tap', seconds: 0.5, what: 'A slow tap on a pin (strength 0.4): 6 dB down and duller.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 0.4 }); } },
  { name: 'tap-empty', cue: 'tap-empty', seconds: 0.45, what: 'A tap that landed on empty map.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'tap', t: ms, target: 'empty', strength: 1 }); } },
  { name: 'refuse', cue: 'refuse', seconds: 0.55, what: 'A refusal: the same note twice.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'refuse', t: ms }); } },
  { name: 'grab', cue: 'grab', seconds: 0.5, what: 'The globe taken hold of: it has moved half a degree in the hand. (It is moved a degree and a half in all, and held.)',
    script: ({ q, state }, i) => { if (i === 0) atRest(q); if (i >= AT) q.grabbed = true; if (i >= AT && i < AT + 4) { state.a = (state.a ?? 0) + 0.006; turnTo(q, state.a); } } },
  { name: 'grab-then-release', cue: 'release', seconds: 1.0, measureFromMs: 580, onsetOf: 'last', what: 'A globe moved, held still, and let go at 0.6 s. (The figures are the release alone; the grab that has to come first is in the file.)',
    script: ({ q, state }, i, ms) => {
      if (i === 0) atRest(q);
      if (i >= AT && ms < 600) q.grabbed = true;
      if (i >= AT && i < AT + 4) { state.a = (state.a ?? 0) + 0.006; turnTo(q, state.a); }
      if (ms >= 600) q.grabbed = false;
    } },
  { name: 'drag-throw-inertia', cue: 'air', seconds: 3.4, what: 'Grab, drag faster and faster (0.3 to 4 rad/s), throw, and the globe runs down on the own 450 ms time constant. The cells tick as they pass under the ray.',
    script: ({ q, state }, i, ms) => {
      if (i === 0) { atRest(q); q.ray = true; state.a = 0; state.w = 0; }
      if (ms >= 100 && ms < 1100) { q.grabbed = true; state.w = 0.3 + 3.7 * Math.pow((ms - 100) / 1000, 1.6); }
      if (ms >= 1100) { q.grabbed = false; state.w *= Math.exp(-FRAME / 450); if (state.w < 0.01) state.w = 0; }
      state.a += (state.w * FRAME) / 1000;
      turnTo(q, state.a);
      q.cellLon = Math.floor(((state.a * 180) / Math.PI) / 15) * 15;
    } },
  { name: 'air-range', cue: 'air', seconds: 4.2, what: 'The air alone, across its whole range: the speed of the globe goes 0 to 8 rad/s (the cap of the simulation) and back, held.',
    script: ({ q, state }, i, ms) => {
      if (i === 0) { atRest(q); state.a = 0; }
      q.grabbed = ms >= 100 && ms < 4000;
      const w = ms < 100 || ms > 4000 ? 0 : 8 * Math.sin((Math.PI * (ms - 100)) / 3900);
      state.a += (w * FRAME) / 1000;
      turnTo(q, state.a);
    } },
  { name: 'fist-count-ring', cue: 'ring', seconds: 1.3, what: 'A fist held still for 450 ms: three ticks as the dwell fills, then the ring opens.',
    script: ({ q }, i, ms) => {
      if (i === 0) { atRest(q); q.ray = true; q.hand = true; q.pose = 'fist'; }
      if (ms >= 100) { q.dwell = Math.min(1, (ms - 100) / 450); q.context = ms - 100 >= 450; }
    } },
  { name: 'ring', cue: 'ring', seconds: 0.6, what: 'The options ring opening on its own (a right click, the C key).',
    script: ({ q }, i) => { if (i === 0) atRest(q); if (i === AT) q.context = true; } },
  { name: 'dwell', cue: 'dwell', seconds: 0.35, what: 'One tick of the count of the fist (the first, and the quietest).',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.hand = true; q.pose = 'fist'; } if (i === AT) q.dwell = 0.3; } },
  { name: 'detent', cue: 'detent', seconds: 0.4, what: 'One step of the radius: one press of +, from the default size.',
    script: ({ q }, i, ms) => { if (i === 0) atRest(q); if (i >= AT) q.radius = 1 + 0.15 * Math.min(1, (ms - 100) / 120); } },
  { name: 'expand-to-the-limit', cue: 'detent', seconds: 2.0, what: 'Two hands apart: the sphere grows from 1.0 to its largest, 2.5. Six detents going down the pitches, and the end stop.',
    script: ({ q }, i, ms) => { if (i === 0) atRest(q); if (ms >= 100) q.radius = Math.min(2.5, Math.exp((ms - 100) / 1300)); } },
  { name: 'contract-to-the-limit', cue: 'detent', seconds: 1.2, what: 'Two hands together: from 1.0 to its smallest, 0.72. Two detents going up, and the end stop.',
    script: ({ q }, i, ms) => { if (i === 0) atRest(q); if (ms >= 100) q.radius = Math.max(0.72, Math.exp(-(ms - 100) / 1500)); } },
  { name: 'limit', cue: 'limit', seconds: 0.5, what: 'The end stop alone.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.radius = 2.4; } if (i === AT) q.radius = 2.5; } },
  { name: 'glass', cue: 'glass', seconds: 0.6, what: 'Through the glass, as a cut (reduced motion): no stair, the glass alone.',
    script: ({ q }, i) => { if (i === 0) { q.enter = 0; q.inside = false; } if (i >= AT) { q.enter = 1; q.inside = true; } } },
  { name: 'step', cue: 'step', seconds: 0.75, what: 'One note of the stair (the lowest: the way in passing 12 %).',
    script: ({ q }, i) => { if (i === 0) { q.enter = 0; q.inside = false; } if (i >= AT) q.enter = 0.2; } },
  { name: 'needs-you', cue: 'needs-you', seconds: 1.6, what: 'An agent began waiting on him. The only melody in the family.',
    script: ({ q, sound, state }, i, ms) => { if (i === 0) atRest(q); if (ms >= 700 && !state.sent) { state.sent = true; sound.event({ kind: 'waiting', t: ms, id: 'agent-1', on: true }); } } },
  { name: 'thin', cue: 'thin', seconds: 0.6, what: 'Tracking became unsure (confidence 0.5): the one soft sign of it.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.hand = true; } if (i >= AT) q.trust = 0.5; } },
  { name: 'lift', cue: 'lift', seconds: 0.5, settings: FULL, what: 'FULL only: a file leaves the wall for its orbit.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'lift', t: ms, x: 0.4 }); } },
  { name: 'return', cue: 'return', seconds: 0.5, settings: FULL, what: 'FULL only: a file comes back down to its place.',
    script: ({ q, sound }, i, ms) => { if (i === 0) atRest(q); if (i === AT) sound.event({ kind: 'return', t: ms, x: -0.4 }); } },
  { name: 'ring-close', cue: 'ring-close', seconds: 0.45, settings: FULL, what: 'FULL only: the options ring closing.',
    script: ({ q }, i) => { if (i === 0) { atRest(q); q.context = true; } if (i === AT) q.context = false; } }
];

/* ────────────────────────── the real camera: in, out, and a whole visit ────────────────────────── */

/** A script whose camera, radius, turn and pick are the real simulation's. `story(sim, ms, api, act)` says what he does. */
function simulated(story) {
  const sim = new WorkbenchSim();
  const pose = createPose();
  const pick = createPick();
  const items = [];
  sim.setAspect(16 / 9);
  return (api, i, ms) => {
    const { q } = api;
    const state = api.state;
    state.items = items;
    state.pick = pick;
    state.pose = pose;
    state.sim = sim;
    story(sim, ms, api, (action) => sim.apply({ ...action, t: ms }));
    if (i > 0) sim.advance(FRAME);
    sim.pose(pose);
    q.t = sim.time;
    q.paused = sim.paused;
    q.enter = sim.enter;
    q.inside = pose.inside;
    q.radius = sim.radius;
    const s = sim.state, o = sim.quatOffset;
    q.qx = s[o]; q.qy = s[o + 1]; q.qz = s[o + 2]; q.qw = s[o + 3];
    q.grabbed = sim.grabbed;
    const rayOn = state.ray === true && pose.inside;
    if (rayOn) pickAt(pose, s, o, items, sim.pointX, sim.pointY, pick);
    q.ray = rayOn && pick.hit;
    q.x = sim.pointing ? sim.pointX : 0;
    q.y = sim.pointing ? sim.pointY : 0;
    q.cellLat = pick.cellLat;
    q.cellLon = pick.cellLon;
    q.hover = q.ray && pick.index >= 0 ? items[pick.index].id : null;
    state.clock = sim.time;
  };
}

const once = (state, key, ms, at) => { if (ms >= at && !state[key]) { state[key] = true; return true; } return false; };

const CAMERA = [
  { name: 'enter', cue: 'step', seconds: 1.8, what: 'Going inside, on the spring of the real camera: the whole palette low to high. Four notes of the stair as the way in passes 12, 34, 56 and 78 %, then the glass as the eye passes through the surface.',
    script: simulated((sim, ms, { state }, act) => { if (once(state, 'in', ms, 100)) act({ kind: 'enter' }); }) },
  { name: 'leave', cue: 'step', seconds: 1.8, what: 'Coming back out: the glass first, then the stair folds down.',
    script: simulated((sim, ms, { state }, act) => {
      // Begin inside: a cut in, and one frame run so that what is drawn has caught up with it.
      if (!state.begun) { state.begun = true; sim.setReducedMotion(true); act({ kind: 'enter' }); sim.setReducedMotion(false); sim.advance(FRAME); }
      if (once(state, 'out', ms, 100)) act({ kind: 'leave' });
    }) },
  { name: 'enter-turned-round', cue: 'step', seconds: 2.0, what: 'Going inside, and changing his mind 250 ms in: the notes come back down the stairs they went up.',
    script: simulated((sim, ms, { state }, act) => { if (once(state, 'in', ms, 100)) act({ kind: 'enter' }); if (once(state, 'out', ms, 350)) act({ kind: 'leave' }); }) }
];

function visit(full) {
  return simulated((sim, ms, api, act) => {
    const { state, q, sound } = api;
    const t = state.clock ?? 0;
    if (once(state, 'in', ms, 300)) act({ kind: 'enter' });
    // The ray appears and sweeps the wall to a pin, which is put where the ray will come to rest.
    if (ms >= 1700 && ms < 2700) {
      const u = (ms - 1700) / 1000;
      const k = u * u * (3 - 2 * u);
      state.ray = true;
      act({ kind: 'point', x: -0.7 + 1.0 * k, y: -0.3 + 0.4 * k });
      if (!state.pinned && state.pose.inside) {
        pickAt(state.pose, sim.state, sim.quatOffset, [], 0.3, 0.1, state.pick);
        if (state.pick.hit) { state.items.push({ id: 'c:/dev/project/notes.md', lat: state.pick.lat, lon: state.pick.lon }); state.pinned = true; }
      }
    }
    q.hand = ms >= 1700 && ms < 11200;
    q.pose = 'open';
    q.trust = 1;
    // A tap on it: the fingers close, rest, and open.
    q.closing = ms >= 3100 && ms < 3250 ? (ms - 3100) / 150 : ms >= 3250 && ms < 3340 ? 1 : 0;
    if (ms >= 3250 && ms < 3340) q.pose = 'pinch2';
    if (once(state, 'tap', ms, 3340)) { act({ kind: 'select' }); sound.event({ kind: 'tap', t, target: q.hover ? 'pin' : 'empty', strength: 0.9 }); }
    // Two fingers: the globe is grabbed, dragged faster and faster, and thrown.
    if (once(state, 'grab', ms, 4000)) act({ kind: 'rotate', phase: 'grab', x: 0.3, y: 0.1 });
    if (ms > 4000 && ms < 4800) {
      q.pose = 'point2';
      const u = (ms - 4000) / 800;
      // (The ray stays where the globe was taken hold of, as the hand engine has it: the wall turns under it.)
      act({ kind: 'rotate', phase: 'drag', x: 0.3 - 0.75 * u * u, y: 0.1 + 0.05 * u });
    }
    if (once(state, 'throw', ms, 4800)) act({ kind: 'rotate', phase: 'release', x: -0.45, y: 0.15 });
    if (full && once(state, 'lift', ms, 5900)) sound.event({ kind: 'lift', t, x: 0.5 });
    // A fist, held: the count, and the ring.
    if (ms >= 6600 && ms < 7800) { q.pose = 'fist'; q.dwell = Math.min(1, (ms - 6600) / 450); }
    else q.dwell = 0;
    if (once(state, 'ring', ms, 7050)) act({ kind: 'context', open: true });
    if (once(state, 'unring', ms, 7800)) act({ kind: 'context', open: false });
    q.context = state.ring === true && !state.unring;
    if (full && once(state, 'return', ms, 8100)) sound.event({ kind: 'return', t, x: -0.3 });
    // Two hands: larger, then back.
    if (ms >= 8400 && ms < 9100) act({ kind: 'expand', factor: Math.pow(1.9, FRAME / 700) });
    if (ms >= 9400 && ms < 10000) act({ kind: 'expand', factor: Math.pow(1 / 1.9, FRAME / 600) });
    // An agent begins waiting on him.
    if (once(state, 'waiting', ms, 10300)) sound.event({ kind: 'waiting', t, id: 'session-4a2c', on: true });
    if (once(state, 'gone', ms, 11200)) { state.ray = false; act({ kind: 'point', on: false }); }
    if (once(state, 'out', ms, 11500)) act({ kind: 'leave' });
  });
}

/* ────────────────────────── what the probe is asked ────────────────────────── */

export function language() {
  return {
    rows: SOUND_LANGUAGE,
    recipes: Object.fromEntries(Object.entries(SOUND_RECIPES).map(([cue, r]) => [cue, { db: r.db, cls: r.cls, ms: recipeMs(r), full: r.full === true, hz: r.layers.map((l) => `${l.src === 'noise' ? '~' : ''}${Math.round(l.hz)}`) }])),
    ref: WB_SOUND.ref, knee: WB_SOUND.knee, ceiling: WB_SOUND.ceiling, subtleTrim: WB_SOUND.subtleTrim, defaultLevel: WB_SOUND.defaultLevel, polyphony: WB_SOUND.polyphony
  };
}

async function one(spec, settings) {
  const r = await render(spec.seconds, settings ?? spec.settings ?? DEFAULT, spec.script);
  const m = measure(r, Math.round(((spec.measureFromMs ?? 0) / 1000) * SR));
  const firstStart = (spec.onsetOf === 'last' ? r.starts[r.starts.length - 1] : r.starts[0]) ?? null;
  return {
    name: spec.name, cue: spec.cue, what: spec.what, seconds: spec.seconds, mode: (settings ?? spec.settings ?? DEFAULT).sound,
    peakDb: m.peakDb, rmsDb: m.rmsDb, ms: m.ms, centroidHz: m.centroidHz,
    starts: r.starts.map((s) => ({ ms: Math.round(s.at * 1000 * 10) / 10, voices: s.voices })),
    onset: firstStart ? onset(r, firstStart, 120) : null,
    unheard: r.stats.unheard, counts: r.stats.map,
    audio: pack(r)
  };
}

export async function sounds() {
  const out = [];
  for (const spec of ONE) out.push(await one(spec));
  for (const spec of CAMERA) out.push(await one(spec));
  out.push(await one({ name: 'a-visit', cue: 'visit', seconds: 13.4, what: 'A whole visit in `subtle`, on the real simulation: in; the ray sweeps the wall and settles on a pin; a tap; the globe grabbed, dragged and thrown; a fist and the ring; two hands larger and back; an agent starts waiting; out.', script: visit(false) }));
  out.push(await one({ name: 'a-visit-full', cue: 'visit', seconds: 13.4, what: 'The same visit in `full`: 6 dB up, with a file lifting (5.9 s) and one returning (8.1 s), and the ring closing.', script: visit(true) }, FULL));
  return out;
}

/** A tap alone, a tap under JARVIS's voice, a sweep under it (nothing), and a tap after: how far it gets out of the way. */
export async function underSpeech() {
  const r = await render(2.6, DEFAULT, ({ q, sound }, i, ms) => {
    if (i === 0) { atRest(q); q.ray = true; }
    // speech:levels, thirty a second, from 0.5 s to 1.6 s.
    if (ms >= 500 && ms < 1600 && i % 2 === 0) sound.voice({ kind: 'levels', t: ms, rms: 0.6 });
    if (i === 6 || i === 60 || i === 132) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 1 });
    if (ms >= 1100 && ms < 1500) { q.x = (ms - 1100) / 400; q.cellLon = Math.floor((ms - 1100) / 17) * 15; }
  });
  const peakIn = (a, b) => { let p = 0; for (let i = Math.round(a * SR); i < Math.round(b * SR); i++) p = Math.max(p, Math.abs(r.left[i]), Math.abs(r.right[i])); return p; };
  const alone = peakIn(0.09, 0.4), under = peakIn(0.99, 1.09), sweep = peakIn(1.25, 1.6), after = peakIn(2.19, 2.5);
  return { aloneDb: db(alone), underDb: db(under), duckDb: db(under / alone), sweepDb: db(sweep), afterDb: db(after), starts: r.starts.map((s) => Math.round(s.at * 1000)), counts: r.stats.map, audio: pack(r) };
}

/** The wake word: a tap 200 ms after it, and a sweep through the hold. Nothing may come out for a second and a half. */
export async function afterWake() {
  const r = await render(2.4, DEFAULT, ({ q, sound }, i, ms) => {
    if (i === 0) { atRest(q); q.ray = true; }
    if (i === 3) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 1 });
    if (i === 12) sound.voice({ kind: 'wake', t: ms });
    if (i === 24 || i === 60) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 1 });
    if (ms > 300 && ms < 1500) { q.x = Math.sin(ms / 100); q.cellLon = Math.floor(ms / 17) * 15; }
    if (i === 120) sound.event({ kind: 'tap', t: ms, target: 'pin', strength: 1 });
  });
  const peakIn = (a, b) => { let p = 0; for (let i = Math.round(a * SR); i < Math.round(b * SR); i++) p = Math.max(p, Math.abs(r.left[i]), Math.abs(r.right[i])); return p; };
  // The tap struck 150 ms before the wake is still falling when it comes: 40 ms later it must be gone.
  return { beforeDb: db(peakIn(0.04, 0.19)), cutDb: db(peakIn(0.26, 0.3)), holdDb: db(peakIn(0.3, 1.69)), afterDb: db(peakIn(1.99, 2.3)), counts: r.stats.map };
}

/* ────────────────────────── the ceiling ────────────────────────── */

/**
 * The synth driven directly, with frames no map would make: every voice at once at full gain, the
 * air and the tension at their loudest, the room wide open, the master at 1 (`full`, level 1). And
 * the same with every gain 8 and 64 times too large, as a fault upstream would have it.
 *
 * Each is rendered twice: as it is, and with the limiter taken out, which is what was ASKED for.
 * (Taken out here, in the probe, by handing the synth a context whose wave shaper keeps no curve;
 * the synth itself has no way to be built without its limiter.) Then, sample for sample: nothing
 * over the ceiling; nothing louder than what was asked; and wherever what was asked is under the
 * knee, what came out IS what was asked.
 */
export async function ceiling() {
  const strike = async (cue, voices, k, bed, limited) => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    if (!limited) {
      const make = ctx.createWaveShaper.bind(ctx);
      ctx.createWaveShaper = () => { const node = make(); Object.defineProperty(node, 'curve', { get: () => null, set: () => undefined }); return node; };
    }
    const synth = new WorkbenchSynth(ctx);
    const triggers = [];
    for (let slot = 0; slot < voices; slot++) triggers.push({ cue, slot, gain: Math.pow(10, SOUND_RECIPES[cue].db / 20) * k, rate: 1, bright: 1, pan: 0, steal: false });
    const frame = {
      triggers, count: triggers.length, airGain: bed ? Math.pow(10, WB_SOUND.airDb / 20) * k : 0, airHz: WB_SOUND.airHiHz,
      tensionGain: bed ? Math.pow(10, WB_SOUND.tensionDb / 20) * k : 0, tensionBeatHz: WB_SOUND.beatHiHz, thinHz: WB_SOUND.thinLoHz, duck: 1, master: 1
    };
    // The bed is eased in: give it 200 ms, then strike.
    synth.apply({ ...frame, count: 0 }, 0);
    ctx.suspend((Math.round((0.2 * SR) / QUANTUM) * QUANTUM) / SR).then(() => { synth.apply(frame, ctx.currentTime); return ctx.resume(); });
    const buffer = await ctx.startRendering();
    const out = { left: buffer.getChannelData(0).slice(), right: buffer.getChannelData(1).slice() };
    synth.dispose();
    return out;
  };
  const out = [];
  const cases = [
    ['one tap, alone', 'tap', 1, 1, false],
    ['six taps struck at once, the air and the tension at their loudest', 'tap', WB_SOUND.polyphony, 1, true],
    ['six rings at once, the same', 'ring', WB_SOUND.polyphony, 1, true],
    ['six "needs you" at once, the same', 'needs-you', WB_SOUND.polyphony, 1, true],
    ['a fault upstream: the six taps with every gain 8 times too large', 'tap', WB_SOUND.polyphony, 8, true],
    ['the same, 64 times too large', 'tap', WB_SOUND.polyphony, 64, true]
  ];
  for (const [label, cue, voices, k, bed] of cases) {
    const got = await strike(cue, voices, k, bed, true);
    const asked = await strike(cue, voices, k, bed, false);
    let peak = 0, askedPeak = 0, over = 0, louder = 0, bent = 0;
    // Two renders of the same thing agree to about one part in 100,000 of what was asked (measured): that is the tolerance.
    const slack = 2e-4 * Math.max(1, k);
    for (const side of ['left', 'right']) {
      const a = got[side], b = asked[side];
      for (let i = 0; i < a.length; i++) {
        const y = Math.abs(a[i]), x = Math.abs(b[i]);
        if (y > peak) peak = y;
        if (x > askedPeak) askedPeak = x;
        if (y > WB_SOUND.ceiling) over++;
        if (y > x + slack) louder++;
        if (x <= WB_SOUND.knee - slack && Math.abs(a[i] - b[i]) > slack) bent++;
      }
    }
    out.push({ label, askedDb: db(askedPeak), peakDb: db(peak), samplesOver: over, samplesLouderThanAsked: louder, samplesBentUnderTheKnee: bent, ceilingDb: db(WB_SOUND.ceiling) });
  }
  return out;
}

/* ────────────────────────── latency ────────────────────────── */

/**
 * What can be measured without a loudspeaker. (1) The cost of the call: `event` and `quantities`
 * on this machine, in a real page, scheduling on a context. (2) What Chromium's own compressor would
 * have cost: an impulse through a DynamicsCompressorNode, and how much louder it makes a quiet tone.
 * (3) Where the first sample of a sound comes out of the real graph.
 *
 * What the DEVICE adds is not measured, on purpose: it can only be read from an AudioContext that
 * is running, and this probe makes no AudioContext but offline ones. (A first draft made one,
 * expecting the autoplay switch to hold it suspended. It did not: it came up `running`, with nothing
 * connected to it and the window muted. Nothing was heard, and the code is gone.)
 */
export async function latency() {
  const out = {};

  // (1) the call. The page's clock is coarse, so calls are timed two hundred at a time.
  {
    const ctx = new OfflineAudioContext(2, SR * 2, SR);
    const sound = createWorkbenchSound({ context: ctx, settings: DEFAULT });
    sound.resume();
    const q = sound.input;
    atRest(q);
    q.t = 0;
    sound.quantities(q);
    const BATCH = 200;
    const frames = [], taps = [];
    let n = 0;
    for (let batch = 0; batch < 40; batch++) {
      let a = performance.now();
      for (let i = 0; i < BATCH; i++) {
        n++;
        q.t += FRAME;
        q.ray = true; q.x = Math.sin(n / 50); q.cellLon = (n >> 2) * 15; q.qy = Math.sin(n * 0.01); q.qw = Math.cos(n * 0.01); q.grabbed = n % 200 > 100;
        sound.quantities(q);
      }
      frames.push((performance.now() - a) / BATCH);
      a = performance.now();
      // A tap every 250 ms of the Workbench's clock: each is started (none is too soon, and a voice is free).
      for (let i = 0; i < BATCH; i++) { q.t += 250; sound.event({ kind: 'tap', t: q.t, target: 'pin', strength: 1 }); }
      taps.push((performance.now() - a) / BATCH);
    }
    const qs = (xs) => { const sorted = xs.slice(8).sort((x, y) => x - y); return { p50: sorted[Math.floor(sorted.length * 0.5)], p95: sorted[Math.floor(sorted.length * 0.95)] }; };
    out.eventMs = qs(taps);
    out.frameMs = qs(frames);
    out.eventsStarted = sound.stats().started;
    out.clockResolutionMs = (() => { let a = performance.now(), b = a; while (b === a) b = performance.now(); return b - a; })();
    sound.dispose();
  }

  // (2) the compressor that was not used
  {
    const ctx = new OfflineAudioContext(1, SR / 2, SR);
    const impulse = ctx.createBuffer(1, 4800, SR);
    impulse.getChannelData(0)[2400] = 0.05;
    const src = ctx.createBufferSource();
    src.buffer = impulse;
    const comp = ctx.createDynamicsCompressor();
    src.connect(comp).connect(ctx.destination);
    src.start(0);
    const b = (await ctx.startRendering()).getChannelData(0);
    let at = 0, peak = 0;
    for (let i = 0; i < b.length; i++) if (Math.abs(b[i]) > peak) { peak = Math.abs(b[i]); at = i; }
    out.compressorDelayMs = ((at - 2400) / SR) * 1000;
    const ctx2 = new OfflineAudioContext(1, SR, SR);
    const osc = ctx2.createOscillator();
    osc.frequency.value = 661.5;
    const g = ctx2.createGain();
    g.gain.value = 0.01;
    const comp2 = ctx2.createDynamicsCompressor();
    osc.connect(g).connect(comp2).connect(ctx2.destination);
    osc.start(0);
    const c = (await ctx2.startRendering()).getChannelData(0);
    let p2 = 0;
    for (let i = SR / 2; i < c.length; i++) p2 = Math.max(p2, Math.abs(c[i]));
    out.compressorMakeupDb = db(p2 / 0.01);
  }

  // The limiter that IS used: an impulse through the same curve, in a WaveShaper. Where does it come out?
  {
    const ctx = new OfflineAudioContext(2, SR / 4, SR);
    const synth = new WorkbenchSynth(ctx);
    synth.apply({ triggers: [], count: 0, airGain: 0, airHz: 1000, tensionGain: 0, tensionBeatHz: 3, thinHz: WB_SOUND.thinLoHz, duck: 1, master: 1 }, 0);
    const at = (Math.round((0.1 * SR) / QUANTUM) * QUANTUM) / SR;
    ctx.suspend(at).then(() => { synth.trigger({ cue: 'cell', slot: 0, gain: 1, rate: 1, bright: 0, pan: 0, steal: false }, ctx.currentTime); return ctx.resume(); });
    const b = (await ctx.startRendering()).getChannelData(0);
    let first = -1;
    for (let i = Math.round(at * SR); i < b.length; i++) if (b[i] !== 0) { first = i; break; }
    out.chainFirstSampleMs = first < 0 ? null : ((first - Math.round(at * SR)) / SR) * 1000;
    synth.dispose();
  }

  out.quantumMs = (QUANTUM / SR) * 1000;
  return out;
}
