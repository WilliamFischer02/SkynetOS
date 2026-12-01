/*
 * tools/workbench-probe-page.mjs — the page-side half of tools/workbench-probe.mjs.
 *
 * Bundled twice by esbuild, with `RENDERER` aliased to the hologram renderer of the working tree
 * and to the renderer of a baseline revision (the one before the Workbench's camera). It drives a
 * renderer by hand on a canvas nobody sees: a fake clock, a captured requestAnimationFrame, and for
 * the working tree the renderer's own `manual` mode. See docs/14-WORKBENCH.md § Proof.
 */
import { createHologramRenderer } from 'RENDERER';

const TAG = globalThis.__PROBE_TAG__ ?? 'work';
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });

/** Twenty-four pins spread over the map, four of them on moons; optionally one at the centre. */
function scene(withFocus) {
  const kinds = ['doc', 'code', 'folder', 'exe', 'image', 'model', 'other', 'video'];
  const orbit = [];
  for (let i = 0; i < 24; i++) {
    orbit.push({
      id: `c:/dev/project/file-${i}.ts`, path: `C:/dev/Project/file-${i}.ts`, name: `file-${i}.ts`, kind: kinds[i % kinds.length],
      lat: Math.sin(i * 1.7) * 62, lon: ((i * 47.3) % 360) - 180, priority: 1, lastSeen: 1_700_000_000_000 - i * 1000,
      ...(i % 6 === 5 ? { moon: ['media', 'stream', 'downloads', 'build'][(i / 6) | 0] } : {})
    });
  }
  const focus = withFocus
    ? { item: orbit[2], content: { type: 'folder', title: 'Project', entries: [{ name: 'src', kind: 'folder' }, { name: 'README.md', kind: 'doc' }, { name: 'main.ts', kind: 'code' }] }, since: 1_700_000_000_000, action: 'browse' }
    : null;
  return { orbit, focus, queue: withFocus ? 2 : 0, sessions: [] };
}

export function levels(rms, k) {
  const shape = [0.35, 0.8, 1, 0.85, 0.6, 0.4, 0.2, 0.1];
  return { t: 0, bands: shape.map((s, i) => Math.min(1, rms * s * (0.85 + 0.3 * Math.abs(Math.sin(k * 0.37 + i))))), rms };
}

