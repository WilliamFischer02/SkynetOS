import {
  SOUND_RECIPES, WB_SOUND, WorkbenchSoundMap, createSoundQuantities, dbToGain, limiterCurve, readSoundSettings,
  type SoundCounts, type SoundEvent, type SoundFrame, type SoundLayer, type SoundMode, type SoundQuantities, type SoundTrigger, type VoiceInput
} from '@shared/workbench-sound.js';

/**
 * The Workbench's sound, the half that moves air (docs/14-WORKBENCH.md; the language and every
 * decision are packages/shared/workbench-sound.ts, and this does what that says).
 *
 * A tiny WebAudio synth. Nothing is loaded: no file, no sample, no worklet, no network. Every sound
 * is oscillators and one loop of noise made here from a fixed seed, shaped by short envelopes.
 *
 *   voices (6) ─┐                                   each voice: two oscillators and one band of the
 *   air ────────┼─ sum ─ thin ─ duck ─ limiter ─ master ─ out     shared noise, three gains, a panner
 *   tension ────┘
 *
 *   - ONE AudioContext, made by `resume()` and never at page load. The page calls `resume()` when he
 *     goes inside (a click, a key, a sentence, a hand: his act either way). If Chromium wants a
 *     click first, the next pointerdown or keydown in the window gives it one, and until then
 *     `stats().state` says `locked` and nothing is queued: a sound that arrives late is a lie.
 *   - THE DEVICE IS LET GO when nothing can sound: `suspend()`, the window hidden, the setting off,
 *     or the Workbench outside and at rest for two seconds. It is picked up again by the first frame
 *     in which something could.
 *   - NOTHING IS BUILT PER FRAME OR PER SOUND. The graph is made once: six voices, each two
 *     oscillators that never stop and a band-pass on the shared noise. Starting a sound schedules
 *     envelopes on a voice that already exists. A frame with nothing new to say calls nothing.
 *   - NOTHING CAN BE LOUD. The sum goes through a memoryless curve that is the identity below
 *     -18 dBFS and has no output above -12 dBFS (`limit`), then the master, which is at most 1. A
 *     WaveShaperNode clamps its input to the ends of its curve, so the ceiling holds for any input
 *     at all. It is not a DynamicsCompressorNode on purpose: Chromium's delays everything by its
 *     6 ms look-ahead and adds a make-up gain of its own (both measured,
 *     tools/workbench-sound-probe.mjs), and a limiter with no memory costs no latency.
 *   - IT STAYS OUT OF JARVIS'S WAY by what the page already receives: `voice()` takes
 *     `speech:levels`, `speech:state`, the listening phase and `voice:wake`, and the map turns them
 *     into `duck`, applied here in 8 ms on the way down and 80 ms on the way back.
 *   - No microphone is opened and nothing is fetched: this window has neither, and gains neither
 *     (docs/07 § JARVIS Voice).
 *
 * The same class renders offline: hand `createWorkbenchSound` an OfflineAudioContext (`context`) and
 * what it renders is what the window would play. That is how every sound was measured before any
 * was heard.
 *
 * NOT WIRED YET (2026-11-30). Nothing in the window calls this: the Workbench's hand input and
 * motion engine were being rewritten when it was written. WHERE IT GOES, by the names those files
 * have today:
 *
 *   1. OWN IT. `WorkbenchController` (./workbench.ts): `readonly sound = createWorkbenchSound();`
 *      and `sound.dispose()` from the renderer's `destroy()` (./renderer.ts).
 *   2. ONCE A FRAME, at the END OF `WorkbenchController.step()`, engaged or not (it is how the device
 *      is let go when he is outside). Not in `resolve()`: that runs twice a frame when the world is
 *      on, over two different sets of items. Refill `this.sound.input` and hand it over:
 *
 *        const q = this.sound.input, sim = this.sim, s = sim.state, o = sim.quatOffset, p = this.pick, feel = this.hands.feel;
 *        q.t = sim.time; q.paused = sim.paused; q.enter = sim.enter; q.radius = sim.radius;
 *        q.inside = this.engaged && this.pose.inside;
 *        q.qx = s[o]!; q.qy = s[o + 1]!; q.qz = s[o + 2]!; q.qw = s[o + 3]!;   // the ARCBALL's turn, never the globe's own
 *        q.grabbed = sim.grabbed;
 *        q.ray = p.hit; q.x = this.motion.input.x; q.y = this.motion.input.y; q.cellLat = p.cellLat; q.cellLon = p.cellLon;
 *        q.hover = p.index >= 0 ? this.items[p.index]?.id ?? null : null;
 *        q.context = this.selection.context;
 *        q.hand = this.handHasRay; q.pose = feel.pose; q.closing = feel.closing; q.dwell = feel.dwell; q.trust = feel.trust;
 *        this.sound.quantities(q);
 *
 *      That one call is the cells, the settle, the tension, the grab, the air, the release, the dwell,
 *      the ring, the detents, the end stop, the stair, the glass and the thinning: none of them is
 *      called for anywhere else, and none should be.
 *   3. THE TAP, in `WorkbenchController.act()`, where a `select` is carried out (`under` is what the
 *      ray was on): `this.sound.event({ kind: 'tap', t: this.sim.time, target: under !== null ? 'pin'
 *      : 'empty', strength: this.tapStrength, x: this.motion.input.x });`
 *   4. THE ROOM, in ../ui/HologramApp.tsx, beside what is already there (`sound` is
 *      `rendererRef.current?.workbench.sound`): in the `speech:levels` handler
 *      `sound?.voice({ kind: 'levels', rms: levels.rms })`; in `speech:state`
 *      `sound?.voice({ kind: 'speaking', on: state.speaking === true })`; in `voice:wake`
 *      `sound?.voice({ kind: 'wake' })`; and in the 100 ms tick, beside `setListening(...)`,
 *      `sound?.voice({ kind: 'listening', on: listeningLight(live.turn, live.voice.phase) })`, so
 *      the sound and the LISTENING light have one source.
 *   5. GOING IN AND OUT, in ./useWorkbench.ts: `r.workbench.sound.resume()` at the top of
 *      `goInside()`, before the first `await` (it is still his click or his key there), and
 *      `r.workbench.sound.configure(st)` with the status main answers; `sound.suspend()` in `putBack()`.
 *   6. LATER, when they exist: `event({ kind: 'refuse' })` where something inside the globe is
 *      refused; `event({ kind: 'waiting', id, on })` where the window learns an agent began or
 *      stopped waiting on him; `event({ kind: 'lift' | 'return', x })` from the orbit layer as a
 *      file's flight begins and ends (`full` only).
 *
 * THE SETTING is `hologram.workbench.sound` (`off`, `subtle`, `full`) and
 * `hologram.workbench.soundLevel` (0..1), read by `readSoundSettings` from whatever it is handed.
 * Main does not send either yet (`WorkbenchStatus` has no place for them): until it does, this is
 * `subtle` at the default level.
 */

