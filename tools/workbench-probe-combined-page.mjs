/*
 * tools/workbench-probe-combined-page.mjs — the page-side half of `workbench-probe.mjs combined`.
 *
 * Every layer of the Workbench in ONE scene, as the running app would have it (docs/14-WORKBENCH.md):
 *
 *   the world     the map main would send: this repo's own tree, walked read-only, every slot of the
 *                 globe taken (4,096 tiles), handed over through `renderer.world.setSnapshot`;
 *   the orbit     the feed's scenes, replayed: real files of this repo, each at its slot's own
 *                 coordinate (as main's `pinFor` gives it), a touch every 2.6 s, so a flight or a
 *                 tendril is usually live and eight cards with their trails always are;
 *   presence      a hand played into `renderer.workbench.hand`, one sample a frame: William's recorded
 *                 session through the builder main uses, or the scripted hand for the gestures no
 *                 recording has (two fingers held and carried; two fingers to the thumb).
 *
 * It measures what none of the layers' own probes could: the frame with everything on, pass by pass;
 * the bytes a frame leaves for the collector; and stills of the layers meeting. No name in any of it
 * is invented: the map is a directory walk, the replay is git's account of real files.
 *
 * Nothing here opens a camera, plays a sound, or shows a window.
 */
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { orbitsLoad, sceneAt } from './workbench-probe-orbits-page.mjs';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { presenceLoad, recorded, sampleOf, scripted } from './workbench-probe-presence-page.mjs';
import { buildWorld } from './workbench-probe-world.mjs';

export * from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const BEAT = 2600;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));

/* ────────────────────────── loading the one scene ────────────────────────── */

/**
 * `files`: the directory walk ([{ path, mtime, dir }]). `replay`: the orbit probe's sample of real
 * files with what git says happened to each. `recording`: HandFrame JSON lines, or null.
 * The replay's files are claimed into the map last (they are the ones just touched), and each takes
 * the coordinate of the slot it was given, exactly as the feed's items do in the app.
 */
export function combinedLoad({ files, replay, known, recording }) {
  const newest = files.reduce((m, f) => Math.max(m, f.mtime), 0);
  const touched = replay.map((f, i) => ({ path: f.path.replace(/\\/g, '/'), mtime: newest + (i + 1) * BEAT, dir: f.directory === true }));
  const world = buildWorld([...files, ...touched], { ...known, full: true, focus: false });
  const { table, g } = globalThis.__probeWorldInfo;
  const now = globalThis.__probeWorld.now;
  const loaded = orbitsLoad(replay);
  const kept = [];
  globalThis.__orbitFiles.forEach((f, n) => {
    const rec = table.get(f.item.path);
    // A path the map did not keep (a moon's file) is left out of the replay rather than given a made-up place.
    if (!rec) return;
    f.item.lat = g.lat[rec.slot];
    f.item.lon = g.lon[rec.slot];
    f.item.lastSeen = now - (globalThis.__orbitFiles.length - n) * BEAT;
    if (f.item.born !== undefined) f.item.born = f.item.lastSeen - 400;
    f.since = f.item.lastSeen;
    kept.push(f);
  });
  globalThis.__orbitFiles = kept;
  const hand = recording ? presenceLoad(recording) : { frames: 0, withHand: 0, seconds: 0 };
  return { world: { placed: world.placed, slots: world.slots, countries: world.countries.length, provinces: world.provinces, evicted: world.evicted, graphMs: world.graphMs }, replay: kept.length, replayOffered: loaded.length, hand };
}

/* ────────────────────────── staging ────────────────────────── */

/**
 * A renderer in the Workbench layout with every layer fed: the map, the first eight of the replay
 * (simply there), and from then on `st.live()` once a frame: a touch a beat, and a hand sample.
 * `spec.hand`: 'recorded', 'scripted' or 'none'. `spec.touches` false stops the replay.
 */
function stage(spec, options) {
  const seed = Math.min(8, (globalThis.__orbitFiles ?? []).length);
  const st = staged({ ...spec, mood: spec.mood ?? 'idle', scene: sceneAt(seed - 1, false), select: false }, options);
  if (st.error) return st;
  const { r, wb } = st;
  wb.setHandsSource(spec.hand === 'none' ? 'off' : 'live');
  st.files = globalThis.__orbitFiles ?? [];
  st.next = seed;
  st.samples = spec.hand === 'recorded' ? recorded(0) : null;
  st.handAt = 0;
  let since = 0;
  /** One frame's worth of what the app would receive between two frames. `now`: this window's clock. */
  st.live = (now) => {
    if (spec.touches !== false && !st.quiet) {
      since += FRAME;
      if (since >= BEAT) { since = 0; if (st.next >= st.files.length) st.next = 0; r.setScene(sceneAt(st.next++)); }
    }
    if (spec.hand === 'none') return;
    let s;
    if (st.samples && st.samples.length) { s = st.samples[st.handAt % st.samples.length]; s.t = st.t; }
    else s = sampleOf(st.t, scripted((st.handAt * FRAME) % 10800));
    st.handAt++;
    wb.hand(s, now);
  };
  st.run = (ms) => { for (let t = 0; t < ms; t += FRAME) { clock.t = st.t; st.live(st.t); st.frame(); } };
  return st;
}

