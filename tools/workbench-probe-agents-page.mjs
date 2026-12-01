/*
 * tools/workbench-probe-agents-page.mjs — the page-side half of tools/workbench-probe-agents.mjs.
 *
 * The agents' layer and the "since you left" layer (docs/14-WORKBENCH-IDEAS § 9, § 10, § 18) drawn
 * by the REAL renderer, in the probe's window that is never shown. Neither layer is mounted in
 * renderer.ts yet (that is the integrators' edit), so this page mounts them where they will go: it
 * wraps the orbit layer's `draw`, which the frame loop calls after the wall and before the pointer's
 * marks, and draws the two layers straight after it, into the same intensity target. Everything
 * else in the frame is the app's own: the globe, the world's tiles, the post pass, the blocks.
 *
 * WHAT IS REAL AND WHAT IS NOT. The MAP is this repo's own tree, walked read-only, each path in the
 * slot the atlas's own code gives it: every place an orb sits at and every file "since you left"
 * lights is a real path. The AGENTS, their names, their states and their waits are made here, for
 * the picture: there is no session behind them (this is a probe page; the app never shows these).
 *
 * Nothing here opens a camera, plays a sound, shows a window, or starts SkynetOS.
 */
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { AGENTS_VERSION } from '@shared/workbench-agents.js';
import { AGENT_ATLAS, ORB, RING, readAgentsReport } from '@shared/workbench-agents-view.js';
import { GLYPH_H, GLYPH_W } from '@shared/workbench-cards.js';
import { HALLMARK, HALLMARK_NAMES } from '@shared/workbench-hallmarks.js';
import { SINCE_VERSION } from '@shared/workbench-since.js';
import { readSinceReport } from '@shared/workbench-since-view.js';
import { AgentsLayer } from '../src/renderer/hologram/agents-layer.ts';
import { SinceLayer } from '../src/renderer/hologram/since-layer.ts';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { buildWorld } from './workbench-probe-world.mjs';

export { gpu } from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));
/** The wall clock the probe hands the layers: fixed, so a still made twice is the same still. */
const NOW = 1_800_000_000_000;

/* ────────────────────────── loading the map ────────────────────────── */

/** `files`: a directory walk of this repo ([{ path, mtime, dir }]). `extra`: real paths that are NOT put on the map. */
export function agentsLoad({ files, known, extra }) {
  const world = buildWorld(files, { ...known, full: true, focus: false });
  globalThis.__probeOffMap = extra ?? [];
  return { placed: world.placed, slots: world.slots, countries: world.countries.length, provinces: world.provinces };
}

/* ────────────────────────── staging: the real renderer, with the two layers mounted ────────────────────────── */

function stage(spec, options) {
  const st = staged({ ...spec, mood: spec.mood ?? 'idle', scene: { orbit: [], focus: null, queue: 0, sessions: [] }, select: false }, options);
  if (st.error) return st;
  const { r, wb, gl } = st;
  const world = globalThis.__probeWorld;
  const globe = r.orbits.globe;
  const agents = new AgentsLayer(gl);
  const since = new SinceLayer(gl, agents.sprites);
  agents.clock = () => NOW;
  agents.setSnapshot(world.snapshot);
  since.setSnapshot(world.snapshot);
  const frame = { width: 8, height: 8, pose: wb.pose, rot: new Float32Array(9), bands: [], rms: 0 };
  st.agents = agents; st.since = since; st.frameInfo = frame; st.globe = globe;
  st.layerMs = [];
  st.timeLayers = false;
  st.overlay = null;
  const one = new Uint8Array(4);
  const real = () => globalThis.__realNow();
  // WHERE THE LAYERS GO: after the orbit's cards, before the pointer's marks (renderer.ts, the intensity pass).
  const drawOrbits = r.orbits.draw.bind(r.orbits);
  r.orbits.draw = (w, h, bands, rms) => {
    drawOrbits(w, h, bands, rms);
    if (!globe.lastFrame) return;
    frame.width = w; frame.height = h; frame.pose = wb.pose; frame.rot = globe.lastFrame.rot; frame.bands = bands; frame.rms = rms;
    if (st.timeLayers === 'gpu') gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
    const a = st.timeLayers ? real() : 0;
    // The heap, read straight before and after the two layers' own calls: what THEY leave for the collector, and nothing else's.
    const heap = st.heap;
    const h0 = heap ? heap.used() : 0;
    agents.draw(frame, globe.orb.drive, wb.sim);
    since.draw(frame, globe.orb.drive, wb.sim);
    if (heap && heap.n < heap.deltas.length) heap.deltas[heap.n++] = heap.used() - h0;
    if (st.timeLayers === 'gpu') gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
    if (st.timeLayers) st.layerMs.push(real() - a);
    if (st.overlay) { agents.sprites.begin(); st.overlay(agents.sprites, w, h); agents.sprites.flush(frame, globe.orb.drive, agents.places.n, 1); }
  };
  st.run = (ms) => { for (let t = 0; t < ms; t += FRAME) st.frame(); };
  return st;
}

const done = (st) => { st.agents?.destroy(); st.since?.destroy(); st.r.destroy(); st.canvas.remove(); };

