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
 * WAVE 3 (2026-11-30, when the eight features were joined). `spec.wave3` feeds the scene everything the
 * wave added, THROUGH THE RENDERER'S OWN SEAM (`renderer.setAgents`, `renderer.setSince`, the
 * controller's own deeds and keys): agents on real files of the map (the AGENTS themselves, their
 * names and their waits are made here for the picture: a probe has no sessions), what changed since he
 * left on real files, the lens, the thread and three stations, and the options ring. Then the same
 * three measures with all of it on, the lens's own cost with the ray moving, and the wave's stills.
 *
 * Nothing here opens a camera, plays a sound, or shows a window.
 */
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { AGENTS_VERSION } from '@shared/workbench-agents.js';
import { readAgentsReport } from '@shared/workbench-agents-view.js';
import { SINCE_VERSION } from '@shared/workbench-since.js';
import { readSinceReport } from '@shared/workbench-since-view.js';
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
  st.said = [];
  // The controller's ports, as a window with no main has them: a deed that needs main says so; the caption is kept.
  wb.ports = { deed: null, tick: null, say: (line) => { st.said.push(line); }, speak: null, stations: null, filter: null };
  if (spec.wave3) wave3(st, spec);
  return st;
}

/* ────────────────────────── wave 3: fed through the renderer's own seam ────────────────────────── */

/** Every file of the map as the eye has it now: where on the canvas (NDC), and whether it is in front of him. */
function scout(st) {
  const { wb, r } = st;
  const { g } = globalThis.__probeWorldInfo;
  const snap = globalThis.__probeWorld.snapshot;
  const globe = r.orbits.globe;
  if (!globe.lastFrame) return [];
  const pose = wb.pose, m = globe.lastFrame.rot, vp = pose.viewProj;
  return snap.entries.filter((e) => !e.dir).map((e) => {
    const ux = g.xyz[e.slot * 3] * pose.mirror, uy = g.xyz[e.slot * 3 + 1], uz = g.xyz[e.slot * 3 + 2];
    const wx = (m[0] * ux + m[3] * uy + m[6] * uz) * pose.sphere, wy = (m[1] * ux + m[4] * uy + m[7] * uz) * pose.sphere, wz = (m[2] * ux + m[5] * uy + m[8] * uz) * pose.sphere;
    const cw = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
    const front = cw > pose.near * 1.5;
    return { path: e.path, slot: e.slot, front, nx: front ? (vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12]) / cw : 0, ny: front ? (vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13]) / cw : 0, behind: cw < 0 ? -cw : 0 };
  });
}

/** The file of the map nearest a point of the canvas that nobody has taken. */
function nearTo(seen, nx, ny, taken) {
  let best = null, d = 9;
  for (const e of seen) {
    if (!e.front || taken.has(e.path) || Math.abs(e.nx) > 0.92 || Math.abs(e.ny) > 0.88) continue;
    const dd = (e.nx - nx) ** 2 + (e.ny - ny) ** 2;
    if (dd < d) { d = dd; best = e; }
  }
  if (best) taken.add(best.path);
  return best;
}

/**
 * Everything wave 3 added, into a staged scene, by the calls the window makes. `spec.wave3` is `true`
 * for all of it, or an object naming what to leave out: { agents, since, lens, thread } each false.
 */
