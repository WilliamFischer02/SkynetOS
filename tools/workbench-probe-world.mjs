/*
 * tools/workbench-probe-world.mjs — the page-side half of `tools/workbench-probe.mjs world`.
 *
 * The world layer (docs/14-WORKBENCH.md § The world) on a real map: the files of THIS repo's own
 * tree, as the probe's main process walked them (read-only), each claimed into the slot table by
 * the same code main's atlas store uses, in the order they were last modified. No name here is
 * invented. Bundled once, against the working tree.
 *
 *   buildWorld   paths in, a `WorldSnapshot` and a scene of real items out; `setWorld` hands them
 *                to every renderer the probe stages after that
 *   worldShot    a still, with what the world layer says it drew
 *   closeUp      a still's region, every pixel a block: the border close-up
 *   sheet        the name-to-glyph contact sheet: the whole visual language at once
 */
import { GLYPH_BY_EXT, GLYPH_NAME, HOLO_GLYPHS, kindOf, moonOf } from '@shared/globe-atlas.js';
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { buildBorders, buildWorldMap } from '@shared/workbench-borders.js';
import {
  ATLAS_W, BARE, BROKEN_ROWS, FONT_ADVANCE, FONT_CAP, FONT_CELL_BASE, FONT_CELL_H, FONT_CELL_W, FRAME_MOTIFS, GLYPH_CLASS, GLYPH_CLASSES, ICON, ICON_ROWS, LIGHT,
  MINI, MINI_ROWS, RECENCY, TILE, TILE_STATES, fontOrigin, frameRows, tileLod, tileLook
} from '@shared/workbench-icons.js';
import { SlotTable, WORLD_SLOTS, slotGraph, snapshotOf } from '@shared/workbench-slots.js';
import { setWorld, staged } from './workbench-probe-page.mjs';

/**
 * Claim every path into a fresh table, oldest modification first (as history would have), and make
 * the snapshot the window would be sent. `files` is [{ path, mtime, dir }] from a real directory
 * walk; `full` keeps the paths `moonOf` would send to a moon (dependencies, build output) so the
 * globe can be filled to its last slot for the frame budget; without it they are left out, as the
 * app leaves them out.
 */
export function buildWorld(files, opts = {}) {
  const n = opts.slots ?? WORLD_SLOTS;
  const known = { roots: opts.roots ?? [], containers: opts.containers ?? [] };
  const t0 = performance.now();
  const g = slotGraph(n);
  const graphMs = performance.now() - t0;
  const table = new SlotTable(g, known);
  const terrain = files.filter((f) => !moonOf(f.path));
  const moons = files.filter((f) => moonOf(f.path));
  // The terrain first; the moons' files only to fill what is left, when asked.
  const use = (opts.full ? [...terrain, ...moons.slice(0, Math.max(0, n - terrain.length))] : terrain).sort((a, b) => a.mtime - b.mtime || (a.path < b.path ? -1 : 1));
  const dirs = new Set();
  const missing = new Set(opts.missing ?? []);
  const t1 = performance.now();
  let evicted = 0;
  for (const f of use) {
    const r = table.claim(f.path, f.mtime);
    if (r.evicted) evicted++;
    if (f.dir) dirs.add(r.record.path);
  }
  const claimMs = performance.now() - t1;
  const now = Math.max(...use.map((f) => f.mtime)) + 45_000;
  const snapshot = snapshotOf(table, known, now, (path) => ({ dir: dirs.has(path), missing: missing.has(path) }));
  // A scene of real items: the most recently modified files, the newest of them at the centre being written.
  const recent = [...table.records()].filter((r) => !dirs.has(r.path)).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 12);
  const item = (r) => ({
    id: r.path, path: r.path, name: r.path.split('/').pop(), kind: kindOf(r.path), lat: g.lat[r.slot], lon: g.lon[r.slot], priority: 1, lastSeen: r.lastUsed
  });
  const orbit = recent.map(item);
  const focus = (action) => (orbit[0] ? { item: orbit[0], content: { type: 'none', title: orbit[0].name }, since: now, action } : null);
  const scene = { orbit, focus: opts.focus === false ? null : focus(opts.focus ?? 'edit'), queue: 0, sessions: [] };
  const map = buildWorldMap(g, snapshot.entries, known);
  const borders = buildBorders(g, map);
  const world = { snapshot, scene, now };
  setWorld(world);
  globalThis.__probeWorldInfo = { table, map, g, known };
  const byGlyph = {};
  for (const glyph of map.glyph) byGlyph[glyph] = (byGlyph[glyph] ?? 0) + 1;
  return {
    slots: n, walked: files.length, terrain: terrain.length, onMoons: moons.length, placed: table.size, evicted, graphMs, claimMs,
    countries: map.countries.map((c) => ({ name: c.name, size: c.size, tint: c.tint, motif: FRAME_MOTIFS[c.motif].name, touches: c.touches.length })).sort((a, b) => b.size - a.size),
    provinces: map.provinces.length, coast: borders.coast, country: borders.country, province: borders.province, byGlyph,
    focus: scene.focus ? { path: scene.focus.item.path, action: scene.focus.action } : null
  };
}

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(k, (seen.get(k) ?? 0) + 1); }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([k, count]) => ({ hex: `#${k.toString(16).padStart(6, '0').toUpperCase()}`, count }));
}