const done = (st) => { st.r.destroy(); st.canvas.remove(); };

function counts(st) {
  const { r, wb } = st;
  const world = r.world.stats();
  return { tiles: world.files, countries: world.countries, rebuilds: world.rebuilds, rebuildMs: world.rebuildMs, plates: world.plates, cards: r.orbits.describe().length, orbit: r.orbits.counts(), presenceSegments: wb.presence.segments, markVertices: wb.marks.vertices, hands: wb.readout().hands.state, rest: wb.readout().rest };
}

/* ────────────────────────── the frame budget, everything on ────────────────────────── */

/** Every pass timed on the real clock, with the full globe, eight cards and their trails, a touch a beat and a hand in the scene. */
export function combinedBudget(spec) {
  const st = stage(spec, { manual: true, measure: spec.measure });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r } = st;
  // Warm, on the fake clock: every card up, every spring used, every shader compiled.
  st.run(spec.warmMs ?? 9000);
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  for (let i = 0; i < 120; i++) { st.live(realNow()); r.setSpeechLevels(levels(0.6, st.t / 16)); r.renderFrame(st.t); st.t += FRAME; }
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  const input = [];
  for (let i = 0; i < spec.frames; i++) {
    const a = realNow();
    st.live(a);
    input.push(realNow() - a);
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += FRAME;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, input: quantiles(input), ...counts(st) };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/** The GPU's own time for a whole frame with everything on (EXT_disjoint_timer_query_webgl2). */
export async function combinedGpuTime(spec) {
  const st = stage(spec, { manual: true });
  const { gl } = st;
  const ext = st.error ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (st.error || !ext) { done(st); return { spec, error: st.error ?? 'EXT_disjoint_timer_query_webgl2 is not available' }; }
  st.run(4000);
  const pending = [];
  const ms = [];
  const collect = () => {
    for (let i = pending.length - 1; i >= 0; i--) {
      if (!gl.getQueryParameter(pending[i], gl.QUERY_RESULT_AVAILABLE)) continue;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) ms.push(Number(gl.getQueryParameter(pending[i], gl.QUERY_RESULT)) / 1e6);
      gl.deleteQuery(pending[i]);
      pending.splice(i, 1);
    }
  };
  for (let i = 0; i < spec.frames; i++) {
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    clock.t = st.t;
    st.live(st.t);
    st.frame();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    pending.push(q);
    await new Promise((res) => setTimeout(res, 0));
    collect();
  }
  for (let i = 0; i < 50 && pending.length; i++) { await new Promise((res) => setTimeout(res, 5)); collect(); }
  done(st);
  return { spec, samples: ms.length, gpu: quantiles(ms) };
}

/* ────────────────────────── what a frame leaves for the collector ────────────────────────── */

/**
 * Bytes of heap a frame allocates, with everything on. Measured as the engine rules are tested
 * (test/workbench-motion.test.ts): the heap is read before and after a batch of frames in which
 * nothing but the frame loop runs, a collection first so none lands inside the batch, and the
 * MEDIAN of several batches is what is reported. Needs --expose-gc and node:v8's heap statistics (the
 * probe gives its window both); without them it says so instead of reporting a guess.
 *
 * Three figures: `steady` (the frame loop alone: nothing arriving), `hand` (a hand sample a frame,
 * the SAME sample objects replayed, so what is counted is the window's work on them and not the
 * probe's making of them), and `touch` (bytes one scene from the feed costs: an event, not a frame).
 */
