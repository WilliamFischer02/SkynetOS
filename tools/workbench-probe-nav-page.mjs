/*
 * tools/workbench-probe-nav-page.mjs — the page-side half of tools/workbench-probe-nav.mjs.
 *
 * Getting around the Workbench with the hand down (docs/14-WORKBENCH-IDEAS § 1, § 23), drawn by the
 * REAL renderer on a REAL map: this repo's own tree, walked read-only by the probe's main process and
 * claimed into the slot table by the code main's atlas store uses. No name here is invented: every
 * place that is brought is found by its spoken name against that map (workbench-nav.ts `matchPlace`),
 * through the same sentence path the app will use (workbench-sentences.ts), and a name that misses
 * fails the probe instead of being papered over.
 *
 * WHAT STANDS IN FOR THE INTEGRATION (the navigation layer is not wired into renderer.ts yet, and no
 * builder may edit that file):
 *   - `wire()` draws the layer where it belongs in the intensity pass by wrapping the orbit layer's
 *     `draw` on this page's own renderer: after the marks over the tiles, before the cards;
 *   - `turnBy()` is the one method the simulation still needs (`WorkbenchSim.turnBy`): the turn's
 *     step multiplied onto the arcball's orientation, exactly as a drag's is.
 * Both are a few lines, and both are spelt out for the integrator in the builder's report.
 *
 * Nothing here opens a camera, plays a sound, or shows a window.
 */
import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { stripPreamble } from '@shared/intent.js';
import { quatMulInto, quatNormalizeInto } from '@shared/workbench-camera.js';
import { createLatch, latchCaption, latchStep, latchSubject } from '@shared/workbench-latch.js';
import { NAV, NavTurn, initialNav, navDeed, navIndex, navReduce, placeAt, stationBroken, threadPoints, viewOf, viewRadius } from '@shared/workbench-nav.js';
import { sentenceToDeed } from '@shared/workbench-sentences.js';
import { NavLayer } from '../src/renderer/hologram/nav-layer.ts';
import { levels, quantiles, staged } from './workbench-probe-page.mjs';
import { buildWorld } from './workbench-probe-world.mjs';

export { gpu } from './workbench-probe-page.mjs';

const FRAME = 1000 / 60;
const clock = (globalThis.__probeClock ??= { t: 0, pending: null });
const PALETTE = new Set(HOLOGRAM_PALETTE.map((h) => parseInt(h.slice(1), 16)));
/** The simulation's offset of the arcball's orientation in its state (workbench-sim.ts `Q`), and its public name for it. */
const turnBy = (sim, dq) => {
  // WorkbenchSim.turnBy(dq), until it exists: `arcball = dq * arcball`, on the step being simulated.
  const s = sim.curr, o = sim.quatOffset;
  quatMulInto(dq, 0, s, o, s, o);
  quatNormalizeInto(s, o);
};

/* ────────────────────────── the map ────────────────────────── */

/** `files`: the directory walk ([{ path, mtime, dir }]); `known`: the roots countries are read from. */
export function navLoad({ files, known }) {
  const world = buildWorld(files, { ...known, focus: false });
  const snapshot = globalThis.__probeWorld.snapshot;
  globalThis.__navIndex = navIndex(snapshot);
  return { placed: world.placed, slots: world.slots, countries: world.countries.length, provinces: world.provinces, places: globalThis.__navIndex.places.length };
}

/* ────────────────────────── a renderer with the navigation layer in it ────────────────────────── */

/**
 * A staged renderer, inside, with the navigation layer drawn in its intensity pass and driven as the
 * integration will drive it: a sentence is parsed and bound (`say`), a navigation deed is reduced and
 * its turn flown (`frame`), the latch is fed the voice pipeline's events (`wake`, `heard`, `done`).
 */