/** How long nothing may sound before the device is let go, ms. */
const IDLE_SUSPEND_MS = 2000;
/** The master's fade, and how long after it the device is stopped. */
const MASTER_TAU_S = 0.015;
const FADE_OUT_MS = 90;
/** A context that has not started this long after being asked is waiting for a gesture. */
const LOCKED_AFTER_MS = 500;
const NOISE_SECONDS = 2;
const T60 = 6.908;

/** A band of the shared noise at `hz`, `q`: the gain that gives it the RMS of a full-scale sine. */
function noiseNorm(hz: number, q: number, sampleRate: number): number {
  // White noise, uniform in -1..1, has power 1/3 across sampleRate/2; a band-pass passes about (pi/2)(hz/q) of it.
  return Math.SQRT1_2 / Math.sqrt(Math.max(1e-9, (Math.PI * hz) / (3 * q * sampleRate)));
}

interface Voice {
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  gainA: GainNode;
  gainB: GainNode;
  band: BiquadFilterNode;
  gainN: GainNode;
  pan: StereoPannerNode;
}

// What was last sent for each continuous parameter: a frame that changes nothing schedules nothing.
const SENT_AIR = 0, SENT_AIR_HZ = 1, SENT_TENSION = 2, SENT_BEAT = 3, SENT_THIN = 4, SENT_DUCK = 5, SENT_MASTER = 6, SENT_AIR_TOP = 7, SENT_SIZE = 8;

