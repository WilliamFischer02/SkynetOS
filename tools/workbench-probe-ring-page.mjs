/*
 * tools/workbench-probe-ring-page.mjs — the page-side half of tools/workbench-probe-ring.mjs.
 *
 * The options ring (docs/14-WORKBENCH-IDEAS.md § 25) drawn by the REAL renderer inside the globe, on
 * a canvas nobody sees: the phase-1 probe page stages the renderer on this repo's own map (a
 * directory walk, read-only: tools/workbench-probe-world.mjs), and this adds the ring to it.
 *
 * HOW THE RING GETS INTO THE FRAME. The renderer does not draw the ring layer yet: wiring it in is the
 * integrators' (src/renderer/hologram/renderer.ts is theirs). So this page puts the layer's one call
 * where they will put it: at the END of the intensity pass, before the post pass dithers. It does that
 * from outside, by watching the frame's framebuffer binds (the first is the intensity target; the next
 * bind of anything else is the pass ending) and drawing the ring just before that second bind. The
 * picture is therefore the real pipeline's: the same target, the same dither, the same blocks. What
 * it cannot show is the order the integrators choose among the last marks (the reticle is drawn before
 * the ring here, so the ring's plate covers it), nor anything keeping clear of the ring: the chosen
 * file's name plate (the world layer's, on the overlay) lies over the ring's south-east until that
 * file's card is up. The stills that are not about a moment wait for the card (`SETTLED`); the others
 * show the plate where it lies today.
 *
 * WHAT IS REAL AND WHAT IS A STAND-IN. The map and every file on it are real. The ring is opened on a
 * real file by the real controller (a point, a select, a context action). The FACTS about that file
 * that make sectors live (a board node, an agent at it, a service) are stand-ins, set here so each
 * state can be photographed; a still's note says which. Nothing is opened, started or sent: a taken
 * sector is a number, and this page does nothing with it.
 */
import { glyphOf } from '@shared/globe-atlas.js';
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { RING, RING_OUT, WorkbenchRing, ringDeed, ringFace, ringLine, ringSectorOf, subjectOfFile } from '@shared/workbench-ring.js';
import { RingLayer } from '../src/renderer/hologram/ring-layer.ts';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { buildWorld } from './workbench-probe-world.mjs';

export * from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));

/** The map: `files` is [{ path, mtime, dir }] from the node side's walk of this repo. */
export function ringLoad({ files, known }) {
  const world = buildWorld(files, { ...known, focus: false });
  return { placed: world.placed, slots: world.slots, countries: world.countries.length };
}

/* ────────────────────────── the ring, wired as the window will wire it ────────────────────────── */

/**
 * A renderer inside the globe with the ring beside it: the machine, the layer, and the wiring the
 * integrators are asked for (every action to the ring first; the selection decides whether it is open).
 */
