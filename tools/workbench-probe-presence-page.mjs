/*
 * tools/workbench-probe-presence-page.mjs — the page-side half of `workbench-probe.mjs presence`.
 *
 * The phase-1 probe page (./workbench-probe-page.mjs) stages a renderer inside the globe on a canvas
 * nobody sees. This adds a HAND to it: a stream of `WorkbenchHandSample`s played into
 * `renderer.workbench.hand`, one per frame, exactly as main's `workbench:hands` event would deliver
 * them (docs/14-WORKBENCH.md § Presence). Two kinds of stream:
 *
 *   recorded   HandFrame JSON lines from a real session, turned into samples by the same
 *              `HandSampleBuilder` main uses. The recordings on this desk are William's hand in the OLD
 *              vocabulary: they show the ray following a real hand, and real tracking that is unsure.
 *   scripted   samples written out as numbers, the classifier's answer included, for the gestures no
 *              recording has yet (two fingers pointing, two fingers to the thumb, the fist). A model of
 *              a hand, said to be one wherever its stills are shown.
 *
 * Nothing here opens a camera, starts the daemon or touches gesture control: it is numbers in.
 */
import { HandSampleBuilder } from '@shared/workbench-hands.js';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';

export * from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });

/* ────────────────────────── the streams ────────────────────────── */

/** HandFrame JSON lines, as text: kept for the runs that follow. Returns how many frames, and how many have a hand. */
export function presenceLoad(text) {
  const frames = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const m = JSON.parse(line); if (m && m.type === 'frame') frames.push(m); } catch { /* a torn last line */ }
  }
  globalThis.__handFrames = frames;
  return { frames: frames.length, withHand: frames.filter((f) => f.hands.length > 0).length, seconds: frames.length ? (frames[frames.length - 1].t_capture_ns - frames[0].t_capture_ns) / 1e9 : 0 };
}

/** The recording as samples, on a clock that starts at `t0` ms: built as main builds them. */
export function recorded(t0) {
  const frames = globalThis.__handFrames ?? [];
  const builder = new HandSampleBuilder();
  const first = frames.length ? frames[0].t_capture_ns / 1e6 : 0;
  return frames.map((f) => builder.build(f, t0 + (f.t_capture_ns / 1e6 - first) + 3));
}

const READINGS = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.14, curl: { index: 0.18, middle: 0.18, ring: 0.08, little: 0.08 }, pointing: null },
  relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
  point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] },
  pinch2: { confidence: 0.8, aperture2: 0.07, apertureSource: '3d', together: 0.1, curl: { index: 0.2, middle: 0.22, ring: 0.08, little: 0.08 }, pointing: null },
  fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null }
};

function hand(pose, palm, over = {}) {
  const r = READINGS[pose];
  return { id: 1, side: 'right', palm, normal: [0, 0, -1], conf: over.conf ?? 0.95, reading: { pose, ...r, curl: { ...r.curl }, ...(over.reading ?? {}) } };
}

/**
 * The scripted hand: one function of time (ms since it began) to the hands in that frame, and the
 * moments in it worth a still. The timeline:
 *
 *      0   nobody                          1200  an open hand arrives, relaxed (seen, not engaged)
 *   2000   offered: the ray                2600  it moves, right and up (the reticle follows, leaning)
 *   4000   still                           4300  the two fingers close on the thumb (120 ms), touch (90 ms), open: a tap
 *   5200   two fingers, held (taking hold) 5500  carried to the left (the drag), let go while moving (5980)
 *   7200   a fist, held: the dwell         8200  open again
 *   9000   the daemon unsure of it (its score halved) while it points
 *  10200   it goes slack and leaves
 */
export function scripted(ms) {
  const P = (x, y) => [x, y, 0];
  if (ms < 1200) return [];
  if (ms < 2000) return [hand('relaxed', P(-0.02, -0.04))];
  if (ms < 2600) return [hand('open', P(-0.02, -0.04))];
  if (ms < 4000) { const k = Math.min(1, (ms - 2600) / 900); const e = k * k * (3 - 2 * k); return [hand('open', P(-0.02 + 0.1 * e, -0.04 + 0.05 * e))]; }
  const at = P(0.08, 0.01);
  if (ms < 4300) return [hand('open', at)];
  if (ms < 4420) { const k = (ms - 4300) / 120; const aperture2 = 0.55 + (0.07 - 0.55) * k; return [hand(aperture2 >= 0.3 ? 'open' : aperture2 >= 0.15 ? 'other' : 'pinch2', P(0.08 + 0.004 * k, 0.01 - 0.006 * k), { reading: { aperture2 } })]; }
  if (ms < 4510) return [hand('pinch2', P(0.084, 0.004))];
  if (ms < 5200) return [hand('open', P(0.084, 0.004))];
  if (ms < 5500) return [hand('point2', P(0.084, 0.004))];
  if (ms < 5980) { const k = (ms - 5500) / 480; return [hand('point2', P(0.084 - 0.14 * k, 0.004 + 0.02 * k))]; }
  if (ms < 6100) { const k = (ms - 5500) / 480; return [hand('open', P(0.084 - 0.14 * k, 0.004 + 0.02 * k))]; }
  const rest = P(-0.091, 0.029);
  if (ms < 7200) return [hand('open', rest)];
  if (ms < 7300) return [hand('other', rest, { reading: { curl: { index: 0.6, middle: 0.6, ring: 0.6, little: 0.6 } } })];
  if (ms < 8200) return [hand('fist', rest)];
  if (ms < 9000) return [hand('open', rest)];
  if (ms < 10200) { const k = (ms - 9000) / 1200; return [hand('open', P(-0.091 + 0.05 * k, 0.029 - 0.03 * k), { conf: 0.49 })]; }
  if (ms < 10800) return [hand('relaxed', P(-0.041, -0.001))];
  return [];
}