function readCanvas(st) {
  const { gl, canvas } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}

/** Sweep the ray over the view until it is on a file (of a wanted glyph, when asked); returns where. */
function findUnderRay(st, want) {
  const { wb } = st;
  const { map } = globalThis.__probeWorldInfo;
  const glyphOfId = new Map(map.entries.map((e, i) => [e.path, map.glyph[i]]));
  let fallback = null;
  for (let ring = 0; ring <= 12; ring++) {
    for (let k = 0; k < Math.max(1, ring * 8); k++) {
      const a = (k / Math.max(1, ring * 8)) * Math.PI * 2;
      const x = Math.cos(a) * ring * 0.055, y = Math.sin(a) * ring * 0.08;
      wb.act({ kind: 'point', x, y, t: st.t });
      const hover = wb.readout().hover;
      if (!hover) continue;
      if (!want || want(hover, glyphOfId.get(hover.id))) return [x, y, hover.id];
      fallback ??= [x, y, hover.id];
    }
  }
  return fallback;
}

/**
 * A still of the world. `spec` is the page's own (`width`, `height`, `fraction`, `state`, `radius`,
 * `mood`), plus `hover` (put the ray on a file), `select` (choose one, then move the ray on to
 * another), `turn` ([yaw, pitch] radians: look somewhere else first).
 */
export function worldShot(spec) {
  // The file at the centre being read instead of written, or nothing in orbit at all, when asked.
  const base = globalThis.__probeWorld?.scene;
  const scene = spec.scene === 'read' && base?.focus ? { ...base, focus: { ...base.focus, action: 'read' } }
    : spec.scene === 'none' ? { orbit: [], focus: null, queue: 0, sessions: [] } : undefined;
  const st = staged({ ...spec, scene, mood: spec.mood ?? 'idle', select: false }, { manual: true });
  const { r, wb, canvas } = st;
  if (st.error) { const out = { name: spec.name, error: st.error }; r.destroy(); canvas.remove(); return out; }
  if (spec.turn) { wb.act({ kind: 'rotate', phase: 'nudge', yaw: spec.turn[0], pitch: spec.turn[1], t: st.t }); for (let i = 0; i < 90; i++) st.frame(); }
  let chosen = null, hovered = null;
  if (spec.select) {
    const at = findUnderRay(st, typeof spec.select === 'string' ? (_item, glyph) => glyph === spec.select : null);
    if (at) { wb.act({ kind: 'point', x: at[0], y: at[1], t: st.t }); wb.act({ kind: 'select', t: st.t }); chosen = at[2]; for (let i = 0; i < 12; i++) st.frame(); }
  }
  if (spec.hover) {
    const at = findUnderRay(st, (item, glyph) => item.id !== chosen && (typeof spec.hover !== 'string' || glyph === spec.hover));
    if (at) { wb.act({ kind: 'point', x: at[0], y: at[1], t: st.t }); hovered = at[2]; }
  } else if (!spec.keepRay) {
    wb.act({ kind: 'point', on: false, t: st.t });
  }
  for (let i = 0; i < (spec.settle ?? 12); i++) st.frame();
  // Stop on an animation frame that shows the activity (the write blinks at 6 fps, the read sweeps at 12).
  for (let i = 0; i < (spec.phase ?? 0); i++) st.frame();
  const px = readCanvas(st);
  const colours = census(px);
  const ro = wb.readout();
  const out = {
    name: spec.name, url: canvas.toDataURL('image/png'), size: [canvas.width, canvas.height], enter: wb.sim.enter, colours, chosen, hovered,
    world: r.world.stats(), passes: r.stats().passes, readout: { rest: ro.rest, hover: ro.hover?.path ?? null, selected: ro.selected?.path ?? null }
  };
  if (spec.crop) out.crop = cropOf(canvas, px, spec.crop);
  r.destroy();
  canvas.remove();
  return out;
}

