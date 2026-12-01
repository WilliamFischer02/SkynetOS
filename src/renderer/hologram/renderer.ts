import type { HoloScene } from '@shared/holo-scene.js';
import { BRIGHTEN_DOWN_MS, BRIGHTEN_UP_MS, brightnessFor, flickerAt, paletteFor, smoothLevel, type HologramMood } from '@shared/hologram.js';
import { HoloReaction, WAITING_LIFT, freshLevels, globeDrive, reactionStateForMood } from '@shared/holo-reaction.js';
import { LEVEL_BANDS, type AudioLevels } from '@shared/speech-levels.js';
import { FRAME_WINDOW_MS, summariseFrames, type FrameSample, type FrameSummary } from '@shared/frame-stats.js';
import { createTarget, globeScale, mul3, resizeTarget, rotationX, rotationY, rotationZ, type Target } from './gl.js';
import { Globe } from './globe.js';
import { Hud, hudBounds } from './hud.js';
// ORBIT LAYER (docs/14 § The orbit): the eight satellites, their cards and their trajectories.
import { OrbitLayer } from './orbit-layer.js';
import { Post, Upscale } from './post.js';
import { SceneLayer } from './scene.js';
import { Wisps } from './wisps.js';
import { WorkbenchController } from './workbench.js';
// WORLD LAYER (docs/14 § The world): every file in its slot on the Workbench's sphere.
import { WorldLayer, type WorldFrame } from './world-layer.js';

/**
 * The hologram renderer: one WebGL2 context, one loop, three passes.
 *
 *   1. intensity: the globe grid, its pinned dots, the wisps and the HUD (hud.ts: spectrum ring,
 *      pulse rings, oscilloscope ribbon), added together in an offscreen target (post.ts colours
 *      it, so nothing here knows about blue);
 *   2. post: dither onto the palette at 1:1 device pixels, with the glass disc, the LISTENING
 *      halo, the Fresnel rim, the microphone's inward rim, JARVIS's outward corona and the
 *      scanline;
 *   3. overlay: the scene's icons and the centre panel, crisp and in colour.
 *
 * The audio reaction (2026-11-11) is one `ReactionFrame` a frame from packages/shared/
 * holo-reaction.ts: the mood folds into a reaction state with its motion envelope, the two level
 * streams are smoothed per band (attack faster than release) into activity, and the frame feeds the
 * globe's EXISTING deformation inputs (`globeDrive`: JARVIS's bands push each latitude out, the
 * microphone's draw it in, turbulence ripples across them, bass sets the radius), the wisps (spawn
 * with energy, noise, twist, pull), the post pass (intensity breathes the brightness, the Fresnel
 * rim and the bloom; highs crackle) and the HUD. Brightness itself still ramps 180 ms up, 400 ms
 * down, and the LISTENING light still follows the microphone's tracks alone. The loop STOPS when the
 * document is hidden (the window minimised or hidden: Electron reports both as `document.hidden`)
 * and no frame is requested until `visibilitychange` says it is visible again (2026-09-27; before,
 * it kept re-arming requestAnimationFrame and returned early). Budget: under 4 ms a frame at 480 px
 * on an RTX-class GPU; when the previous frame took over 8 ms the 2D repaints of the content panel
 * are skipped for a frame, and counted (`stats().window.skipped`, the perf readout).
 *
 * The Workbench (2026-11-30, docs/14-WORKBENCH.md; ./workbench.ts and packages/shared/workbench-*.ts).
 * One object, `workbench`, takes every scene action and owns the simulation; this loop asks it for
 * the camera once a frame (`step`, which advances the simulation in fixed steps by the real time
 * passed and returns whether the Workbench has the camera at all) and, after the globe has turned,
 * for what the ray is on (`resolve`). Three things follow:
 *
 *   - AT REST OUTSIDE NOTHING CHANGES. `step` returns false, no camera is set, and every number
 *     below is computed by the expression it always was: the globe draws with its first program, the
 *     post pass gets the same radius, the scene the same view. Held by a captured comparison against
 *     the renderer as it was before the camera (docs/14 § Proof), frame for frame, byte for byte.
 *   - WITH THE CAMERA the globe draws through its second program, the orbit and the HUD fade out as
 *     the eye goes in, the idle spin eases to a stop (a place you steer holds still), and the glass
 *     disc of the post pass grows with the silhouette until it is the whole canvas.
 *   - AT A FRACTION. In the Workbench layout the intensity and post passes are rendered at 1/N of the
 *     canvas each way (`workbench.fraction`), into a second target, and a third pass draws that to
 *     the canvas with every rendered pixel an N x N block of whole device pixels: nearest, no
 *     filtering, so the dither and the scanline are whole blocks too. The overlay stays at the
 *     canvas's own resolution. N is 1 outside the Workbench layout and the third pass is not run.
 *
 * `stats().passes` is the frame budget's table: simulation, each pass, the total, in ms. Normally
 * that is CPU time (building and submitting). With `measure` each pass ends with a one-pixel
 * read-back, which waits for the GPU, so the figure includes it (and one round trip to the GPU
 * process per pass: an upper bound, for the probe, never for a window someone is looking at).
 * `measure: 'frame'` waits once, at the end of the frame: the total then holds all of the GPU's work
 * and ONE round trip, and the passes are CPU time.
 * `manual` hands the clock to the caller: no requestAnimationFrame, `renderFrame(t)` draws one.
 *
 * WHERE THE LAYERS MEET (2026-11-30). The world, the orbit and presence were built apart; this loop is
 * where they are one scene, and the ORDER below is the whole of who covers whom. Into the intensity
 * target, bottom to top:
 *
 *   the grid, the wisps                      the globe, as ever
 *   the world's ground and borders           on the surface
 *   marks, layer 0                           the grid's own cell swelling under the ray (workbench-marks.ts)
 *   the pins                                 gone as the world arrives
 *   the world's tiles                        opaque: nothing under them shows through an icon
 *   marks, layer 1                           what marks a place on the wall: over the tiles
 *   the orbit: trajectories, tendrils, cards in front of the wall: a card covers the wall and its marks
 *   marks, layer 2                           the pointer (reticle, grip, hands): over everything
 *   the old HUD                              only on the way in; gone inside
 *
 * and onto the canvas after the post pass: the old icons (handed over in Workbench mode) and the
 * world's plates, which keep clear of the cards by one rule (world-layer.ts). WHAT THE RAY IS ON is
 * found once, by the controller (`resolve`), and every layer is told: a card first, then the wall.
 */

