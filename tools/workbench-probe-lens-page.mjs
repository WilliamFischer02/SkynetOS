/*
 * tools/workbench-probe-lens-page.mjs — the page-side half of tools/workbench-probe-lens.mjs.
 *
 * READING THE WALL (docs/14-WORKBENCH-IDEAS.md §§ 4 and 6): the lens, the age in the fill and the
 * whose-touch signs, drawn by the real renderer on a canvas nobody sees, and measured.
 *
 *   lensLoad     a map from a real directory walk (workbench-probe-world.mjs `buildWorld`), then, when
 *                asked, DATES AND TOUCHES OF THE PROBE'S OWN MAKING laid over the real paths: a spread
 *                of last-used times across the five steps, some files written by an agent, some
 *                changed on disk, some bound to board nodes, some flagged missing. Only a probe may
 *                do that; the app draws what main's map says and nothing else.
 *   lensShot     a still: the lens somewhere (a dense place, empty ground, a broken file, the edge of
 *                the view), or no lens and the age of a whole wall
 *   lensBudget   the frame, pass by pass, lens off and on, the way workbench-probe-world.mjs measures
 *   lensAlloc    the bytes a frame leaves for the collector, lens off and on
 *
 * The lens is turned on through the world layer's own door (`renderer.world.setLens`), which is what
 * the window's controller will call. Nothing here opens a camera, plays a sound, or shows a window.
 */
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { AGE_SPANS_MS, AGE_STEPS, ageStep } from '@shared/workbench-age.js';
import { workbenchKey } from '@shared/workbench-control.js';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { buildWorld } from './workbench-probe-world.mjs';

export * from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));
const NO_SCENE = { orbit: [], focus: null, queue: 0, sessions: [] };

/** A stream of numbers that is the same every run. */
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/* ────────────────────────── the map ────────────────────────── */

/**
 * `files`: a real directory walk ([{ path, mtime, dir }]). `opts.known`: the roots. `opts.full`: fill
 * every slot. `opts.now`: the clock the wall is read against (the probe's own "now"; without it, a
 * little after the newest file). `opts.missing`: real paths to flag as not resolving.
 * `opts.spread`: lay made-up dates and touches over the real paths (see the head of this file), by
 * FOLDER, so the wall has places where work has been and places where it has not.
 */