/** A region of the canvas, every device pixel a `scale` x `scale` block: [x, y, w, h, scale], y from the top. */
function cropOf(canvas, px, [x, y, w, h, scale]) {
  const out = document.createElement('canvas');
  out.width = w * scale;
  out.height = h * scale;
  const ctx = out.getContext('2d');
  const image = ctx.createImageData(out.width, out.height);
  for (let oy = 0; oy < out.height; oy++) {
    // readPixels is bottom-up.
    const sy = canvas.height - 1 - (y + Math.floor(oy / scale));
    for (let ox = 0; ox < out.width; ox++) {
      const s = (sy * canvas.width + x + Math.floor(ox / scale)) * 4, d = (oy * out.width + ox) * 4;
      image.data[d] = px[s]; image.data[d + 1] = px[s + 1]; image.data[d + 2] = px[s + 2]; image.data[d + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out.toDataURL('image/png');
}

/** The frame budget for one display shape and state with the world on the sphere: `budgetRun`'s rows, and what was drawn. */
export function worldBudget(spec) {
  const st = staged({ ...spec, select: false }, { manual: true, measure: spec.measure });
  const { r, wb, canvas } = st;
  if (st.error) { r.destroy(); canvas.remove(); return { spec, error: st.error }; }
  // The ray on a file, one selected: the labels and the outlines are part of the cost.
  if (spec.state === 'inside') {
    const at = findUnderRay(st, null);
    if (at) { wb.act({ kind: 'point', x: at[0], y: at[1], t: st.t }); wb.act({ kind: 'select', t: st.t }); }
    const other = findUnderRay(st, (item) => !at || item.id !== at[2]);
    if (other) wb.act({ kind: 'point', x: other[0], y: other[1], t: st.t });
    for (let i = 0; i < 30; i++) st.frame();
  }
  const realNow = globalThis.__realNow;
  const fake = performance.now;
  performance.now = realNow;
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  for (let i = 0; i < spec.frames; i++) {
    // The globe turning under the ray: the slot under it changes, so the outline is rebuilt as it would be in use.
    if (spec.state === 'inside' && i % 20 === 0) wb.act({ kind: 'rotate', phase: 'nudge', yaw: 0.02, pitch: 0, t: st.t });
    st.r.setSpeechLevels({ t: 0, bands: [0.2, 0.5, 0.6, 0.5, 0.4, 0.2, 0.1, 0.1], rms: 0.6 });
    r.renderFrame(st.t);
    st.t += 1000 / 60;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
  }
  performance.now = fake;
  const q = (xs) => { const s = [...xs].sort((a, b) => a - b); const at = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] ?? 0; return { p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0 }; };
  const out = { spec, rendered: r.stats().rendered, enter: wb.sim.enter, world: r.world.stats(), readout: { hover: wb.readout().hover?.name ?? null, selected: wb.readout().selected?.name ?? null } };
  for (const k of Object.keys(rows)) out[k] = q(rows[k]);
  r.destroy();
  canvas.remove();
  return out;
}

/** The GPU's own time for a whole frame with the world on the sphere (the timer query; see the page's `gpuTimeRun`). */
export async function worldGpuTime(spec) {
  const st = staged({ ...spec, select: false }, { manual: true });
  const { r, gl, canvas } = st;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (st.error || !ext) { r.destroy(); canvas.remove(); return { spec, error: st.error ?? 'EXT_disjoint_timer_query_webgl2 is not available' }; }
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
    const query = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    st.frame();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    pending.push(query);
    await new Promise((res) => setTimeout(res, 0));
    collect();
  }
  for (let i = 0; i < 50 && pending.length; i++) { await new Promise((res) => setTimeout(res, 5)); collect(); }
  const s = [...ms].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] ?? 0;
  r.destroy();
  canvas.remove();
  return { spec, samples: ms.length, gpu: { p50: at(0.5), p95: at(0.95) } };
}