/** Every file on the map as the eye has it this frame: where on the canvas (NDC), and whether it is in front. */
function scout(st) {
  const { wb, globe } = st;
  const { g } = globalThis.__probeWorldInfo;
  const snap = globalThis.__probeWorld.snapshot;
  const pose = wb.pose, m = globe.lastFrame.rot, vp = pose.viewProj;
  return snap.entries.filter((e) => !e.dir).map((e) => {
    const ux = g.xyz[e.slot * 3] * pose.mirror, uy = g.xyz[e.slot * 3 + 1], uz = g.xyz[e.slot * 3 + 2];
    const wx = (m[0] * ux + m[3] * uy + m[6] * uz) * pose.sphere, wy = (m[1] * ux + m[4] * uy + m[7] * uz) * pose.sphere, wz = (m[2] * ux + m[5] * uy + m[8] * uz) * pose.sphere;
    const cw = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
    const front = cw > pose.near * 1.5;
    return { path: e.path, slot: e.slot, front, nx: front ? (vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12]) / cw : 0, ny: front ? (vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13]) / cw : 0, behind: cw < 0 ? -cw : 0 };
  });
}

/** The file on the map nearest a point of the canvas (NDC) that nobody has taken yet. */
function near(seen, nx, ny, taken) {
  let best = null, d = 9;
  for (const e of seen) {
    if (!e.front || taken.has(e.path)) continue;
    const dd = (e.nx - nx) ** 2 + (e.ny - ny) ** 2;
    if (dd < d) { d = dd; best = e; }
  }
  if (best) taken.add(best.path);
  return best;
}

/** Files behind him: the furthest behind first. */
function behind(seen, n, taken) {
  const out = seen.filter((e) => !e.front && !taken.has(e.path)).sort((a, b) => b.behind - a.behind).slice(0, n);
  for (const e of out) taken.add(e.path);
  return out;
}

const orb = (id, label, hallmark, state, source, at, extra = {}) => ({ id, label, hallmark, state, source, ...(at ? { at, atSince: NOW - 40_000 } : {}), ...extra });
const wait = (kind, tool, agoMs) => ({ since: NOW - agoMs, kind, ...(tool ? { tool } : {}) });

function setAgents(st, orbs, hooks = 'on') {
  const read = readAgentsReport({ v: AGENTS_VERSION, at: NOW, orbs, hooks });
  if (!read.ok) throw new Error(`THE PROBE'S OWN REPORT WAS REFUSED: ${read.reason}`);
  st.agents.setReport(read.report, st.wb.sim);
}

/* ────────────────────────── stills ────────────────────────── */

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0')}`, count }));
  return { colours: seen.size, off };
}