/**
 * The graph. Made once for a context; `apply` is everything it does afterwards. Exported for the
 * probe, which drives it with frames no map would make (every voice at once) to prove the ceiling.
 */
export class WorkbenchSynth {
  readonly ctx: BaseAudioContext;
  private readonly voices: Voice[] = [];
  private readonly noise: AudioBufferSourceNode;
  private readonly airBand: BiquadFilterNode;
  private readonly airTop: BiquadFilterNode;
  private readonly airGain: GainNode;
  private readonly tensionA: OscillatorNode;
  private readonly tensionB: OscillatorNode;
  private readonly tensionGain: GainNode;
  private readonly sum: GainNode;
  private readonly thin: BiquadFilterNode;
  private readonly duck: GainNode;
  private readonly limiter: WaveShaperNode;
  private readonly master: GainNode;
  private readonly sent = new Float64Array(SENT_SIZE).fill(Number.NaN);
  private readonly nyquist: number;
  /** Voices started since construction. */
  started = 0;

  constructor(ctx: BaseAudioContext, out: AudioNode = ctx.destination) {
    this.ctx = ctx;
    this.nyquist = ctx.sampleRate / 2;

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(out);
    this.limiter = ctx.createWaveShaper();
    this.limiter.curve = limiterCurve();
    // No oversampling: its filter can ring past the curve's ends, and the ceiling is the point.
    this.limiter.oversample = 'none';
    this.limiter.connect(this.master);
    this.duck = ctx.createGain();
    this.duck.connect(this.limiter);
    this.thin = ctx.createBiquadFilter();
    this.thin.type = 'highpass';
    this.thin.frequency.value = WB_SOUND.thinLoHz;
    this.thin.Q.value = Math.SQRT1_2;
    this.thin.connect(this.duck);
    this.sum = ctx.createGain();
    this.sum.connect(this.thin);

    // The noise: two seconds of xorshift from a fixed seed, looped. The same samples every time.
    const length = Math.floor(ctx.sampleRate * NOISE_SECONDS);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let s = 0x2f6e2b1;
    for (let i = 0; i < length; i++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      data[i] = (s | 0) / 0x80000000;
    }
    this.noise = ctx.createBufferSource();
    this.noise.buffer = buffer;
    this.noise.loop = true;

    for (let i = 0; i < WB_SOUND.polyphony; i++) {
      const pan = ctx.createStereoPanner();
      pan.connect(this.sum);
      const make = (): [OscillatorNode, GainNode] => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        osc.connect(gain);
        gain.connect(pan);
        osc.start();
        return [osc, gain];
      };
      const [oscA, gainA] = make();
      const [oscB, gainB] = make();
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      const gainN = ctx.createGain();
      gainN.gain.value = 0;
      this.noise.connect(band);
      band.connect(gainN);
      gainN.connect(pan);
      this.voices.push({ oscA, oscB, gainA, gainB, band, gainN, pan });
    }

    this.airBand = ctx.createBiquadFilter();
    this.airBand.type = 'bandpass';
    this.airBand.frequency.value = WB_SOUND.airLoHz;
    this.airBand.Q.value = WB_SOUND.airQ;
    // Above the band a low-pass, so the top falls away three times as fast: the air is wind, not hiss.
    this.airTop = ctx.createBiquadFilter();
    this.airTop.type = 'lowpass';
    this.airTop.frequency.value = WB_SOUND.airLoHz * WB_SOUND.airTop;
    this.airTop.Q.value = Math.SQRT1_2;
    this.airGain = ctx.createGain();
    this.airGain.gain.value = 0;
    this.noise.connect(this.airBand);
    this.airBand.connect(this.airTop);
    this.airTop.connect(this.airGain);
    this.airGain.connect(this.sum);