/** The moments of the scripted hand that the stills are of, ms. */
export const SCRIPTED_STILLS = [
  { at: 600, name: '01-no-hand-waiting', says: 'no hand: the waiting ring (it breathes)' },
  { at: 1700, name: '02-hand-seen-not-engaged', says: 'a relaxed hand, seen and not engaged: a dashed ring and faint strokes where it is' },
  { at: 2500, name: '03-engaged-at-rest', says: 'offered: the ray, the cell under it swollen, its neighbours yielding' },
  { at: 3050, name: '04-reticle-following', says: 'the hand moving right and up: the reticle leans and stretches along the movement' },
  { at: 3900, name: '05-reticle-settled', says: 'the hand stopped: the reticle round again' },
  { at: 4380, name: '06-tap-anticipated', says: 'the fingers two thirds closed, not yet touching: the reticle already tight, the thumb stroke closing' },
  { at: 4560, name: '07-tap-ripple-50ms', says: '50 ms after the tap landed' },
  { at: 4680, name: '08-tap-ripple-170ms', says: '170 ms after' },
  { at: 4900, name: '09-tap-ripple-390ms', says: '390 ms after: the ring running out across the grid' },
  { at: 5400, name: '10-grab-taking-hold', says: 'two fingers held: the ring opened into brackets that close in' },
  { at: 5800, name: '11-grab-dragging', says: 'the globe in the hand, carried left: tension streaks behind the grip' },
  { at: 6030, name: '12-release-overshoot', says: '50 ms after letting go while moving: the kick, the brackets springing open, the globe coasting' },
  { at: 6300, name: '13-release-settled', says: 'settled' },
  { at: 7570, name: '14-fist-ring-60', says: 'a fist held, 60 % through its dwell: the ring filling' },
  { at: 7780, name: '15-fist-fired', says: 'the dwell complete: the ring whole, the flash, the context ring opening' },
  { at: 9700, name: '16-tracking-unsure', says: "the daemon's score for the hand halved: the strokes dim and broken, the ray still obeyed" }
];

/* ────────────────────────── playing a hand into the scene ────────────────────────── */

let seq = 0;
export const sampleOf = (t, hands) => ({ t, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2 });

function capture(st, name, extra = {}) {
  const { canvas, gl, wb } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const seen = new Set();
  for (let i = 0; i < px.length; i += 4) seen.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
  const ro = wb.readout();
  return {
    name, url: canvas.toDataURL('image/png'), size: [canvas.width, canvas.height], colours: seen.size,
    palette: [...seen].map((c) => `#${c.toString(16).padStart(6, '0')}`).sort(),
    hands: ro.hands, hit: ro.hit, hover: ro.hover?.name ?? null, selected: ro.selected?.name ?? null, context: ro.context, segments: wb.presence.segments, marks: wb.marks.vertices, ...extra
  };
}

/** A renderer inside the globe with a live camera said to be there, ready to be handed samples. */
function inside(spec, options) {
  const st = staged({ ...spec, state: 'inside', mood: spec.mood ?? 'idle' }, options);
  if (st.error) return st;
  st.wb.setHandsSource(spec.source ?? 'live');
  // The rest of the way in, and a moment at rest there.
  for (let i = 0; i < 30; i++) st.frame();
  return st;
}

/** The scripted hand, frame by frame, with a still at each named moment. */
export function presenceScripted(spec) {
  const st = inside(spec, { manual: true });
  const { r, wb, canvas } = st;
  if (st.error) { r.destroy(); canvas.remove(); return { error: st.error }; }
  const shots = [];
  const stills = SCRIPTED_STILLS.slice();
  const t0 = st.t;
  for (let ms = 0; ms <= 11000 && stills.length; ms += FRAME) {
    // The sample arrives, then the frame is drawn: as the event and the loop interleave in the window.
    clock.t = st.t;
    wb.hand(sampleOf(st.t, scripted(ms)), st.t);
    st.frame();
    while (stills.length && ms >= stills[0].at) { const s = stills.shift(); shots.push(capture(st, s.name, { says: s.says, atMs: Math.round(ms), stream: 'scripted' })); }
  }
  void t0;
  r.destroy();
  canvas.remove();
  return { shots };
}