export function combinedAlloc(spec) {
  const gc = globalThis.gc;
  // V8's own figure, exact to the byte and never cached (`performance.memory` is cached and rounded by Chromium).
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node (the probe gives its own window both)' };
  const mem = { get usedJSHeapSize() { return v8.getHeapStatistics().used_heap_size; } };
  const st = stage({ ...spec, touches: false }, { manual: true });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r, wb } = st;
  st.run(9000);
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const speech = levels(0.6, 1);
  r.setSpeechLevels(speech);
  // The samples the hand batches replay: made before anything is counted.
  const samples = st.samples && st.samples.length ? st.samples : Array.from({ length: 648 }, (_, i) => sampleOf(0, scripted((i * FRAME) % 10800)));
  const frames = spec.frames ?? 600;
  // What one reading of the heap itself allocates (it returns a new object): taken off every frame's figure.
  const reads = [];
  gc();
  for (let i = 0, prev = mem.usedJSHeapSize; i < 32; i++) { const cur = mem.usedJSHeapSize; reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((a, b) => a - b)[reads.length >> 1];
  /**
   * Bytes a frame over `frames` frames. The heap is read after EVERY frame: a frame across which it
   * fell is one a scavenge landed in, and is left out, so garbage that fills the young generation
   * many times over in a batch is still counted (a single before-and-after would saturate at its size).
   */
  const batch = (withHand) => {
    for (let i = 0; i < 60; i++) { if (withHand) { const s = samples[i % samples.length]; s.t = st.t; wb.hand(s, realNow()); } r.renderFrame(st.t); st.t += FRAME; }
    gc();
    let sum = 0, n = 0;
    let prev = mem.usedJSHeapSize;
    for (let i = 0; i < frames; i++) {
      if (withHand) { const s = samples[(st.handAt++) % samples.length]; s.t = st.t; wb.hand(s, realNow()); }
      r.renderFrame(st.t);
      st.t += FRAME;
      const cur = mem.usedJSHeapSize;
      const d = cur - prev - own;
      if (d >= 0) { sum += d; n++; }
      prev = cur;
    }
    return n ? sum / n : 0;
  };
  const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const steady = [], hand = [];
  // The hand is let go of first, so `steady` is the frame loop with nothing arriving.
  wb.hand(sampleOf(st.t, []), realNow());
  for (let k = 0; k < 5; k++) steady.push(batch(false));
  for (let k = 0; k < 5; k++) hand.push(batch(true));
  // One scene from the feed: the cost of an event.
  const scenes = st.files.map((_, n) => sceneAt(n));
  const touch = [];
  for (let k = 0; k < Math.min(8, scenes.length); k++) {
    gc();
    const before = mem.usedJSHeapSize;
    r.setScene(scenes[k]);
    touch.push(mem.usedJSHeapSize - before);
    for (let i = 0; i < 30; i++) { r.renderFrame(st.t); st.t += FRAME; }
  }
  performance.now = () => clock.t;
  const out = { spec, frames, steady: { median: median(steady), all: steady }, hand: { median: median(hand), all: hand }, touch: { median: touch.length ? median(touch) : 0, all: touch }, ...counts(st) };
  done(st);
  return out;
}

/**
 * For `--heap-profile`: a staged scene kept between calls, and frames run on it, so the node side can
 * wrap the frames in the DevTools sampling heap profiler and name the functions that allocate.
 */
export function combinedHold(spec) {
  const st = stage({ ...spec, touches: false }, { manual: true });
  if (st.error) { done(st); return { error: st.error }; }
  st.run(9000);
  performance.now = globalThis.__realNow;
  st.r.setSpeechLevels(levels(0.6, 1));
  st.held = st.samples && st.samples.length ? st.samples : Array.from({ length: 648 }, (_, i) => sampleOf(0, scripted((i * FRAME) % 10800)));
  globalThis.__held = st;
  return { ok: true, ...counts(st) };
}

export function combinedSpin(frames, withHand) {
  const st = globalThis.__held;
  const realNow = globalThis.__realNow;
  if (!withHand) st.wb.hand(sampleOf(st.t, []), realNow());
  for (let i = 0; i < frames; i++) {
    if (withHand) { const s = st.held[(st.handAt++) % st.held.length]; s.t = st.t; st.wb.hand(s, realNow()); }
    st.r.renderFrame(st.t);
    st.t += FRAME;
  }
  return frames;
}

export function combinedRelease() {
  const st = globalThis.__held;
  performance.now = () => clock.t;
  if (st) done(st);
  globalThis.__held = null;
}

/* ────────────────────────── stills ────────────────────────── */

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0')}`, count }));
  return { colours: seen.size, off };
}

function capture(st, name, says) {
  const { canvas, gl, r, wb } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const ro = wb.readout();
  return {
    name, says, size: [canvas.width, canvas.height], enter: wb.sim.enter, ...census(px), ...counts(st), url: canvas.toDataURL('image/png'),
    hover: ro.hover?.name ?? null, selected: ro.selected?.name ?? null, context: ro.context,
    cardNames: r.orbits.describe().map((c) => `${c.leaving ? '<' : ''}${c.name}:${['chip', 'full', 'open'][c.form] ?? c.form}`)
  };
}