function wave3(st, spec) {
  const { r, wb } = st;
  const world = globalThis.__probeWorld;
  const want = spec.wave3 === true ? {} : spec.wave3;
  const now = world.now;
  r.agents.clock = () => now;
  const seen = scout(st);
  const taken = new Set();
  st.w3 = { orbs: [], since: 0, places: [] };
  if (want.agents !== false && seen.length) {
    // The agents are made here, for the picture. Each sits on a REAL file of the map.
    const at = (nx, ny) => nearTo(seen, nx, ny, taken)?.path;
    const behind = seen.filter((e) => !e.front).sort((a, b) => b.behind - a.behind).map((e) => e.path);
    const wait = (kind, tool, agoMs) => ({ since: now - agoMs, kind, ...(tool ? { tool } : {}) });
    const orb = (id, label, hallmark, state, source, path, extra = {}) => ({ id, label, hallmark, state, source, ...(path ? { at: path, atSince: now - 40_000 } : {}), ...extra });
    const shared = at(-0.22, -0.3);
    const orbs = [
      orb('probe-wait-view', 'CC-BUILDER', 7, 'waiting', 'hook', at(0.42, 0.34), { wait: wait('permission', 'Bash', 95_000), console: true }),
      orb('probe-wait-behind', 'CC-STALKER', 2, 'waiting', 'hook', behind[0], { wait: wait('question', undefined, 41_000), console: true }),
      orb('probe-wait-late', 'CC-ATLAS', 12, 'waiting', 'transcript', behind[40], { wait: wait('input', undefined, 600_000) }),
      orb('probe-work-1', 'CC-RENDER', 4, 'working', 'hook', at(-0.5, 0.42), { console: true }),
      orb('probe-work-2', 'CC-VOICE', 9, 'working', 'hook', shared, { console: true }),
      orb('probe-work-3', 'CC-DOCS', 14, 'working', 'transcript', shared),
      orb('probe-idle-1', 'CC-BOARD', 0, 'idle', 'hook', at(0.62, -0.4), { console: true }),
      orb('probe-idle-2', 'CC-MAIL', 5, 'idle', 'transcript', at(-0.7, -0.1)),
      orb('probe-ended', 'CC-BAKE', 10, 'ended', 'hook', at(0.1, 0.62)),
      orb('probe-unknown', 'CC-PROBE', 3, 'unknown', 'transcript', at(0.74, 0.12)),
      orb('probe-ranked', 'CC-ELSEWHERE', 1, 'working', 'transcript', undefined),
      orb('probe-ranked-wait', 'CC-REMOTE', 8, 'waiting', 'hook', undefined, { wait: wait('permission', 'Edit', 12_000) })
    ];
    const read = readAgentsReport({ v: AGENTS_VERSION, at: now, orbs, hooks: 'partial' });
    if (!read.ok) throw new Error(`THE PROBE'S OWN AGENTS REPORT WAS REFUSED: ${read.reason}`);
    r.setAgents(read.report);
    st.w3.orbs = read.report.orbs;
  }
  if (want.since !== false && seen.length) {
    // What changed since he left: REAL files of the map, newest first, by an agent, on disk with none, while a command ran.
    const front = seen.filter((e) => e.front && Math.abs(e.nx) < 0.95 && Math.abs(e.ny) < 0.9);
    const pick = [];
    for (let i = 0; i < front.length && pick.length < (spec.sinceFiles ?? 48); i += Math.max(1, Math.floor(front.length / (spec.sinceFiles ?? 48)))) pick.push(front[i]);
    const hidden = seen.filter((e) => !e.front).slice(0, 12);
    const files = [...pick, ...hidden].map((e, i) => ({
      path: e.path, who: i % 5 === 3 ? ['you'] : i % 5 === 4 ? ['command'] : ['agent'], sessions: i % 5 < 3 ? ['probe-work-1'] : i % 5 === 4 ? ['probe-work-2'] : [],
      edits: 1 + (i % 4), lastAt: now - 60_000 - i * 31_000, ...(i % 11 === 6 ? { created: true } : {})
    }));
    const report = {
      v: SINCE_VERSION, from: now - 4 * 3_600_000 - 17 * 60_000, to: now, first: false, files,
      sessions: [
        { id: 'probe-wait-view', label: 'CC-BUILDER', state: 'waiting', turns: 3, files: 9, lastAt: now - 95_000 },
        { id: 'probe-work-1', label: 'CC-RENDER', state: 'running', turns: 6, files: 31, lastAt: now - 4000 },
        { id: 'probe-ended', label: 'CC-BAKE', state: 'finished', turns: 2, files: 4, lastAt: now - 2_400_000 }
      ],
      totals: { files: files.length, edits: files.reduce((a, f) => a + f.edits, 0), sessions: 3, waiting: 1, yours: files.filter((f) => f.who[0] === 'you').length, created: files.filter((f) => f.created).length, missing: 0 },
      truncated: false
    };
    const read = readSinceReport(report);
    if (!read.ok) throw new Error(`THE PROBE'S OWN SINCE REPORT WAS REFUSED: ${read.reason}`);
    st.w3.sinceReport = read.report;
    st.w3.since = files.length;
    // `spec.entry`: the report arrives as it does in the app, with nothing done yet: the entry plays from the top.
    if (spec.entry !== false) r.setSince(read.report);
  }
  if (want.thread !== false && seen.length && spec.state === 'inside') {
    // Three places he went to, each kept as a station; then back to where he began: a thread with three legs.
    const stops = [nearTo(seen, -0.5, 0.2, taken), nearTo(seen, 0.45, 0.36, taken), nearTo(seen, 0.3, -0.42, taken)].filter(Boolean);
    stops.forEach((stop, i) => {
      wb.perform({ deed: 'bring', path: stop.path }, 'key');
      for (let k = 0; k < 70; k++) { clock.t = st.t; st.frame(); }
      wb.perform({ deed: 'station', n: i + 1, save: true }, 'key');
      st.w3.places.push(stop.path);
    });
    if (spec.threadHome === true) { for (let k = 0; k < 2; k++) { wb.perform({ deed: 'back' }, 'key'); for (let q = 0; q < 70; q++) { clock.t = st.t; st.frame(); } } }
  }
  if (want.lens !== false && spec.lens !== false) r.world.setLens(true);
  // The entry is over unless the still is OF it: the marks stay on the wall, the words are gone.
  if (spec.entry === 'over') r.since.skip();
}