export interface RendererStats {
  frameMs: number;
  fps: number;
  frames: number;
  /** fps, p50/p95 frame ms and skipped repaints over the last two seconds (packages/shared/frame-stats.ts). */
  window: FrameSummary;
  /** The loop is stopped because the window is hidden or minimised. */
  paused: boolean;
  /** The last frame, pass by pass, ms (docs/14 § The frame budget). `upscale` is 0 at fraction 1. */
  passes: PassTimes;
  /** The size the picture was rendered at, and the canvas's: they differ by the Workbench's fraction. */
  rendered: { w: number; h: number; canvasW: number; canvasH: number; fraction: number };
}

export interface PassTimes {
  sim: number;
  intensity: number;
  post: number;
  upscale: number;
  overlay: number;
  total: number;
}

export interface RendererOptions {
  /** No requestAnimationFrame: the caller draws each frame with `renderFrame(t)` (the probe, the stills). */
  manual?: boolean;
  /** Wait for the GPU after every pass (true), or once at the end of the frame ('frame'), so `stats().passes` includes its time. For measuring only. */
  measure?: boolean | 'frame';
}

/** Samples kept for the perf readout: two seconds at up to 240 Hz. */
const FRAME_RING = 480;

export interface HologramRenderer {
  setMood(mood: HologramMood): void;
  /**
   * The LISTENING light (2026-09-27): on exactly while a capture track is open (the turn's `mic`,
   * from the capture window's own tracks), independent of the mood. Before, the halo was keyed to
   * `mood === 'listening'`, and any mood that outranked it (a desktop step, a line being spoken)
   * put the light out while the microphone was still open.
   */
  setListening(on: boolean): void;
  /** WAITING on a question: a soft brightening, less than LISTENING. */
  setWaiting(on: boolean): void;
  setSpeechLevels(levels: AudioLevels): void;
  setMicLevels(levels: AudioLevels): void;
  setWarming(on: boolean): void;
  setScene(scene: HoloScene): void;
  setReducedMotion(on: boolean): void;
  start(): void;
  stop(): void;
  destroy(): void;
  stats(): RendererStats;
  /** The Workbench (docs/14): scene actions in, the camera out. Always there; at rest outside it changes nothing. */
  readonly workbench: WorkbenchController;
  /** WORLD LAYER (docs/14 § The world): the map on the Workbench's sphere. `world.setSnapshot` is the seam main's map arrives through. */
  readonly world: WorldLayer;
  /** ORBIT LAYER (docs/14 § The orbit): the last eight files touched, in orbit. Fed by `setScene` and by nothing else. */
  readonly orbits: OrbitLayer;
  /** Draw exactly one frame at time `t` (ms), whether or not the loop is running. For `manual` callers. */
  renderFrame(t: number): void;
}