function wired(spec, options) {
  const st = staged({ ...spec, state: 'inside', mood: spec.mood ?? 'idle', select: false }, options);
  if (st.error) return st;
  const { r, wb, gl, canvas } = st;
  const ring = new WorkbenchRing();
  const layer = new RingLayer(gl);
  // The ring has a layer now: the old eight arcs round the pin are not drawn under it.
  wb.marks.ringLayer = true;
  st.ring = ring;
  st.layer = layer;
  st.reduced = false;
  st.own = null;
  st.wait = [];
  st.ownSync = false;
  st.without = false;
  const one = new Uint8Array(4);

  // The layer's one call, at the end of the intensity pass.
  let armed = false, intensity = null;
  const bind = gl.bindFramebuffer.bind(gl);
  gl.bindFramebuffer = (target, fb) => {
    if (armed) {
      if (intensity === null) intensity = fb;
      else if (fb !== intensity) {
        armed = false;
        const f = wb.fraction;
        const w = f > 1 ? Math.ceil(canvas.width / f) : canvas.width, h = f > 1 ? Math.ceil(canvas.height / f) : canvas.height;
        const a = st.own ? globalThis.__realNow() : 0;
        // `st.without`: the same frame with the ring's two calls left out, for the difference.
        if (!st.without) { layer.update(ring, wb.sim, st.reduced); layer.draw(w, h); }
        if (st.own) {
          // With the GPU waited for: a read-back after the ring's calls, and then ANOTHER with nothing drawn between,
          // which is what the wait itself costs (one round trip to the GPU process). The ring is the difference.
          if (st.ownSync) {
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
            const b = globalThis.__realNow();
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
            const c = globalThis.__realNow();
            st.own.push(Math.max(0, (b - a) - (c - b)));
            st.wait.push(c - b);
          } else st.own.push(globalThis.__realNow() - a);
        }
      }
    }
    bind(target, fb);
  };
  const frame = st.frame;
  st.frame = () => { armed = true; intensity = null; frame(); armed = false; };
  st.render = (t) => { armed = true; intensity = null; r.renderFrame(t); armed = false; };
  st.run = (ms) => { for (let t = 0; t < ms; t += FRAME) st.frame(); };

  // What the selection says, to the ring: after every action.
  const sel = { hover: null, selected: null, context: false };
  const sync = (by, t) => {
    const ro = wb.readout();
    sel.selected = ro.selected ? ro.selected.id : null;
    sel.context = ro.context;
    ring.follow(sel, by, t, wb.ray[0], wb.ray[1]);
  };
  const settle = (out, t) => {
    if (out === RING_OUT.take || out === RING_OUT.cancel) { wb.act({ kind: 'context', open: false, t }); sync('key', t); }
    return out;
  };
  st.act = (action, by) => {
    const out = ring.action(action, by);
    if (out !== RING_OUT.none) return settle(out, action.t);
    wb.act(action);
    sync(by, action.t);
    return out;
  };
  st.settle = settle;
  st.done = () => { layer.destroy(); r.destroy(); canvas.remove(); };
  return st;
}

/** Sweep the ray over the view until it is on a file `want` accepts; the ray is left there. Returns the item, or null. */
function find(st, want) {
  const { wb } = st;
  for (let ring = 0; ring <= 14; ring++) {
    for (let k = 0; k < Math.max(1, ring * 10); k++) {
      const a = (k / Math.max(1, ring * 10)) * Math.PI * 2;
      const x = (spec0.x ?? 0) + Math.cos(a) * ring * 0.045, y = (spec0.y ?? 0) + Math.sin(a) * ring * 0.07;
      if (Math.abs(x) > 0.98 || Math.abs(y) > 0.98) continue;
      wb.act({ kind: 'point', x, y, t: st.t });
      const ro = wb.readout();
      if (ro.hover && !ro.card && want(ro.hover)) return ro.hover;
    }
  }
  return null;
}
/** Where `find` starts looking, NDC. */
let spec0 = { x: 0, y: 0 };

/** The ray on a real file near (x, y), that file selected, and the ring opened on it by `by`. Returns the file, or null. */
function openOn(st, { x = 0, y = 0, want = (item) => item.kind !== 'folder', by = 'key', facts = {} } = {}) {
  spec0 = { x, y };
  const item = find(st, want);
  if (!item) return null;
  const subject = { ...subjectOfFile({ path: item.path ?? item.id, dir: item.kind === 'folder' }, [], {}, glyphOf(item.path ?? item.id, { directory: item.kind === 'folder' })), ...facts };
  st.subject = subject;
  st.face = ringFace(subject);
  st.ring.setFace(st.face);
  st.act({ kind: 'select', t: st.t }, by);
  st.act({ kind: 'context', open: true, t: st.t }, by);
  return item;
}

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0')}`, count }));
  return { colours: seen.size, off };
}

