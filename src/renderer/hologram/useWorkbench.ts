import { useCallback, useEffect, useRef, useState } from 'react';
import { workbenchKey } from '@shared/workbench-control.js';
import type { WorkbenchHandSample } from '@shared/workbench-hands.js';
import { WORKBENCH_DEFAULT_FRACTION, WORKBENCH_DEFAULT_SOUND, nextSoundMode, type WorkbenchRequest, type WorkbenchSoundMode, type WorkbenchStatus } from '@shared/workbench-layout.js';
import type { HandsSource } from '@shared/workbench-motion.js';
import { readWorldSnapshot, type WorldSnapshot } from '@shared/workbench-slots.js';
import { useGestureOsSelect, type GestureOsSnapshot } from './gestureOs.js';
import type { HologramRenderer, PassTimes } from './renderer.js';
import { createWorkbenchSound, type WorkbenchSound } from './sound.js';
import type { WorkbenchReadout } from './workbench.js';
import { SOUND_WORDS, type MapWords } from './workbench-words.js';

/**
 * The Workbench in the page (docs/14-WORKBENCH.md): going inside and coming back out, the keyboard,
 * and the words. HologramApp.tsx wires what this returns; the scene actions themselves are carried
 * out by `renderer.workbench` (./workbench.ts), which this only feeds.
 *
 * GOING INSIDE is three things in order: ask main to fill a display with the window
 * (`hologram:setWorkbench`), wait for the window and its canvas to have their new size, then ask the
 * camera to go in, which is refused in words when the canvas is too small. Each step has its way to
 * fail and none leaves the window stuck:
 *
 *   - no WebGL2 (the 2D sphere is drawing), or the camera's shader did not compile: said, nothing moves;
 *   - main cannot fill a display (none connected, an older main): said, and it goes inside in the
 *     window as it is, if that is large enough;
 *   - too small to go inside: said, and the window is put back;
 *   - the Workbench's display is unplugged while inside: main puts the window back and sends
 *     `hologram:control` (op `workbench`, off); the camera comes out and the caption says why.
 *
 * COMING OUT is the reverse: the camera first, and the window goes back when it is out.
 *
 * Nothing here opens, runs or writes anything but the layout: `hologram:setWorkbench` is the only
 * channel it calls, and that channel lays out this window and remembers which display.
 *
 * LIVE HANDS (2026-11-30). While the window has the Workbench layout main pushes `workbench:hands`,
 * one sample per camera frame, to this window alone (src/main/services/workbench-hands.ts). This
 * subscribes for as long as the page lives and hands each sample to `renderer.workbench.hand`; it
 * also tells the controller what main's gesture status says of the camera, so the inside of the
 * globe can say "switched off" and "no camera" as two different things. It ASKS main for nothing:
 * there is no channel for hands, only the event, and main decides when to send it.
 *
 * HANDS WHEREVER THE GLOBE IS INSIDE (2026-11-30). Main routes hands by the window's Workbench LAYOUT.
 * When no display could be filled the globe still goes inside, in the window as it is, and main did
 * not know: no hand reached it. The page now SAYS so (`hologram:setWorkbench` with `inside: true`,
 * and `on: false` on the way out, which means out), so main can route by where the globe is rather
 * than by how large the window is (packages/shared/workbench-layout.ts `workbenchHasHands`).
 *
 * THE MAP (2026-11-30). Main pushes its whole map as `workbench:world` while the window has the
 * Workbench. Each one is CHECKED here (`readWorldSnapshot`) and handed to `renderer.world.setSnapshot`
 * whole, or refused whole, in words, with the wall left showing what it had: a map that does not
 * parse is never half-drawn. Until one has come the wall holds this session's files and says so.
 *
 * THE SOUND (2026-11-30; ./sound.ts). Made HERE, the first time he goes inside: that is his act (a
 * click, a key, a sentence, a hand), so nothing that only draws ever holds a sound. `resume()` at the
 * top of `goInside` (still inside his gesture), `suspend()` when the window is put back; hidden, it
 * lets the device go by itself. The setting is `hologram.workbench.sound`: main's answer is applied
 * when it carries one, the S key and the readout's button step it, and main is asked to remember it.
 */