const AXIS_TILT = 0.38;
const BUDGET_SKIP_MS = 8;
/** The post pass's brightness ceiling: LISTENING's 1.35 and a little breath, never more. */
const MAX_BRIGHT = 1.42;

export function createHologramRenderer(canvas: HTMLCanvasElement, options: RendererOptions = {}): HologramRenderer {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: true, powerPreference: 'high-performance', desynchronized: true });
  if (!gl) throw new Error('WEBGL2 IS NOT AVAILABLE IN THIS WINDOW');

  const globe = new Globe(gl);
  const wisps = new Wisps(gl);
  const post = new Post(gl);
  const hud = new Hud(gl);
  const scene = new SceneLayer(gl, globe);
  let target: Target = createTarget(gl, 8, 8);
  // The Workbench. Its camera needs the globe's second program: if that did not compile, the orb is
  // as it was and going inside is refused in words.
  const workbench = new WorkbenchController();
  if (globe.cameraError) workbench.unavailable = `THE WORKBENCH'S SHADER DID NOT COMPILE — ${globe.cameraError.split('\n')[0] ?? ''}`.trim();
  const detachPointer = workbench.attach(canvas);
  // WORLD LAYER: drawn only while the Workbench has the camera; at rest outside it draws nothing. One frame object, refilled.
  const world = new WorldLayer(gl, globe);
  const worldFrame: WorldFrame = { width: 8, height: 8, pose: workbench.pose, rot: new Float32Array(9), quat: [0, 0, 0, 1], bands: [], rms: 0, now: 0, pointing: false, pointX: 0, pointY: 0 };
  // ORBIT LAYER: in Workbench mode it stands in for the old icons, trails and tendrils; out of it it draws nothing.
  const orbits = new OrbitLayer(gl, globe, scene, workbench);
  // WHERE THE LAYERS MEET: the ray finds a card before the wall; the plates keep clear of the cards; an idle card gives way to a plate.
  workbench.cards = orbits;
  world.cards = orbits;
  orbits.plates = world;
  // The sound hears a file leave the wall and come home (./sound.ts, WHERE IT GOES 6). No sound, nothing is called.
  orbits.onFlight = (kind, x) => { workbench.sound?.event({ kind, t: workbench.sim.time, x }); };
  // At a fraction: the post pass's own target, and the pass that draws it to the canvas in whole blocks. Made on first use.
  let low: Target | null = null;
  let upscale: Upscale | null = null;
  const manual = options.manual === true;
  const measure = options.measure === true;
  const measureFrame = options.measure === 'frame';
  // sim, intensity, post, upscale, overlay, total: the last frame, ms.
  const passes = new Float64Array(6);
  const onePixel = new Uint8Array(4);
  let lapAt = 0;
  let renderedW = 8;
  let renderedH = 8;
  /** The end of a pass: in `measure`, wait for the GPU first (a read-back of one pixel of whatever is bound). */
  const lap = (slot: number): void => {
    if (measure || (measureFrame && slot === 4)) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, onePixel);
    const at = performance.now();
    passes[slot] = at - lapAt;
    lapAt = at;
  };

  let mood: HologramMood = 'off';
  let listeningOn = false;
  let waitingOn = false;
  let warming = false;
  let reduced = false;
  let speech: AudioLevels | null = null;
  let speechAt = 0;
  let mic: AudioLevels | null = null;
  let micAt = 0;
  const reaction = new HoloReaction('idle');
  // The globe's uBands this frame, signed (in < 0 < out); one array reused, not one per frame.
  const globeBands: number[] = new Array<number>(LEVEL_BANDS).fill(0);
  let bright = brightnessFor('off');
  let halo = 0;
  let grid = 1;
  let angle = 0;
  let lastT = 0;
  let raf = 0;
  let running = false;
  let lastFrameMs = 0;
  let frames = 0;
  let fpsWindowStart = 0;
  let fpsWindowFrames = 0;
  let fps = 0;
  let spread = 1;
  let paused = false;
  const ring: FrameSample[] = [];
  let ringAt = 0;

  /*
   * The backing store is the canvas's size in DEVICE pixels, as a ResizeObserver reports it
   * (`device-pixel-content-box`, exact at any devicePixelRatio), so one canvas pixel is one device
   * pixel and the post pass's dither stays 1:1 (2026-09-27, the resizable window). Before the
   * first report, or where that box is not supported, CSS size x devicePixelRatio, rounded.
   */
  let deviceW = 0;
  let deviceH = 0;
  let observer: ResizeObserver | null = null;
  try {
    observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const box = entry.devicePixelContentBoxSize?.[0];
      if (box) { deviceW = Math.round(box.inlineSize); deviceH = Math.round(box.blockSize); return; }
      const dpr = window.devicePixelRatio || 1;
      deviceW = Math.round(entry.contentRect.width * dpr);
      deviceH = Math.round(entry.contentRect.height * dpr);
    });
    try { observer.observe(canvas, { box: 'device-pixel-content-box' }); } catch { observer.observe(canvas); }
  } catch { observer = null; }

  const resize = (): void => {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(8, deviceW || Math.round(canvas.clientWidth * dpr));
    const h = Math.max(8, deviceH || Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  };

  const frame = (t: number): void => {
    if (!running) return;
    // Hidden or minimised: stop asking for frames at all; `onVisibility` restarts the loop.
    if (document.hidden) { paused = true; raf = 0; lastT = 0; return; }
    raf = requestAnimationFrame(frame);
    draw(t);
  };

  const draw = (t: number): void => {
    const started = performance.now();
    lapAt = started;
    const dt = lastT ? Math.min(100, t - lastT) : 16;
    lastT = t;
    resize();
    // The canvas, and what is rendered: the same outside the Workbench layout, 1/N of it inside.
    const cw = canvas.width;
    const ch = canvas.height;
    const fraction = workbench.fraction;
    const w = fraction > 1 ? Math.ceil(cw / fraction) : cw;
    const h = fraction > 1 ? Math.ceil(ch / fraction) : ch;
    resizeTarget(gl, target, w, h);
    renderedW = w;
    renderedH = h;
    const aspect = w / h;
    const scale = globeScale(w, h);

    // The Workbench's simulation, in fixed steps, and its camera. Not engaged: nothing below changes.
    workbench.setCanvas(cw, ch);
    const engaged = workbench.step(dt, aspect);
    const pose = workbench.pose;
    const orbit = engaged ? pose.orbitFade : 1;
    // ORBIT LAYER: on the one clock, every frame; true in Workbench mode, when the old orbit is told to stand aside.
    const orbitsOn = orbits.step(dt, engaged, reduced);
    passes[0] = performance.now() - lapAt;
    lapAt += passes[0]!;

    // The two inputs, each only while fresh: JARVIS's own voice whatever the mood (it is what he
    // hears), the microphone only while the LISTENING light is on (the light never lies).
    const now = performance.now();
    const listening = listeningOn || mood === 'listening';
    const rf = reaction.step({
      state: reactionStateForMood(mood, listening),
      output: freshLevels(speech, speechAt, now),
      input: listening ? freshLevels(mic, micAt, now) : null,
      reducedMotion: reduced,
      lift: waitingOn ? WAITING_LIFT : 0
    }, dt);
    // OFF and a fault have no resting breath.
    const drive = globeDrive(rf, globeBands, { breathe: mood !== 'off' && mood !== 'fault', reducedMotion: reduced });

    // Brightness: the LISTENING brightening is a ramp, not a switch, and it holds for as long as a
    // track is open whatever else is going on; WAITING (a question) a soft brightening. The state's
    // own pulse (THINKING fast and low, ACTING quicker, LISTENING oscillating, SPEAKING with the
    // voice) is the reaction's intensity, multiplied in after the ramp so it never fights it.
    const base = brightnessFor(mood) * (warming ? 0.8 + 0.15 * Math.sin(t / 600) : 1);
    const wantBright = Math.max(base, listening ? brightnessFor('listening') : 0, waitingOn ? 1.1 : 0);
    bright = smoothLevel(bright / 1.5, wantBright / 1.5, dt, { attackMs: BRIGHTEN_UP_MS, decayMs: BRIGHTEN_DOWN_MS }) * 1.5;
    halo = smoothLevel(halo, listening ? 1 : waitingOn ? 0.35 : 0, dt, { attackMs: BRIGHTEN_UP_MS, decayMs: BRIGHTEN_DOWN_MS });
    spread = 1 + 0.18 * halo;
    const focus = scene.focusStrength(t);
    grid = smoothLevel(grid, 1 - 0.6 * focus, dt, { attackMs: 200, decayMs: 200 });

    // Rotation: steady, slower while thinking, a touch faster with loudness, still on a fault.
    const loud = Math.max(rf.twistOut, rf.rimIn * 0.5);
    const speed = mood === 'fault' || (reduced && mood !== 'speaking') ? 0 : mood === 'thinking' ? 0.35 : 1 + loud * 0.6;
    // Inside the globe the idle spin eases to a stop: a place that is steered holds still.
    angle += dt * 0.00022 * (engaged ? speed * (1 - pose.enter) : speed);
    const rot = mul3(rotationZ(0.12), mul3(rotationX(AXIS_TILT), rotationY(angle)));

    // 1. Intensity pass.
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const pointPx = Math.max(1.5, (h / 480) * 2.2);
    // Bass sets the radius through the bands and rms (`globeDrive`), never through `scale`: the
    // globe's scale also places the moons, their trails and the tendrils, which must hold still.
    globe.setCamera(engaged ? pose : null, workbench.sim.state, workbench.sim.quatOffset);
    globe.use({
      rot, scale, aspect, reaction: rf, bands: globeBands, rms: drive.rms, gridAlpha: grid * (mood === 'off' ? 0.75 : 1), pointSize: pointPx,
      width: fraction > 1 ? w : undefined, height: fraction > 1 ? h : undefined
    });
    globe.drawGrid();
    const wispCount = wisps.update({
      dt,
      energy: Math.max(rf.energy, halo * 0.4),
      spread,
      speedScale: speed,
      turbulence: rf.turbulence,
      twist: rf.twistOut,
      pull: rf.rimIn,
      motionMs: rf.clock
    });
    globe.drawLines(wisps.glBuffer, wispCount, mood === 'off' ? 0.5 : 1, 1);
    // WORLD LAYER: takes in any new map. Not engaged: none of this runs.
    let worldOn = false;
    if (engaged && globe.lastFrame) {
      worldFrame.width = w; worldFrame.height = h; worldFrame.pose = pose; worldFrame.rot = globe.lastFrame.rot; worldFrame.quat = globe.orientation;
      worldFrame.bands = globeBands; worldFrame.rms = drive.rms; worldFrame.now = t;
      worldFrame.pointing = workbench.sim.pointing; worldFrame.pointX = workbench.sim.pointX; worldFrame.pointY = workbench.sim.pointY;
      worldOn = world.begin(worldFrame);
    }
    const marks = workbench.marks;
    if (engaged) {
      // WHAT THE RAY IS ON, now that the globe has turned: ONCE, for every layer. A card first (the orbit layer
      // is asked); then the wall, through the world's lattice when the world is on the sphere, else the scene's own pins.
      workbench.resolve(globe.orientation, worldOn ? world.items() : scene.items(), worldOn ? world : null);
      const under = workbench.hoverItem, chosen = workbench.selectedItem;
      if (worldOn) world.setTarget(workbench.wallIndex, under ? under.id : null, chosen ? chosen.id : null);
      globe.setMarks(marks.data, marks.n);
    }
    // The ground and the borders, on the surface; then the grid's own marks (the cell under the ray), under the tiles.
    if (worldOn) world.drawSurface();
    if (engaged) globe.drawMarks(0, marks.cutA);
    // The world's tiles stand where the old pin dots were: the dots go as the world arrives. 1 whenever it is not there.
    globe.pinGain = worldOn ? 1 - world.alpha : 1;
    const pins = scene.pins();
    if (pins) globe.setPins(pins);
    globe.drawPins(1.2, pointPx * 2.2);
    // WORLD LAYER: every file's tile, opaque, so nothing under it is drawn through an icon.
    if (worldOn) world.drawTiles(worldFrame, globe.orb.drive);
    // What marks a place on the wall (a ripple, the ring round what the ray is on, the selection): over the tiles, under the cards.
    if (engaged) globe.drawMarks(marks.cutA, marks.cutB);
    // ORBIT LAYER: its light, in front of the wall, into the same intensity target, so it dithers onto the same blues.
    if (orbitsOn) orbits.draw(w, h, globeBands, drive.rms);
    // The pointer (the reticle, the grip, the hands' strokes): over everything, a card included.
    if (engaged) globe.drawMarks(marks.cutB, marks.n);
    // The HUD gives way to the LISTENING halo (it already says LISTENING; the two must not pile up).
    // It is part of the orbit: it grows with the globe as the camera goes in, and is gone before the eye is inside.
    if (orbit > 0.004) {
      const hudScale = engaged ? Math.min(pose.disc, scale * 2) : scale;
      hud.update(rf, dt, { alpha: grid * (mood === 'off' ? 0.5 : 1) * (1 - 0.5 * halo) * orbit, reducedMotion: reduced, bounds: hudBounds(hudScale, aspect, h) });
      hud.draw({ scale: hudScale, aspect }, rf);
    }
    lap(1);

    // 2. Post pass onto the canvas, or at a fraction onto its own target.
    if (fraction > 1) {
      if (!low) low = createTarget(gl, w, h);
      else resizeTarget(gl, low, w, h);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fraction > 1 && low ? low.framebuffer : null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    post.draw(target.texture, {
      palette: paletteFor(mood),
      // Capped just above the old LISTENING brightness, so the brightening is the same full one
      // and the intensity never washes the orb out on top of it.
      bright: Math.min(MAX_BRIGHT, bright * (0.92 + 0.22 * rf.intensity)),
      centre: [w / 2, h / 2],
      // With the camera the glass grows with the silhouette, and inside it is the whole canvas.
      radius: (engaged ? pose.disc : scale) * h * 0.5 * rf.radius * (1 + 0.12 * drive.mean),
      disc: (mood === 'off' ? 0.16 : 0.26) * (1 + 0.3 * rf.bass),
      halo,
      scan: true,
      flicker: flickerAt(t, reduced),
      fresnel: mood === 'off' ? 0.05 : 0.08 + 0.2 * rf.intensity,
      rimIn: rf.rimIn,
      twistOut: rf.twistOut,
      spin: rf.clock * 0.0006,
      sparkle: rf.flicker * 0.7,
      tick: frames >> 1,
      bloom: mood === 'off' ? 0 : (0.03 + 0.1 * rf.intensity) * (1 - halo),
      dither: reduced ? 1 : 0.9 + 0.1 * rf.intensity,
      bands: rf.bands
    });

    lap(2);

    // 2b. At a fraction: the picture to the canvas, every rendered pixel a block of whole device pixels.
    if (fraction > 1 && low) {
      if (!upscale) upscale = new Upscale(gl);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, cw, ch);
      upscale.draw(low.texture, fraction);
      lap(3);
    } else {
      passes[3] = 0;
    }

    // 3. Overlay, at the canvas's own resolution.
    const repaint = lastFrameMs <= BUDGET_SKIP_MS;
    scene.draw({
      rot, scale: fraction > 1 ? globeScale(cw, ch) : scale, aspect: fraction > 1 ? cw / ch : aspect, width: cw, height: ch, now: t,
      cam: engaged ? pose : null, fade: orbit
    }, repaint, spread);
    // WORLD LAYER: the hovered and the selected file's labels, at the canvas's own resolution.
    if (worldOn) world.drawOverlay(worldFrame, globe.orb.drive, cw, ch, paletteFor(mood));
    lap(4);

    lastFrameMs = performance.now() - started;
    passes[5] = lastFrameMs;
    const sample = { t, ms: lastFrameMs, skipped: !repaint };
    if (ring.length < FRAME_RING) ring.push(sample);
    else { ring[ringAt] = sample; ringAt = (ringAt + 1) % FRAME_RING; }
    frames++;
    fpsWindowFrames++;
    if (!fpsWindowStart) fpsWindowStart = t;
    if (t - fpsWindowStart >= 1000) { fps = Math.round((fpsWindowFrames * 1000) / (t - fpsWindowStart)); fpsWindowStart = t; fpsWindowFrames = 0; }
  };

  const onVisibility = (): void => {
    if (document.hidden) return;
    lastT = 0;
    if (running && paused) { paused = false; raf = requestAnimationFrame(frame); }
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    setMood(next) { mood = next; },
    setListening(on) { listeningOn = on; },
    setWaiting(on) {
      // An agent began, or stopped, waiting on him: the sound says so once (./sound.ts, WHERE IT GOES 6).
      if (on !== waitingOn) workbench.sound?.event({ kind: 'waiting', t: workbench.sim.time, id: 'jarvis', on });
      waitingOn = on;
    },
    setSpeechLevels(levels) { speech = levels; speechAt = performance.now(); },
    setMicLevels(levels) { mic = levels; micAt = performance.now(); },
    setWarming(on) { warming = on; },
    // WORLD LAYER: the scene's items are also files on the map.
    setScene(next) { scene.setScene(next, performance.now()); world.setScene(next); orbits.setScene(next); },
    setReducedMotion(on) { reduced = on; workbench.setReducedMotion(on); },
    start() { if (running) return; running = true; paused = false; lastT = 0; if (!manual) raf = requestAnimationFrame(frame); },
    stop() { running = false; paused = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    workbench,
    world,
    orbits,
    renderFrame(t) { draw(t); },
    destroy() {
      this.stop();
      detachPointer();
      if (low) { gl.deleteFramebuffer(low.framebuffer); gl.deleteTexture(low.texture); low = null; }
      upscale?.destroy();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      orbits.destroy();
      world.destroy();
      scene.destroy();
      hud.destroy();
      post.destroy();
      wisps.destroy();
      globe.destroy();
      gl.deleteFramebuffer(target.framebuffer);
      gl.deleteTexture(target.texture);
      target = { framebuffer: target.framebuffer, texture: target.texture, width: 0, height: 0 };
    },
    stats() {
      return {
        frameMs: lastFrameMs, fps, frames, window: summariseFrames(ring, performance.now(), FRAME_WINDOW_MS), paused,
        passes: { sim: passes[0]!, intensity: passes[1]!, post: passes[2]!, upscale: passes[3]!, overlay: passes[4]!, total: passes[5]! },
        rendered: { w: renderedW, h: renderedH, canvasW: canvas.width, canvasH: canvas.height, fraction: workbench.fraction }
      };
    }
  };
}