/** A region of the canvas round the ring, every device pixel a `scale` x `scale` block. */
function closeUp(st, px, scale) {
  const { canvas, wb, ring } = st;
  const f = wb.fraction;
  const half = Math.round(110 * ring.unit * f);
  const cx = ring.cx * f, cyTop = canvas.height - ring.cy * f;
  const x0 = Math.max(0, Math.min(canvas.width - 2 * half, Math.round(cx - half))), y0 = Math.max(0, Math.min(canvas.height - Math.round(half * 1.2), Math.round(cyTop - half * 0.6)));
  const w = Math.min(canvas.width, 2 * half), h = Math.min(canvas.height, Math.round(half * 1.2));
  const out = document.createElement('canvas');
  out.width = w * scale; out.height = h * scale;
  const ctx = out.getContext('2d');
  const image = ctx.createImageData(out.width, out.height);
  for (let oy = 0; oy < out.height; oy++) {
    const sy = canvas.height - 1 - (y0 + Math.floor(oy / scale));
    for (let ox = 0; ox < out.width; ox++) {
      const s = (sy * canvas.width + x0 + Math.floor(ox / scale)) * 4, d = (oy * out.width + ox) * 4;
      image.data[d] = px[s]; image.data[d + 1] = px[s + 1]; image.data[d + 2] = px[s + 2]; image.data[d + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out.toDataURL('image/png');
}

function capture(st, name, says, extra = {}) {
  const { canvas, gl, wb, ring, layer } = st;
  clock.t = st.t;
  st.frame();
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const ro = wb.readout();
  return {
    name, says, size: [canvas.width, canvas.height], ...census(px), url: canvas.toDataURL('image/png'), crop: extra.crop ? closeUp(st, px, extra.crop) : null,
    selected: ro.selected?.name ?? null, context: ro.context, mode: ring.mode, by: ring.by, aimed: ring.aimed >= 0 ? RING[ring.aimed].dir : null,
    live: RING.filter((s) => ring.live & (1 << s.index)).map((s) => s.dir).join(' '), unit: ring.unit, centre: [ring.cx, ring.cy], instances: layer.instances,
    line: st.face ? ringLine(ring, st.face) : null, note: extra.note ?? null
  };
}

/* ────────────────────────── a scripted hand, for the fist ────────────────────────── */

const READINGS = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.14, curl: { index: 0.6, middle: 0.6, ring: 0.6, little: 0.6 }, pointing: null },
  fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null }
};
let seq = 0;
const handSample = (t, pose, x, y) => ({
  t, seq: seq++, frame: 'desk', presence: true, pipelineMs: 2,
  hands: [{ id: 1, side: 'right', palm: [x, y, 0], normal: [0, 0, -1], conf: 0.95, reading: { pose, ...READINGS[pose], curl: { ...READINGS[pose].curl } } }]
});

/** One hand sample, as the window would take it: the hands' own mapping first (through the controller), then the ring. */
function hand(st, pose, x, y) {
  const s = handSample(st.t, pose, x, y);
  const before = st.wb.readout().context;
  st.wb.hand(s, st.t);
  const ro = st.wb.readout();
  // The controller carried the hands' actions out itself; the ring follows what the selection now says.
  if (ro.context !== before || st.ring.isOpen !== ro.context) {
    st.ring.follow({ hover: null, selected: ro.selected ? ro.selected.id : null, context: ro.context }, 'hand', st.t, st.wb.ray[0], st.wb.ray[1]);
  }
  const out = st.settle(st.ring.hand(s), st.t);
  st.frame();
  return out;
}
function hold(st, pose, ms, x, y) { let last = 0; for (let t = 0; t < ms; t += FRAME) { const o = hand(st, pose, x, y); if (o > 1) last = o; } return last; }
function carry(st, x0, y0, x1, y1, ms) { const n = Math.max(1, Math.round(ms / FRAME)); for (let i = 1; i <= n; i++) hand(st, 'fist', x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n); }

/* ────────────────────────── stills ────────────────────────── */

/** Long enough for the chosen file's card to be up: its name plate on the wall has then given way to the card. */
const SETTLED = 3400;
/** Every fact known, so every sector applies: stand-ins, for the picture. */
const ALL = { node: 'stand-in-node', service: true, session: 'stand-in-session', console: true };

