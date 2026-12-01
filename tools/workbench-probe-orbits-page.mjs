/*
 * tools/workbench-probe-orbits-page.mjs — the page-side half of `workbench-probe.mjs orbits`.
 *
 * The phase-1 probe page (./workbench-probe-page.mjs) stages a renderer on a canvas nobody sees.
 * This feeds its ORBIT LAYER (docs/14-WORKBENCH.md § The orbit) the one thing the running app feeds
 * it: scenes, as main's activity feed pushes them on `hologram:scene`. The scenes are a REPLAY of
 * real files of this repo (tools/workbench-probe-orbits.mjs read them, read-only, and said what git
 * says happened to each): the same paths the feed would report (lower case, as it normalises them),
 * the pin the atlas hashes each to, and for contents the feed's own renderings of the file's own
 * text (holo-content.ts), or `none` for the one outside this repo, as main gives outside the trusted
 * roots. Nothing here is a made-up file, name or line.
 */
import { coordFor, extensionOf, kindOf, moonOf } from '@shared/globe-atlas.js';
import { folderFrom, paperFrom, terminalFrom } from '@shared/holo-content.js';
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { accessPriority } from '@shared/holo-scene.js';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';

export * from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));
/** The feed holds a focus at least 2.5 s before the next may take it (activity-events.ts): the replay's beat. */
const BEAT = 2600;

/* ────────────────────────── the replay ────────────────────────── */

/** The files, oldest touch first: `{ path, text?, before?, entries?, born, mtime, verb, trusted }`. */
export function orbitsLoad(files) {
  const base = 1_764_500_000_000;
  globalThis.__orbitFiles = files.map((f, n) => {
    const path = f.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const kind = kindOf(path, { directory: f.directory === true });
    const pin = coordFor(path);
    const since = base + n * BEAT;
    const item = { id: path, path, name: path.split('/').pop() ?? path, kind, lat: pin.lat, lon: pin.lon, priority: accessPriority(kind, f.verb), lastSeen: since };
    const moon = moonOf(path);
    if (moon) item.moon = moon;
    // Created by the touch being replayed: its birth is that moment. Anything older was simply there.
    if (f.created) item.born = since - 400;
    let content = { type: 'none', title: item.name };
    if (f.trusted && kind === 'folder' && f.entries) content = folderFrom(f.entries.map((e) => ({ name: e.name, kind: kindOf(e.name, { directory: e.directory }) })), item.name);
    else if (f.trusted && kind === 'doc' && typeof f.text === 'string') content = paperFrom(f.text, item.name);
    else if (f.trusted && kind === 'code' && typeof f.text === 'string') content = terminalFrom(f.verb === 'edit' ? f.before ?? f.text : f.verb === 'write' ? '' : f.text, f.text, item.name, extensionOf(path));
    return { item, content, action: f.verb, since };
  });
  return globalThis.__orbitFiles.map((f) => ({ name: f.item.name, kind: f.item.kind, action: f.action, content: f.content.type, lat: Math.round(f.item.lat), lon: Math.round(f.item.lon) }));
}

/** The scene main would push with touch `n` at the centre (or, `focus` false, after it has let go of it). */
export function sceneAt(n, focus = true) {
  const files = globalThis.__orbitFiles;
  const orbit = [];
  for (let k = n; k >= 0 && orbit.length < 24; k--) orbit.push(files[k].item);
  const f = files[n];
  return { orbit, focus: focus ? { item: f.item, content: f.content, since: f.since, action: f.action } : null, queue: 0, sessions: [] };
}

/* ────────────────────────── staging ────────────────────────── */

/**
 * A renderer in the Workbench layout, outside, its orbit layer fed the replay up to touch `upTo`:
 * the first `seed` touches as the scene the window opens on (they are simply there), the rest one a
 * beat, each flying up its spine. `orbits` false turns the layer off, for the rows it is measured against.
 */