const POLL_MS = 100;
/** The camera is this close to outside: the window can go back. */
const OUT_ENOUGH = 0.01;

export interface WorkbenchUi {
  /** The Workbench has the window: its layout class is on. */
  on: boolean;
  readout: WorkbenchReadout | null;
  layout: WorkbenchStatus | null;
  /** The last frame's budget, while the Workbench is on. */
  passes: PassTimes | null;
  /** Whose map is on the wall, for the readout's line. */
  map: MapWords;
  /** The sound's setting, whether main remembers it, the device's own word, and the control that steps it. */
  soundMode: WorkbenchSoundMode;
  soundSaved: boolean | null;
  soundState: string | null;
  cycleSound(): void;
  /** The sound itself, once he has gone inside: HologramApp tells it of JARVIS's voice and the microphone (`voice`). */
  sound: React.MutableRefObject<WorkbenchSound | null>;
  /** The whole help is open (H). */
  help: boolean;
  goInside(): Promise<void>;
  comeOut(): void;
  toggle(): void;
}

const NO_MAP: MapWords = { fromMain: false, files: 0, countries: 0, refused: null, supported: true };
const sameMap = (a: MapWords, b: MapWords): boolean => a.fromMain === b.fromMain && a.files === b.files && a.countries === b.countries && a.refused === b.refused && a.supported === b.supported;