export function ringShots(spec) {
  const shots = [];
  const each = (name, says, view, body) => {
    // `spec.only`: the numbers of the stills wanted at this size.
    if (spec.only && !spec.only.some((n) => name.includes(`-${n}-`))) return;
    const st = wired({ ...spec, ...view }, { manual: true });
    if (st.error) { shots.push({ name, error: st.error }); st.r.destroy(); st.canvas.remove(); return; }
    try {
      st.wb.setHandsSource(view.hands ? 'live' : 'off');
      st.run(500);
      const extra = body(st) ?? {};
      if (extra.error) shots.push({ name, error: extra.error });
      else shots.push(capture(st, name, says, extra));
    } catch (err) { shots.push({ name, error: String(err?.stack ?? err) }); }
    st.done();
  };
  const tag = spec.tag;
  const needFile = (st, o) => (openOn(st, o) ? null : { error: 'NO FILE UNDER THE RAY' });

  each(`${tag}-01-open-all-live`, 'opened by a key on a selected file, every sector applying: eight solid arcs, eight signs, the file\'s own sign in the middle, the dotted circle the pull must cross', {}, (st) => {
    const miss = needFile(st, { facts: ALL }); if (miss) return miss;
    st.run(SETTLED);
    return { crop: 4, note: 'the facts that make all eight live are stand-ins' };
  });

  each(`${tag}-02-opening`, 'three frames after it was asked for: the radii part-grown, in whole pixels; the words not yet there', {}, (st) => {
    const miss = needFile(st, { facts: ALL }); if (miss) return miss;
    st.run(2 * FRAME);
    return {};
  });

  each(`${tag}-03-bare-file-dimmed`, 'a file nobody is at and no node is bound to: NODE, TERMINAL, ONLY and START dimmed IN THEIR PLACES (dotted arcs, signs knocked out); nothing removed, nothing moved', {}, (st) => {
    const miss = needFile(st, {}); if (miss) return miss;
    st.run(SETTLED);
    return { crop: 4, note: 'the file\'s real facts: nothing is known of it but its path' };
  });

  each(`${tag}-04-folder-service-unread`, 'a folder with a node nobody has said is a service: EDITOR dimmed (an editor needs a file), START dashed (not read: main will say)', {}, (st) => {
    const miss = needFile(st, { want: (item) => item.kind === 'folder', facts: { node: 'stand-in-node' } }); if (miss) return miss;
    st.run(SETTLED);
    return { crop: 4, note: 'the node is a stand-in' };
  });

  /** An open hand offered, then a fist held still: the hands' own mapping opens the ring on the real file under the hand's ray. */
  const fistOpens = (st) => {
    hold(st, 'open', 500, 0, 0);
    hold(st, 'fist', 700, 0, 0);
    const ro = st.wb.readout();
    if (!st.ring.isOpen || !ro.selected) return { error: `THE FIST DID NOT OPEN THE RING (hands ${ro.hands.state}/${ro.hands.phase}, context ${ro.context}, selected ${ro.selected?.name ?? 'nothing'})` };
    const path = ro.selected.path ?? ro.selected.id;
    st.subject = { ...subjectOfFile({ path, dir: ro.selected.kind === 'folder' }, [], {}, glyphOf(path, { directory: ro.selected.kind === 'folder' })), ...ALL };
    st.face = ringFace(st.subject);
    st.ring.setFace(st.face);
    return null;
  };

  each(`${tag}-05-fist-pulling`, 'a held fist opened it and has moved 2.4 cm toward the east: the needle six tenths of the way to the dotted circle, nothing aimed yet', { hands: true }, (st) => {
    const miss = fistOpens(st); if (miss) return miss;
    carry(st, 0, 0, 0.024, 0, 200);
    hold(st, 'fist', 300, 0.024, 0);
    return { crop: 4, note: `a scripted hand; the ring is ${st.ring.mode} by ${st.ring.by}; pull ${st.ring.pull[2].toFixed(2)}; the facts that make all eight live are stand-ins` };
  });

  each(`${tag}-06-fist-aimed-east`, 'the fist 5 cm east: EDITOR aimed at: its cell inverted, its arc thick and bright, the needle at the circle', { hands: true }, (st) => {
    const miss = fistOpens(st); if (miss) return miss;
    carry(st, 0, 0, 0.05, 0, 250);
    hold(st, 'fist', 300, 0.05, 0);
    return { crop: 4, note: `a scripted hand; ${st.ring.mode} by ${st.ring.by}` };
  });

  each(`${tag}-07-chosen-east`, 'the hand opened: EDITOR taken. For five steps it alone is left, inverted; everything else went at once', { hands: true }, (st) => {
    const miss = fistOpens(st); if (miss) return miss;
    carry(st, 0, 0, 0.05, 0, 250);
    hold(st, 'fist', 300, 0.05, 0);
    let out = 0;
    hand(st, 'other', 0.05, 0);
    for (let i = 0; i < 12 && out !== RING_OUT.take; i++) out = hand(st, 'open', 0.05, 0);
    if (out !== RING_OUT.take) return { error: `THE OPENING HAND DID NOT TAKE (${out})` };
    const deed = ringDeed(st.ring.taken, st.subject);
    return { crop: 4, note: `taken: ${RING[st.ring.taken].dir} by ${st.ring.takenBy}; the deed it names is ${deed?.deed} (carried out by nobody here)` };
  });

  each(`${tag}-08-aimed-at-dimmed`, 'the mouse held and moved north on a bare file: NODE does not apply. It is framed, not inverted: aimed at, and not to be taken', {}, (st) => {
    const miss = needFile(st, { by: 'mouse' }); if (miss) return miss;
    const p = { x: 960, y: 540, width: st.canvas.clientWidth || 1920, height: st.canvas.clientHeight || 1080, t: st.t };
    st.ring.press(p);
    st.ring.move({ ...p, y: p.y - 60 });
    st.run(700);
    return { crop: 4, note: `${st.ring.mode} by ${st.ring.by}` };
  });

  for (const [n, step, word] of [['09', 0, 'on'], ['10', 1, 'off']]) {
    each(`${tag}-${n}-refused-${word}`, `the button let go on NODE, which does not apply: REFUSED. The sector is struck through with the broken mark and blinks three times (this is a step it is ${word}); the ring stays open`, {}, (st) => {
      const miss = needFile(st, { by: 'mouse' }); if (miss) return miss;
      st.run(700);
      const p = { x: 960, y: 540, width: 1920, height: 1080, t: st.t };
      st.ring.press(p);
      st.ring.move({ ...p, y: p.y - 60 });
      // Wait for the start of a step, so the still is of a known one.
      while (Math.floor(st.wb.sim.time / (1000 / 12)) === Math.floor((st.wb.sim.time + FRAME) / (1000 / 12))) st.frame();
      st.frame();
      const out = st.settle(st.ring.letGo({ ...p, y: p.y - 60 }), st.t);
      if (out !== RING_OUT.refuse) return { error: `NOT REFUSED (${out})` };
      st.run(step * (1000 / 12));
      return { crop: 4, note: `refused: ${RING[st.ring.refused].dir}; ${ringLine(st.ring, st.face)}` };
    });
  }

  each(`${tag}-11-keys-north-east`, 'opened with C; up, then right: TERMINAL aimed at by the arrows', {}, (st) => {
    const miss = needFile(st, { facts: ALL }); if (miss) return miss;
    st.ring.key({ key: 'ArrowUp' }, st.t);
    st.ring.key({ key: 'ArrowRight' }, st.t);
    st.run(SETTLED);
    return { crop: 4 };
  });

  each(`${tag}-12-corner`, 'asked for with the ray in the top right corner: the ring\'s middle is moved in so that all of it and its words are on the picture; the directions are unchanged', {}, (st) => {
    const miss = needFile(st, { x: 0.93, y: 0.9, facts: ALL }); if (miss) return miss;
    st.run(SETTLED);
    return {};
  });

  each(`${tag}-13-main-refused-after`, 'main refused a deed after the ring had closed: the sector alone comes back, struck through, for six steps', {}, (st) => {
    const miss = needFile(st, { facts: ALL }); if (miss) return miss;
    st.run(500);
    st.settle(st.ring.key({ key: '8' }, st.t), st.t);
    st.run(700);
    st.ring.noteRefused(st.ring.taken);
    st.frame();
    return { crop: 4, note: `as main's refusal of START would be shown (${RING[st.ring.taken].dir})` };
  });

  each(`${tag}-14-reduced-motion-refused`, 'reduced motion: a refusal is a steady mark, not a blink (this is a step a blink would be dark on)', {}, (st) => {
    const miss = needFile(st, {}); if (miss) return miss;
    st.reduced = true;
    st.run(700);
    st.settle(st.ring.key({ key: '1' }, st.t), st.t);
    st.run(1000 / 12 + FRAME);
    return { crop: 4 };
  });

  return { shots };
}