function wire(spec, options) {
  const st = staged({ ...spec, state: 'inside', mood: spec.mood ?? 'idle', scene: { orbit: [], focus: null, queue: 0, sessions: [] }, select: false }, options);
  if (st.error) return st;
  const { r, wb, gl } = st;
  const index = globalThis.__navIndex;
  const globe = r.orbits.globe;
  const nav = new NavLayer(gl);
  const turn = new NavTurn();
  nav.setTurn(turn);
  const latch = createLatch();
  const frame = { width: 8, height: 8, pose: wb.pose, quat: globe.orientation, bands: [], rms: 0, orb: globe.orb.drive, now: 0 };
  const points = new Float32Array(3 * (NAV.threadMax + 2));
  st.nav = nav;
  st.turn = turn;
  st.latch = latch;
  st.state = navReduce(initialNav(), { type: 'enter' }).state;
  st.log = [];
  st.navOn = true;

  // WHERE IT IS DRAWN: after the marks over the tiles, before the cards (a card is in front of the wall).
  const drawCards = r.orbits.draw.bind(r.orbits);
  r.orbits.draw = (w, h, bands, rms) => {
    if (st.navOn) {
      frame.width = w; frame.height = h; frame.pose = wb.pose; frame.quat = globe.orientation; frame.bands = bands; frame.rms = rms; frame.orb = globe.orb.drive; frame.now = st.t;
      nav.draw(frame);
    }
    drawCards(w, h, bands, rms);
  };

  const view = (path = null) => viewOf(globe.orientation, 0, wb.pose.mirror, wb.pose.inside, wb.sim.radiusTarget, path);
  const refresh = () => {
    nav.setThread(points, threadPoints(st.state, points), st.state.threadOn);
    nav.setStations(st.state.stations, st.state.stations.map((s) => stationBroken(s, st.index ?? index)));
  };
  const reduce = (step) => {
    if (!step) return null;
    st.state = step.state;
    if (step.turn) {
      turn.begin(step.turn, globe.orientation, 0, false);
      const factor = viewRadius(step.turn) / wb.sim.radiusTarget;
      if (Math.abs(factor - 1) > 1e-6) wb.act({ kind: 'expand', factor, t: st.t });
    }
    refresh();
    return step;
  };
  refresh();

  let steps = wb.sim.steps;
  /** One frame: the turn's step onto the arcball, the layer's clock, the picture. */
  st.go = () => {
    const ran = wb.sim.steps - steps;
    steps = wb.sim.steps;
    const was = turn.active;
    turn.reg[0] = ran * wb.sim.stepMs;
    if (turn.stepR(globe.orientation, 0, wb.sim.grabbed)) turnBy(wb.sim, turn.dq);
    if (was && !turn.active) reduce(navReduce(st.state, { type: 'ended', how: turn.ended }));
    latchStep(latch, { type: 'tick', t: st.t });
    nav.update(ran, false);
    st.frame();
  };
  st.run = (ms) => { for (let t = 0; t < ms; t += FRAME) st.go(); };
  /** Fly the turn in flight until it has ended (or `share` of the way), then let the picture settle a few frames. */
  st.fly = (share = 1) => {
    let guard = 0;
    while (turn.active && turn.progress < share && guard++ < 600) st.go();
    if (share >= 1) for (let i = 0; i < 6; i++) st.go();
  };

  /** A sentence, as heard: parsed, bound against the map, the latch and nothing else, and (a navigation deed) carried out. */
  st.say = (heard, by = 'voice', act = true) => {
    const selected = wb.readout().selected;
    const world = {
      by, latch: latchSubject(latch), selected: selected ? { kind: 'place', path: selected.path, name: selected.name } : null, index: st.index ?? index,
      // No sessions in a probe: there is no main. The report is "not read", and sentences about agents say so.
      agents: null
    };
    const answer = sentenceToDeed(stripPreamble(heard), heard, world);
    const entry = { heard, caption: latchCaption(latch), answer: answer ? { kind: answer.kind, say: answer.say, ...(answer.kind === 'deed' ? { deed: answer.deed } : {}) } : null };
    if (answer?.kind === 'deed' && !act) entry.did = 'RECORDED ONLY: not carried out';
    else if (answer?.kind === 'deed') {
      const step = reduce(navDeed(st.state, answer.deed, { view: view(), index: st.index ?? index, mirror: wb.pose.mirror, inside: wb.pose.inside, at: 1_700_000_000_000 + Math.round(st.t) }));
      if (step) { entry.did = step.refused ? `REFUSED: ${step.refused}` : step.say ?? 'done'; entry.angleDeg = step.turn ? Math.round(turn.leftDeg) : 0; }
      else entry.did = 'NOT NAVIGATION: main performs it (not in this probe)';
    }
    st.log.push(entry);
    return entry;
  };

  /** The wake word, now: whatever the ray is on is latched (the mouse's ray latches as a hand's does). */
  st.wake = () => {
    const ro = wb.readout();
    const under = ro.hover ? { kind: 'place', path: ro.hover.path, name: ro.hover.name } : null;
    const selected = ro.selected ? { kind: 'place', path: ro.selected.path, name: ro.selected.name } : null;
    latchStep(latch, { type: 'wake', t: st.t, under, selected });
    const place = under ? placeAt(st.index ?? index, under.path) : null;
    nav.setLatch(latch, place ? [place.x, place.y, place.z] : null);
    return { under: under?.path ?? null, caption: latchCaption(latch) };
  };
  st.heard = (text) => latchStep(latch, { type: 'heard', t: st.t, text });
  st.done = () => latchStep(latch, { type: 'done', t: st.t });
  return st;
}