    this.tensionGain = ctx.createGain();
    this.tensionGain.gain.value = 0;
    this.tensionGain.connect(this.sum);
    const half = ctx.createGain();
    half.gain.value = 0.5;
    half.connect(this.tensionGain);
    this.tensionA = ctx.createOscillator();
    this.tensionA.frequency.value = WB_SOUND.tensionHz;
    this.tensionA.connect(half);
    this.tensionB = ctx.createOscillator();
    this.tensionB.frequency.value = WB_SOUND.tensionHz + WB_SOUND.beatLoHz;
    this.tensionB.connect(half);
    this.tensionA.start();
    this.tensionB.start();
    this.noise.start();
  }

  /** Do what one frame of the map says, as of `when` on the context's clock. */
  apply(frame: SoundFrame, when: number = this.ctx.currentTime): void {
    for (let i = 0; i < frame.count; i++) this.trigger(frame.triggers[i]!, when);
    const ref = WB_SOUND.ref;
    if (frame.airGain > 0) {
      this.set(SENT_AIR_HZ, this.airBand.frequency, frame.airHz, when, 0.03, 1);
      this.set(SENT_AIR_TOP, this.airTop.frequency, Math.min(frame.airHz * WB_SOUND.airTop, this.nyquist * 0.9), when, 0.03, 1);
    }
    this.set(SENT_AIR, this.airGain.gain, frame.airGain * ref * noiseNorm(frame.airHz, WB_SOUND.airQ, this.ctx.sampleRate), when, 0.02, 1e-6);
    if (frame.tensionGain > 0) this.set(SENT_BEAT, this.tensionB.frequency, WB_SOUND.tensionHz + frame.tensionBeatHz, when, 0.03, 0.05);
    this.set(SENT_TENSION, this.tensionGain.gain, frame.tensionGain * ref, when, 0.015, 1e-6);
    this.set(SENT_THIN, this.thin.frequency, frame.thinHz, when, 0.05, 0.5);
    // Out of his way at once, back more slowly.
    this.set(SENT_DUCK, this.duck.gain, frame.duck, when, frame.duck < this.sent[SENT_DUCK]! ? 0.008 : 0.08, 1e-4);
    if (frame.master > 0 && !(this.sent[SENT_MASTER]! > 0)) {
      // Opening from silence there is nothing to click, and a fade would swallow the attack of whatever is struck in this same frame.
      this.sent[SENT_MASTER] = frame.master;
      this.master.gain.cancelScheduledValues(when);
      this.master.gain.setValueAtTime(frame.master, when);
    } else {
      this.set(SENT_MASTER, this.master.gain, frame.master, when, MASTER_TAU_S, 1e-4);
    }
  }

  private set(index: number, param: AudioParam, value: number, when: number, tau: number, epsilon: number): void {
    if (Math.abs(value - this.sent[index]!) <= epsilon) return;
    this.sent[index] = value;
    param.setTargetAtTime(value, when, tau);
  }

  /** Start one sound on the voice the map chose. Schedules envelopes; builds nothing. */
  trigger(tr: SoundTrigger, when: number = this.ctx.currentTime): void {
    const voice = this.voices[tr.slot];
    const recipe = SOUND_RECIPES[tr.cue];
    if (!voice || !recipe) return;
    voice.pan.pan.setValueAtTime(Math.max(-1, Math.min(1, tr.pan)), when);
    let tones = 0;
    let noise = false;
    for (const layer of recipe.layers) {
      const amp = WB_SOUND.ref * tr.gain * dbToGain(layer.db) * (layer.bright ? 0.35 + 0.65 * tr.bright : 1);
      const start = when + layer.at / 1000;
      if (layer.src === 'tone') {
        if (tones >= 2) continue;
        const osc = tones === 0 ? voice.oscA : voice.oscB;
        const gain = tones === 0 ? voice.gainA : voice.gainB;
        tones++;
        const wave = layer.wave ?? 'sine';
        if (osc.type !== wave) osc.type = wave;
        osc.frequency.cancelScheduledValues(when);
        osc.frequency.setValueAtTime(Math.min(layer.hz * tr.rate, this.nyquist * 0.9), start);
        this.envelope(gain.gain, when, layer, amp);
      } else {
        if (noise) continue;
        noise = true;
        const q = layer.q ?? 1;
        voice.band.frequency.cancelScheduledValues(when);
        voice.band.frequency.setValueAtTime(Math.min(layer.hz, this.nyquist * 0.9), start);
        voice.band.Q.cancelScheduledValues(when);
        voice.band.Q.setValueAtTime(q, start);
        this.envelope(voice.gainN.gain, when, layer, amp * noiseNorm(layer.hz, q, this.ctx.sampleRate));
      }
    }
    // What this sound does not use of the voice is put down, in case the voice was taken from another.
    if (tones < 1) this.quiet(voice.gainA.gain, when);
    if (tones < 2) this.quiet(voice.gainB.gain, when);
    if (!noise) this.quiet(voice.gainN.gain, when);
    this.started++;
  }

  /**
   * One layer's envelope: from whatever the gain is now (zero, unless the voice was taken over, and
   * then there is no click) up to `amp` in the attack, held, then one exponential fall, and zero at
   * the time it has fallen 60 dB.
   */
  private envelope(param: AudioParam, when: number, layer: SoundLayer, amp: number): void {
    const start = when + layer.at / 1000;
    const attack = Math.max(0.0003, layer.attack / 1000);
    // A ramp starts from the event BEFORE it, however old: anchor it here, or it would start from the end of the last sound.
    param.cancelScheduledValues(when);
    param.setValueAtTime(param.value, when);
    if (layer.at > 0) {
      param.setTargetAtTime(0, when, 0.002);
      param.setValueAtTime(0, start);
    }
    param.linearRampToValueAtTime(amp, start + attack);
    const fall = start + attack + layer.hold / 1000;
    param.setTargetAtTime(0, fall, layer.t60 / 1000 / T60);
    param.setValueAtTime(0, fall + layer.t60 / 1000);
  }

  private quiet(param: AudioParam, when: number): void {
    param.cancelScheduledValues(when);
    param.setValueAtTime(param.value, when);
    param.setTargetAtTime(0, when, 0.002);
    param.setValueAtTime(0, when + 0.02);
  }

  /** Everything to zero, quickly: before the device is let go. */
  hush(when: number = this.ctx.currentTime): void {
    this.sent[SENT_MASTER] = 0;
    this.master.gain.cancelScheduledValues(when);
    this.master.gain.setTargetAtTime(0, when, MASTER_TAU_S);
  }

  dispose(): void {
    const stop = (node: AudioScheduledSourceNode): void => { try { node.stop(); } catch { /* never started, or already stopped */ } };
    for (const v of this.voices) { stop(v.oscA); stop(v.oscB); v.pan.disconnect(); }
    stop(this.tensionA);
    stop(this.tensionB);
    stop(this.noise);
    this.master.disconnect();
  }
}