/** A region of the canvas, every device pixel a `scale` x `scale` block: [x, y, w, h, scale], y from the top. Nothing is resampled. */
function closeUp(canvas, px, [x, y, w, h, scale]) {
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

function capture(st, name, says, note) {
  const { canvas, gl, wb } = st;
  const px = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const out = { name, says, note: note ?? null, size: [canvas.width, canvas.height], enter: wb.sim.enter, ...census(px), agents: st.agents.stats(), since: st.since.stats(), url: canvas.toDataURL('image/png') };
  if (st.crop) {
    const [x, y, w, h] = st.crop;
    const box = [Math.max(0, Math.min(canvas.width - 8, x)), Math.max(0, Math.min(canvas.height - 8, y)), 0, 0, st.crop[4] ?? 3];
    box[2] = Math.max(8, Math.min(canvas.width - box[0], w)); box[3] = Math.max(8, Math.min(canvas.height - box[1], h));
    out.closeUp = closeUp(canvas, px, box);
  }
  return out;
}

/** Ask for a close-up of the next still, round orb `index` as the layer has it this frame: `w` x `h` device pixels, each drawn `scale` across. */
function cropOn(st, index, w, h, scale = 3, dx = 0, dy = 0) {
  const at = new Float64Array(2);
  st.frame();
  if (!st.agents.where(index, at)) return;
  const cx = (at[0] * 0.5 + 0.5) * st.canvas.width + dx, cy = (1 - (at[1] * 0.5 + 0.5)) * st.canvas.height + dy;
  st.crop = [Math.round(cx - w / 2), Math.round(cy - h / 2), w, h, scale];
}

/** A caption under each orb in view, for a still that has to explain itself: probe words, through the layers' own sprites. */
function captions(st, words) {
  st.overlay = (s, w, h) => {
    const k = Math.max(1, Math.round(Math.min(w, h) / 540));
    const at = new Float64Array(2);
    words.forEach((text, i) => {
      if (!text || !st.agents.where(i, at)) return;
      const x = Math.round((at[0] * 0.5 + 0.5) * w), y = Math.round((at[1] * 0.5 + 0.5) * h);
      const lines = text.split('\n');
      lines.forEach((line, n) => {
        s.screen(x - ((line.length * GLYPH_W * k) >> 1), y - (9 + (n + 1) * (GLYPH_H + 1)) * k);
        s.rect(-2 * k, -k, (line.length * GLYPH_W + 4) * k, (GLYPH_H + 1) * k, 2, 90, 100, 0, k);
        s.text(line, 0, 0, k, n === 0 ? 85 : 60, 100);
      });
    });
  };
}

function each(shots, spec, name, says, s, act) {
  const st = stage({ ...spec, ...s }, { manual: true });
  if (st.error) { shots.push({ name, error: st.error }); done(st); return; }
  try { const note = act(st); st.frame(); shots.push(capture(st, name, says, note)); }
  catch (err) { shots.push({ name, error: String(err?.stack ?? err) }); }
  done(st);
}

/** The agents' stills. `spec`: width, height, fraction, tag. */
export function agentShots(spec) {
  const shots = [];
  const tag = spec.tag;
  const wide = spec.width >= spec.height;

  each(shots, spec, `${tag}-01-hallmarks`, 'the sixteen hallmarks at each size they are drawn: two pixels a pixel (in its orb, as on the wall, and bare beside it), four and six (an orb where the wall is near); each under its name; through the layers\' own sprites and the real post pass', { state: 'inside' }, (st) => {
    st.overlay = (s, w, h) => {
      const k = Math.max(1, Math.round(Math.min(w, h) / 540));
      const A = AGENT_ATLAS;
      const perRow = wide ? 16 : 4;
      const groups = 16 / perRow;
      const colW = Math.floor((w - 40 * k) / perRow);
      const group = (ORB.size * 2 + 8) + (HALLMARK * 4 + 8) + (HALLMARK * 6 + 8) + 24;
      let y = h - 30 * k;
      s.screen(20 * k, y);
      s.rect(-8 * k, -(groups * group + 2) * k, w - 24 * k, (groups * group + 18) * k, 2, 92, 100, 0, k);
      s.text(wide ? 'HALLMARKS: SIXTEEN, ONE PER AGENT FOR GOOD. AT 2 (IN ITS ORB, AND BARE), AT 4, AT 6' : 'HALLMARKS: SIXTEEN. AT 2, AT 4, AT 6', 0, 0, k, 105, 100);
      for (let g = 0; g < groups; g++) {
        const mark = (c) => A.hallX + (g * perRow + c) * A.hallPitch;
        // At two: in its orb, as on the wall; and bare beside it.
        y -= (ORB.size * 2 + 8) * k;
        for (let c = 0; c < perRow; c++) {
          const u = 2 * k;
          s.screen(20 * k + c * colW, y);
          s.bitmap(0, 0, A.ringX + RING.disc * A.ringPitch, A.ringY, ORB.size, ORB.size, u, 5, 90, 100, 0);
          s.bitmap(0, 0, A.ringX + RING.open * A.ringPitch, A.ringY, ORB.size, ORB.size, u, 60, 0, 100, 0);
          s.bitmap(ORB.mark * u, ORB.mark * u, mark(c), A.hallY, HALLMARK, HALLMARK, u, 105, 0, 100, 0);
          s.bitmap((ORB.size + 2) * u, ORB.mark * u, mark(c), A.hallY, HALLMARK, HALLMARK, u, 105, 0, 100, 0);
        }
        for (const scale of [4, 6]) {
          y -= (HALLMARK * scale + 8) * k;
          for (let c = 0; c < perRow; c++) { s.screen(20 * k + c * colW, y); s.bitmap(0, 0, mark(c), A.hallY, HALLMARK, HALLMARK, scale * k, 105, 0, 100, 0); }
        }
        y -= 16 * k;
        for (let c = 0; c < perRow; c++) { s.screen(20 * k + c * colW, y); s.text(HALLMARK_NAMES[g * perRow + c], 0, 0, k, 70, 100); }
        y -= 8 * k;
      }
    };
  });

  each(shots, spec, `${tag}-02-every-state`, 'an orb in every state, known by a hook (upper row) and only from a transcript, seconds late (lower row, dotted): working, at rest, waiting, ended, not known', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const states = ['working', 'idle', 'waiting', 'ended', 'unknown'];
    const orbs = [], words = [];
    // Waiting first, as main sends them.
    const order = [2, 0, 1, 3, 4];
    for (const source of ['hook', 'transcript']) {
      for (const n of order) {
        // Working, at rest, waiting, ended, not known, left to right; in a narrow picture the waiting pair goes below, where its plate has room.
        const xs = wide ? [-0.8, -0.55, -0.3, 0.42, 0.72] : [-0.6, 0.1, -0.7, 0.55, -0.25];
        const ys = wide ? [0, 0, 0, 0, 0] : [0.25, 0.25, -0.35, 0.05, 0.05];
        const e = near(seen, xs[n], (source === 'hook' ? (wide ? 0.45 : 0.55) : (wide ? -0.35 : -0.05)) + ys[n] * (source === 'hook' ? 1 : 1) - (!wide && n === 2 && source === 'transcript' ? 0.3 : 0), taken);
        if (!e) continue;
        orbs.push(orb(`probe-${source}-${states[n]}`, `${source === 'hook' ? 'H' : 'T'}-${states[n]}`.toUpperCase(), orbs.length % 16, states[n], source, e.path, states[n] === 'waiting' ? { wait: wait('permission', 'Bash', 95_000), console: true } : {}));
        words.push(`${states[n] === 'idle' ? 'AT REST' : states[n] === 'unknown' ? 'NOT KNOWN' : states[n].toUpperCase()}\n${source === 'hook' ? 'HOOK' : 'TRANSCRIPT'}`);
      }
    }
    setAgents(st, orbs, 'partial');
    captions(st, words.map((w, i) => (orbs[i].state === 'waiting' ? '' : w)));
    st.run(1150);
    cropOn(st, 2, 620, 300, 3, 180, -40);
    return orbs.map((o) => `${o.state}/${o.source} at ${o.at}`).join('; ');
  });

  each(shots, spec, `${tag}-03-three-at-one-place`, 'three agents at one place, fanned out on one trunk; beside them six at another, in two rows; none lies on another', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const a = near(seen, wide ? -0.45 : -0.3, 0.4, taken), b = near(seen, wide ? 0.4 : 0.2, -0.45, taken);
    const orbs = [];
    ['working', 'idle', 'working'].forEach((state, n) => orbs.push(orb(`probe-three-${n}`, `THREE ${n + 1}`, n * 5, state, 'hook', a.path)));
    ['working', 'idle', 'idle', 'working', 'ended', 'unknown'].forEach((state, n) => orbs.push(orb(`probe-six-${n}`, `SIX ${n + 1}`, 3 + n * 2, state, n % 2 ? 'transcript' : 'hook', b.path)));
    setAgents(st, orbs, 'partial');
    st.run(900);
    cropOn(st, 0, 360, 220, 4, 0, -50);
    return `three at ${a.path}; six at ${b.path}`;
  });

  each(shots, spec, `${tag}-04-wait-in-view`, 'THE WAITING MARK, in view: brackets closed on the orb, the ? over it, and the plate: who, what for (permission, the tool\'s name), how long, and the one thing it leads to. Beside it a wait known only from a transcript: dotted, no ?, "about", "read late"', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const a = near(seen, wide ? -0.5 : -0.6, wide ? 0.35 : 0.5, taken), b = near(seen, wide ? 0.1 : -0.6, wide ? -0.4 : -0.3, taken), c = near(seen, wide ? 0.6 : 0.5, 0.6, taken), d = near(seen, wide ? -0.6 : 0.4, -0.65, taken);
    setAgents(st, [
      orb('probe-wait-hook', 'BUILDER', 7, 'waiting', 'hook', a.path, { wait: wait('permission', 'Bash', 125_000), console: true }),
      orb('probe-wait-late', 'REVIEWER', 2, 'waiting', 'transcript', b.path, { wait: wait('question', undefined, 48_000) }),
      orb('probe-working', 'TESTS', 12, 'working', 'hook', c.path, { console: true }),
      orb('probe-idle', 'DOCS', 9, 'idle', 'hook', d.path)
    ], 'partial');
    st.run(1150);
    cropOn(st, 0, 560, 240, 3, 180, -50);
    return `waiting at ${a.path} (hook, a tab in the console) and ${b.path} (transcript, no tab)`;
  });

  each(shots, spec, `${tag}-05-wait-behind`, 'THE WAITING MARK, behind him: the orb\'s place is on the wall at his back, so its mark stands at the edge of the view with an arrow along the shortest turn to it, and says what, how long and who', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const back = behind(seen, 1, taken)[0];
    const c = near(seen, -0.2, 0.2, taken), d = near(seen, 0.4, -0.3, taken);
    setAgents(st, [
      orb('probe-wait-behind', 'BUILDER', 7, 'waiting', 'hook', back.path, { wait: wait('permission', 'Edit', 4 * 60_000 + 12_000), console: true }),
      orb('probe-working', 'TESTS', 12, 'working', 'hook', c.path, { console: true }),
      orb('probe-idle', 'DOCS', 9, 'idle', 'transcript', d.path)
    ], 'partial');
    st.run(1150);
    return `waiting at ${back.path}, behind the eye`;
  });

  each(shots, spec, `${tag}-06-waits-all-round`, 'several waiting at once, none in view: a mark at the edge for each of the first four, each toward its own agent, none on another; the rest counted', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    // Out of view on every side: behind, and off each edge of the canvas.
    const off = seen.filter((e) => e.front && (Math.abs(e.nx) > 1.25 || Math.abs(e.ny) > 1.3));
    const pick = (test) => { const e = off.find((x) => test(x) && !taken.has(x.path)); if (e) taken.add(e.path); return e; };
    const places = [pick((e) => e.nx > 1.25 && Math.abs(e.ny) < 0.5), pick((e) => e.nx < -1.25 && Math.abs(e.ny) < 0.5), pick((e) => e.ny > 1.3), pick((e) => e.ny < -1.3), ...behind(seen, 2, taken)].filter(Boolean);
    const kinds = [['permission', 'Bash'], ['question'], ['input'], ['permission', 'Write'], ['permission', 'WebFetch'], ['unknown']];
    setAgents(st, places.map((e, n) => orb(`probe-round-${n}`, ['BUILDER', 'REVIEWER', 'TESTS', 'DOCS', 'RELEASE', 'SCOUT'][n], n * 3 + 1, 'waiting', n === 3 ? 'transcript' : 'hook', e.path, { wait: wait(kinds[n][0], kinds[n][1], (n + 1) * 37_000), console: n !== 1 })), 'partial');
    st.run(1150);
    return `${places.length} waiting, at ${places.map((e) => e.path.split('/').pop()).join(', ')}`;
  });

  each(shots, spec, `${tag}-07-travel`, 'an agent has touched a file somewhere else: its orb is on its way there along the wall, a trail of dashes behind it from where it set off; a second one has just arrived and its trail is being drawn in', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const a0 = near(seen, -0.6, -0.1, taken), a1 = near(seen, 0.55, 0.35, taken), b0 = near(seen, 0.7, -0.3, taken), b1 = near(seen, -0.3, -0.6, taken);
    setAgents(st, [orb('probe-far', 'BUILDER', 7, 'working', 'hook', a0.path), orb('probe-near', 'TESTS', 12, 'working', 'hook', b0.path)]);
    st.run(600);
    setAgents(st, [orb('probe-far', 'BUILDER', 7, 'working', 'hook', a0.path), orb('probe-near', 'TESTS', 12, 'working', 'hook', b1.path)]);
    st.run(2600);
    setAgents(st, [orb('probe-far', 'BUILDER', 7, 'working', 'hook', a1.path), orb('probe-near', 'TESTS', 12, 'working', 'hook', b1.path)]);
    st.run(1300);
    cropOn(st, 0, 640, 300, 3, -240, 30);
    return `BUILDER from ${a0.path} toward ${a1.path}; TESTS arrived at ${b1.path}`;
  });

  each(shots, spec, `${tag}-08-rank`, 'agents with no known place rest in the rank by the horizon, at the foot of the view under their own words; one of them is waiting. The rank is part of the view, not of the map', { state: 'inside' }, (st) => {
    st.run(200);
    const seen = scout(st), taken = new Set();
    const a = near(seen, 0.2, 0.2, taken);
    const offMap = globalThis.__probeOffMap[0];
    setAgents(st, [
      orb('probe-rank-wait', 'SCOUT', 4, 'waiting', 'hook', null, { wait: wait('input', undefined, 22_000), console: true }),
      orb('probe-placed', 'BUILDER', 7, 'working', 'hook', a.path),
      orb('probe-rank-1', 'REVIEWER', 2, 'working', 'hook', null),
      orb('probe-rank-2', undefined, 11, 'idle', 'transcript', null),
      orb('probe-rank-3', 'RELEASE', 14, 'idle', 'hook', offMap),
      orb('probe-rank-4', 'DOCS', 9, 'ended', 'hook', null),
      orb('probe-rank-5', undefined, 0, 'unknown', 'transcript', null)
    ], 'partial');
    st.run(1150);
    return `six in the rank (one of them last at ${offMap}, a real path that is not on the map), one on the wall`;
  });

  each(shots, spec, `${tag}-09-thirty-two`, 'thirty-two agents, the most a report carries: three waiting, most at places of their own, some sharing one, four in the rank', { state: 'inside' }, (st) => {
    st.run(200);
    setAgents(st, thirtyTwo(st), 'partial');
    st.run(1150);
    return '32 orbs';
  });

  return { shots };
}