/* ────────────────────────── the contact sheet ────────────────────────── */

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** The glass the post pass adds under everything inside the globe, and its brightness at idle: what a light becomes on the canvas. */
const GLASS = 0.18;
/**
 * post.ts's quantiser, for one pixel: a light, through the ordered dither, onto one of the seven
 * palette entries, with the odd-row scanline. `x`, `y` are the pixel's place on the canvas, y up.
 */
function ink(light, x, y) {
  const i = Math.min(1, Math.max(0, light + GLASS));
  let level = Math.floor(i * 6 + 0.5 + (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 0.9);
  level = Math.max(0, Math.min(6, level));
  if ((y & 1) === 1 && level > 1) level -= 1;
  return HOLOGRAM_PALETTE[level];
}

/**
 * The whole language on one sheet: every glyph by name (its icon bare, its mini, its framed tile at
 * 1, 2 and 3 times, and the extensions that get it), every state, every frame motif, the four
 * ground tints, the three border weights and the level-of-detail ladder. Drawn from the SAME tables
 * and the SAME atlas the world layer uploads (its font cells included), lit as the post pass would
 * light them under an idle orb. Each hologram pixel is `zoom` screen pixels.
 */
export function sheet(spec = {}) {
  const zoom = spec.zoom ?? 3;
  const st = staged({ width: 480, height: 480, fraction: 0, state: 'outside', mood: 'idle', world: false }, { manual: true });
  const atlas = st.r.world.atlasPixels;
  const font = { advance: FONT_ADVANCE, cap: FONT_CAP, base: FONT_CELL_BASE };
  const W = 660, H = 664;
  const canvas = document.createElement('canvas');
  canvas.width = W * zoom;
  canvas.height = H * zoom;
  const ctx = canvas.getContext('2d');
  const buf = new Float32Array(W * H).fill(-1);
  const solid = new Array(W * H).fill(null);
  /** A light at a hologram pixel (x right, y DOWN on the sheet). */
  const light = (x, y, v) => { if (x >= 0 && y >= 0 && x < W && y < H) buf[y * W + x] = v; };
  const flat = (x, y, hex) => { if (x >= 0 && y >= 0 && x < W && y < H) solid[y * W + x] = hex; };
  /** A line of text with the TOP of its capitals at `y`. */
  const text = (s, x, y, hex = HOLOGRAM_PALETTE[4]) => {
    const top = font.base - font.cap + 1;
    for (let i = 0; i < s.length; i++) {
      const [u, v] = fontOrigin(s.charCodeAt(i));
      for (let cy = 0; cy < FONT_CELL_H; cy++) for (let cx = 0; cx < FONT_CELL_W; cx++) if (atlas[(v + cy) * ATLAS_W + u + cx]) flat(x + i * font.advance + cx, y + cy - top, hex);
    }
  };
  const rows = (bitmap, x, y, scale, on, off = null) => {
    for (let ry = 0; ry < bitmap.length; ry++) for (let rx = 0; rx < bitmap[ry].length; rx++) {
      const lit = bitmap[ry][rx] === '#';
      if (!lit && off === null) continue;
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) light(x + rx * scale + sx, y + ry * scale + sy, lit ? on : off);
    }
  };
  /** A whole tile as the fragment shader draws it: tier, state, motif. */
  const tile = (glyph, x, y, lod, state, motif, ageS, tick) => {
    const look = tileLook(state, ageS, tick);
    if (lod.tier === 'point' || lod.tier === 'dot') { for (let sy = 0; sy < lod.size; sy++) for (let sx = 0; sx < lod.size; sx++) light(x + sx, y + sy, Math.max(look.on, look.off) * LIGHT.point); return; }
    if (lod.tier === 'mini') { rows(MINI_ROWS[GLYPH_CLASS[glyph]], x, y, 1, look.on, look.off); return; }
    const frame = frameRows(FRAME_MOTIFS[motif]);
    const from = lod.tier === 'bare' ? 1 : 0, to = lod.tier === 'bare' ? TILE - 1 : TILE;
    for (let qy = from; qy < to; qy++) for (let qx = from; qx < to; qx++) {
      const ring = qx === 0 || qx === TILE - 1 || qy === 0 || qy === TILE - 1;
      const gap = !ring && (qx === 1 || qx === TILE - 2 || qy === 1 || qy === TILE - 2);
      let set;
      if (ring) set = frame[qy][qx] === '#';
      else if (gap) set = look.inner;
      else {
        const ix = qx - 2, iy = qy - 2;
        set = ICON_ROWS[glyph][iy][ix] === '#';
        if (look.hatched) set = (set && ((ix + iy) & 1) === 0) || BROKEN_ROWS[iy][ix] === '#';
      }
      if (look.sweepRow === qy) set = !set;
      for (let sy = 0; sy < lod.scale; sy++) for (let sx = 0; sx < lod.scale; sx++) light(x + (qx - from) * lod.scale + sx, y + (qy - from) * lod.scale + sy, set ? look.on : look.off);
    }
  };
  const lodOf = (px) => tileLod(px);
  const exts = {};
  for (const [ext, glyph] of Object.entries(GLYPH_BY_EXT)) (exts[glyph] ??= []).push(ext);

  text('THE WORKBENCH: FILES AND PLACES', 6, 4, HOLOGRAM_PALETTE[6]);
  text(`${HOLO_GLYPHS.length} GLYPHS  ${GLYPH_CLASSES.length} CLASSES  ${FRAME_MOTIFS.length} FRAMES  ${TILE_STATES.length} STATES  ONE ATLAS`, 6, 17, HOLOGRAM_PALETTE[3]);
  for (const x of [6, 336]) { text('ICON MINI X1', x, 34, HOLOGRAM_PALETTE[3]); text('X2', x + 44, 34, HOLOGRAM_PALETTE[3]); text('X3', x + 76, 34, HOLOGRAM_PALETTE[3]); text('NAME, GLYPH, FILES', x + 106, 34, HOLOGRAM_PALETTE[3]); }
  // The glyph table: 24 rows in two columns of 12.
  HOLO_GLYPHS.forEach((glyph, i) => {
    const colX = 6 + (i % 2) * 330;
    const y = 50 + Math.floor(i / 2) * 36;
    const motif = i % FRAME_MOTIFS.length;
    tile(glyph, colX, y + 1, lodOf(11), 'recent', motif, 0, 0);
    tile(glyph, colX + 14, y + 3, lodOf(8), 'recent', motif, 0, 0);
    tile(glyph, colX + 24, y, lodOf(14), 'recent', motif, 0, 0);
    tile(glyph, colX + 40, y, lodOf(26), 'recent', motif, 0, 0);
    tile(glyph, colX + 67, y, lodOf(40), 'recent', motif, 0, 0);
    text(GLYPH_NAME[glyph], colX + 106, y, HOLOGRAM_PALETTE[5]);
    text(`${glyph}`.toUpperCase(), colX + 106, y + 11, HOLOGRAM_PALETTE[3]);
    const list = glyph === 'folder' ? 'ANY FOLDER' : glyph === 'repo' ? 'A REPO ROOT' : glyph === 'drive' ? 'C:  D:  //NAS/X' : glyph === 'secret' ? '.ENV  *.PEM  *.KEY  ID_RSA' : glyph === 'other' ? 'ANYTHING ELSE' : (exts[glyph] ?? []).slice(0, 7).join(' ').toUpperCase();
    text(list.slice(0, 30), colX + 106, y + 22, HOLOGRAM_PALETTE[4]);
  });

  // States.
  let y0 = 50 + 12 * 36 + 4;
  text('STATES', 6, y0 - 12, HOLOGRAM_PALETTE[6]);
  const demo = 'code-web';
  const stateCols = [
    ['UNTOUCHED', 'untouched', 9e9, 0], ['< 1 HOUR', 'recent', RECENCY[1].withinS + 1, 0], ['< 15 MIN', 'recent', RECENCY[0].withinS + 1, 0], ['< 2 MIN', 'recent', 0, 0],
    ['READING', 'reading', 0, 4], ['WRITING', 'writing', 0, 2], ['HOVERED', 'hovered', 0, 0], ['SELECTED', 'selected', 0, 0], ['BROKEN', 'broken', 9e9, 0], ['BROKEN,', 'broken', 0, 0]
  ];
  stateCols.forEach(([name, state, age, tick], i) => {
    const x = 6 + i * 65;
    tile(demo, x, y0 + 2, lodOf(26), state, 0, age, tick);
    tile(demo, x + 26, y0 + 2, lodOf(11), state, 0, age, tick);
    tile(demo, x + 38, y0 + 4, lodOf(8), state, 0, age, tick);
    text(name, x, y0 + 28, HOLOGRAM_PALETTE[4]);
    if (name === 'BROKEN,') text('TOUCHED', x, y0 + 39, HOLOGRAM_PALETTE[4]);
  });

  // Frames: where it is.
  y0 += 66;
  text('FRAMES: ONE PER COUNTRY, NEVER THE SAME AS A NEIGHBOUR', 6, y0 - 12, HOLOGRAM_PALETTE[6]);
  FRAME_MOTIFS.forEach((m, i) => {
    const x = 6 + i * 54;
    tile('folder', x, y0 + 2, lodOf(26), 'recent', i, 0, 0);
    tile('folder', x + 26, y0 + 2, lodOf(14), 'recent', i, 0, 0);
    text(m.name.slice(0, 7), x, y0 + 28, HOLOGRAM_PALETTE[4]);
  });

  // Ground tints, borders, the ladder.
  y0 += 54;
  text('GROUND TINTS', 6, y0 - 12, HOLOGRAM_PALETTE[6]);
  [0, ...LIGHT.tints].forEach((t, i) => {
    for (let yy = 0; yy < 18; yy++) for (let xx = 0; xx < 30; xx++) light(6 + i * 34 + xx, y0 + 2 + yy, t);
    text(i === 0 ? 'FREE' : `T${i}`, 6 + i * 34, y0 + 24, HOLOGRAM_PALETTE[4]);
  });
  text('BORDERS', 184, y0 - 12, HOLOGRAM_PALETTE[6]);
  [['COAST', LIGHT.coast], ['COUNTRY', LIGHT.country], ['PROVINCE', LIGHT.province]].forEach(([name, w], i) => {
    for (let xx = 0; xx < 52; xx++) light(184 + i * 60 + xx, y0 + 10, w);
    text(name, 184 + i * 60, y0 + 24, HOLOGRAM_PALETTE[4]);
  });
  text('FAR TO NEAR', 372, y0 - 12, HOLOGRAM_PALETTE[6]);
  [2, 5, 8, 11, 14, 26, 40].forEach((px, i) => {
    const lod = lodOf(px);
    tile('paper', 372 + [0, 8, 18, 32, 50, 70, 100][i], y0 + 2, lod, 'recent', 3, 0, 0);
  });

  // The sheet's ground is the glass itself; then every light through the dither; then the words.
  const image = ctx.createImageData(canvas.width, canvas.height);
  const hexToRgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = buf[y * W + x];
    const hex = solid[y * W + x] ?? (v < 0 ? HOLOGRAM_PALETTE[0] : ink(v, x, H - 1 - y));
    const [r, g, b] = hexToRgb(hex);
    for (let sy = 0; sy < zoom; sy++) for (let sx = 0; sx < zoom; sx++) {
      const d = ((y * zoom + sy) * canvas.width + x * zoom + sx) * 4;
      image.data[d] = r; image.data[d + 1] = g; image.data[d + 2] = b; image.data[d + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const out = { url: canvas.toDataURL('image/png'), size: [canvas.width, canvas.height], zoom, font, glyphs: HOLO_GLYPHS.length, bare: BARE, mini: MINI, icon: ICON };
  st.r.destroy();
  st.canvas.remove();
  return out;
}