function make(width, height, options) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;display:block`;
  document.body.appendChild(canvas);
  return { canvas, r: createHologramRenderer(canvas, options) };
}

function installFakes() {
  if (globalThis.__probeFakes) return;
  globalThis.__probeFakes = true;
  globalThis.__realNow = performance.now.bind(performance);
  // A window that is never shown is `hidden`, and the renderer stops for a hidden window: say it is not.
  Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
  performance.now = () => clock.t;
  window.requestAnimationFrame = (cb) => { clock.pending = cb; return 1; };
  window.cancelAnimationFrame = () => { clock.pending = null; };
}

export const quantiles = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] ?? 0;
  return { mean: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length), p50: q(0.5), p95: q(0.95), max: s[s.length - 1] ?? 0 };
};

/**
 * The identity run: `frames` frames through every mood, both level streams and a focus, the
 * Workbench never touched, driven through the renderer's OWN requestAnimationFrame loop so both
 * revisions are driven the same way. Returns the canvas's pixels at the frames in `keep`.
 */
export function identityRun(width, height, frames, keep) {
  installFakes();
  clock.t = 5000;
  clock.pending = null;
  const { canvas, r } = make(width, height, undefined);
  r.setReducedMotion(false);
  r.start();
  const gl = canvas.getContext('webgl2');
  const shots = [];
  const moods = ['idle', 'listening', 'thinking', 'speaking', 'acting', 'fault', 'off'];
  for (let f = 0; f < frames; f++) {
    clock.t = 5000 + f * (1000 / 60);
    if (f === 30) r.setScene(scene(false));
    if (f === 150) r.setScene(scene(true));
    if (f === 420) r.setScene(scene(false));
    if (f % 90 === 0) { const m = moods[(f / 90) % moods.length]; r.setMood(m); r.setListening(m === 'listening'); r.setWaiting(false); }
    if (f % 3 === 0) { r.setSpeechLevels(levels(0.6, f)); if (f % 6 === 0) r.setMicLevels(levels(0.4, f)); }
    const cb = clock.pending;
    clock.pending = null;
    if (!cb) throw new Error(`${TAG}: no frame was requested at ${f}`);
    cb(clock.t);
    if (keep.includes(f)) {
      const px = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      shots.push(px);
    }
  }
  const size = [canvas.width, canvas.height];
  r.destroy();
  canvas.remove();
  return { tag: TAG, shots, size };
}

/**
 * The world (docs/14 § The world): a real map for the renderer's world layer, set once by
 * tools/workbench-probe-world.mjs (`setWorld`) and given to every renderer staged after it, with a
 * scene made of real paths in place of the stand-in pins. Unset, nothing here changes.
 */
export function setWorld(world) { globalThis.__probeWorld = world ?? null; }

/** A renderer in the Workbench layout at `spec.fraction`, settled outside, mid-flight (clock paused) or inside. */
export function staged(spec, options) {
  installFakes();
  const { canvas, r } = make(spec.width, spec.height, options);
  const wb = r.workbench;
  const world = spec.world === false ? null : globalThis.__probeWorld ?? null;
  r.setReducedMotion(false);
  r.setMood(spec.mood ?? 'speaking');
  if (world && r.world) {
    r.world.clock = () => world.now;
    r.world.setSnapshot(world.snapshot);
    r.setScene(spec.scene ?? world.scene);
  } else {
    r.setScene(scene(false));
  }
  r.start();
  const st = { canvas, r, wb, t: 5000, gl: canvas.getContext('webgl2') };
  st.frame = () => { clock.t = st.t; r.setSpeechLevels(levels(0.6, st.t / 16)); r.renderFrame(st.t); st.t += 1000 / 60; };
  wb.setLayout(spec.fraction > 0, Math.max(1, spec.fraction));
  for (let i = 0; i < 240; i++) st.frame();
  if (spec.state !== 'outside') {
    const went = wb.enter(st.t);
    if (!went.ok) { st.error = went.reason; return st; }
    if (spec.radius) wb.act({ kind: 'expand', factor: spec.radius, t: st.t });
    const stopAt = typeof spec.state === 'number' ? spec.state : spec.state === 'mid' ? 0.62 : 2;
    for (let i = 0; i < 500; i++) { st.frame(); if (wb.sim.enter >= stopAt) { wb.sim.pause(); break; } }
  }
  if (spec.point) {
    // The ray at a given place of the view, and (asked) a select there.
    wb.act({ kind: 'point', x: spec.point[0], y: spec.point[1], t: st.t });
    st.frame();
    if (spec.point[2]) { wb.act({ kind: 'point', x: spec.point[0], y: spec.point[1], t: st.t }); wb.act({ kind: 'select', t: st.t }); if (spec.point[2] === 'context') wb.act({ kind: 'context', open: true, t: st.t }); }
    for (let i = 0; i < 8; i++) st.frame();
    if (spec.thenPoint) { wb.act({ kind: 'point', x: spec.thenPoint[0], y: spec.thenPoint[1], t: st.t }); for (let i = 0; i < 8; i++) st.frame(); }
  }
  if (spec.select) {
    // Sweep the ray over the view until it is on a pin, then select it and open its ring.
    let at = null;
    for (let gy = -8; gy <= 8 && !at; gy++) for (let gx = -14; gx <= 14 && !at; gx++) {
      wb.act({ kind: 'point', x: gx / 16, y: gy / 10, t: st.t });
      if (wb.readout().hover) at = [gx / 16, gy / 10];
    }
    if (at) { wb.act({ kind: 'point', x: at[0], y: at[1], t: st.t }); wb.act({ kind: 'select', t: st.t }); wb.act({ kind: 'context', open: true, t: st.t }); }
    for (let i = 0; i < 60; i++) st.frame();
  }
  return st;
}

/** The frame budget for one display shape, fraction and camera state: the real clock, every pass timed. */
export function budgetRun(spec) {
  const st = staged({ ...spec, select: spec.state === 'inside' }, { manual: true, measure: spec.measure });
  const { r, wb, gl, canvas } = st;
  if (st.error) { r.destroy(); canvas.remove(); return { spec, error: st.error }; }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  for (let i = 0; i < spec.frames; i++) {
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += 1000 / 60;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
  }
  // What one read-back costs with nothing drawn: what `measure` adds to every pass it ends.
  const one = new Uint8Array(4);
  const rb = [];
  for (let i = 0; i < 60; i++) { const a = realNow(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); rb.push(realNow() - a); }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, enter: wb.sim.enter, readback: quantiles(rb) };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  r.destroy();
  canvas.remove();
  return out;
}

/**
 * The GPU's own time for a whole frame (EXT_disjoint_timer_query_webgl2): no read-back, no round
 * trip. A query's result only arrives once control is back in the event loop, hence async.
 */
export async function gpuTimeRun(spec) {
  const st = staged({ ...spec, select: spec.state === 'inside' }, { manual: true });
  const { r, gl, canvas } = st;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (st.error || !ext) { r.destroy(); canvas.remove(); return { spec, error: st.error ?? 'EXT_disjoint_timer_query_webgl2 is not available' }; }
  const pending = [];
  const ms = [];
  let disjoint = 0;
  const collect = () => {
    for (let i = pending.length - 1; i >= 0; i--) {
      if (!gl.getQueryParameter(pending[i], gl.QUERY_RESULT_AVAILABLE)) continue;
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) disjoint++;
      else ms.push(Number(gl.getQueryParameter(pending[i], gl.QUERY_RESULT)) / 1e6);
      gl.deleteQuery(pending[i]);
      pending.splice(i, 1);
    }
  };
  for (let i = 0; i < spec.frames; i++) {
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    st.frame();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    pending.push(q);
    await new Promise((res) => setTimeout(res, 0));
    collect();
  }
  for (let i = 0; i < 50 && pending.length; i++) { await new Promise((res) => setTimeout(res, 5)); collect(); }
  r.destroy();
  canvas.remove();
  return { spec, samples: ms.length, disjoint, gpu: quantiles(ms) };
}

/** A still: the canvas as a PNG data URL in the asked state, and a census of the colours on it. */
export function shot(spec) {
  const st = staged({ ...spec, mood: spec.mood ?? 'idle' }, { manual: true });
  const { r, wb, gl, canvas } = st;
  st.frame();
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const seen = new Set();
  for (let i = 0; i < px.length; i += 4) seen.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
  const ro = wb.readout();
  const out = {
    name: spec.name, url: canvas.toDataURL('image/png'), size: [canvas.width, canvas.height], enter: wb.sim.enter, colours: seen.size, error: st.error ?? null,
    readout: { rest: ro.rest, hit: ro.hit, lat: Math.round(ro.lat), lon: Math.round(ro.lon), hover: ro.hover?.name ?? null, selected: ro.selected?.name ?? null, context: ro.context }
  };
  r.destroy();
  canvas.remove();
  return out;
}

export function gpu() {
  const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'), devicePixelRatio: window.devicePixelRatio };
}
