/*
 * tools/workbench-probe-hands-page.mjs — the page-side half of tools/workbench-probe-hands.mjs.
 *
 * The presence probe's page (./workbench-probe-presence-page.mjs) plays a hand into a renderer staged
 * inside the globe, on a canvas nobody sees. This adds what makes a hand TRUSTWORTHY in there
 * (docs/14-WORKBENCH-IDEAS § 20, § 21, § 26): the frame, the snap and the detents, and a reach fitted
 * to a hand whose elbow rests at the lap.
 *
 * THE WIRING IS DONE HERE, BY HAND (`wire`). The controller (src/renderer/hologram/workbench.ts) is an
 * integration file and does not yet make these calls; this page makes exactly the ones the integrators
 * will add, at run time, so the stills show the real renderer drawing the real thing:
 *
 *   after every hand sample   senseHand(wb.motion.input, wb.hands.feel)
 *   every frame's pick        wb.resolve(quat, items, snap.over(items, index))
 *   once                      wb.presence.setSurface(worldFrame)   (the renderer's own frame object: the
 *                             bands and the loudness the globe's shader stretches the surface by)
 *   the mapping               new WorkbenchHands(reachHands(DEFAULT_REACH))        (`reach: true`)
 *
 * Nothing here opens a camera, starts the daemon, touches gesture control, or ticks a watch: it is
 * numbers in, pixels and milliseconds out.
 */
import { SnapIndex } from '@shared/workbench-detent.js';
import { WorkbenchHands } from '@shared/workbench-hands.js';
import { M, senseHand } from '@shared/workbench-motion.js';
import { DEFAULT_REACH, reachHands, reachMap } from '@shared/workbench-reach.js';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { recorded, sampleOf, scripted } from './workbench-probe-presence-page.mjs';

export * from './workbench-probe-presence-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });

const READINGS = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
  point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] }
};
const hand = (pose, palm, over = {}) => ({ id: 1, side: 'right', palm, normal: over.normal ?? [0, 0, -1], conf: over.conf ?? 0.95, reading: { pose, ...READINGS[pose], curl: { ...READINGS[pose].curl } } });
const ease = (k) => { const c = Math.min(1, Math.max(0, k)); return c * c * (3 - 2 * c); };

/** The calls the integrators will add to the controller, made here at run time. Returns the snap. */
function wire(st, { reach = false, snap = true, surface = true } = {}) {
  const wb = st.wb;
  if (reach) wb.hands = new WorkbenchHands(reachHands(DEFAULT_REACH));
  if (surface) {
    // The renderer's frame object is its own; the world layer is handed it every engaged frame, and so is this.
    const begin0 = st.r.world.begin.bind(st.r.world);
    st.r.world.begin = (frame) => { wb.presence.setSurface(frame); return begin0(frame); };
  }
  const index = new SnapIndex(wb.motion.input);
  const hand0 = wb.hand.bind(wb);
  wb.hand = (sample, at) => { hand0(sample, at); senseHand(wb.motion.input, wb.hands.feel); };
  if (snap) {
    const resolve0 = wb.resolve.bind(wb);
    wb.resolve = (quat, items, inner = null) => resolve0(quat, items, index.over(items, inner));
  }
  st.snap = index;
  return index;
}

/** A renderer inside the globe, a live camera said to be there, and the wiring made. */
function inside(spec, options, wiring) {
  const st = staged({ ...spec, state: 'inside', mood: spec.mood ?? 'idle' }, options);
  if (st.error) return st;
  st.wb.setHandsSource('live');
  wire(st, wiring);
  for (let i = 0; i < 30; i++) st.frame();
  return st;
}

/** Hands for `ms`: a sample, then the frame, as the event and the loop interleave in the window. */
function play(st, ms, at, frameSpace = 'desk') {
  for (let t = 0; t < ms - 1e-6; t += FRAME) {
    clock.t = st.t;
    const hands = at(t);
    st.wb.hand({ ...sampleOf(st.t, hands), frame: frameSpace }, st.t);
    st.frame();
  }
}

/** The palette the inside holds, as the post pass writes it: anything else on a still is a fault. */
function census(st) {
  const { canvas, gl } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const seen = new Set();
  for (let i = 0; i < px.length; i += 4) seen.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
  return [...seen].map((c) => `#${c.toString(16).padStart(6, '0')}`).sort();
}