/** Thirty-two agents over the view: three waiting (one behind him), a fan of three, four in the rank, the rest each at a place of its own. */
function thirtyTwo(st) {
  const seen = scout(st), taken = new Set();
  const back = behind(seen, 1, taken)[0];
  const orbs = [];
  const states = ['working', 'working', 'idle', 'working', 'idle', 'ended', 'unknown', 'idle'];
  orbs.push(orb('probe-32-wait-0', 'BUILDER', 7, 'waiting', 'hook', near(seen, -0.5, 0.3, taken).path, { wait: wait('permission', 'Bash', 125_000), console: true }));
  orbs.push(orb('probe-32-wait-1', 'REVIEWER', 2, 'waiting', 'transcript', near(seen, 0.2, -0.4, taken).path, { wait: wait('question', undefined, 48_000) }));
  orbs.push(orb('probe-32-wait-2', 'RELEASE', 14, 'waiting', 'hook', back.path, { wait: wait('permission', 'Edit', 252_000), console: true }));
  const shared = near(seen, 0.1, 0.5, taken);
  for (let n = 0; n < 3; n++) orbs.push(orb(`probe-32-fan-${n}`, `FAN ${n + 1}`, (n * 5 + 1) % 16, n === 1 ? 'idle' : 'working', 'hook', shared.path));
  for (let n = 0; n < 4; n++) orbs.push(orb(`probe-32-rank-${n}`, n === 1 ? undefined : `RANK ${n + 1}`, (n * 3 + 2) % 16, states[n + 2], n % 2 ? 'transcript' : 'hook', null));
  for (let n = 0; orbs.length < 32; n++) {
    const e = near(seen, ((n % 6) - 2.5) * 0.3, (Math.floor(n / 6) - 1.5) * 0.42 - 0.05, taken);
    if (!e) break;
    orbs.push(orb(`probe-32-${n}`, `AGENT ${n + 1}`, n % 16, states[n % states.length], n % 3 === 2 ? 'transcript' : 'hook', e.path));
  }
  return orbs;
}