function counts3(st) {
  const { r, wb } = st;
  const lens = r.world.stats().lens;
  return {
    orbs: r.agents.stats().orbs, waiting: r.agents.stats().waiting, waitPlates: r.agents.stats().plates, edgeMarks: r.agents.stats().edges, agentSprites: r.agents.stats().sprites,
    since: r.since.stats().phase, sincePlaces: r.since.stats().places, sinceUnseen: r.since.stats().unseen, navSegments: r.nav.segments, threadOnPicture: r.nav.onPicture,
    lens: lens.on, lensInside: lens.inside, lensRows: lens.rows, ring: wb.ring.mode, thread: wb.readout().thread, stations: wb.readout().stations, plates: r.world.stats().plates, platesHeld: r.world.stats().platesHeld
  };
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
  const out = { spec, rendered: r.stats().rendered, input: quantiles(input), ...counts(st), ...(spec.wave3 ? { w3: counts3(st) } : {}) };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/**
 * THE LENS's own cost, with the ray MOVING. Its builder could not tell it from the spread between two
 * runs. So here it is never two runs: ONE scene, the ray swept along the same path, the lens turned on
 * and off in alternating batches, back to back, many times. Each batch's frames are kept; the node
 * side compares the two sets and says how sure the difference is. `spec.measure`: false (CPU time to
 * build and submit, which is where a lens that walks a lattice and writes a few hundred quads spends
 * its time) or 'frame' (one wait for the GPU at the end of the frame).
 */
export function wave3Lens(spec) {
  const st = stage({ ...spec, hand: 'none', touches: false, wave3: { lens: false }, entry: 'over' }, { manual: true, measure: spec.measure });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r, wb } = st;
  st.run(3000);
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const point = { kind: 'point', x: 0, y: 0, t: 0 };
  const batches = { on: [], off: [] };
  const inside = [];
  let k = 0;
  const sweep = (frames, keep) => {
    for (let i = 0; i < frames; i++, k++) {
      // A slow figure of eight over the middle two thirds of the view: the ray crosses crowded and empty wall alike.
      point.x = Math.sin(k * 0.021) * 0.62; point.y = Math.sin(k * 0.043) * 0.55; point.t = st.t;
      wb.act(point, 'mouse');
      r.renderFrame(st.t);
      st.t += FRAME;
      if (keep) { keep.push(r.stats().passes.total); if (r.world.lensOn) inside.push(r.world.stats().lens.inside); }
    }
  };
  for (let pair = 0; pair < (spec.pairs ?? 12); pair++) {
    for (const on of pair % 2 ? [false, true] : [true, false]) {
      r.world.setLens(on);
      sweep(40, null);
      const keep = [];
      sweep(spec.frames ?? 300, keep);
      batches[on ? 'on' : 'off'].push(keep);
    }
  }
  performance.now = () => clock.t;
  const all = (set) => set.flat();
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const out = {
    spec, on: quantiles(all(batches.on)), off: quantiles(all(batches.off)), onMeans: batches.on.map(mean), offMeans: batches.off.map(mean),
    onP95: batches.on.map((b) => quantiles(b).p95), offP95: batches.off.map((b) => quantiles(b).p95), filesInside: quantiles(inside), ...counts(st), w3: counts3(st)
  };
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

/* ────────────────────────── wave 3: the stills of everything together ────────────────────────── */

/** The ray, put on the orb of session `id` by the agents' layer's own answer; the NDC point, or null when it is not in view. */
function onOrb(st, id) {
  const { r, wb } = st;
  const index = r.agents.view.indexOf(id);
  const at = new Float64Array(2);
  if (index < 0 || !r.agents.where(index, at)) return null;
  for (let dy = 0; dy <= 0.4; dy += 0.004) for (const dx of [0, -0.008, 0.008]) {
    if (r.agents.pick(at[0] + dx, at[1] + dy) !== index) continue;
    wb.act({ kind: 'point', x: at[0] + dx, y: at[1] + dy, t: st.t }, 'mouse');
    return [at[0] + dx, at[1] + dy];
  }
  return null;
}

/**
 * The wave's stills, each from a renderer of its own, every layer mounted as the app mounts it:
 *
 *   entry-0s .. 10s  "since you left" leading the entry: the words at once; the places lighting from
 *                    two seconds; all of them lit; the words gone at ten and the marks left
 *   lens-dense       the lens on the most crowded place the view holds
 *   ring-file        the options ring open on a file of the wall, a direction aimed at
 *   ring-agent       the same ring on an agent's orb: a session is not a file, and its sectors say so
 *   wait             an agent waiting IN VIEW (the plate beside its orb) and two waiting BEHIND him
 *                    (marks at the edge with an arrow along the shortest turn), and one in the rank
 *   thread           three places he went to, each a station, and the thread back through them
 *   hand             a hand engaged: its frame at the edge of the view, over everything
 *   everything       all of it at once
 */
export function wave3Shots(spec) {
  const shots = [];
  const tag = spec.tag;
  const shoot = (st, name, says, note) => { clock.t = st.t; st.frame(); shots.push({ ...capture(st, name, says), w3: counts3(st), said: st.said.slice(-2), note: note ?? null }); };
  const each = (name, says, s, act) => {
    const st = stage({ ...spec, state: 'inside', hand: 'none', touches: false, wave3: true, entry: 'over', ...s }, { manual: true });
    if (st.error) { shots.push({ name, error: st.error }); done(st); return; }
    try { shoot(st, name, says, act(st)); } catch (err) { shots.push({ name, error: String(err?.stack ?? err) }); }
    done(st);
  };

  // THE ENTRY: one renderer, four moments. The report arrives as it does in the app: he is inside and has done nothing.
  {
    const st = stage({ ...spec, state: 'inside', hand: 'none', touches: false, wave3: { lens: false, thread: false }, entry: false }, { manual: true });
    if (st.error) shots.push({ name: `${tag}-entry`, error: st.error });
    else {
      try {
        st.r.setSince(st.w3.sinceReport);
        const until = (ms) => { let guard = 0; while (st.r.since.stats().phase === 'playing' && st.r.since.stats().t < ms && guard++ < 2000) { clock.t = st.t; st.frame(); } };
        const moments = [
          [0, '0s', 'the entry at 0 s: SINCE YOU LEFT leads. The words at the head of the view, at once: since when, who is waiting on him (first, by name), the totals; nothing on the wall has lit yet'],
          [2600, '2s', 'the entry at 2.6 s: the places have begun to light, oldest change first, each with a ring that grows and a square that stays; the legend under the words is made of the same marks'],
          [5200, '5s', "the entry at 5.2 s: half the places lit; solid squares an agent wrote, dotted ones changed on disk with no agent, a chevron where an agent's command ran, a plus where a file was created"],
          [10400, '10s', 'the entry at 10.4 s: the words have gone by themselves; every changed place keeps its mark until he has looked at it']
        ];
        for (const [ms, label, says] of moments) {
          if (ms > 0) until(ms);
          if (ms >= 10000) for (let i = 0; i < 20; i++) { clock.t = st.t; st.frame(); }
          shoot(st, `${tag}-entry-${label}`, says, `since ${st.r.since.stats().phase} at ${Math.round(st.r.since.stats().t)} ms: ${st.r.since.stats().lit} of ${st.r.since.stats().places} places lit`);
        }
      } catch (err) { shots.push({ name: `${tag}-entry`, error: String(err?.stack ?? err) }); }
    }
    done(st);
  }

  each(`${tag}-lens-dense`, 'the lens on the most crowded place in view: a ring on the wall under the tiles, every file inside it named beside it and tied to its pin, the facts of the one under the ray on a plate; the rows keep off the cards and the waiting plate', { wave3: { thread: false } }, (st) => {
    let best = null, most = -1;
    // The middle of the view, where there is room on both sides for the rows: the place with the most files that get a row.
    for (let gy = -4; gy <= 4; gy++) for (let gx = -6; gx <= 6; gx++) {
      const x = gx / 12, y = gy / 10;
      st.wb.act({ kind: 'point', x, y, t: st.t }, 'mouse');
      for (let i = 0; i < 12; i++) { clock.t = st.t; st.frame(); }
      const lens = st.r.world.stats().lens;
      const n = st.wb.rayStopped ? -1 : lens.rows * 100 + lens.inside;
      if (n > most) { most = n; best = [x, y]; }
    }
    if (!best) return 'NO PLACE FOR THE LENS';
    st.wb.act({ kind: 'point', x: best[0], y: best[1], t: st.t }, 'mouse');
    st.run(700);
    const lens = st.r.world.stats().lens;
    return `the lens at ${best.map((v) => v.toFixed(2)).join(', ')}: ${lens.inside} files inside, ${lens.rows} rows drawn, ${lens.dropped} without a row, plate ${lens.plate ? 'drawn' : 'held'}`;
  });

  each(`${tag}-ring-file`, "the options ring open on a file of the wall (C, then the right arrow: EDITOR aimed at). Eight sectors that never move; the ones that do not apply to this file are dotted and dim. The file's own name plate keeps off the ring", { wave3: { lens: false, thread: false } }, (st) => {
    const cards = new Set(st.r.orbits.describe().map((c) => c.id));
    const at = sweep(st, (ro, x, y) => ro.hover && !ro.card && !ro.orb && !cards.has(ro.hover.id) && Math.abs(x) < 0.5 && Math.abs(y) < 0.45);
    if (!at) return 'NO FILE UNDER THE RAY';
    const file = st.wb.readout().hover;
    st.wb.act({ kind: 'select', t: st.t }, 'key');
    st.wb.act({ kind: 'context', t: st.t }, 'key');
    st.run(500);
    st.wb.ringKey({ key: 'ArrowRight' }, st.t);
    st.run(120);
    return `ring ${st.wb.ring.mode} on ${file.path}; ${st.wb.readout().ring}`;
  });

  each(`${tag}-ring-agent`, "the same ring on an AGENT's orb (CC-RENDER, working, with a tab in the console): TERMINAL aimed at. A session is not a file: EDITOR and REVEAL are dotted. No sector answers an agent, and none hands it words", { wave3: { lens: false, thread: false } }, (st) => {
    st.run(400);
    const at = onOrb(st, 'probe-work-1');
    if (!at) return 'THE ORB IS NOT IN VIEW';
    clock.t = st.t; st.frame();
    st.wb.act({ kind: 'select', t: st.t }, 'mouse');
    st.wb.act({ kind: 'context', open: true, t: st.t }, 'mouse');
    st.run(500);
    st.wb.ringKey({ key: 'ArrowUp' }, st.t);
    st.wb.ringKey({ key: 'ArrowRight' }, st.t);
    st.run(120);
    return `ring ${st.wb.ring.mode} on ${st.wb.readout().selectedOrb?.label}; ${st.wb.readout().ring}`;
  });

  each(`${tag}-wait`, "a wait IN VIEW and waits BEHIND him: CC-BUILDER's orb with its brackets and the plate beside it (who, PERMISSION and the tool's name, for how long, ANSWER IN ITS TERMINAL); at the edge of the view, marks for the two waiting out of sight with an arrow along the shortest turn; in the rank at the foot, one with no known place. Nothing here answers any of them", { wave3: { lens: false, thread: false } }, (st) => {
    st.run(1200);
    const a = st.r.agents.stats();
    return `${a.orbs} orbs, ${a.waiting} waiting: ${a.plates} plates beside orbs in view, ${a.edges} marks at the edge, ${a.ranked} in the rank`;
  });

  each(`${tag}-thread`, 'getting around: he was brought to three places and kept each as a station (the numbered diamonds); the thread runs back through them along the wall, dashed, marching the way BACK goes', { wave3: { lens: false, agents: false, since: false } }, (st) => {
    st.run(600);
    return `at ${st.w3.places[st.w3.places.length - 1] ?? '-'}; thread ${st.wb.readout().thread} back, stations ${st.wb.readout().stations}; ${st.r.nav.segments} segments, ${st.r.nav.onPicture} of the thread's samples on the picture`;
  });

  each(`${tag}-hand`, "a hand with the frame: an open hand offered and engaged, its ray on the wall; the frame's four corners at the edge of the view and the two marks of where the hand is in its reach, over everything else", { hand: 'scripted', wave3: { thread: false } }, (st) => {
    st.handAt = 0;
    st.run(3050);
    return `hands ${st.wb.readout().hands.state}/${st.wb.readout().hands.phase}; ${st.wb.presence.segments} presence segments`;
  });

  each(`${tag}-everything`, "everything at once: the lens on a crowded place, agents with a wait in view and two behind, the changed places' marks, three stations and the thread, eight cards, and the options ring open on a chosen file while the ray has moved on", {}, (st) => {
    const cards = new Set(st.r.orbits.describe().map((c) => c.id));
    const at = sweep(st, (ro, x, y) => ro.hover && !ro.card && !ro.orb && !cards.has(ro.hover.id) && x < -0.15 && Math.abs(y) < 0.4);
    if (!at) return 'NO FILE UNDER THE RAY';
    st.wb.act({ kind: 'select', t: st.t }, 'key');
    st.wb.act({ kind: 'context', t: st.t }, 'key');
    st.run(400);
    st.wb.ringKey({ key: 'ArrowDown' }, st.t);
    // The ray moves on, away from the ring: the lens follows it there.
    const other = sweep(st, (ro, x) => ro.hover && !ro.card && !ro.orb && x > 0.25 && !st.wb.rayStopped);
    st.run(700);
    const c = counts3(st);
    return `ring ${c.ring}; lens ${c.lensInside} inside, ${c.lensRows} rows; ${c.waitPlates} waiting plates, ${c.edgeMarks} edge marks; thread ${c.thread}; ray then at ${other ? other.map((v) => v.toFixed(2)).join(', ') : 'nothing'}`;
  });

  return { shots };
}