function stage(spec, options) {
  const st = staged({ width: spec.width, height: spec.height, fraction: spec.fraction, state: 'outside', mood: spec.mood ?? 'idle', world: false }, options);
  const { r } = st;
  r.orbits.reset();
  r.orbits.enabled = spec.orbits !== false;
  st.files = globalThis.__orbitFiles ?? [];
  st.next = 0;
  st.run = (ms) => { for (let t = 0; t < ms; t += FRAME) st.frame(); };
  /** The next touch of the replay arrives; `quiet` runs the beat out afterwards. */
  st.touch = (quiet = true) => {
    if (st.next >= st.files.length) return false;
    r.setScene(sceneAt(st.next));
    st.next++;
    if (quiet) st.run(BEAT);
    return true;
  };
  /** The feed lets go of what it was on. */
  st.letGo = () => { if (st.next > 0) r.setScene(sceneAt(st.next - 1, false)); };
  const seed = Math.min(spec.seed ?? 0, st.files.length);
  if (seed > 0) { r.setScene(sceneAt(seed - 1)); st.next = seed; st.run(BEAT); }
  while (st.next < Math.min(spec.upTo ?? seed, st.files.length)) st.touch();
  return st;
}

/** Go inside (to `enter`, where the clock is paused; or all the way). */
function goIn(st, enter = 1) {
  const went = st.wb.enter(st.t);
  if (!went.ok) { st.error = went.reason; return; }
  for (let i = 0; i < 600; i++) {
    st.frame();
    if (enter < 1 && st.wb.sim.enter >= enter) { st.wb.sim.pause(); break; }
    if (enter >= 1 && st.wb.readout().rest === 'inside') break;
  }
}

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0')}`, count }));
  return { colours: seen.size, off };
}

/** The canvas as it stands, and a census of its colours. */
function capture(st, name, says, crop) {
  const { canvas, gl, r, wb } = st;
  st.frame();
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const cards = r.orbits.describe();
  const out = {
    name, says, size: [canvas.width, canvas.height], enter: wb.sim.enter, ...census(px), counts: r.orbits.counts(), passes: r.stats().passes,
    cards: cards.map((c) => ({ slot: c.slot, name: c.name, strip: c.strip, form: c.form, phase: c.phase, leaving: c.leaving })), url: canvas.toDataURL('image/png')
  };
  if (crop) {
    // One card, enlarged by a whole number: every pixel of it a block.
    const card = crop.leaving ? cards.find((c) => c.leaving) : cards.find((c) => c.name === crop.card && !c.leaving);
    if (!card || card.rect[2] <= 0) { out.cropMissed = crop.card ?? 'the file going home'; return out; }
    const f = r.stats().rendered.fraction;
    const zoom = crop.zoom ?? 4;
    const pad = (crop.pad ?? 14) * f;
    let x = card.rect[0] * f - pad, y = card.rect[1] * f - pad, w = card.rect[2] * f + 2 * pad, h = card.rect[3] * f + 2 * pad;
    if (crop.wide) { x -= crop.wide * f; w += 2 * crop.wide * f; y -= crop.wide * f; h += 2 * crop.wide * f; }
    x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y)); w = Math.min(canvas.width - x, Math.round(w)); h = Math.min(canvas.height - y, Math.round(h));
    const c2 = document.createElement('canvas');
    c2.width = w * zoom; c2.height = h * zoom;
    const ctx = c2.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    // readPixels is bottom row first.
    const img = ctx.createImageData(w, h);
    for (let row = 0; row < h; row++) img.data.set(px.subarray(((canvas.height - 1 - (y + row)) * canvas.width + x) * 4, ((canvas.height - 1 - (y + row)) * canvas.width + x + w) * 4), row * w * 4);
    const one = document.createElement('canvas');
    one.width = w; one.height = h;
    one.getContext('2d').putImageData(img, 0, 0);
    ctx.drawImage(one, 0, 0, w * zoom, h * zoom);
    out.cropUrl = c2.toDataURL('image/png');
    out.cropSize = [c2.width, c2.height, zoom];
  }
  return out;
}