/* ────────────────────────── "since you left" ────────────────────────── */

/** A report made of real paths on the map: `n` changed files round the view (and some behind), in an order of time. */
function sinceReport(st, n, opts = {}) {
  const seen = scout(st);
  const front = seen.filter((e) => e.front && Math.abs(e.nx) < 0.96 && Math.abs(e.ny) < 0.8).sort((a, b) => a.nx - b.nx || a.ny - b.ny);
  const rest = seen.filter((e) => !(e.front && Math.abs(e.nx) < 0.96 && Math.abs(e.ny) < 0.8));
  const pool = [];
  // Mostly in view, so the entry is seen; the last quarter wherever it falls.
  const step = Math.max(1, Math.floor(front.length / Math.max(1, Math.ceil(n * 0.75))));
  for (let i = 0; i < front.length && pool.length < Math.ceil(n * 0.75); i += step) pool.push(front[i]);
  for (let i = 0; i < rest.length && pool.length < n; i += Math.max(1, Math.floor(rest.length / Math.max(1, n - pool.length)))) pool.push(rest[i]);
  // Still short of what was asked: any file of the map not yet taken.
  if (pool.length < n) { const have = new Set(pool.map((e) => e.path)); for (const e of seen) { if (pool.length >= n) break; if (!have.has(e.path)) pool.push(e); } }
  const from = NOW - (opts.awayMs ?? (14 * 3600_000 + 2 * 60_000));
  const files = pool.slice(0, n).map((e, i) => {
    const disk = i % 5 === 3;
    return { path: e.path, who: disk ? ['you'] : i % 11 === 6 ? ['agent', 'you'] : ['agent'], sessions: disk ? [] : [`probe-s${i % 3}`], edits: 1 + (i % 4), lastAt: from + Math.round(((i + 1) / (n + 1)) * (NOW - from)), ...(i % 9 === 4 ? { created: true } : {}), ...(i % 17 === 8 ? { missing: true } : {}) };
  });
  const offMap = (opts.offMap ?? 0) ? globalThis.__probeOffMap.slice(0, opts.offMap).map((path, i) => ({ path, who: ['agent'], sessions: ['probe-s0'], edits: 1, lastAt: NOW - 1000 * (i + 1) })) : [];
  const all = [...files, ...offMap].sort((a, b) => b.lastAt - a.lastAt);
  const sessions = opts.sessions ?? [
    { id: 'probe-s0', label: 'BUILDER', state: 'waiting', turns: 7, files: 9, lastAt: NOW - 125_000 },
    { id: 'probe-s1', label: 'REVIEWER', state: 'running', turns: 3, files: 4, lastAt: NOW - 20_000 },
    { id: 'probe-s2', state: 'finished', turns: 12, files: 6, lastAt: NOW - 3 * 3600_000 }
  ];
  const yours = all.filter((f) => f.who.includes('you')).length;
  return {
    v: SINCE_VERSION, from, to: NOW, first: opts.first === true, files: all, sessions,
    totals: { files: opts.totalFiles ?? all.length, edits: all.reduce((a, f) => a + f.edits, 0), sessions: sessions.length, waiting: sessions.filter((s) => s.state === 'waiting').length, yours, created: all.filter((f) => f.created).length, missing: all.filter((f) => f.missing).length },
    truncated: opts.truncated === true, ...(opts.note ? { note: opts.note } : {})
  };
}