/** A part of the canvas, enlarged in whole pixels: for looking closely at a mark. [x, y, w, h, zoom], y from the top. */
function cropOf(canvas, crop) {
  const [x, y, w, h, zoom] = crop;
  const c = document.createElement('canvas');
  c.width = w * zoom; c.height = h * zoom;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, x, y, w, h, 0, 0, w * zoom, h * zoom);
  return c.toDataURL('image/png');
}

function capture(st, name, says) {
  const { canvas, wb } = st;
  const palette = census(st);
  const ro = wb.readout();
  const feel = wb.hands.feel;
  const s = wb.motion.shown;
  return {
    name, says, url: canvas.toDataURL('image/png'), crop: st.crop ? cropOf(canvas, st.crop(st)) : null, size: [canvas.width, canvas.height], palette, colours: palette.length,
    hands: `${ro.hands.state}/${ro.hands.phase}`, why: feel.why, edge: +feel.edge.toFixed(2), edgeSide: feel.edgeSide, offer: +feel.offer.toFixed(2),
    reach: [feel.reachX, feel.reachY, feel.reachZ].map((v) => +v.toFixed(2)), ray: [+feel.x.toFixed(3), +feel.y.toFixed(3)], hover: ro.hover?.name ?? null,
    held: st.snap ? st.snap.held : -1, band: st.snap ? +st.snap.band.toFixed(2) : 0, detent: [+s[M.DETX].toFixed(2), +s[M.DETY].toFixed(2)], segments: wb.presence.segments, marks: wb.marks.vertices
  };
}

function done(st) { st.r.destroy(); st.canvas.remove(); }

/** One still: a staged renderer, a script, a picture. `script(st)` plays the hand in. */
function shot(spec, name, says, script, wiring) {
  const st = inside(spec, { manual: true }, wiring);
  if (st.error) { done(st); return { name, error: st.error }; }
  try {
    script(st);
    return capture(st, name, says);
  } catch (err) {
    return { name, error: String(err && err.stack ? err.stack : err) };
  } finally {
    done(st);
  }
}

/* ────────────────────────── the frame ────────────────────────── */

/** The frame's states, one still each: seen, turned away, being offered, his, an edge, the bottom, too far, out of reach, lost. */
export function handsFrameShots(spec) {
  const shots = [];
  const B = [0.3, 0.2, 0.25];
  const still = (pose, palm, over) => () => [hand(pose, palm, over)];
  shots.push(shot(spec, '01-seen-not-offered', 'a slack hand, seen and not followed: four short corners, its two marks, and NOT OFFERED', (st) => play(st, 1000, still('relaxed', [-0.05, -0.04, 0]))));
  shots.push(shot(spec, '02-turned-away', 'an open hand with its palm down: TURNED AWAY', (st) => play(st, 1000, still('open', [0.04, -0.03, 0], { normal: [0, -1, 0] }))));
  shots.push(shot(spec, '03-being-offered', 'open, palm to the screen, 90 ms into the offer: the corners reaching out, nothing to say', (st) => { play(st, 700, still('relaxed', [0.03, 0.02, 0])); play(st, 90, still('open', [0.03, 0.02, 0])); }));
  shots.push(shot(spec, '04-his-at-rest', 'his: the corners whole, the marks of where the hand is, the wrist\'s two strokes (a watch that can tick)', (st) => { st.wb.motion.input.wrist = 1; play(st, 1300, still('open', [0.03, 0.02, 0])); }));
  shots.push(shot(spec, '05-about-to-leave-right', 'carried toward the right wall, 95 % of the way: the right edge lit and bowed in, BEFORE the hand is let go of (it still has the ray)', (st) => {
    st.wb.motion.input.wrist = 1;
    play(st, 500, still('open', [0, 0, 0]));
    play(st, 1300, (t) => [hand('open', [B[0] * 0.95 * ease(t / 1100), 0.01, 0])]);
  }));
  shots.push(shot(spec, '06-about-to-leave-low', 'sinking toward the bottom of its region, 92 % of the way: the bottom edge', (st) => {
    play(st, 500, still('open', [0, 0, 0]));
    play(st, 1300, (t) => [hand('open', [0.02, -B[1] * 0.92 * ease(t / 1100), 0])]);
  }));
  shots.push(shot(spec, '07-too-far', 'an open hand beyond the range it is seen well at: TOO FAR, and the frame small (its distance is its size)', (st) => play(st, 1000, still('open', [0.02, 0, B[2] + 0.05]))));
  shots.push(shot(spec, '08-out-of-reach', 'carried past the right wall and let go of: OUT OF REACH, the hand shown where it is', (st) => {
    play(st, 500, still('open', [0, 0, 0]));
    play(st, 1500, (t) => [hand('open', [(B[0] + 0.06) * ease(t / 1000), 0, 0])]);
  }));
  shots.push(shot(spec, '09-lost-blink', 'the hand that had the ray is gone from the picture, 190 ms ago: LOST, and the frame\'s first blink', (st) => {
    play(st, 700, still('open', [0.03, 0.02, 0]));
    play(st, 190, () => []);
  }));
  shots.push(shot(spec, '10-lost-dark', '700 ms after: the frame dark, the word still up (it goes after a second and a half)', (st) => {
    play(st, 700, still('open', [0.03, 0.02, 0]));
    play(st, 780, () => []);
  }));
  shots.push(shot(spec, '11-wrist-detents-off', 'his, with a watch whose link is slow: the wrist\'s strokes broken (detents are off, the rest tick)', (st) => { st.wb.motion.input.wrist = 2; play(st, 1300, still('open', [0.03, 0.02, 0])); }));
  // The probe's JARVIS is speaking, loudly, in every still: the globe's surface is bulging by a tenth of its radius and more.
  // The frame above holds still because it was told what the surface is stretched by. This is the same frame NOT told.
  shots.push(shot(spec, '11b-his-at-rest-surface-not-told', 'as 04 with `setSurface` NOT wired: still fixed to the view, but it sways with a loud voice (here pushed out of square)', (st) => { st.wb.motion.input.wrist = 1; play(st, 1300, still('open', [0.03, 0.02, 0])); }, { surface: false }));
  return { shots };
}

