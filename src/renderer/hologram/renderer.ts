import type { HoloScene } from '@shared/holo-scene.js';
import { BRIGHTEN_DOWN_MS, BRIGHTEN_UP_MS, brightnessFor, flickerAt, paletteFor, smoothLevel, type HologramMood } from '@shared/hologram.js';
import { HoloReaction, WAITING_LIFT, freshLevels, globeDrive, reactionStateForMood } from '@shared/holo-reaction.js';
import { LEVEL_BANDS, type AudioLevels } from '@shared/speech-levels.js';
import { FRAME_WINDOW_MS, summariseFrames, type FrameSample, type FrameSummary } from '@shared/frame-stats.js';
import { createTarget, globeScale, mul3, resizeTarget, rotationX, rotationY, rotationZ, type Target } from './gl.js';
import { Globe } from './globe.js';
import { Hud, hudBounds } from './hud.js';
import { Post } from './post.js';
import { SceneLayer } from './scene.js';
import { Wisps } from './wisps.js';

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
 */

export interface RendererStats {
  frameMs: number;
  fps: number;
  frames: number;
  /** fps, p50/p95 frame ms and skipped repaints over the last two seconds (packages/shared/frame-stats.ts). */
  window: FrameSummary;
  /** The loop is stopped because the window is hidden or minimised. */
  paused: boolean;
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
}

const AXIS_TILT = 0.38;
const BUDGET_SKIP_MS = 8;
/** The post pass's brightness ceiling: LISTENING's 1.35 and a little breath, never more. */
const MAX_BRIGHT = 1.42;

export function createHologramRenderer(canvas: HTMLCanvasElement): HologramRenderer {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: true, powerPreference: 'high-performance', desynchronized: true });
  if (!gl) throw new Error('WEBGL2 IS NOT AVAILABLE IN THIS WINDOW');

  const globe = new Globe(gl);
  const wisps = new Wisps(gl);
  const post = new Post(gl);
  const hud = new Hud(gl);
  const scene = new SceneLayer(gl, globe);
  let target: Target = createTarget(gl, 8, 8);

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
    resizeTarget(gl, target, w, h);
  };

  const frame = (t: number): void => {
    if (!running) return;
    // Hidden or minimised: stop asking for frames at all; `onVisibility` restarts the loop.
    if (document.hidden) { paused = true; raf = 0; lastT = 0; return; }
    raf = requestAnimationFrame(frame);
    const started = performance.now();
    const dt = lastT ? Math.min(100, t - lastT) : 16;
    lastT = t;
    resize();
    const w = canvas.width;
    const h = canvas.height;
    const aspect = w / h;
    const scale = globeScale(w, h);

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
    angle += dt * 0.00022 * speed;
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
    globe.use({ rot, scale, aspect, reaction: rf, bands: globeBands, rms: drive.rms, gridAlpha: grid * (mood === 'off' ? 0.75 : 1), pointSize: pointPx });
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
    const pins = scene.pins();
    if (pins) globe.setPins(pins);
    globe.drawPins(1.2, pointPx * 2.2);
    // The HUD gives way to the LISTENING halo (it already says LISTENING; the two must not pile up).
    hud.update(rf, dt, { alpha: grid * (mood === 'off' ? 0.5 : 1) * (1 - 0.5 * halo), reducedMotion: reduced, bounds: hudBounds(scale, aspect, h) });
    hud.draw({ scale, aspect }, rf);

    // 2. Post pass onto the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    post.draw(target.texture, {
      palette: paletteFor(mood),
      // Capped just above the old LISTENING brightness, so the brightening is the same full one
      // and the intensity never washes the orb out on top of it.
      bright: Math.min(MAX_BRIGHT, bright * (0.92 + 0.22 * rf.intensity)),
      centre: [w / 2, h / 2],
      radius: scale * h * 0.5 * rf.radius * (1 + 0.12 * drive.mean),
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

    // 3. Overlay.
    const repaint = lastFrameMs <= BUDGET_SKIP_MS;
    scene.draw({ rot, scale, aspect, width: w, height: h, now: t }, repaint, spread);

    lastFrameMs = performance.now() - started;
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
    setWaiting(on) { waitingOn = on; },
    setSpeechLevels(levels) { speech = levels; speechAt = performance.now(); },
    setMicLevels(levels) { mic = levels; micAt = performance.now(); },
    setWarming(on) { warming = on; },
    setScene(next) { scene.setScene(next, performance.now()); },
    setReducedMotion(on) { reduced = on; },
    start() { if (running) return; running = true; paused = false; lastT = 0; raf = requestAnimationFrame(frame); },
    stop() { running = false; paused = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    destroy() {
      this.stop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      scene.destroy();
      hud.destroy();
      post.destroy();
      wisps.destroy();
      globe.destroy();
      gl.deleteFramebuffer(target.framebuffer);
      gl.deleteTexture(target.texture);
      target = { framebuffer: target.framebuffer, texture: target.texture, width: 0, height: 0 };
    },
    stats() { return { frameMs: lastFrameMs, fps, frames, window: summariseFrames(ring, performance.now(), FRAME_WINDOW_MS), paused }; }
  };
}