/** The states that have no hand in them: switched off, starting, no camera, no data. One still each. */
export function presenceStates(spec) {
  const out = [];
  for (const [source, feed, name, says] of [
    ['off', false, '17-switch-off', 'gesture control switched off: a closed bar, nothing breathing'],
    ['starting', false, '18-starting', 'the daemon coming up: three ticks'],
    ['fault', false, '19-camera-off', 'no camera: the ring struck through'],
    ['live', false, '20-no-feed', 'main says live and no frame has arrived: the ring in pieces']
  ]) {
    const st = inside({ ...spec, source }, { manual: true });
    const { r, canvas } = st;
    if (st.error) { r.destroy(); canvas.remove(); out.push({ name, error: st.error }); continue; }
    void feed;
    for (let i = 0; i < 90; i++) st.frame();
    out.push(capture(st, name, { says, stream: 'none' }));
    r.destroy();
    canvas.remove();
  }
  return { shots: out };
}

/**
 * The recording, played in: stills of the ray following William's real hand (the first moment it is
 * engaged and moving), and of real tracking the daemon was unsure of. Returns what the hand did.
 */
export function presenceRecorded(spec) {
  const st = inside(spec, { manual: true });
  const { r, wb, canvas } = st;
  if (st.error) { r.destroy(); canvas.remove(); return { error: st.error }; }
  const samples = recorded(st.t);
  const shots = [];
  const want = { following: true, unsure: true, seen: true };
  const count = { frames: 0, engaged: 0, unsure: 0, seen: 0, select: 0, maxSegments: 0 };
  const limit = Math.min(samples.length, spec.frames ?? 3000);
  for (let i = 0; i < limit; i++) {
    const s = samples[i];
    clock.t = st.t;
    // The window's clock follows the recording's own spacing.
    wb.hand(s, st.t);
    st.frame();
    const feel = wb.hands.feel;
    const ro = wb.readout();
    count.frames++;
    if (feel.state === 'engaged') count.engaged++;
    if (feel.state === 'seen') count.seen++;
    if (feel.unsure) count.unsure++;
    count.maxSegments = Math.max(count.maxSegments, wb.presence.segments);
    const moving = Math.hypot(feel.vx, feel.vy) > 0.5;
    if (want.following && feel.phase === 'pointing' && !feel.unsure && moving) { want.following = false; shots.push(capture(st, '21-real-hand-reticle-following', { says: "William's recorded hand (old vocabulary session), open, moving: the ray following it", atMs: Math.round(s.t), stream: 'recorded', speed: +feel.speed.toFixed(3) })); }
    if (want.unsure && feel.phase === 'pointing' && feel.unsure && ro.hands.state === 'unsure' && i > 120) { want.unsure = false; shots.push(capture(st, '22-real-hand-tracking-unsure', { says: "his recorded hand while the daemon's lift into metres was failing (score 0.49): dim, broken, still obeyed", atMs: Math.round(s.t), stream: 'recorded', trust: +feel.trust.toFixed(2) })); }
    if (want.seen && feel.state === 'seen' && i > 600) { want.seen = false; shots.push(capture(st, '23-real-hand-seen-not-engaged', { says: 'his recorded hand, slack or turned away: seen, and doing nothing', atMs: Math.round(s.t), stream: 'recorded' })); }
  }
  r.destroy();
  canvas.remove();
  return { shots, count };
}

/* ────────────────────────── the frame budget with the engine busy ────────────────────────── */

/**
 * The frame budget INSIDE with a hand in it the whole time: the scripted hand on a loop (every
 * behaviour of the engine in turn) or the recording, every pass timed on the real clock.
 * `spec.hand`: 'none' (phase 1's inside, measured the same way, for the difference), 'scripted', 'recorded'.
 */
export function presenceBudget(spec) {
  const st = inside({ ...spec, select: false }, { manual: true, measure: spec.measure });
  const { r, wb, canvas } = st;
  if (st.error) { r.destroy(); canvas.remove(); return { spec, error: st.error }; }
  const samples = spec.hand === 'recorded' ? recorded(st.t) : null;
  const feed = (i) => {
    if (spec.hand === 'none') return;
    const s = samples ? samples[i % samples.length] : null;
    wb.hand(samples ? { ...s, t: st.t } : sampleOf(st.t, scripted((i * FRAME) % 10800)), performance.now());
  };
  // The real clock from here on, for the samples' arrival as for the passes: one clock, so a sample is never "stale".
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  // Warm: more than one pass of the scripted hand, so every spring and every slot has been used.
  for (let i = 0; i < 700; i++) { feed(i); r.setSpeechLevels(levels(0.6, st.t / 16)); r.renderFrame(st.t); st.t += FRAME; }
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  const segments = [];
  const marks = [];
  const input = [];
  for (let i = 0; i < spec.frames; i++) {
    // The sample's own cost (the mapping and the engine's inputs) is timed too: it is the window's work.
    const a = realNow();
    feed(700 + i);
    input.push(realNow() - a);
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += FRAME;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
    segments.push(wb.presence.segments);
    marks.push(wb.marks.vertices);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, hands: wb.readout().hands.state, input: quantiles(input), segments: quantiles(segments), marks: quantiles(marks) };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  r.destroy();
  canvas.remove();
  return out;
}