/* ────────────────────────── snap and detent ────────────────────────── */

/**
 * Where on the canvas (NDC) the mouse's ray finds a file ON THE WALL with no card in front of it, there or
 * at (`dx`, `dy`) beside it: the staged scene's own pins.
 */
function findPin(st, dx = 0, dy = 0) {
  const wb = st.wb;
  // A file that has a card in orbit is left out: its place on the wall is behind or beside its own card, and the still is of the wall.
  const on = (x, y) => { wb.act({ kind: 'point', x, y, t: st.t }); const ro = wb.readout(); return ro.hover && !ro.card && !(wb.cards && wb.cards.hasCard(ro.hover.id)) ? ro.hover.name : null; };
  let found = null;
  for (let gy = -20; gy <= 20 && !found; gy++) for (let gx = -30; gx <= 30 && !found; gx++) {
    const x = gx / 40, y = gy / 26;
    const name = on(x, y);
    // The middle of its reach, near enough: the same file is found a little to every side, and beside it too.
    if (name && on(x + dx, y + dy) === name && on(x - 0.02, y) === name && on(x, y - 0.02) === name && on(x + 0.02, y) === name) found = { x, y, name };
  }
  wb.act({ kind: 'point', on: false, t: st.t });
  return found;
}

export function handsSnapShots(spec) {
  const shots = [];
  const B = [0.3, 0.2];
  // The ray begins where the hand is in its box (phase 1's mapping): so a palm at ndc * box has its ray at ndc.
  const palmFor = (x, y) => [x * B[0], y * B[1], 0];
  shots.push(shot(spec, '12-snap-taken-with-tether', 'a hand\'s ray resting two and a half degrees from a file: the reticle ON the file it has taken, a dotted tether back to where the ray truly lands', (st) => {
    const pin = findPin(st, 0.03, 0.012);
    if (!pin) throw new Error('no file on the wall in view to snap to');
    // 0.03 NDC is about two and a half degrees of the wall.
    play(st, 1400, () => [hand('open', palmFor(pin.x + 0.03, pin.y + 0.012))]);
    // A close look at the reticle, the file and the tether between them: three device pixels a pixel.
    const px = (pin.x * 0.5 + 0.5) * st.canvas.width, py = (0.5 - pin.y * 0.5) * st.canvas.height;
    st.crop = () => [Math.max(0, Math.round(px - 150)), Math.max(0, Math.round(py - 110)), 300, 220, 3];
  }));
  shots.push(shot(spec, '13-mouse-no-snap', 'the MOUSE at the same place: its reticle is under the pointer, nothing is pulled, no tether (the file\'s own ring still marks it)', (st) => {
    const pin = findPin(st, 0.03, 0.012);
    if (!pin) throw new Error('no pin in view');
    st.wb.act({ kind: 'point', x: pin.x + 0.03, y: pin.y + 0.012, t: st.t });
    for (let i = 0; i < 60; i++) st.frame();
    const px = (pin.x * 0.5 + 0.5) * st.canvas.width, py = (0.5 - pin.y * 0.5) * st.canvas.height;
    st.crop = () => [Math.max(0, Math.round(px - 150)), Math.max(0, Math.round(py - 110)), 300, 220, 3];
  }));
  shots.push(shot(spec, '14-turning-detent', 'two fingers turning the globe, the frame a grid line passes the middle of the view: the pair of marks at the top and bottom flashing, the grip twitching', (st) => {
    const wb = st.wb;
    play(st, 500, () => [hand('open', [0, 0, 0])]);
    play(st, 260, () => [hand('point2', [0, 0, 0])]);
    // Carried slowly to his left until a meridian passes; the still is of that frame.
    let x = 0;
    for (let i = 0; i < 600; i++) {
      x -= 0.0006;
      clock.t = st.t;
      wb.hand(sampleOf(st.t, [hand('point2', [x, 0, 0])]), st.t);
      st.frame();
      if (wb.motion.shown[M.DETX] > 0.75) { st.detents = wb.motion.takeDetents(); return; }
    }
    throw new Error('no grid line passed the middle of the view in ten seconds of turning');
  }));
  shots.push(shot(spec, '15-turning-between-detents', 'the same turn a quarter of a second after: the marks quiet again, still there while he turns', (st) => {
    const wb = st.wb;
    play(st, 500, () => [hand('open', [0, 0, 0])]);
    play(st, 260, () => [hand('point2', [0, 0, 0])]);
    let x = 0, after = -1;
    for (let i = 0; i < 700; i++) {
      x -= 0.0006;
      clock.t = st.t;
      wb.hand(sampleOf(st.t, [hand('point2', [x, 0, 0])]), st.t);
      st.frame();
      if (after < 0 && wb.motion.shown[M.DETX] > 0.75) after = 0;
      else if (after >= 0 && ++after >= 15) return;
    }
    throw new Error('no grid line passed');
  }));
  return { shots };
}