function setSince(st, raw) {
  const read = readSinceReport(raw);
  if (!read.ok) throw new Error(`THE PROBE'S OWN REPORT WAS REFUSED: ${read.reason}`);
  // West of Greenwich by eight hours, fixed: the still does not depend on where it was made.
  st.since.setReport(read.report, -480);
  return read.report;
}

export function sinceShots(spec) {
  const shots = [];
  const tag = spec.tag;
  const entryAt = (name, ms, says) => each(shots, spec, name, says, { state: 'inside' }, (st) => {
    st.run(200);
    const report = setSince(st, sinceReport(st, 48, { offMap: 3 }));
    st.frame();
    st.since.play(st.wb.sim);
    st.run(ms);
    return `${report.files.length} files, ${report.sessions.length} sessions; ${st.since.view.count} on the map, ${st.since.view.unplaced} with no place; ${Math.round(st.since.view.t)} ms into the entry, ${st.since.view.lit} lit`;
  });
  entryAt(`${tag}-01-entry-0s`, 0, 'THE ENTRY at 0 s: the words, all at once: since when, the session waiting on him by name FIRST, the totals, what has no place on the map. Nothing on the wall yet');
  entryAt(`${tag}-02-entry-2s`, 2150, 'THE ENTRY at 2 s: the places have begun to light, oldest change first, each with a ring; the legend has arrived under the words, made of the marks themselves');
  entryAt(`${tag}-03-entry-5s`, 5000, 'THE ENTRY at 5 s: half way through the changes: what has lit stays lit, a square round its tile and the tile glowing (solid: an agent wrote it; dotted: changed on disk, no agent; a plus at its corner: created; a saltire: missing)');
  entryAt(`${tag}-04-entry-10s`, 10_050, 'THE ENTRY at 10 s: the words have gone, and the glow with them; every changed place keeps its square until he has looked at it');

  each(shots, spec, `${tag}-05-nothing-changed`, 'nothing changed: it says so in one line and gets out of the way (gone after two and a half seconds)', { state: 'inside' }, (st) => {
    st.run(200);
    setSince(st, { v: SINCE_VERSION, from: NOW - 3 * 3600_000 - 240_000, to: NOW, first: false, files: [], sessions: [], totals: { files: 0, edits: 0, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 }, truncated: false });
    st.frame();
    st.since.play(st.wb.sim);
    st.run(600);
    return 'an empty report';
  });

  each(shots, spec, `${tag}-06-partial`, 'a partial report says so: the list was cut (312 files changed, 256 shown) and a source could not be read; both are on the plate, marked as what he should not miss', { state: 'inside' }, (st) => {
    st.run(200);
    const report = setSince(st, sinceReport(st, 256, { truncated: true, totalFiles: 312, note: 'two transcripts could not be read', awayMs: 9 * 86_400_000 }));
    if (report.files.length !== 256) throw new Error(`THE PROBE MEANT A FULL LIST OF 256 AND MADE ${report.files.length}`);
    st.frame();
    st.since.play(st.wb.sim);
    st.run(6000);
    return `${report.files.length} listed of ${report.totals.files}`;
  });

  each(shots, spec, `${tag}-07-skipped`, 'skipped: the frame after any input. The words are gone and every mark is simply there', { state: 'inside' }, (st) => {
    st.run(200);
    setSince(st, sinceReport(st, 48, { offMap: 3 }));
    st.frame();
    st.since.play(st.wb.sim);
    st.run(900);
    st.since.skip();
    return `skipped ${Math.round(st.since.view.t)} ms in`;
  });

  each(shots, spec, `${tag}-08-first-visit`, 'no earlier visit on record: it covers the last 24 hours and says so', { state: 'inside' }, (st) => {
    st.run(200);
    setSince(st, sinceReport(st, 20, { first: true, awayMs: 86_400_000, sessions: [{ id: 'probe-s1', label: 'REVIEWER', state: 'running', turns: 3, files: 4, lastAt: NOW - 20_000 }, { id: 'probe-s2', state: 'failed', turns: 2, files: 1, lastAt: NOW - 3600_000 }] }));
    st.frame();
    st.since.play(st.wb.sim);
    st.run(4000);
    return 'first: true';
  });

  return { shots };
}