/** Sweep the ray over the view until `want(readout)` is true; returns the NDC point, or null. The ray is left there. */
function sweep(st, want) {
  const { wb } = st;
  for (let ring = 0; ring <= 14; ring++) {
    for (let k = 0; k < Math.max(1, ring * 10); k++) {
      const a = (k / Math.max(1, ring * 10)) * Math.PI * 2;
      const x = Math.cos(a) * ring * 0.06, y = Math.sin(a) * ring * 0.06;
      wb.act({ kind: 'point', x, y, t: st.t });
      // The pick is the last frame's camera and this ray: one frame makes it current for every layer.
      if (want(wb.readout(), x, y)) return [x, y];
    }
  }
  return null;
}

/**
 * The combined stills, one renderer each so none inherits another's state:
 *
 *   outside        the Workbench layout on, the camera outside: the orb and its eight satellites
 *   flight         on the way in (the clock paused): the world arriving, the cards going in ahead
 *   inside-wide    inside at a wide radius, a hand engaged, nothing selected
 *   selection      inside: a file on the WALL selected by the ray; its card brought up by the orbit
 *                  layer and open; the ray moved on to another file
 *   grab           inside: two fingers held and carried: the grab in progress
 *   full-globe     inside at the default radius: all 4,096 tiles, eight cards, the ray on a card
 */
export function combinedShots(spec) {
  const shots = [];
  const each = (name, says, s, act) => {
    const st = stage({ ...spec, ...s }, { manual: true });
    if (st.error) { shots.push({ name, error: st.error }); done(st); return; }
    try { const note = act(st); clock.t = st.t; st.frame(); shots.push({ ...capture(st, name, says), note: note ?? null }); }
    catch (err) { shots.push({ name, error: String(err?.stack ?? err) }); }
    done(st);
  };
  const tag = spec.tag;

  each(`${tag}-1-outside`, 'outside, the Workbench layout on: the orb, eight satellites on their Kepler orbits; the world does not draw at rest outside', { state: 'outside', hand: 'none' }, (st) => { st.run(20_000); });

  each(`${tag}-2-flight`, 'on the way in (the clock paused at 0.62): the map dissolving in on the sphere, the cards gone in ahead to their places round the line of sight', { state: 0.62, hand: 'none', touches: false }, () => undefined);

  each(`${tag}-3-inside-wide`, 'inside at radius 2.2: the hall, the map on its wall, eight cards, a hand engaged and its ray on the wall', { state: 'inside', radius: 2.2, hand: 'scripted', touches: false }, (st) => {
    // The scripted hand up to the moment it is engaged and has just moved (3.0 s in).
    st.handAt = 0;
    st.run(3050);
  });

  each(`${tag}-4-selection`, 'inside: a file on the wall selected by the ray; its card is brought up by the orbit layer and opens; the ray has moved on to another tile', { state: 'inside', hand: 'none', touches: false }, (st) => {
    st.run(1500);
    const cards = new Set(st.r.orbits.describe().map((c) => c.id));
    const at = sweep(st, (ro) => ro.hover && !cards.has(ro.hover.id));
    if (!at) return 'NO FILE UNDER THE RAY';
    const chosen = st.wb.readout().hover;
    st.wb.act({ kind: 'point', x: at[0], y: at[1], t: st.t });
    st.wb.act({ kind: 'select', t: st.t });
    // The flight: reach, latch, lift, and the card opening.
    st.run(2600);
    const other = sweep(st, (ro) => ro.hover && ro.hover.id !== chosen.id && !cards.has(ro.hover.id));
    st.run(400);
    return `selected ${chosen.path}; ray then at ${other ? other.map((v) => v.toFixed(2)).join(', ') : 'nothing'}`;
  });

  each(`${tag}-5-grab`, 'inside: two fingers held and carried to the left: the grab in progress, the brackets closed on the point, tension behind it, the globe turning under the cards', { state: 'inside', hand: 'scripted', touches: false }, (st) => {
    st.handAt = 0;
    st.run(5800);
  });

  each(`${tag}-6-full-globe`, 'inside at the default radius: every one of the 4,096 slots taken, eight cards with their trails, a touch arriving, the ray on a card', { state: 'inside', hand: 'none' }, (st) => {
    st.run(9000);
    // The feed holds its breath while the ray finds a card, so the card it finds is not the one that goes home.
    st.quiet = true;
    st.run(2400);
    const ids = new Set(st.r.orbits.describe().filter((c) => !c.leaving).map((c) => c.id));
    const at = sweep(st, (ro) => ro.hover && ids.has(ro.hover.id) && ro.card === true);
    st.run(400);
    const ro = st.wb.readout();
    return at && ro.card ? `ray on the card of ${ro.hover?.name}` : 'THE RAY FOUND NO CARD';
  });

  return { shots };
}