/* ────────────────────────── the reach ────────────────────────── */

/**
 * The same hand, low in the camera's view (its palm 14 cm under the lens's axis, half a metre out:
 * where the tracked generic session's open hand is), offered and held: through phase 1's mapping, and
 * through the reach. Camera frame: no calibration exists.
 */
export function handsReachShots(spec) {
  const low = [-0.06, 0.14, 0.53];
  const offered = (st) => play(st, 1200, () => [hand('open', low)], 'camera');
  const map = reachMap(DEFAULT_REACH);
  return {
    shots: [
      shot(spec, '16-low-hand-phase1-mapping', 'a hand held low and close, phase 1\'s mapping: the ray begins in the bottom half of the view, because the hand is under the lens\'s axis', offered, { reach: false }),
      shot(spec, '17-low-hand-the-reach', `the SAME hand through the reach: the ray begins at its rest place, above the middle (${map.homeAt[1].toFixed(2)}), and ${Math.round(map.reach[0] * 1000)} mm to a side or ${Math.round(map.reach[1] * 1000)} mm up or down crosses the view`, offered, { reach: true }),
      shot(spec, '18-low-hand-the-reach-swung-right', 'swung 20 degrees to his right on the forearm (8 cm of palm): well across the view, and nowhere near a wall of the camera\'s cone', (st) => {
        play(st, 700, () => [hand('open', low)], 'camera');
        // His right is the camera's -x.
        play(st, 1400, (t) => [hand('open', [low[0] - 0.08 * ease(t / 1000), low[1], low[2]], { normal: [-0.2 * ease(t / 1000), 0, -1] })], 'camera');
      }, { reach: true })
    ]
  };
}