/* ────────────────────────── the frame budget ────────────────────────── */

/**
 * Every pass timed on the real clock, with the ring closed and with it open (a fist holding it,
 * aimed), and the ring's own two calls timed apart. `spec.measure` waits for the GPU after each pass.
 */
export function ringBudget(spec) {
  const st = wired(spec, { manual: true, measure: spec.measure });
  if (st.error) { st.r.destroy(); st.canvas.remove(); return { spec, error: st.error }; }
  const { r, ring } = st;
  st.run(1500);
  if (spec.open) {
    const item = openOn(st, { facts: ALL });
    if (!item) { st.done(); return { spec, error: 'NO FILE UNDER THE RAY' }; }
    ring.key({ key: 'ArrowRight' }, st.t);
    st.run(700);
  }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  for (let i = 0; i < 120; i++) { r.setSpeechLevels(levels(0.6, st.t / 16)); st.render(st.t); st.t += FRAME; }
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  st.own = [];
  st.wait = [];
  st.ownSync = spec.measure === true;
  for (let i = 0; i < spec.frames; i++) {
    r.setSpeechLevels(levels(0.6, st.t / 16));
    st.render(st.t);
    st.t += FRAME;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, open: ring.isOpen, aimed: ring.aimed, instances: st.layer.instances, own: quantiles(st.own), wait: quantiles(st.wait), tiles: r.world?.stats?.().files ?? 0 };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  st.done();
  return out;
}