const done = (st) => { st.r.destroy(); st.canvas.remove(); };

/* ────────────────────────── the stills ────────────────────────── */

/** Eight satellites: outside, on the way in, inside. One renderer, the same eight files throughout. */
export function orbitShotsEight(spec) {
  const st = stage({ ...spec, seed: 4, upTo: 8 });
  const shots = [];
  st.letGo();
  // A minute on: every trail is as long as it gets.
  st.run(spec.settle ?? 64_000);
  shots.push(capture(st, `${spec.tag}-outside-eight`, 'eight satellites outside: the last eight files touched, each on its own Kepler orbit, nothing being worked on'));
  if (spec.only === 'outside') { done(st); return { shots }; }
  goIn(st, 0.84);
  if (st.error) { done(st); return { error: st.error, shots }; }
  shots.push(capture(st, `${spec.tag}-mid-eight`, 'on the way in (clock paused at 0.84, the eye just outside the surface): the same eight have gone in ahead of the camera to their places round the line of sight, and come up through the glass as it clears'));
  st.wb.sim.resume();
  goIn(st, 1);
  st.run(2500);
  shots.push(capture(st, `${spec.tag}-inside-eight`, 'eight satellites inside: round the line of sight, the middle of the view clear, all idle'));
  done(st);
  return { shots };
}

/** One card in each state, inside, close up. The states are the feed's: what it is on, and what it has let go of. */
export function orbitShotsStates(spec) {
  const files = globalThis.__orbitFiles ?? [];
  const idx = (pred) => files.findIndex(pred);
  const shots = [];
  const one = (name, says, pick, after) => {
    const n = idx(pick);
    if (n < 0) { shots.push({ name, error: 'the sample has no such file' }); return; }
    // The seven before it are simply there; this one is touched while he is inside.
    const st = stage({ ...spec, seed: Math.max(1, n), upTo: Math.max(1, n) });
    goIn(st, 1);
    if (st.error) { shots.push({ name, error: st.error }); done(st); return; }
    st.run(1500);
    st.next = n;
    st.touch(false);
    st.run(after.run);
    if (after.letGo) { st.letGo(); st.run(after.then ?? 1500); }
    shots.push(capture(st, name, says, { card: files[after.card ?? n].item.name, zoom: 3, pad: 16 }));
    done(st);
  };
  one(`${spec.tag}-card-read`, 'being read: the strip says READ with a comet running left to right, the dashes go long-short, the card is open on the file\'s own first lines', (f) => f.action === 'read' && f.content.type === 'paper', { run: 5200 });
  one(`${spec.tag}-card-write`, 'being written: the strip says EDIT over an equaliser, and the excerpt is the file after the change with the first changed line marked', (f) => f.action === 'edit' && f.content.type === 'terminal' && f.content.ops.length > 0, { run: 5200 });
  one(`${spec.tag}-card-new`, 'just created: the feed has moved on from a file that did not exist before the write; the strip says NEW', (f) => f.action === 'write' && f.item.born !== undefined, { run: 5200, letGo: true, then: 4200 });
  one(`${spec.tag}-card-idle`, 'idle: nothing is happening to it; the strip says IDLE and its bars go out one every six seconds', (f) => f.action === 'read' && f.content.type === 'terminal', { run: 5200, letGo: true, then: 14_000 });
  one(`${spec.tag}-card-not-shown`, 'outside the trusted roots: in focus, and the card says it was touched and shows nothing of it', (f) => f.content.type === 'none' && f.item.kind !== 'folder' && !f.item.path.includes('/skynetos/'), { run: 5200 });
  one(`${spec.tag}-card-folder`, 'a folder being listed: its first entries', (f) => f.content.type === 'folder', { run: 5200 });
  return { shots };
}