/* ────────────────────────── the frame budget, and what a frame allocates ────────────────────────── */

/** Thirty-two orbs and a full report (256 files, the entry playing), or with `layers` false the same scene with both layers off. */
function load(st, spec) {
  st.run(200);
  setAgents(st, thirtyTwo(st), 'partial');
  // A FULL report: as many files as one may list, every one of them on the map.
  const full = setSince(st, sinceReport(st, 256));
  if (full.files.length !== 256 || st.since.view.count !== 256) throw new Error(`THE PROBE MEANT 256 CHANGED PLACES AND MADE ${st.since.view.count} OF ${full.files.length}`);
  st.frame();
  st.since.play(st.wb.sim);
  st.agents.enabled = spec.layers !== false;
  st.since.enabled = spec.layers !== false;
}

/** Orbs on the move as well: every half second two agents touch something else, so trails and travel are in the measure. */
function stir(st, n) {
  const view = st.agents.view;
  const orbs = [];
  for (let i = 0; i < view.count; i++) orbs.push({ ...view.orb(i) });
  const places = st.places ?? (st.places = scout(st).filter((e) => e.front && Math.abs(e.nx) < 0.9 && Math.abs(e.ny) < 0.8));
  for (const k of [10 + (n % 20), 12 + ((n * 7) % 18)]) if (orbs[k] && orbs[k].at) orbs[k].at = places[(n * 131 + k * 17) % places.length].path;
  setAgents(st, orbs, 'partial');
}

export function agentsBudget(spec) {
  const st = stage(spec, { manual: true, measure: spec.measure });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r } = st;
  load(st, spec);
  // Warm on the fake clock: every shader compiled, every path taken.
  for (let i = 0; i < 300; i++) { if (i % 30 === 0) stir(st, i / 30); st.frame(); }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  st.timeLayers = spec.measure ? 'gpu' : true;
  const rows = { sim: [], intensity: [], post: [], upscale: [], overlay: [], total: [] };
  for (let i = 0; i < spec.frames; i++) {
    // The entry is played again each time it ends, so the whole of it is in the measure.
    if (st.since.view.phase !== 'playing') st.since.play(st.wb.sim);
    if (i % 30 === 0) stir(st, 100 + i / 30);
    r.setSpeechLevels(levels(0.6, st.t / 16));
    r.renderFrame(st.t);
    st.t += FRAME;
    const p = r.stats().passes;
    for (const k of Object.keys(rows)) rows[k].push(p[k]);
  }
  // What one read-back costs with nothing drawn: the 'gpu' timing of the layers ends with one.
  const one = new Uint8Array(4);
  const rb = [];
  for (let i = 0; i < 60; i++) { const a = realNow(); st.gl.readPixels(0, 0, 1, 1, st.gl.RGBA, st.gl.UNSIGNED_BYTE, one); rb.push(realNow() - a); }
  performance.now = () => clock.t;
  const out = { spec, rendered: r.stats().rendered, layers: quantiles(st.layerMs), readback: quantiles(rb), agents: st.agents.stats(), since: st.since.stats(), tiles: r.world.stats().files };
  for (const k of Object.keys(rows)) out[k] = quantiles(rows[k]);
  done(st);
  return out;
}