/**
 * The GPU's OWN time for the ring's two calls (EXT_disjoint_timer_query_webgl2): no read-back, no round
 * trip, nanoseconds. A query's result only arrives once control is back in the event loop, hence async.
 * This is the figure the half-millisecond limit is held against: a read-back's wait is a tenth to a
 * third of a millisecond by itself on this machine and swamps what it is meant to measure.
 */
export async function ringGpuTime(spec) {
  const st = wired(spec, { manual: true });
  if (st.error) { st.r.destroy(); st.canvas.remove(); return { spec, error: st.error }; }
  const { gl, ring, layer, wb } = st;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) { st.done(); return { spec, error: 'EXT_disjoint_timer_query_webgl2 is not available' }; }
  st.run(1500);
  if (!openOn(st, { facts: ALL })) { st.done(); return { spec, error: 'NO FILE UNDER THE RAY' }; }
  ring.key({ key: 'ArrowRight' }, st.t);
  st.run(700);
  // The frame draws the ring as ever; the query is round one more pair of the same two calls, into the canvas.
  const f = wb.fraction;
  const w = Math.ceil(st.canvas.width / f), h = Math.ceil(st.canvas.height / f);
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
    st.frame();
    gl.enable(gl.BLEND);
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    layer.update(ring, wb.sim, false);
    layer.draw(w, h);
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    pending.push(q);
    await new Promise((res) => setTimeout(res, 0));
    collect();
  }
  for (let i = 0; i < 50 && pending.length; i++) { await new Promise((res) => setTimeout(res, 5)); collect(); }
  const out = { spec, samples: ms.length, instances: layer.instances, gpu: quantiles(ms) };
  st.done();
  return out;
}

/* ────────────────────────── what a frame leaves for the collector ────────────────────────── */

/**
 * Bytes of heap a frame allocates with the ring closed and with it open, measured as
 * tools/workbench-probe-combined-page.mjs measures (V8's own figure after every frame; a frame a
 * scavenge landed in is left out; the median of five batches). And the ring's two calls alone, with
 * no renderer round them: `alone`.
 */