/** What main said, without the wrapper Electron puts round an error thrown in a handler. */
function message(err: unknown): string {
  return ((err as Error)?.message ?? String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

/** Two frames in a row with the same window size, or 600 ms: the window has been laid out and the canvas has followed. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    let w = window.innerWidth;
    let h = window.innerHeight;
    let same = 0;
    let frames = 0;
    let done = false;
    const finish = (): void => { if (!done) { done = true; resolve(); } };
    const tick = (): void => {
      if (done) return;
      frames++;
      if (window.innerWidth === w && window.innerHeight === h) same++;
      else { same = 0; w = window.innerWidth; h = window.innerHeight; }
      if (same >= 3 || frames > 60) finish();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // A hidden window draws no frames: do not wait for one.
    window.setTimeout(finish, 600);
  });
}

function sameReadout(a: WorkbenchReadout | null, b: WorkbenchReadout): boolean {
  return a !== null && a.rest === b.rest && a.active === b.active && a.hit === b.hit && Math.round(a.lat) === Math.round(b.lat) && Math.round(a.lon) === Math.round(b.lon) &&
    a.hover?.id === b.hover?.id && a.selected?.id === b.selected?.id && a.context === b.context && a.radius.toFixed(2) === b.radius.toFixed(2) && a.unavailable === b.unavailable &&
    a.hands.state === b.hands.state && a.hands.phase === b.hands.phase && Math.round(a.hands.dwell * 10) === Math.round(b.hands.dwell * 10) &&
    a.card === b.card && a.hands.second === b.hands.second;
}

/**
 * What main's gesture status says of the camera, as one word (packages/shared/workbench-motion.ts
 * `HandsSource`). The window decides nothing from it but what to SAY: frames that are arriving are
 * believed over a status that has not caught up.
 */
export function handsSourceOf(snap: GestureOsSnapshot): HandsSource {
  const status = snap.status;
  if (!snap.supported || !status) return 'unknown';
  if (!status.enabled || status.phase === 'off') return 'off';
  if (status.phase === 'starting' || status.phase === 'checking') return 'starting';
  if (status.phase === 'fault' || !status.daemon || status.daemon.device === null) return 'fault';
  return 'live';
}

export function useWorkbench(options: {
  renderer: React.MutableRefObject<HologramRenderer | null>;
  /** The 2D sphere is drawing: there is no WebGL2 in this window. */
  legacy: boolean;
  note: (line: string, ms?: number) => void;
  /** The perf readout is up: keep the pass times fresh. */
  perf: boolean;
}): WorkbenchUi {
  const { renderer, legacy, note, perf } = options;
  const [on, setOn] = useState(false);
  const [readout, setReadout] = useState<WorkbenchReadout | null>(null);
  const [layout, setLayout] = useState<WorkbenchStatus | null>(null);
  const [passes, setPasses] = useState<PassTimes | null>(null);
  const onRef = useRef(false);
  const busy = useRef(false);
  const leaving = useRef(false);
  const legacyRef = useRef(legacy);
  legacyRef.current = legacy;
  const [map, setMap] = useState<MapWords>(NO_MAP);
  const [help, setHelp] = useState(false);
  const [soundMode, setSoundMode] = useState<WorkbenchSoundMode>(WORKBENCH_DEFAULT_SOUND);
  const [soundSaved, setSoundSaved] = useState<boolean | null>(null);
  const [soundState, setSoundState] = useState<string | null>(null);
  const sound = useRef<WorkbenchSound | null>(null);
  const soundModeRef = useRef<WorkbenchSoundMode>(WORKBENCH_DEFAULT_SOUND);
  /** The map: why the last one was refused; a good one that came before there was a renderer to give it to; whether the bridge has the event. */
  const mapRefused = useRef<string | null>(null);
  const mapWaiting = useRef<WorldSnapshot | null>(null);
  const mapSupported = useRef(true);

  // THE MAP: main's snapshots, checked, to the world layer. Whole or not at all.
  useEffect(() => {
    let off: () => void = () => undefined;
    try {
      off = (window.skynet.on as unknown as (event: string, handler: (payload: unknown) => void) => () => void)('workbench:world', (raw) => {
        const read = readWorldSnapshot(raw);
        if (!read.ok) {
          // Refused, in words, and the wall goes on showing what it had.
          mapRefused.current = read.reason;
          console.warn(`[workbench] the map from main was refused: ${read.reason}`);
          note(`THE MAP FROM MAIN WAS REFUSED — ${read.reason}`, 8000);
          return;
        }
        mapRefused.current = null;
        const r = renderer.current;
        if (r) r.world.setSnapshot(read.snapshot);
        else mapWaiting.current = read.snapshot;
      });
    } catch {
      // An older preload has no such event: the wall is this session's files, and the readout says to restart for the map.
      mapSupported.current = false;
    }
    return () => off();
  }, [note, renderer]);

  // The sound is let go of with the page.
  useEffect(() => () => { sound.current?.dispose(); sound.current = null; }, []);

  // Live hands: main's samples, to the controller. Subscribed once; main sends only while the Workbench has the window.
  useEffect(() => {
    let off: () => void = () => undefined;
    try {
      off = window.skynet.on('workbench:hands', (sample: WorkbenchHandSample) => { renderer.current?.workbench.hand(sample); });
    } catch { /* an older preload has no such event: the mouse and the keys still work, and the globe says HANDS OFF */ }
    return () => off();
  }, [renderer]);

  // What main says of the camera, for the words and the glyph inside the globe.
  const source = useGestureOsSelect(handsSourceOf);
  useEffect(() => { renderer.current?.workbench.setHandsSource(source); }, [renderer, source, on]);

  const ask = useCallback(async (req: WorkbenchRequest): Promise<WorkbenchStatus | null> => {
    const fn = (window.skynet as unknown as Record<string, ((r: WorkbenchRequest) => Promise<{ workbench?: WorkbenchStatus }>) | undefined>)['hologram:setWorkbench'];
    if (typeof fn !== 'function') return null;
    return (await fn(req)).workbench ?? null;
  }, []);

  const putBack = useCallback(async (): Promise<void> => {
    leaving.current = false;
    // The window first, so the picture is never drawn at the wrong fraction for the size it has.
    try {
      const st = await ask({ on: false });
      if (st) setLayout(st);
      if (st?.note) note(st.note, 6000);
    } catch (err) {
      note(`THE WINDOW DID NOT GO BACK — ${message(err)}`, 6000);
    }
    renderer.current?.workbench.setLayout(false, 1);
    // Outside: nothing may sound until he goes in again (./sound.ts lets the device go).
    sound.current?.suspend();
    onRef.current = false;
    setOn(false);
    setReadout(null);
    setPasses(null);
    setHelp(false);
  }, [ask, note, renderer]);

  /** Main's answer carries the saved sound, when main sends it: applied, and shown. Without it the window keeps what it has. */
  const takeSound = useCallback((st: WorkbenchStatus | null): void => {
    if (!st || st.sound === undefined) return;
    soundModeRef.current = st.sound;
    setSoundMode(st.sound);
    setSoundSaved(true);
    sound.current?.configure(st);
  }, []);

  const goInside = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    const r = renderer.current;
    if (!r) { note(legacyRef.current ? 'THE WORKBENCH NEEDS WEBGL2 — THIS WINDOW IS DRAWING THE 2D SPHERE' : 'THE GLOBE IS NOT DRAWING YET', 6000); return; }
    if (r.workbench.unavailable) { note(r.workbench.unavailable, 6000); return; }
    // Already inside, or on the way: turning back from a leave is an enter.
    if (onRef.current && !leaving.current) return;
    if (onRef.current && leaving.current) { leaving.current = false; r.workbench.enter(performance.now()); return; }
    busy.current = true;
    leaving.current = false;
    // THE SOUND, made on this act of his and never before, and woken while it is still his click or his key
    // (before the first await). A window whose sound cannot be made goes inside in silence.
    if (!sound.current) {
      try { sound.current = createWorkbenchSound({ settings: { sound: soundModeRef.current } }); } catch (err) { console.warn(`[workbench] no sound: ${message(err)}`); }
    }
    if (sound.current) { r.workbench.sound = sound.current; sound.current.resume(); }
    let fraction = WORKBENCH_DEFAULT_FRACTION;
    let said: string | null = null;
    let filled = false;
    try {
      const st = await ask({ on: true });
      if (st) { setLayout(st); fraction = st.fraction; said = st.note ?? null; filled = st.on; takeSound(st); }
      else said = 'RESTART SKYNETOS FOR THE FULLSCREEN WORKBENCH — INSIDE, IN THE WINDOW';
    } catch (err) {
      said = `NO DISPLAY FOR THE WORKBENCH — ${message(err)} — INSIDE, IN THE WINDOW`;
    }
    onRef.current = true;
    setOn(true);
    r.workbench.setLayout(true, fraction);
    // The button that was pressed keeps the focus otherwise, and Enter would press it again.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await settled();
    // Asked to come out while the window was still being laid out: do not go in after all.
    if (leaving.current) { busy.current = false; await putBack(); return; }
    const went = r.workbench.enter(performance.now());
    busy.current = false;
    if (!went.ok) {
      note(went.reason ?? 'IT CANNOT GO INSIDE', 6000);
      await putBack();
      return;
    }
    // Inside, and no display was filled: main is TOLD the globe is inside, so the hands follow the globe, not the
    // window's size. (A main that does not know the word answers as it always did; nothing is lost by saying it.)
    if (!filled) void ask({ inside: true }).catch(() => undefined);
    if (said) note(said, 6000);
  }, [ask, note, putBack, renderer, takeSound]);

  /** The sound, one step on: subtle, full, off. Heard at once; main is asked to remember it. */
  const cycleSound = useCallback((): void => {
    const next = nextSoundMode(soundModeRef.current);
    soundModeRef.current = next;
    setSoundMode(next);
    sound.current?.setMode(next);
    note(`WORKBENCH SOUND ${SOUND_WORDS[next]}`, 2000);
    void ask({ sound: next }).then((st) => setSoundSaved(st?.sound === next), () => setSoundSaved(false));
  }, [ask, note]);

  const comeOut = useCallback((): void => {
    const r = renderer.current;
    if (!r || !(onRef.current || busy.current)) return;
    r.workbench.leave(performance.now());
    leaving.current = true;
  }, [renderer]);

  const toggle = useCallback((): void => {
    if (onRef.current && !leaving.current) comeOut();
    else void goInside();
  }, [comeOut, goInside]);

  const nextDisplay = useCallback(async (): Promise<void> => {
    try {
      const st = await ask({ on: true, display: 'next' });
      if (!st) { note('RESTART SKYNETOS TO MOVE THE WORKBENCH'); return; }
      setLayout(st);
      renderer.current?.workbench.setLayout(true, st.fraction);
      note(st.note ?? `WORKBENCH ON DISPLAY ${st.display ?? '?'} OF ${st.displays.length}`, 2500);
    } catch (err) {
      note(`THE WORKBENCH DID NOT MOVE — ${message(err)}`, 6000);
    }
  }, [ask, note, renderer]);

  // The words, ten times a second while it is on; and the end of a leave, when the window goes back.
  useEffect(() => {
    if (!on) return;
    const tick = (): void => {
      const r = renderer.current;
      if (!r) return;
      const ro = r.workbench.readout();
      setReadout((prev) => (sameReadout(prev, ro) ? prev : ro));
      // A map that came before the renderer did; a renderer made again after the sound was.
      if (mapWaiting.current) { r.world.setSnapshot(mapWaiting.current); mapWaiting.current = null; }
      if (sound.current && r.workbench.sound !== sound.current) r.workbench.sound = sound.current;
      const world = r.world.stats();
      const words: MapWords = { fromMain: world.fromMain, files: world.files, countries: world.countries, refused: mapRefused.current, supported: mapSupported.current };
      setMap((prev) => (sameMap(prev, words) ? prev : words));
      const device = sound.current ? sound.current.stats().state : null;
      setSoundState((prev) => (prev === device ? prev : device));
      if (perf) setPasses(r.stats().passes);
      if (leaving.current && !busy.current && ro.enter <= OUT_ENOUGH) void putBack();
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => window.clearInterval(timer);
  }, [on, perf, putBack, renderer]);

  // The keyboard: F11 from anywhere; the rest only while the Workbench is on and nobody is typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);
      const active = onRef.current;
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault();
        void nextDisplay();
        return;
      }
      // S: the sound, one step on. H: the whole help. The page's own keys, as D is (workbench-control.ts `WORKBENCH_KEYS`).
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 's' || event.key === 'S')) {
        event.preventDefault();
        cycleSound();
        return;
      }
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 'h' || event.key === 'H')) {
        event.preventDefault();
        setHelp((open) => !open);
        return;
      }
      // Enter on a focused button presses that button, as it always has.
      if (event.key === 'Enter' && el instanceof HTMLButtonElement) return;
      const action = workbenchKey({ key: event.key, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey }, { active, typing }, event.timeStamp);
      if (!action) return;
      // Escape is the window's STOP first (HologramApp's own handler); it calls `comeOut` after.
      if (action.kind === 'leave' && event.key === 'Escape') return;
      event.preventDefault();
      if (action.kind === 'enter') void goInside();
      else if (action.kind === 'leave') comeOut();
      else renderer.current?.workbench.act(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [comeOut, cycleSound, goInside, nextDisplay, renderer]);

  return { on, readout, layout, passes, map, soundMode, soundSaved, soundState, cycleSound, sound, help, goInside, comeOut, toggle };
}