/** A recorded session through the reach: a still of the first moment the ray is his and moving. Only where a recording was handed in. */
export function handsRecordedShot(spec) {
  const st = inside(spec, { manual: true }, { reach: true });
  if (st.error) { done(st); return { shots: [{ name: '19-recorded-hand-the-reach', error: st.error }] }; }
  const samples = recorded(st.t);
  const shots = [];
  const count = { frames: 0, engaged: 0, warned: 0, actions: 0 };
  let took = false;
  const limit = Math.min(samples.length, spec.frames ?? 3000);
  for (let i = 0; i < limit; i++) {
    clock.t = st.t;
    st.wb.hand(samples[i], st.t);
    st.frame();
    const feel = st.wb.hands.feel;
    count.frames++;
    if (feel.state === 'engaged') count.engaged++;
    if (feel.edge > 0.5) count.warned++;
    if (!took && feel.phase === 'pointing' && i > 90 && Math.hypot(feel.vx, feel.vy) > 0.4) { took = true; shots.push(capture(st, '19-recorded-hand-the-reach', 'a recorded session (the old vocabulary) through the reach: the ray on a real open hand, moving')); }
  }
  done(st);
  return { shots, count };
}

/* ────────────────────────── the budget, and the bytes ────────────────────────── */

/** A hand that keeps the frame busy: pointing, an edge, a turn with detents, a reason, round and round. */
function busy(ms) {
  const k = ms % 9000;
  if (k < 600) return [hand('relaxed', [0.02, -0.03, 0])];
  if (k < 2600) { const e = ease((k - 900) / 1400); return [hand('open', [0.28 * e, 0.01, 0])]; }
  if (k < 3200) return [hand('open', [0.28, 0.01, 0])];
  if (k < 3600) return [hand('point2', [0.28, 0.01, 0])];
  if (k < 7000) return [hand('point2', [0.28 - (k - 3600) * 0.00012, 0.01 - (k - 3600) * 0.00002, 0])];
  if (k < 7600) return [hand('open', [-0.128, -0.058, 0])];
  if (k < 8400) return [hand('open', [-0.128, -0.058, 0], { normal: [0, -1, 0] })];
  return [];
}

/**
 * The frame budget inside with the frame, the snap and the detents busy: every pass on the real clock
 * (as the presence probe times them), AND the presence layer's own time, taken round its two calls.
 * `spec.hand`: 'none' (no hand in view, for the difference) or 'busy'.
 */