/* ────────────────────────── the sound in the window ────────────────────────── */

export type SoundState =
  /** The setting is off. */
  | 'off'
  /** No context yet: `resume()` has not been called. */
  | 'idle'
  /** Asked to start and not started: Chromium is waiting for a click or a key in the window. */
  | 'locked'
  /** The device is let go: nothing can sound just now. */
  | 'suspended'
  | 'running'
  | 'closed';

export interface SoundStats {
  state: SoundState;
  mode: SoundMode;
  level: number;
  sampleRate: number | null;
  /** The browser's own figures for the device, ms: what it buffers, and what it believes the device adds. Null until there is a context; the second is 0 until it has run. */
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  /** Voices started; and voices the map asked for while the device was not running, which were not played and are not owed. */
  started: number;
  unheard: number;
  map: SoundCounts;
  /** Why there is no sound, when a context could not be made. */
  error: string | null;
}

/** An input whose time is filled in here when the caller has none: the Workbench's clock as of the last frame, carried forward. */
type Timeless<T> = T extends { t: number } ? Omit<T, 't'> & { t?: number } : never;

export interface WorkbenchSound {
  /** ONE object to refill each frame and hand to `quantities`: the frame loop allocates nothing. */
  readonly input: SoundQuantities;
  /** Something that happened once (a tap landed, a refusal, a file lifting, an agent waiting). */
  event(e: Timeless<SoundEvent>): void;
  /** Once a frame: what the Workbench measured. */
  quantities(q: SoundQuantities): void;
  /** The room: `speech:levels`, `speech:state`, the listening phase, `voice:wake`. */
  voice(v: Timeless<VoiceInput>): void;
  setMode(mode: SoundMode): void;
  setLevel(level: number): void;
  /** Read `hologram.workbench` (or anything else: it is read defensively) and apply it. */
  configure(raw: unknown): void;
  /** He is going inside: sound may run. Makes the AudioContext the first time. */
  resume(): void;
  /** Nothing may sound until `resume()`: the device is let go. */
  suspend(): void;
  dispose(): void;
  stats(): SoundStats;
}