const done = (st) => { st.nav?.dispose(); st.r.destroy(); st.canvas.remove(); };

function census(px) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) { const c = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1); }
  const off = [...seen.entries()].filter(([c]) => !PALETTE.has(c)).map(([c, count]) => ({ hex: `#${c.toString(16).padStart(6, '0')}`, count }));
  return { colours: seen.size, off };
}

/** `px` (bottom-up RGBA) as a PNG data URL, `scale` device pixels a pixel; `region` is [x, y, w, h] from the top-left, or the whole canvas. */
function png(px, width, height, region = [0, 0, width, height], scale = 1) {
  const [x, y, w, h] = region;
  const out = document.createElement('canvas');
  out.width = w * scale;
  out.height = h * scale;
  const ctx = out.getContext('2d');
  const image = ctx.createImageData(out.width, out.height);
  for (let oy = 0; oy < out.height; oy++) {
    const sy = height - 1 - (y + Math.floor(oy / scale));
    for (let ox = 0; ox < out.width; ox++) {
      const from = (sy * width + x + Math.floor(ox / scale)) * 4, to = (oy * out.width + ox) * 4;
      image.data[to] = px[from]; image.data[to + 1] = px[from + 1]; image.data[to + 2] = px[from + 2]; image.data[to + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out.toDataURL('image/png');
}

/**
 * The still, and beside it what the navigation layer ADDED to it: the same frame drawn again without
 * the layer (no time passes between the two, and they share a dither phase), and every pixel that
 * differs kept in its own colour on the palette's ground. So the layer's own pixels can be looked at,
 * and counted, apart from a busy wall.
 */
function capture(st, name, says) {
  const { canvas, gl, wb, r } = st;
  const at = st.t - FRAME;
  const read = () => { const px = new Uint8Array(canvas.width * canvas.height * 4); gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  clock.t = at;
  // The dither's phase changes every second frame: the pair is drawn inside one phase.
  if (r.stats().frames % 2 === 1) r.renderFrame(at);
  st.navOn = false;
  r.renderFrame(at);
  const bare = read();
  st.navOn = true;
  r.renderFrame(at);
  const px = read();
  const ground = parseInt(HOLOGRAM_PALETTE[0].slice(1), 16);
  const only = new Uint8Array(px.length);
  let added = 0, minX = canvas.width, maxX = 0, minY = canvas.height, maxY = 0;
  for (let i = 0; i < px.length; i += 4) {
    const differs = px[i] !== bare[i] || px[i + 1] !== bare[i + 1] || px[i + 2] !== bare[i + 2];
    only[i] = differs ? px[i] : (ground >> 16) & 255; only[i + 1] = differs ? px[i + 1] : (ground >> 8) & 255; only[i + 2] = differs ? px[i + 2] : ground & 255; only[i + 3] = 255;
    if (!differs) continue;
    added++;
    const x = (i / 4) % canvas.width, y = canvas.height - 1 - Math.floor(i / 4 / canvas.width);
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  // A close look at the middle of the view, every device pixel three.
  const cw = Math.min(canvas.width, 640), ch = Math.min(canvas.height, 360);
  const middle = [Math.floor((canvas.width - cw) / 2), Math.floor((canvas.height - ch) / 2), cw, ch];
  const ro = wb.readout();
  return {
    name, says, size: [canvas.width, canvas.height], ...census(px), url: canvas.toDataURL('image/png'), layerUrl: png(only, canvas.width, canvas.height), layerOff: census(only).off,
    closeUrl: png(px, canvas.width, canvas.height, middle, 3), added, addedBox: added ? [minX, minY, maxX, maxY] : null,
    segments: st.nav.segments, threadOnPicture: st.nav.onPicture,
    thread: st.state.thread.length, here: st.state.here?.path ?? null, going: st.state.going?.path ?? null,
    stations: st.state.stations.map((s, i) => (s ? `${i + 1}${stationBroken(s, st.index ?? globalThis.__navIndex) ? ' BROKEN' : ''}` : null)).filter(Boolean),
    latch: { phase: st.latch.phase, caption: latchCaption(st.latch) }, turn: { active: st.turn.active, ended: st.turn.ended, leftDeg: Math.round(st.turn.leftDeg) },
    hover: ro.hover?.path ?? null, log: st.log.slice()
  };
}

/** Sweep the ray over the view until it is on a file; the ray is left there. Returns its NDC point, or null. */
function findFile(st, avoid = null) {
  const { wb } = st;
  for (let ring = 1; ring <= 12; ring++) {
    for (let k = 0; k < ring * 8; k++) {
      const a = (k / (ring * 8)) * Math.PI * 2;
      const x = Math.cos(a) * ring * 0.05, y = Math.sin(a) * ring * 0.07;
      wb.act({ kind: 'point', x, y, t: st.t });
      const hover = wb.readout().hover;
      if (hover && hover.path !== avoid) return [x, y];
    }
  }
  return null;
}

/* ────────────────────────── stills ────────────────────────── */

/**
 * `spec.places`: spoken names, each of which must be ONE real place on the map (a miss or a question
 * is reported and fails the probe). `spec.asks`: sentences whose honest answers are recorded (an
 * ambiguity, a miss) without being acted on.
 */
export function navShots(spec) {
  const shots = [];
  const problems = [];
  const each = (name, says, s, act) => {
    const st = wire({ ...spec, ...s }, { manual: true });
    if (st.error) { shots.push({ name, error: st.error }); done(st); return; }
    try { const note = act(st); st.go(); shots.push({ ...capture(st, name, says), note: note ?? null }); }
    catch (err) { shots.push({ name, error: String(err?.stack ?? err) }); }
    done(st);
  };
  /** Bring a place by its spoken name, and fly there. A name that is not one place is a problem, said. */
  const bring = (st, spoken) => {
    const entry = st.say(`Jarvis, bring me ${spoken}`);
    if (entry.answer?.kind !== 'deed') { problems.push(`"${spoken}": ${entry.answer?.say ?? 'not a sentence'}`); return false; }
    st.fly();
    return true;
  };
  const tag = spec.tag;
  const [a, b, c, d] = spec.places;

  each(`${tag}-1-thread`, 'three places brought by name, one after another: the thread runs back along the wall through each, dashed 4 on and 3 off, a square at each place; the newest leg is the brightest', {}, (st) => {
    bring(st, a); bring(st, b); bring(st, c);
    st.run(400);
    // What a name that is not one place gets: recorded, never acted on.
    for (const ask of spec.asks ?? []) st.say(ask, 'voice', false);
    return `thread of ${st.state.thread.length} places back from ${st.state.here?.path}`;
  });

  each(`${tag}-2-bring-in-flight`, 'a bring in flight, a third of the way: the dashed way to go runs along the wall from the middle of the view toward the destination, which wears a target', {}, (st) => {
    bring(st, a); bring(st, b);
    const entry = st.say(`Jarvis, go to ${d}`);
    if (entry.answer?.kind !== 'deed') { problems.push(`"${d}": ${entry.answer?.say}`); return 'NO TURN'; }
    st.fly(0.34);
    return `turning to ${st.state.going?.path}: ${Math.round(st.turn.leftDeg)} degrees to go of ${entry.angleDeg}`;
  });

  each(`${tag}-3-bring-arrived`, 'the same bring, arrived: the target at its brightest for two steps, the thread one leg longer', {}, (st) => {
    bring(st, a); bring(st, b);
    st.say(`Jarvis, go to ${d}`);
    let guard = 0;
    while (st.turn.active && guard++ < 600) st.go();
    return `arrived at ${st.state.here?.path}`;
  });

  each(`${tag}-4-latch`, 'the wake word with the ray on a file: brackets round it at once, its name at the head of the caption. The ray has since moved to another file and the latch has not', {}, (st) => {
    bring(st, a);
    const at = findFile(st);
    if (!at) { problems.push('no file under the ray for the latch'); return 'NO FILE UNDER THE RAY'; }
    st.go();
    const woke = st.wake();
    // The hand drops and the ray wanders: another file, well away.
    st.wb.act({ kind: 'point', x: -at[0] - 0.25, y: -at[1] + 0.2, t: st.t });
    findFile(st, woke.under);
    st.run(300);
    st.heard('Jarvis, open it.');
    const said = st.say('Jarvis, open it.');
    const what = st.say('what is this');
    return `latched ${woke.under} ${woke.caption}; "open it" is ${JSON.stringify(said.answer?.deed ?? said.answer?.say)}; "what is this": ${what.answer?.say}; the ray is now on ${st.wb.readout().hover?.path ?? 'nothing'}`;
  });

  each(`${tag}-5-latch-fading`, 'the same latch, the sentence dealt with: the brackets two brightness steps down, on their way out', {}, (st) => {
    bring(st, a);
    const at = findFile(st);
    if (!at) return 'NO FILE UNDER THE RAY';
    st.go();
    st.wake();
    st.heard('Jarvis, what is this');
    st.run(200);
    st.done();
    // A step and a half of a twelfth of a second later.
    st.run(125);
    return `latch ${st.latch.phase} (${st.latch.end})`;
  });

  each(`${tag}-6-stations`, 'three stations saved by voice at three views and one gone back to: each a diamond with its number where its view looks; station 2 was made for a file the map no longer holds and is drawn dotted', {}, (st) => {
    bring(st, a); st.say('save station one');
    bring(st, b); st.say('save station two');
    bring(st, c); st.say('Jarvis, save this as station three');
    // Station two's file leaves the map (as when a slot is given up): the station stays, broken.
    const gone = st.state.stations[1]?.path;
    const snapshot = globalThis.__probeWorld.snapshot;
    st.index = navIndex({ ...snapshot, entries: snapshot.entries.filter((e) => e.path !== gone) });
    st.say('station four');
    st.say('station nine');
    const back = st.say('Jarvis, station one');
    st.fly();
    st.run(1200);
    return `station one: ${back.did}; station two's place ${gone} is off the map`;
  });

  each(`${tag}-7-back`, 'BACK, twice: the thread gives up its two newest places and he is where he was two places ago', {}, (st) => {
    bring(st, a); bring(st, b); bring(st, c);
    st.say('go back'); st.fly();
    st.say('Jarvis, back'); st.fly();
    st.run(1200);
    return `back at ${st.state.here?.path}; ${st.state.thread.length} places left on the thread`;
  });

  each(`${tag}-8-speaking`, 'the same thread while JARVIS speaks loudly: the wall bulges with his voice and the thread stays on it', { mood: 'speaking', loud: true }, (st) => {
    bring(st, a); bring(st, b); bring(st, c);
    for (let i = 0; i < 40; i++) { st.r.setSpeechLevels(levels(1, st.t / 16)); st.go(); }
    return 'speech levels at full';
  });

  return { shots, problems };
}

/* ────────────────────────── what it costs ────────────────────────── */

/** A scene with everything the layer draws at once: a thread of several legs, three stations, a latch held, a turn in flight. */
function busy(spec, options) {
  const st = wire(spec, options);
  if (st.error) return st;
  for (const spoken of spec.places.slice(0, 3)) { const e = st.say(`bring me ${spoken}`); if (e.answer?.kind === 'deed') st.fly(); }
  st.say('save station one');
  // A latch held for the whole of the measuring: the sentence has arrived and is being dealt with.
  if (findFile(st)) { st.go(); st.wake(); st.heard('Jarvis, what is this'); }
  st.say(`bring me ${spec.places[0]}`); st.fly(); st.say('save station two');
  st.say(`bring me ${spec.places[1]}`); st.fly(); st.say('save station three');
  // A turn kept in flight for the measuring: asked again whenever it arrives.
  st.keepTurning = () => {
    if (st.turn.active) return;
    st.say(`bring me ${spec.places[(st.turns = (st.turns ?? 0) + 1) % spec.places.length]}`);
  };
  return st;
}

/**
 * The layer's cost, three ways: the whole frame with it and without it (GPU waited for, pass by pass);
 * the layer's own draw alone, in batches so the page's 0.1 ms clock can see it; and what it drew.
 */
export function navBudget(spec) {
  const st = busy(spec, { manual: true, measure: true });
  if (st.error) { done(st); return { spec, error: st.error }; }
  const { r, gl } = st;
  st.run(1500);
  const realNow = globalThis.__realNow;
  performance.now = realNow;
  const measure = (on) => {
    st.navOn = on;
    const rows = { intensity: [], total: [] };
    const drawn = [];
    for (let i = 0; i < 60; i++) { st.keepTurning(); st.go(); }
    for (let i = 0; i < spec.frames; i++) {
      st.keepTurning();
      st.go();
      const p = r.stats().passes;
      rows.intensity.push(p.intensity); rows.total.push(p.total);
      drawn.push(st.nav.segments);
    }
    return { intensity: quantiles(rows.intensity), total: quantiles(rows.total), segments: quantiles(drawn) };
  };
  const withLayer = measure(true);
  const without = measure(false);
  // The layer alone: its own draw, twenty times, then the GPU waited for once. Into the intensity target's size, on the canvas.
  st.navOn = true;
  st.keepTurning();
  st.go();
  const globe = r.orbits.globe;
  const rendered = r.stats().rendered;
  const frame = { width: rendered.w, height: rendered.h, pose: st.wb.pose, quat: globe.orientation, bands: [0.1, 0.4, 0.8, 0.6, 0.3, 0.2, 0.1, 0], rms: 0.4, orb: globe.orb.drive, now: st.t };
  const one = new Uint8Array(4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, rendered.w, rendered.h);
  const alone = [], cpu = [];
  const BATCH = 20;
  for (let k = 0; k < 80; k++) {
    const t0 = realNow();
    for (let i = 0; i < BATCH; i++) { st.nav.update(2, false); st.nav.draw(frame); }
    const t1 = realNow();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
    const t2 = realNow();
    cpu.push((t1 - t0) / BATCH);
    alone.push((t2 - t0) / BATCH);
  }
  performance.now = () => clock.t;
  const out = { spec, rendered, withLayer, without, alone: quantiles(alone.slice(10)), cpu: quantiles(cpu.slice(10)), segments: st.nav.segments, thread: st.state.thread.length, stations: st.state.stations.filter(Boolean).length, latch: st.latch.phase };
  done(st);
  return out;
}

/**
 * Bytes of heap a frame of the layer leaves, measured as the engine's rules are tested: the heap read
 * after every frame, a collection first, frames across which it fell left out, the median of several
 * batches. The layer's own frame (`update`, the turn's step, `draw`) and nothing else in the loop.
 * Needs --expose-gc and node:v8 (the probe gives its own window both).
 *
 * Three figures, because one would hide something:
 *   `steady`   the layer drawing everything it can, no turn in flight: the state it is in for all but
 *              the half second after a bring;
 *   `turning`  the same with a turn in flight on most frames, once V8 has compiled the turn's step
 *              (it is one small call a frame, and takes V8 tens of thousands of them to get to);
 *   `cold`     the same before that: what a turn costs the first times it is flown. V8's lower tiers
 *              box every fraction, whatever the code does, so this one is not nothing.
 */
export function navAlloc(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { spec, error: 'needs --js-flags=--expose-gc and a window with Node' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = busy(spec, { manual: true });
  if (st.error) { done(st); return { spec, error: st.error }; }
  st.run(1500);
  st.keepTurning();
  st.go();
  const { r, gl } = st;
  const globe = r.orbits.globe;
  const rendered = r.stats().rendered;
  const frame = { width: rendered.w, height: rendered.h, pose: st.wb.pose, quat: globe.orientation, bands: [0.1, 0.4, 0.8, 0.6, 0.3, 0.2, 0.1, 0], rms: 0.4, orb: globe.orb.drive, now: st.t };
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, rendered.w, rendered.h);
  const turn = st.turn, nav = st.nav, sim = st.wb.sim;
  const q = new Float64Array([globe.orientation[0], globe.orientation[1], globe.orientation[2], globe.orientation[3]]);
  frame.quat = q;
  // Two saved views to turn between, so that a turn is in flight on nearly every counted frame.
  const views = st.state.stations.filter(Boolean);
  let flights = 0, inFlight = 0, counted = 0;
  // The layer's own frame: the turn's step applied to an orientation of its own, the march, the draw.
  const body = () => {
    // Arrived and its mark gone: the next turn is asked for (an event; it leaves nothing behind either).
    if (!turn.marked && views.length > 1) turn.begin(views[flights++ % views.length], q, 0, false);
    turn.reg[0] = 2 * sim.stepMs;
    if (turn.stepR(q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); }
    nav.update(2, false);
    nav.draw(frame);
    if (turn.active) inFlight++;
    counted++;
  };
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((x, y) => x - y)[reads.length >> 1];
  const batch = (frames) => {
    for (let i = 0; i < 600; i++) body();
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
  const frames = spec.frames ?? 600;
  const median = (xs) => [...xs].sort((x, y) => x - y)[xs.length >> 1];
  const figure = (run, n = 7) => { const batches = []; for (let k = 0; k < n; k++) batches.push(run(frames)); return { median: median(batches), batches }; };
  // No turn in flight: the layer's frame as it is nearly always. (The turn's step still runs: it is asked every frame.)
  const rest = () => { turn.reg[0] = 2 * sim.stepMs; turn.stepR(q, 0, false); nav.update(2, false); nav.draw(frame); };
  const restBatch = (count) => {
    for (let i = 0; i < 600; i++) rest();
    gc();
    let sum = 0, n = 0, prev = used();
    for (let i = 0; i < count; i++) { rest(); const cur = used(); const d = cur - prev - own; if (d >= 0) { sum += d; n++; } prev = cur; }
    return n ? sum / n : 0;
  };
  turn.cancel();
  for (let i = 0; i < 4000; i++) rest();
  const steady = figure(restBatch);
  const steadySegments = nav.segments;
  // Turning, cold: the first few thousand frames with a turn in flight.
  for (let i = 0; i < 1200; i++) body();
  const cold = figure(batch, 3);
  const coldShare = counted ? inFlight / counted : 0;
  // Turning, once V8 has it.
  for (let i = 0; i < (spec.warm ?? 60000); i++) body();
  inFlight = 0; counted = 0;
  const turning = figure(batch);
  const out = {
    spec, frames, steady: steady.median, steadyBatches: steady.batches, steadySegments, turning: turning.median, turningBatches: turning.batches, cold: cold.median, coldBatches: cold.batches,
    coldShareInFlight: coldShare, segments: nav.segments, turns: flights, shareInFlight: counted ? inFlight / counted : 0, readingItself: own
  };
  done(st);
  return out;
}

/** For looking into `navAlloc` when it fails: the same scene, one part of the layer's frame at a time. Not run by default (`--alloc-parts`). */
export function navAllocParts(spec) {
  const gc = globalThis.gc;
  let v8 = null;
  try { v8 = globalThis.require?.('node:v8') ?? null; } catch { v8 = null; }
  if (typeof gc !== 'function' || !v8) return { error: 'needs --js-flags=--expose-gc and a window with Node' };
  const used = () => v8.getHeapStatistics().used_heap_size;
  const st = busy(spec, { manual: true });
  if (st.error) { done(st); return { error: st.error }; }
  st.run(1500);
  st.go();
  const { r, gl } = st;
  const globe = r.orbits.globe;
  const rendered = r.stats().rendered;
  const q = new Float64Array([globe.orientation[0], globe.orientation[1], globe.orientation[2], globe.orientation[3]]);
  const frame = { width: rendered.w, height: rendered.h, pose: st.wb.pose, quat: q, bands: [0.1, 0.4, 0.8, 0.6, 0.3, 0.2, 0.1, 0], rms: 0.4, orb: globe.orb.drive, now: st.t };
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, rendered.w, rendered.h);
  const turn = st.turn, nav = st.nav, sim = st.wb.sim;
  const views = st.state.stations.filter(Boolean);
  let flights = 0;
  const reads = [];
  gc();
  for (let i = 0, prev = used(); i < 32; i++) { const cur = used(); reads.push(cur - prev); prev = cur; }
  const own = [...reads].sort((x, y) => x - y)[reads.length >> 1];
  const measure = (body, frames = 600) => {
    for (let i = 0; i < 6000; i++) body();
    const batches = [];
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < 300; i++) body();
      gc();
      let sum = 0, n = 0, prev = used();
      for (let i = 0; i < frames; i++) { body(); const cur = used(); const d = cur - prev - own; if (d >= 0) { sum += d; n++; } prev = cur; }
      batches.push(n ? sum / n : 0);
    }
    return +[...batches].sort((x, y) => x - y)[2].toFixed(1);
  };
  const out = { own };
  out.nothing = measure(() => {});
  out.turnStepOnly = measure(() => { if (!turn.marked && views.length > 1) turn.begin(views[flights++ % views.length], q, 0, false); turn.reg[0] = 2 * sim.stepMs; if (turn.stepR(q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); } });
  // The step alone (the orientation is not turned, so it is in flight on every frame), then the two library calls that apply it, alone.
  turn.begin(views[0], q, 0, false);
  out.stepInFlightOnly = measure(() => { turn.reg[0] = 2 * sim.stepMs; turn.stepR(q, 0, false); });
  out.stepInFlight = turn.active;
  const spin = new Float64Array([0, Math.sin(0.002), 0, Math.cos(0.002)]);
  out.mulAndNormalizeOnly = measure(() => { quatMulInto(spin, 0, q, 0, q, 0); quatNormalizeInto(q, 0); });
  out.beginEveryFrame = measure(() => { turn.begin(views[flights++ % views.length], q, 0, false); });
  out.markedOnly = measure(() => { if (turn.marked) flights++; });
  let n = 0;
  out.beginEvery100AndStep = measure(() => { if (n++ % 100 === 0) turn.begin(views[flights++ % views.length], q, 0, false); turn.reg[0] = 2 * sim.stepMs; turn.stepR(q, 0, false); });
  out.flyAndArrive = measure(() => {
    if (!turn.active) turn.begin(views[flights++ % views.length], q, 0, false);
    turn.reg[0] = 2 * sim.stepMs;
    if (turn.stepR(q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); }
  });
  out.flyArriveAndRest = measure(() => {
    if (!turn.marked) turn.begin(views[flights++ % views.length], q, 0, false);
    turn.reg[0] = 2 * sim.stepMs;
    if (turn.stepR(q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); }
  });
  out.update = measure(() => { nav.update(2, false); });
  nav.enabled = false;
  out.drawDisabled = measure(() => { nav.draw(frame); });
  nav.enabled = true;
  out.drawAll = measure(() => { nav.draw(frame); });
  out.segments = nav.segments;
  nav.setTurn(null);
  out.drawNoTurn = measure(() => { nav.draw(frame); });
  nav.setLatch(null, null);
  out.drawNoTurnNoLatch = measure(() => { nav.draw(frame); });
  nav.setStations([]);
  out.drawThreadOnly = measure(() => { nav.draw(frame); });
  nav.setThread(new Float32Array(3), 0, false);
  out.drawEmpty = measure(() => { nav.draw(frame); });
  out.glOnly = measure(() => { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null); });
  const data = new Float32Array(6000);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  out.bufferSubData = measure(() => { gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, 1200); });
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.deleteBuffer(buffer);
  done(st);
  return out;
}