export function lensLoad({ files, opts }) {
  const info = buildWorld(files, { ...opts.known, full: opts.full === true, missing: opts.missing ?? [], focus: false });
  const world = globalThis.__probeWorld;
  if (typeof opts.now === 'number') world.now = opts.now;
  const now = world.now;
  const entries = world.snapshot.entries;
  if (opts.spread) {
    const rand = lcg(20261130);
    const H = AGE_SPANS_MS[0], D = AGE_SPANS_MS[1], W = AGE_SPANS_MS[2], M = AGE_SPANS_MS[3];
    // Where the work "has been", newest first: a folder's files fall in its step, a few a step either side.
    const places = [
      [/\/src\/renderer\/hologram\//, 0], [/\/packages\/shared\/workbench-/, 0], [/\/test\/workbench-/, 1], [/\/packages\/shared\//, 1], [/\/src\/main\//, 2], [/\/tools\//, 2],
      [/\/src\/renderer\//, 2], [/\/docs\//, 3], [/\/test\//, 3], [/\/board\//, 3]
    ];
    const span = (step) => (step === 0 ? rand() * H * 0.9 : step === 1 ? H + rand() * (D - H) * 0.9 : step === 2 ? D + rand() * (W - D) * 0.9 : step === 3 ? W + rand() * (M - W) * 0.9 : M + rand() * M * 6);
    for (const e of entries) {
      const hit = places.find(([re]) => re.test(`${e.path}/`));
      let step = hit ? hit[1] : 4;
      const r = rand();
      if (r < 0.12) step = Math.min(4, step + 1); else if (r > 0.94) step = Math.max(0, step - 1);
      e.lastUsed = Math.round(now - span(step));
      e.useCount = 1 + Math.floor(rand() * rand() * 40);
      delete e.agentAt; delete e.youAt; delete e.nodes;
      if (e.dir) continue;
      // Whose touch. An agent in the two newest places; the disk alone in the docs; both, either way round, in the shared code.
      if (/\/src\/renderer\/hologram\//.test(e.path) && rand() < 0.7) e.agentAt = e.lastUsed;
      else if (/\/packages\/shared\//.test(e.path)) {
        const k = rand();
        if (k < 0.3) { e.agentAt = e.lastUsed; e.youAt = Math.round(e.lastUsed - rand() * D); }
        else if (k < 0.6) { e.youAt = e.lastUsed; e.agentAt = Math.round(e.lastUsed - rand() * D); }
        else if (k < 0.8) e.agentAt = e.lastUsed;
      } else if (/\/docs\//.test(e.path) && rand() < 0.6) e.youAt = e.lastUsed;
      else if (rand() < 0.04) e.youAt = e.lastUsed;
    }
    // Board nodes: the folders a board would bind (a repo, a folder), and a handful of files.
    for (const e of entries) {
      if (e.dir && /\/(src|docs|board|assets|packages|tools|test)$/.test(e.path)) e.nodes = [`s${1 + (e.path.length % 7)}_${e.path.split('/').pop()}`];
      else if (!e.dir && /\/(package\.json|CLAUDE\.md|handoff\.md|board\/[^/]+\.json)$/i.test(e.path)) e.nodes = e.path.endsWith('package.json') ? ['r1_skynetos', 'x4_build'] : [`f${1 + (e.path.length % 5)}_${e.path.split('/').pop().replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`];
    }
  }
  const byStep = AGE_STEPS.map(() => 0);
  let agent = 0, you = 0, nodes = 0, missing = 0;
  for (const e of entries) { byStep[ageStep(e.lastUsed, now)]++; if (e.agentAt) agent++; if (e.youAt) you++; if (e.nodes?.length) nodes++; if (e.missing) missing++; }
  return { placed: info.placed, slots: info.slots, countries: info.countries.length, provinces: info.provinces, now, age: Object.fromEntries(AGE_STEPS.map((s, i) => [s, byStep[i]])), agent, you, nodes, missing };
}

/* ────────────────────────── stills ────────────────────────── */

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0').toUpperCase()}`, count }));
  const by = HOLOGRAM_PALETTE.map((h) => seen.get(parseInt(h.slice(1), 16)) ?? 0);
  return { colours: seen.size, off, by };
}

function readCanvas(st) {
  const { gl, canvas } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}

/** A region of the canvas, every device pixel a `scale` x `scale` block: [x, y, w, h, scale], y from the top. */
function cropOf(canvas, px, [x, y, w, h, scale]) {
  x = Math.max(0, Math.min(canvas.width - w, Math.round(x)));
  y = Math.max(0, Math.min(canvas.height - h, Math.round(y)));
  const out = document.createElement('canvas');
  out.width = w * scale;
  out.height = h * scale;
  const ctx = out.getContext('2d');
  const image = ctx.createImageData(out.width, out.height);
  for (let oy = 0; oy < out.height; oy++) {
    const sy = canvas.height - 1 - (y + Math.floor(oy / scale));
    for (let ox = 0; ox < out.width; ox++) {
      const s = (sy * canvas.width + x + Math.floor(ox / scale)) * 4, d = (oy * out.width + ox) * 4;
      image.data[d] = px[s]; image.data[d + 1] = px[s + 1]; image.data[d + 2] = px[s + 2]; image.data[d + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out.toDataURL('image/png');
}

const done = (st) => { st.r.destroy(); st.canvas.remove(); };

/** One frame with the ray at (x, y): the controller finds what it is on, the world layer is told, the lens follows. */
function aim(st, x, y) {
  st.wb.act({ kind: 'point', x, y, t: st.t });
  st.frame();
}

/**
 * Look for a place for the ray: sweeps the view (the lens cut to the ray, so what it holds is what is
 * there) and returns the first point `want(readout, lensStats, x, y)` accepts, or the best by
 * `score` when given. Null when the view has none.
 */
function seek(st, want, score, inset = 0.86) {
  const { r, wb } = st;
  r.world.setReducedMotion(true);
  let best = null, bestScore = -Infinity;
  for (let ring = 0; ring <= 16 && (!best || score); ring++) {
    const n = Math.max(1, ring * 10);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + ring * 0.37;
      const x = Math.cos(a) * ring * (inset / 16), y = Math.sin(a) * ring * (inset / 16);
      aim(st, x, y);
      const ro = wb.readout(), lens = r.world.stats().lens;
      if (!want(ro, lens, x, y)) continue;
      const v = score ? score(ro, lens, x, y) : 0;
      if (v > bestScore) { bestScore = v; best = [x, y]; }
      if (!score) break;
    }
  }
  r.world.setReducedMotion(false);
  return best;
}

/** Places along an edge of the view, for the ray: NDC points, tried in order. */
const EDGES = {
  right: Array.from({ length: 29 }, (_, i) => [0.93, (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.05]),
  left: Array.from({ length: 29 }, (_, i) => [-0.93, (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.05]),
  bottom: Array.from({ length: 33 }, (_, i) => [(i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.05, -0.9]),
  top: Array.from({ length: 33 }, (_, i) => [(i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.05, 0.9]),
  corner: [[0.9, 0.86], [0.9, -0.86], [-0.9, 0.86], [-0.9, -0.86]]
};

/** The first of `points` where the ray is on a file with others round it. */
function along(st, points) {
  const { r, wb } = st;
  r.world.setReducedMotion(true);
  let found = null;
  for (const [x, y] of points) {
    aim(st, x, y);
    if (wb.readout().hover && !wb.readout().card && r.world.stats().lens.inside >= 4) { found = [x, y]; break; }
  }
  r.world.setReducedMotion(false);
  return found;
}

/**
 * A still. `spec`: the page's own (`width`, `height`, `fraction`, `state`, `radius`, `mood`), and
 *   lens      turn the lens on
 *   at        where the ray goes: 'dense' (the most files in the region), 'empty' (none), 'broken' (a
 *             file that does not resolve), 'touched' (a file with every sign), 'right' 'left' 'top'
 *             'bottom' 'corner' (a file at that edge of the view), [x, y] (NDC), or 'keys' (no
 *             pointer at all: the keyboard's ray is the middle of the view, and the arrow keys turn
 *             the wall under it until a file is there)
 *   cards     keep the satellites in orbit (the plates have to keep clear of them)
 *   select    choose the file under the ray first, then move on
 *   speaking  JARVIS's voice at 0.6 the whole time (the wall swells with it); without, he is silent
 *   park      move the ray away once the place is found: the still is of the wall, the crop still of that place
 *   frames    frames to run after the lens is turned on (default: until it has opened and its names are whole)
 *   crop      [x, y, w, h, scale] of the canvas, or 'lens': the lens and what it covers, four times the size
 */
export function lensShot(spec) {
  const st = staged({ ...spec, scene: spec.cards ? undefined : NO_SCENE, mood: spec.mood ?? 'idle', select: false }, { manual: true });
  const { r, wb, canvas } = st;
  if (st.error) { const out = { name: spec.name, error: st.error }; done(st); return out; }
  // JARVIS silent, unless the still is of him speaking: a voice moves the wall under the ray (the bands swell the sphere),
  // and the ray is found on the sphere at rest, so at the edge of the view what it is on can be drawn off the picture.
  if (!spec.speaking) { st.frame = () => { clock.t = st.t; r.renderFrame(st.t); st.t += FRAME; }; for (let i = 0; i < 150; i++) st.frame(); }
  if (spec.turn) { wb.act({ kind: 'rotate', phase: 'nudge', yaw: spec.turn[0], pitch: spec.turn[1], t: st.t }); for (let i = 0; i < 90; i++) st.frame(); }
  const missing = new Set((globalThis.__probeWorld?.snapshot.entries ?? []).filter((e) => e.missing).map((e) => e.path));
  const every = new Set((globalThis.__probeWorld?.snapshot.entries ?? []).filter((e) => e.agentAt && e.youAt).map((e) => e.path));
  let note = null;
  let rayAt = [0, 0];
  if (spec.at) {
    r.world.setLens(true);
    let at = null;
    const look = () => {
      if (Array.isArray(spec.at)) return spec.at;
      if (EDGES[spec.at]) return along(st, EDGES[spec.at]);
      if (spec.at === 'dense') return seek(st, (ro, lens) => ro.hover && !ro.card && lens.inside >= 8, (ro, lens, x, y) => lens.inside * 10 - Math.hypot(x, y) * 4, 0.6);
      if (spec.at === 'empty') return seek(st, (ro, lens) => !ro.hover && ro.hit && lens.inside === 0, (ro, lens, x, y) => -Math.hypot(x, y));
      if (spec.at === 'broken') return seek(st, (ro) => ro.hover && !ro.card && missing.has(ro.hover.id), (ro, lens, x, y) => -Math.hypot(x, y), 0.6);
      if (spec.at === 'touched') return seek(st, (ro) => ro.hover && !ro.card && every.has(ro.hover.id), (ro, lens, x, y) => -Math.hypot(x, y), 0.6);
      return null;
    };
    // Not in this view: look round the globe, an eighth of a turn at a time, until it is.
    for (let turn = 0; turn < 9 && !at && spec.at !== 'keys'; turn++) {
      if (turn > 0) { wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.8, pitch: turn === 5 ? 0.5 : 0, t: st.t }); for (let i = 0; i < 90; i++) st.frame(); }
      at = look();
    }
    if (spec.at === 'keys') {
      // The keyboard's own path: no pointer, so the ray is the middle of the view, and the arrows turn the wall under it.
      wb.act({ kind: 'point', on: false, t: st.t });
      r.world.setReducedMotion(true);
      let presses = 0;
      for (; presses < 48; presses++) {
        for (let i = 0; i < 24; i++) st.frame();
        if (wb.readout().hover && r.world.stats().lens.inside >= 6) break;
        const key = workbenchKey({ key: presses % 12 === 11 ? 'ArrowUp' : 'ArrowRight' }, { active: true, typing: false }, st.t);
        if (key) wb.act(key);
      }
      r.world.setReducedMotion(false);
      note = `no pointer: the ray is the middle of the view, after ${presses} presses of the arrow keys`;
    }
    else if (at) {
      if (spec.select) { aim(st, at[0], at[1]); wb.act({ kind: 'select', t: st.t }); aim(st, at[0] + 0.012, at[1] - 0.02); }
      aim(st, at[0], at[1]);
      rayAt = at;
      note = `ray at ${at[0].toFixed(2)}, ${at[1].toFixed(2)}`;
    } else note = `NOTHING FOUND FOR '${spec.at}'`;
    if (!spec.lens) r.world.setLens(false);
    // The ray taken off again (to a corner of the view), so the pins are seen with nothing of the pointer's on them.
    if (spec.park) aim(st, -0.97, -0.97);
  }
  if (spec.lens) {
    // Off and on again, so the still is of a lens that opened here: the ring in thirds, then the names.
    r.world.setLens(false);
    st.frame();
    r.world.setLens(true);
  }
  for (let i = 0; i < (spec.frames ?? 60); i++) st.frame();
  const px = readCanvas(st);
  const ro = wb.readout();
  const world = r.world.stats();
  const out = {
    name: spec.name, note, url: canvas.toDataURL('image/png'), size: [canvas.width, canvas.height], enter: wb.sim.enter, ...census(px),
    files: world.files, lens: world.lens, plates: world.plates, platesHeld: world.platesHeld, ageTicks: world.ageTicks,
    hover: ro.hover?.path ?? null, selected: ro.selected?.path ?? null, passes: r.stats().passes
  };
  if (spec.crop) {
    // Round where the ray is: the lens and what it covers at twice the size, or the pins themselves at six times.
    const cx = (rayAt[0] * 0.5 + 0.5) * canvas.width, cy = (1 - (rayAt[1] * 0.5 + 0.5)) * canvas.height;
    const box = spec.crop === 'lens' ? [cx - 420, cy - 190, 840, 380, 2] : spec.crop === 'pins' ? [cx - 120, cy - 80, 240, 160, 6] : spec.crop;
    out.crop = cropOf(canvas, px, box);
  }
  done(st);
  return out;
}

/* ────────────────────────── the frame budget ────────────────────────── */

/** Node's own clock when the probe's window has Node (it does): finer than the page's, which Chromium rounds to a tenth of a millisecond. */
function fineClock() {
  try { const { performance: p } = globalThis.require('node:perf_hooks'); return () => p.now(); } catch { return globalThis.__realNow; }
}

/** The ray's path for the measured frames: a slow loop round the middle of the view, the same points every lap. */
function path(frames) {
  const xs = new Float64Array(frames), ys = new Float64Array(frames);
  for (let i = 0; i < frames; i++) { const a = (i / 240) * Math.PI * 2; xs[i] = 0.42 * Math.cos(a) + 0.08 * Math.cos(a * 5); ys[i] = 0.3 * Math.sin(a) + 0.06 * Math.sin(a * 3); }
  return { xs, ys };
}

/**
 * The frame, pass by pass, on the real clock, with the world on the sphere, a file chosen and the ray
 * on another (workbench-probe-world.mjs `worldBudget`'s scene), and the lens off or on (`spec.lens`).
 * `spec.motion`: 'still' (the ray holds), 'sweep' (it travels, so the lens follows, the region
 * changes, names arrive), 'turn' (the globe is nudged under a still ray, as the world probe does).
 * Also the lens's own two calls, timed on Node's clock: what it costs the CPU, apart from everything else.
 */
export function lensBudget(spec) {
  const st = staged({ ...spec, scene: spec.cards ? undefined : NO_SCENE, mood: 'speaking', select: false }, { manual: true, measure: spec.measure });
  const { r, wb } = st;
  if (st.error) { done(st); return { spec, error: st.error }; }
  const first = seek(st, (ro) => ro.hover && !ro.card, null);
  if (first) { aim(st, first[0], first[1]); wb.act({ kind: 'select', t: st.t }); }
  const other = seek(st, (ro) => ro.hover && !ro.card && (!first || ro.selected?.id !== ro.hover.id), null);
  if (other) aim(st, other[0], other[1]);
  r.world.setLens(spec.lens === true);
  const { xs, ys } = path(240);
  const action = { kind: 'point', x: 0, y: 0, t: 0 };
  const move = (i) => {
    if (spec.motion === 'sweep') { action.x = xs[i % 240]; action.y = ys[i % 240]; action.t = st.t; wb.act(action); }
    else if (spec.motion === 'turn' && i % 20 === 0) wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.02, pitch: 0, t: st.t });
  };
  // Warm: every name the path meets made once, every shader used.
  for (let i = 0; i < 480; i++) { move(i); st.frame(); }
  const fine = fineClock();
  const lens = r.world.lens;
  let spent = 0;
  const begin = lens.begin.bind(lens), overlay = lens.overlay.bind(lens);
  lens.begin = (...a) => { const t = fine(); begin(...a); spent += fine() - t; };
  lens.overlay = (...a) => { const t = fine(); overlay(...a); spent += fine() - t; };
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  const own = [];
  const seen = { inside: 0, rows: 0, plates: 0, frames: 0 };
  for (let i = 0; i < spec.frames; i++) {
    move(i);
    r.setSpeechLevels(levels(0.6, st.t / 16));
    spent = 0;
    r.renderFrame(st.t);
    st.t += FRAME;
    own.push(spent);
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
    if (i % 8 === 0) { const s = r.world.stats().lens; seen.inside += s.inside; seen.rows += s.rows; seen.plates += s.plate ? 1 : 0; seen.frames++; }
  }
  performance.now = () => clock.t;
  delete lens.begin;
  delete lens.overlay;
  const world = r.world.stats();
  const out = {
    spec, rendered: r.stats().rendered, tiles: world.files, lens: world.lens, lensCpu: quantiles(own),
    mean: { inside: seen.inside / Math.max(1, seen.frames), rows: seen.rows / Math.max(1, seen.frames), plate: seen.plates / Math.max(1, seen.frames) },
    readout: { hover: wb.readout().hover?.name ?? null, selected: wb.readout().selected?.name ?? null }
  };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/** The GPU's own time for a whole frame, lens off or on (EXT_disjoint_timer_query_webgl2). */
export async function lensGpuTime(spec) {
  const st = staged({ ...spec, scene: NO_SCENE, mood: 'speaking', select: false }, { manual: true });
  const { r, wb, gl } = st;
  const ext = st.error ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (st.error || !ext) { done(st); return { spec, error: st.error ?? 'EXT_disjoint_timer_query_webgl2 is not available' }; }
  const at = seek(st, (ro) => ro.hover && !ro.card, null);
  if (at) aim(st, at[0], at[1]);
  r.world.setLens(spec.lens === true);
  for (let i = 0; i < 120; i++) st.frame();
  const { xs, ys } = path(240);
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
    wb.act({ kind: 'point', x: xs[i % 240], y: ys[i % 240], t: st.t });
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    clock.t = st.t;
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
 * Bytes of heap a frame allocates, lens off and on, measured as workbench-probe-combined-page.mjs
 * measures (the heap read after every frame; a frame across which it fell is one a collection landed
 * in and is left out; the median of five batches). Four figures:
 *
 *   still       the ray holds on a file: the frame loop alone
 *   sweep       the ray travels the same loop every lap (one action object, reused, so what is counted
 *               is the window's work and not the probe's making of an event)
 *
 * each with the lens off and with it on. Needs --expose-gc and a window with Node.
 */
export function lensAlloc(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node (the probe gives its own window both)' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = staged({ ...spec, scene: NO_SCENE, mood: 'speaking', select: false }, { manual: true });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r, wb } = st;
  const first = seek(st, (ro) => ro.hover && !ro.card, null);
  if (first) { aim(st, first[0], first[1]); wb.act({ kind: 'select', t: st.t }); }
  const home = seek(st, (ro) => ro.hover && !ro.card && ro.selected?.id !== ro.hover.id, null) ?? [0, 0];
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  r.setSpeechLevels(levels(0.6, 1));
  const frames = spec.frames ?? 600;
  const { xs, ys } = path(240);
  const action = { kind: 'point', x: 0, y: 0, t: 0 };
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((a, b) => a - b)[reads.length >> 1];
  let lap = 0;
  const one = (sweep) => {
    if (sweep) { action.x = xs[lap % 240]; action.y = ys[lap % 240]; action.t = st.t; wb.act(action); lap++; }
    r.renderFrame(st.t);
    st.t += FRAME;
  };
  const batch = (sweep) => {
    for (let i = 0; i < 480; i++) one(sweep);
    gc();
    let sum = 0, n = 0;
    let prev = used();
    for (let i = 0; i < frames; i++) {
      one(sweep);
      const cur = used();
      const d = cur - prev - own;
      if (d >= 0) { sum += d; n++; }
      prev = cur;
    }
    return n ? sum / n : 0;
  };
  const median = (xs2) => [...xs2].sort((a, b) => a - b)[xs2.length >> 1];
  const run = (lens, sweep) => {
    r.world.setLens(lens);
    action.x = home[0]; action.y = home[1]; action.t = st.t; wb.act(action);
    const all = [];
    for (let k = 0; k < 5; k++) all.push(batch(sweep));
    return { median: median(all), all };
  };
  const out = { spec, frames, readHeap: own, still: { off: run(false, false), on: run(true, false) }, sweep: { off: run(false, true), on: run(true, true) } };
  performance.now = () => clock.t;
  const world = r.world.stats();
  out.tiles = world.files;
  out.lens = world.lens;
  done(st);
  return out;
}

/* ────────────────────────── who allocates ────────────────────────── */

/**
 * For `--heap`: a staged scene kept between calls and frames run on it, so the node side can wrap the
 * frames in the DevTools sampling heap profiler and NAME the functions that allocate. The heap's own
 * figure says how many bytes a frame leaves; this says whose they are.
 */
export function lensHold(spec) {
  const st = staged({ ...spec, scene: NO_SCENE, mood: 'speaking', select: false }, { manual: true });
  if (st.error) { done(st); return { error: st.error }; }
  const { r, wb } = st;
  const first = seek(st, (ro) => ro.hover && !ro.card, null);
  if (first) { aim(st, first[0], first[1]); wb.act({ kind: 'select', t: st.t }); }
  const home = seek(st, (ro) => ro.hover && !ro.card && ro.selected?.id !== ro.hover.id, null) ?? [0, 0];
  aim(st, home[0], home[1]);
  r.world.setLens(spec.lens === true);
  performance.now = globalThis.__realNow;
  r.setSpeechLevels(levels(0.6, 1));
  st.path = path(240);
  st.action = { kind: 'point', x: 0, y: 0, t: 0 };
  st.lap = 0;
  globalThis.__lensHeld = st;
  lensSpin(600, spec.sweep === true);
  return { ok: true, tiles: r.world.stats().files, lens: r.world.stats().lens };
}

export function lensSpin(frames, sweep) {
  const st = globalThis.__lensHeld;
  for (let i = 0; i < frames; i++) {
    if (sweep) { st.action.x = st.path.xs[st.lap % 240]; st.action.y = st.path.ys[st.lap % 240]; st.action.t = st.t; st.wb.act(st.action); st.lap++; }
    st.r.renderFrame(st.t);
    st.t += FRAME;
  }
  return frames;
}

export function lensRelease() {
  const st = globalThis.__lensHeld;
  performance.now = () => clock.t;
  if (st) done(st);
  globalThis.__lensHeld = null;
}