export interface WorkbenchSoundOptions {
  /** `hologram.workbench`, or a status carrying `sound` and `soundLevel`, or nothing: read by `readSoundSettings`. */
  settings?: unknown;
  /** Render into this context instead of the speakers (the probe's OfflineAudioContext). Its lifecycle is the caller's. */
  context?: BaseAudioContext;
  /** How the AudioContext is made, for a test. */
  createContext?: () => AudioContext;
  /** Whose visibility to follow. Default: this page's. Null: nobody's. */
  document?: Document | null;
}

export function createWorkbenchSound(options: WorkbenchSoundOptions = {}): WorkbenchSound {
  const map = new WorkbenchSoundMap(readSoundSettings(options.settings));
  const external = options.context ?? null;
  const doc: Document | null = external ? null : options.document !== undefined ? options.document : typeof document !== 'undefined' ? document : null;
  const input = createSoundQuantities();

  let ctx: BaseAudioContext | null = external;
  let synth: WorkbenchSynth | null = external ? new WorkbenchSynth(external) : null;
  /** `resume()` has been called and `suspend()` has not since. */
  let wanted = external !== null;
  let disposed = false;
  let error: string | null = null;
  /** A context could not be made: it is not tried again until he next goes inside. */
  let broken = false;
  let unheard = 0;
  let idleSince = -1;
  let wakeAskedAt = -1;
  let waking = false;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let unlockArmed = false;
  // The Workbench's clock as of the last frame, and this window's clock then: an input that arrives between frames is stamped from them.
  let clockT = 0;
  let clockAt = 0;

  const own = (): AudioContext | null => (external ? null : (ctx as AudioContext | null));
  const running = (): boolean => ctx !== null && (external !== null || ctx.state === 'running');
  const stamp = (t: number | undefined): number => {
    if (typeof t === 'number' && Number.isFinite(t)) return t;
    // Offline there is no window clock to carry it forward by: it is the last frame's.
    return external ? clockT : clockT + Math.min(250, Math.max(0, performance.now() - clockAt));
  };

  const unlock = (): void => {
    const c = own();
    if (!c || disposed || !wanted) return;
    if (c.state === 'suspended') void c.resume().then(() => { wakeAskedAt = -1; disarmUnlock(); }).catch(() => undefined);
  };
  const armUnlock = (): void => {
    if (unlockArmed || !doc) return;
    unlockArmed = true;
    doc.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    doc.addEventListener('keydown', unlock, { capture: true, passive: true });
  };
  const disarmUnlock = (): void => {
    if (!unlockArmed || !doc) return;
    unlockArmed = false;
    doc.removeEventListener('pointerdown', unlock, { capture: true });
    doc.removeEventListener('keydown', unlock, { capture: true });
  };

  const cancelSleep = (): void => {
    if (sleepTimer !== null) { clearTimeout(sleepTimer); sleepTimer = null; }
  };
  /** Fade, then let the device go. */
  const sleep = (): void => {
    const c = own();
    if (!c || c.state !== 'running' || sleepTimer !== null) return;
    synth?.hush();
    sleepTimer = setTimeout(() => {
      sleepTimer = null;
      if (c.state === 'running') void c.suspend().catch(() => undefined);
    }, FADE_OUT_MS);
  };
  /** Make the context if there is none, and start it if it is stopped. */
  const wake = (): void => {
    if (external || disposed || broken) return;
    cancelSleep();
    if (!ctx) {
      try {
        ctx = options.createContext ? options.createContext() : new AudioContext({ latencyHint: 'interactive' });
        synth = new WorkbenchSynth(ctx);
        error = null;
      } catch (err) {
        ctx = null;
        synth = null;
        broken = true;
        error = (err as Error)?.message ?? String(err);
        return;
      }
    }
    const c = ctx as AudioContext;
    if (c.state !== 'suspended') { wakeAskedAt = -1; return; }
    // Asked once: while Chromium holds the answer (it wants a gesture) nothing is asked again, and the gesture's own listener does it.
    if (waking) return;
    waking = true;
    if (wakeAskedAt < 0) wakeAskedAt = performance.now();
    armUnlock();
    void c.resume().then(() => { wakeAskedAt = -1; disarmUnlock(); }).catch(() => undefined).finally(() => { waking = false; });
  };

  /** One frame of the map, to the graph; and the device kept only while something can sound. */
  const pump = (frame: SoundFrame): void => {
    if (disposed) return;
    const audible = frame.master > 0;
    if (!wanted) { unheard += frame.count; return; }
    if (!external) {
      if (audible) {
        idleSince = -1;
        wake();
      } else if (ctx && ctx.state === 'running') {
        const now = performance.now();
        if (idleSince < 0) idleSince = now;
        else if (now - idleSince > IDLE_SUSPEND_MS) sleep();
      }
    }
    if (synth && ctx && running()) synth.apply(frame, ctx.currentTime);
    else unheard += frame.count;
  };

  const onVisibility = (): void => {
    if (!doc) return;
    pump(map.setHidden(doc.hidden));
    // Hidden, the frame loop stops and would never count the idle out: let the device go now.
    if (doc.hidden) sleep();
  };
  if (doc) {
    doc.addEventListener('visibilitychange', onVisibility);
    map.setHidden(doc.hidden);
  }

  const setMode = (mode: SoundMode): void => {
    pump(map.setMode(mode));
    if (map.settings.mode === 'off') sleep();
  };

  return {
    input,
    event(e) { pump(map.event({ ...e, t: stamp(e.t) } as SoundEvent)); },
    quantities(q) {
      clockT = q.t;
      clockAt = external ? 0 : performance.now();
      pump(map.quantities(q));
    },
    voice(v) { pump(map.voice({ ...v, t: stamp(v.t) } as VoiceInput)); },
    setMode,
    setLevel(level) { pump(map.setLevel(level)); },
    configure(raw) {
      const s = readSoundSettings(raw);
      map.setLevel(s.level);
      setMode(s.mode);
    },
    resume() {
      if (disposed) return;
      wanted = true;
      broken = false;
      idleSince = -1;
      // The setting is off: no context is made for a sound nobody asked for.
      if (map.settings.mode !== 'off') wake();
    },
    suspend() {
      wanted = false;
      sleep();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelSleep();
      disarmUnlock();
      doc?.removeEventListener('visibilitychange', onVisibility);
      synth?.dispose();
      const c = own();
      if (c && c.state !== 'closed') void c.close().catch(() => undefined);
      synth = null;
      ctx = null;
    },
    stats() {
      const c = own();
      const settings = map.settings;
      let state: SoundState;
      if (disposed) state = 'closed';
      else if (settings.mode === 'off') state = 'off';
      else if (!ctx) state = 'idle';
      else if (running()) state = 'running';
      else if (wanted && wakeAskedAt >= 0 && performance.now() - wakeAskedAt > LOCKED_AFTER_MS) state = 'locked';
      else state = 'suspended';
      return {
        state,
        mode: settings.mode,
        level: settings.level,
        sampleRate: ctx ? ctx.sampleRate : null,
        baseLatencyMs: c ? c.baseLatency * 1000 : null,
        outputLatencyMs: c ? (c.outputLatency ?? 0) * 1000 : null,
        started: synth ? synth.started : 0,
        unheard,
        map: { ...map.counts },
        error
      };
    }
  };
}