/**
 * Bytes of heap a frame allocates, with the two layers on and with them off: the layers' own share
 * is the difference. Measured as tools/workbench-probe-combined-page.mjs measures it: the heap is
 * read after every frame, a frame across which it fell is one a scavenge landed in and is left out,
 * and the median of five batches is reported. `busy`: orbs travelling and the entry playing;
 * otherwise the steady state (orbs at rest, three of them waiting and counting, the entry over and
 * its 256 marks on the wall).
 */
export function agentsAlloc(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node (the probe gives its own window both)' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = stage(spec, { manual: true });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r } = st;
  load(st, { layers: true });
  // Warm, with everything happening: every path of the two layers has to have been optimised before a frame is counted
  // (until it is, V8's interpreter boxes every fraction it computes, whoever wrote the code).
  for (let i = 0; i < 3000; i++) {
    if (i % 40 === 0) stir(st, i / 40);
    if (st.since.view.phase !== 'playing' && i % 700 === 0) st.since.play(st.wb.sim);
    st.frame();
  }
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  r.setSpeechLevels(levels(0.6, 1));
  const frames = spec.frames ?? 600;
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((a, b) => a - b)[reads.length >> 1];
  // The same reading inside the frame, round the two layers' own calls.
  // Every frame's reading is kept (in an array made once) and worked out afterwards. A reading of the heap itself allocates:
  // what it allocates is the commonest reading of the batch (most frames the layers allocate nothing), and that is taken off.
  const inner = { used, n: 0, deltas: new Float64Array(frames) };
  const layers = { steady: [], busy: [], steadyFrames: [], busyFrames: [], steadyMax: [], busyMax: [] };
  const settle = (busy) => {
    const d = Array.from(inner.deltas.subarray(0, inner.n));
    const tally = new Map();
    for (const v of d) tally.set(v, (tally.get(v) ?? 0) + 1);
    let base = 0, most = 0;
    for (const [v, c] of tally) if (c > most) { most = c; base = v; }
    let sum = 0, n = 0, grew = 0, max = 0;
    // A frame across which the heap FELL is one a collection landed in: left out.
    for (const v of d) { if (v < base) continue; n++; sum += v - base; if (v > base) { grew++; if (v - base > max) max = v - base; } }
    (busy ? layers.busy : layers.steady).push(n ? sum / n : 0);
    (busy ? layers.busyFrames : layers.steadyFrames).push(grew);
    (busy ? layers.busyMax : layers.steadyMax).push(max);
  };
  const batch = (on, busy) => {
    st.agents.enabled = on; st.since.enabled = on;
    st.heap = null;
    if (!busy) { st.since.skip(); }
    for (let i = 0; i < 90; i++) { r.renderFrame(st.t); st.t += FRAME; }
    if (busy) { stir(st, 500 + ((st.t / 1000) | 0)); st.since.play(st.wb.sim); r.renderFrame(st.t); st.t += FRAME; }
    gc();
    let sum = 0, n = 0;
    let prev = used();
    for (let i = 0; i < frames; i++) {
      r.renderFrame(st.t);
      st.t += FRAME;
      const cur = used();
      const d = cur - prev - own;
      if (d >= 0) { sum += d; n++; }
      prev = cur;
    }
    if (on) {
      // Again, measured from inside: the two layers' calls alone.
      inner.n = 0;
      st.heap = inner;
      if (busy) { stir(st, 900 + ((st.t / 1000) | 0)); st.since.play(st.wb.sim); r.renderFrame(st.t); st.t += FRAME; }
      gc();
      for (let i = 0; i < frames; i++) { r.renderFrame(st.t); st.t += FRAME; }
      st.heap = null;
      settle(busy);
    }
    return n ? sum / n : 0;
  };
  const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const off = [], steady = [], busy = [];
  for (let k = 0; k < 5; k++) { off.push(batch(false, false)); steady.push(batch(true, false)); }
  // Busy: a batch is ten seconds of frames, the length of the entry, begun with two orbs setting off.
  for (let k = 0; k < 5; k++) busy.push(batch(true, true));
  performance.now = () => clock.t;
  const out = {
    spec, frames, off: { median: median(off), all: off }, steady: { median: median(steady), all: steady }, busy: { median: median(busy), all: busy },
    layersSteady: { median: median(layers.steady), all: layers.steady, frames: layers.steadyFrames, max: layers.steadyMax }, layersBusy: { median: median(layers.busy), all: layers.busy, frames: layers.busyFrames, max: layers.busyMax },
    agents: st.agents.stats(), since: st.since.stats()
  };
  done(st);
  return out;
}