export function ringAlloc(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node (the probe gives its own window both)' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = wired(spec, { manual: true });
  if (st.error) { st.r.destroy(); st.canvas.remove(); return { spec, error: st.error }; }
  const { r, ring, layer, wb, gl } = st;
  st.run(3000);
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  r.setSpeechLevels(levels(0.6, 1));
  const frames = spec.frames ?? 600;
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((a, b) => a - b)[reads.length >> 1];
  const batch = (body) => {
    for (let i = 0; i < 60; i++) body();
    gc();
    let sum = 0, n = 0, prev = used();
    for (let i = 0; i < frames; i++) {
      body();
      const cur = used();
      const d = cur - prev - own;
      if (d >= 0) { sum += d; n++; }
      prev = cur;
    }
    return n ? sum / n : 0;
  };
  const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const frame = () => { st.render(st.t); st.t += FRAME; };
  const closed = [], open = [], without = [];
  for (let k = 0; k < 5; k++) closed.push(batch(frame));
  const item = openOn(st, { facts: ALL });
  if (!item) { performance.now = () => clock.t; st.done(); return { spec, error: 'NO FILE UNDER THE RAY' }; }
  ring.key({ key: 'ArrowRight' }, st.t);
  // The chosen file's card comes up: wait for the scene to be still, so the two kinds of batch are of the same frame.
  for (let i = 0; i < 300; i++) frame();
  // The same scene, the ring open, with the ring's two calls in the frame and with them left out, turn about.
  for (let k = 0; k < 5; k++) {
    st.without = false; open.push(batch(frame));
    st.without = true; without.push(batch(frame));
  }
  st.without = false;
  // The ring's two calls alone, one at a time: into whatever is bound, nothing else running. How many of them
  // left anything at all for the collector, and how much. (A mean cannot tell a call that allocates from
  // something else in the page allocating once in a while.)
  const w = Math.ceil(st.canvas.width / wb.fraction), h = Math.ceil(st.canvas.height / wb.fraction);
  gl.enable(gl.BLEND);
  const two = () => { layer.update(ring, wb.sim, false); layer.draw(w, h); };
  for (let i = 0; i < 2000; i++) two();
  const calls = 6000;
  const each = new Float64Array(calls);
  // What a reading of the heap costs HERE, read back to back with nothing between: taken off every call's figure.
  const quiet = new Float64Array(256);
  gc();
  for (let i = 0, prev = used(); i < quiet.length; i++) { const cur = used(); quiet[i] = cur - prev; prev = cur; }
  const reading = Float64Array.from(quiet).sort()[quiet.length >> 1];
  gc();
  for (let i = 0, prev = used(); i < calls; i++) { two(); const cur = used(); each[i] = cur - prev - reading; prev = cur; }
  let allocating = 0, most = 0;
  for (let i = 0; i < calls; i++) { if (each[i] > 0) allocating++; if (each[i] > most) most = each[i]; }
  const sorted = Float64Array.from(each).sort();
  const perCall = { calls, allocating, median: sorted[calls >> 1], p95: sorted[Math.floor(calls * 0.95)], p99: sorted[Math.floor(calls * 0.99)], most, reading };
  // And how long those two calls take, with the GPU waited for.
  const one = new Uint8Array(4);
  const times = [];
  for (let i = 0; i < 400; i++) { const a = realNow(); two(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); times.push(realNow() - a); }
  const cpu = [];
  for (let i = 0; i < 400; i++) { const a = realNow(); two(); cpu.push(realNow() - a); }
  performance.now = () => clock.t;
  const out = {
    spec, frames, instances: layer.instances, aimed: ring.aimed, sector: ringSectorOf(1, 0),
    closed: { median: median(closed), all: closed }, open: { median: median(open), all: open }, without: { median: median(without), all: without },
    perCall,
    aloneMs: quantiles(times), aloneCpuMs: quantiles(cpu)
  };
  st.done();
  return out;
}