/** A ninth file arrives: the spine reaches, latches, pulls it up and lets go, while the oldest goes home. */
export function orbitShotsFlight(spec) {
  const st = stage({ ...spec, seed: 4, upTo: 8 });
  const shots = [];
  st.letGo();
  if (spec.inside) { goIn(st, 1); if (st.error) { done(st); return { error: st.error, shots }; } }
  st.run(3000);
  const tag = `${spec.tag}-${spec.inside ? 'inside' : 'outside'}`;
  const ninth = st.files[st.next]?.item.name;
  const oldest = st.r.orbits.describe().map((c) => c.name);
  st.touch(false);
  // The director launches on the next step of the grid; the phases follow by their durations (ORBIT_MS).
  st.run(180);
  shots.push(capture(st, `${tag}-flight-1-reach`, `a ninth file is touched (${ninth}): its slot's ring is kept for it, blinking, and the spine reaches from there for its place on the sphere; the oldest has started home`));
  st.run(200);
  shots.push(capture(st, `${tag}-returning`, 'the oldest of the eight eases back down to its place: pairs of dots mark the way it has left to go', { leaving: true, zoom: 2, pad: 20, wide: 110 }));
  st.run(100);
  shots.push(capture(st, `${tag}-flight-2-latch`, 'latch: the spine is whole, four corners close on the file\'s place, and the rail it will ride appears'));
  st.run(560);
  shots.push(capture(st, `${tag}-flight-3-pull`, 'pull: the file rides the spine up to its orbit, opening out of a point as it climbs'));
  st.run(760);
  shots.push(capture(st, `${tag}-flight-4-release`, 'release: the file is on its orbit and the spine draws back from the far end'));
  st.run(1300);
  shots.push(capture(st, `${tag}-flight-5-docked`, `docked: ${ninth} is one of the eight, being worked on; ${oldest.length} were there before it`));
  done(st);
  return { shots, ninth };
}

/* ────────────────────────── the budget ────────────────────────── */

/** Eight cards, every trail, the replay still running (a touch a beat, so a flight and a tendril are usually live). */
function busy(spec, options) {
  const st = stage({ ...spec, seed: 4, upTo: 8 }, options);
  if (spec.state !== 'outside') goIn(st, spec.state === 'mid' ? 0.62 : 1);
  // Mid-flight the camera holds still; the orbits' own clock is given back so everything on them moves.
  if (spec.state === 'mid') st.wb.sim.resume();
  let since = 0;
  st.live = () => {
    since += FRAME;
    if (since >= BEAT) { since = 0; if (st.next >= st.files.length) st.next = 0; st.touch(false); }
    if (spec.state === 'mid' && st.wb.sim.enter > 0.7) st.wb.act({ kind: 'leave', t: st.t });
    if (spec.state === 'mid' && st.wb.sim.enter < 0.5) st.wb.act({ kind: 'enter', t: st.t });
  };
  for (let i = 0; i < 200; i++) { st.live(); st.frame(); }
  return st;
}

/** The frame budget for one display shape, fraction and camera state, with the orbit layer on or off: every pass timed. */
export function orbitBudget(spec) {
  const st = busy(spec, { manual: true, measure: spec.measure });
  const { r, wb, canvas } = st;
  if (st.error) { done(st); return { spec, error: st.error }; }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  const most = { lines: 0, front: 0, light: 0, prims: 0 };
  for (let i = 0; i < spec.frames; i++) {
    st.live();
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += FRAME;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
    const c = r.orbits.counts();
    for (const k of Object.keys(most)) most[k] = Math.max(most[k], c[k]);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, enter: wb.sim.enter, cards: r.orbits.describe().length, most };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/** The GPU's own time for a whole frame (EXT_disjoint_timer_query_webgl2), the orbit layer on or off. */
export async function orbitGpuTime(spec) {
  const st = busy(spec, { manual: true });
  const { gl } = st;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (st.error || !ext) { done(st); return { spec, error: st.error ?? 'EXT_disjoint_timer_query_webgl2 is not available' }; }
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
    st.live();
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