export function handsBudget(spec) {
  const st = inside({ ...spec, select: false }, { manual: true, measure: spec.measure }, { reach: false });
  const { r, wb } = st;
  if (st.error) { done(st); return { spec, error: st.error }; }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  wb.motion.input.wrist = 1;
  // The layer's own time: round its two calls, on the real clock.
  let layerMs = 0;
  const surface0 = wb.presence.writeSurface.bind(wb.presence), top0 = wb.presence.writeTop.bind(wb.presence);
  wb.presence.writeSurface = (m, motion, f) => { const a = realNow(); surface0(m, motion, f); layerMs += realNow() - a; };
  wb.presence.writeTop = (m, motion, f) => { const a = realNow(); top0(m, motion, f); layerMs += realNow() - a; };
  const feed = (i) => { if (spec.hand !== 'none') wb.hand(sampleOf(st.t, busy(i * FRAME)), realNow()); };
  for (let i = 0; i < 700; i++) { feed(i); r.setSpeechLevels(levels(0.6, st.t / 16)); r.renderFrame(st.t); st.t += FRAME; }
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  const layer = [], input = [], segments = [];
  let detents = 0;
  for (let i = 0; i < spec.frames; i++) {
    const a = realNow();
    feed(700 + i);
    input.push(realNow() - a);
    layerMs = 0;
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += FRAME;
    layer.push(layerMs);
    detents += wb.motion.takeDetents();
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
    segments.push(wb.presence.segments);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, layer: quantiles(layer), input: quantiles(input), segments: quantiles(segments), detents };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/**
 * Bytes a frame, by V8's own figure, exact to the byte: the presence layer ALONE (its two calls, on the
 * engine's real state, nothing else running), one hand sample through the mapping with the frame's
 * measurements and the snap's look, and the whole frame with and without a hand for the difference.
 */
export function handsAlloc(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node (the probe gives its own window both)' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = inside({ ...spec, select: false }, { manual: true }, { reach: false });
  const { r, wb } = st;
  if (st.error) { done(st); return { spec, error: st.error }; }
  // The same controller as it is wired today (nothing of this page's wiring), for what a hand sample cost before.
  const bare = staged({ ...spec, select: false, state: 'inside', mood: 'idle' }, { manual: true });
  if (bare.error) { done(st); done(bare); return { spec, error: bare.error }; }
  bare.wb.setHandsSource('live');
  for (let i = 0; i < 30; i++) bare.frame();
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  wb.motion.input.wrist = 1;
  const frames = spec.frames ?? 600;
  // The samples are made before anything is counted.
  const samples = Array.from({ length: 540 }, (_, i) => sampleOf(0, busy(i * FRAME)));
  let at = 0;
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((a, b) => a - b)[reads.length >> 1];
  /**
   * Bytes a call of `body`, over `frames` calls: the heap is read after every one, and a call across which
   * it fell (a collection) is left out. Three figures, because no one is honest alone: the MEAN (what
   * the collector is really left), the MEDIAN call (what a call allocates in steady state: a loop that
   * boxes a number shows it in every call, and one that does not shows nothing), and how many of the
   * calls grew the heap at all (a handful of large ones are the engine's own: code being optimised).
   */
  const deltas = new Float64Array(frames);
  const perCall = (body) => {
    // Warm: long enough that the engine has compiled what it is going to (a call it is still interpreting boxes every number).
    for (let i = 0; i < 1500; i++) body(i);
    gc();
    let sum = 0, n = 0, grew = 0, most = 0, prev = used();
    for (let i = 0; i < frames; i++) {
      body(i);
      const cur = used();
      const raw = cur - prev;
      prev = cur;
      // The heap fell by more than a reading of it could explain: a collection landed in this call. Left out.
      if (raw < -4096) continue;
      const d = raw > own ? raw - own : 0;
      deltas[n++] = d; sum += d;
      if (d > 0) grew++;
      if (d > most) most = d;
    }
    const sorted = Array.from(deltas.subarray(0, n)).sort((a, b) => a - b);
    return { mean: n ? sum / n : 0, median: n ? sorted[n >> 1] : 0, grew, most, calls: n };
  };
  const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const five = (body) => {
    const all = [];
    for (let k = 0; k < 5; k++) all.push(perCall(body));
    return { median: median(all.map((b) => b.median)), mean: median(all.map((b) => b.mean)), all: all.map((b) => b.mean), medians: all.map((b) => b.median), grew: all.map((b) => b.grew), most: all.map((b) => b.most), calls: frames };
  };
  const frame = () => { r.renderFrame(st.t); st.t += FRAME; };
  const sample = () => { const s = samples[at++ % samples.length]; s.t = st.t; wb.hand(s, realNow()); };
  // Warm, with the hand busy, so every spring and slot has been used.
  for (let i = 0; i < 900; i++) { sample(); frame(); }
  // 1. The layer alone: the engine stepped and the marks written, on the state the frame loop left.
  const marks = wb.marks, motion = wb.motion, pf = wb.frame;
  const layerOnly = five(() => { motion.runFrame(2); marks.reset(); wb.presence.writeSurface(marks, motion, pf); marks.cutB = marks.n; wb.presence.writeTop(marks, motion, pf); motion.takeDetents(); });
  // 2. One hand sample: the mapping, the frame's measurements, the pick through the snap. And the same sample
  //    through the controller as it is today, so what this work adds to a sample is a difference.
  const sampleOnly = five(() => { sample(); st.t += FRAME; });
  let bareAt = 0;
  const sampleBare = five(() => { const s = samples[bareAt++ % samples.length]; s.t = bare.t; bare.wb.hand(s, realNow()); bare.t += FRAME; });
  done(bare);
  // 3. The whole frame, nothing arriving; and with a hand sample every frame.
  wb.hand(sampleOf(st.t, []), realNow());
  for (let i = 0; i < 60; i++) frame();
  const steady = five(() => frame());
  const withHand = five(() => { sample(); frame(); });
  performance.now = () => clock.t;
  const out = { spec, frames, layerOnly, sampleOnly, sampleBare, steady, withHand, segments: wb.presence.segments };
  done(st);
  return out;
}

export { scripted };
