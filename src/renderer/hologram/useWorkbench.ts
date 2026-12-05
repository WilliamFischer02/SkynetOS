import { useCallback, useEffect, useRef, useState } from 'react';
import type { TurnState } from '@shared/turn.js';
import type { AgentsReport } from '@shared/workbench-agents.js';
import { readAgentsReport } from '@shared/workbench-agents-view.js';
import { workbenchKey, type WorkbenchKey } from '@shared/workbench-control.js';
import type { DeedBy, DeedResult, WorkbenchDeed } from '@shared/workbench-deeds.js';
import type { WorkbenchHandSample } from '@shared/workbench-hands.js';
import { WORKBENCH_DEFAULT_FRACTION, WORKBENCH_DEFAULT_SOUND, nextSoundMode, type WorkbenchRequest, type WorkbenchSoundMode, type WorkbenchStatus } from '@shared/workbench-layout.js';
import { benchKey, streamAgents, streamSince } from '@shared/workbench-meet.js';
import type { HandsSource } from '@shared/workbench-motion.js';
import { readStations, type StationFile } from '@shared/workbench-nav.js';
import type { WorkbenchSaid } from '@shared/workbench-sentences.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { readSinceReport, sinceLine } from '@shared/workbench-since-view.js';
import { readWorldSnapshot, type WorldSnapshot } from '@shared/workbench-slots.js';
import { wristOf, type WindowTickKind } from '@shared/workbench-ticks.js';
import { useGestureOsSelect, type GestureOsSnapshot } from './gestureOs.js';
import type { HologramRenderer, PassTimes } from './renderer.js';
import { createWorkbenchSound, type WorkbenchSound } from './sound.js';
import type { BenchPorts, WorkbenchReadout } from './workbench.js';
import { SOUND_WORDS, type MapWords, type SeamWords } from './workbench-words.js';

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
 *
 * WAVE 3, JOINED (2026-11-30). Four things were added to the seam, and this is where each crosses it:
 *
 *   `workbench:agents`   main's report of the sessions. READ here (`readAgentsReport`) and handed to
 *   `workbench:since`    `renderer.setAgents` / `renderer.setSince` whole, or REFUSED WHOLE in words
 *                        (the caption, and a line of the readout that stays), with the wall left
 *                        showing what it had. In stream mode each is cut at the door
 *                        (packages/shared/workbench-meet.ts `streamAgents`, `streamSince`).
 *   `hologram:deed`      the ONE way a deed that reaches outside this window leaves it: a reach or a
 *                        speak deed and who asked (a hand, the mouse, a key, a voice). Main performs
 *                        it or refuses it in words, and the controller shows the words. View deeds
 *                        never come here: the controller performs them itself.
 *   `hologram:tick`      one word for the wrist, when a hand's own act deserves a tick.
 *
 * THE LATCH is fed from events this window already had (docs/11): `voice:wake`, `turn:state` (the
 * microphone opened by another door; he is speaking; the turn ended) and `voice:heard`. A SENTENCE for
 * the Workbench arrives as `hologram:control` with `said`; HologramApp hands it to `said()` here.
 *
 * THE KEYS, in the order they are asked (no key answers twice; test/workbench-wave3-meet.test.ts):
 * the open ring's own; then the page's three (D, S, H); then this wave's (workbench-meet.ts
 * `benchKey`: I, T, B, 1 to 8, R, W); then the scene actions' (workbench-control.ts `workbenchKey`).
 * Escape is the window's STOP first, always (HologramApp), and then `escape()` here: an open ring
 * closes; otherwise it is the way out.
 *
 * STATIONS are kept by main (src/main/services/workbench-stations.ts), through the layout's own
 * channel: saved with `hologram:setWorkbench({ stations })`, and read from `workbench.stations` in
 * any answer to that channel (`takeStations`). What comes back is checked here as every report is
 * (`readStations`): whole, or refused in words; a single station that cannot be read is left empty
 * and named. `stationsNote` (main could not read its file, or refused a save) is shown in words. A
 * main that answers with neither does not keep them: they last this run, and the readout says so.
 *
 * A sentence's ANSWER is shown in the caption and not spoken: this file invokes the Workbench's
 * three channels and no other (test/workbench-feed.test.ts), and none of them speaks.
 */

const POLL_MS = 100;
/** The camera is this close to outside: the window can go back. */
const OUT_ENOUGH = 0.01;

/** Whose act took the globe out (2026-12-05): a person's, vouched for by the browser, or words. */
export type OutBy = 'hand' | 'sentence';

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
  /** WAVE 3: what main has said of the sessions and of what changed, for the readout's two lines. */
  seam: SeamWords;
  goInside(): Promise<void>;
  /** `by` (2026-12-05): whose act it is, for main once the globe is back out (`onOut`). Left out: the last `markOut`. */
  comeOut(by?: OutBy): void;
  toggle(by?: OutBy): void;
  /** Whose act the next way out is: the page's Escape says so before `escape`, which takes no word. */
  markOut(by: OutBy): void;
  /** Escape, AFTER the window's STOP: an open options ring closes; otherwise it is the way out. */
  escape(): void;
  /** A sentence for the Workbench (`hologram:control`, op `workbench`, `said`): bound and carried out where the globe is. */
  said(said: WorkbenchSaid): void;
}

const NO_MAP: MapWords = { fromMain: false, files: 0, countries: 0, refused: null, supported: true, nodesLeftOut: 0 };
const sameMap = (a: MapWords, b: MapWords): boolean => a.fromMain === b.fromMain && a.files === b.files && a.countries === b.countries && a.refused === b.refused && a.supported === b.supported &&
  a.nodesLeftOut === b.nodesLeftOut;
const NO_SEAM: SeamWords = { agents: null, agentsRefused: null, agentsSupported: true, since: null, sinceRefused: null, sinceSupported: true, sincePlaying: false, sinceUnseen: 0, deeds: true, stations: false };
const sameSeam = (a: SeamWords, b: SeamWords): boolean => a.agents === b.agents && a.agentsRefused === b.agentsRefused && a.agentsSupported === b.agentsSupported && a.since === b.since && a.sinceRefused === b.sinceRefused &&
  a.sinceSupported === b.sinceSupported && a.sincePlaying === b.sincePlaying && a.sinceUnseen === b.sinceUnseen && a.deeds === b.deeds && a.stations === b.stations;
/** One line of what main said of the sessions: how many, how many waiting, and how it knows. */
function agentsWords(report: AgentsReport): string {
  const waiting = report.orbs.filter((o) => o.state === 'waiting').length;
  const hooks = report.hooks === 'on' ? '' : report.hooks === 'partial' ? ' · SOME READ FROM TRANSCRIPTS, SECONDS LATE' : ' · ALL READ FROM TRANSCRIPTS, SECONDS LATE';
  return `${report.orbs.length} ${report.orbs.length === 1 ? 'SESSION' : 'SESSIONS'}${waiting ? ` · ${waiting} WAITING ON YOU` : ''}${hooks}${report.note ? ` · PARTIAL: ${report.note}` : ''}`;
}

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
    a.card === b.card && a.hands.second === b.hands.second &&
    a.orb?.id === b.orb?.id && a.selectedOrb?.id === b.selectedOrb?.id && a.selectedOrb?.state === b.selectedOrb?.state && a.ring === b.ring && a.lens === b.lens && a.only === b.only &&
    a.thread === b.thread && a.threadOn === b.threadOn && a.stations === b.stations && a.turning === b.turning && a.latch === b.latch && a.waiting === b.waiting;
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
  /** Stream mode (docs/07 § Streaming safety): the new plates show no more than a shared screen may. */
  streamMode?: boolean;
  /** The session picker's own setter (HologramApp `chooseSession`): "only this agent's files" sets the picker he already has. */
  filterSession?: (id: string | null) => void;
  /**
   * 2026-12-05 (docs/13, docs/14 § Presence): the globe is back out and main has the window back; this is whose act
   * took it out. `hand`: an event the browser vouched for (OUT clicked, Esc, F11). `sentence`: words, or a click made
   * by script. Main decides from it whether the hands go on on the desktop. Not called for a way out nobody chose.
   */
  onOut?: (by: OutBy) => void;
}): WorkbenchUi {
  const { renderer, legacy, note, perf } = options;
  const streamMode = options.streamMode === true;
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
  // WAVE 3: what main said of the sessions and of what changed, as last read; one that came before there was a renderer; and why one was refused.
  const [seam, setSeam] = useState<SeamWords>(NO_SEAM);
  const seamRef = useRef<{ agents: string | null; agentsRefused: string | null; agentsSupported: boolean; since: string | null; sinceRefused: string | null; sinceSupported: boolean }>(
    { agents: null, agentsRefused: null, agentsSupported: true, since: null, sinceRefused: null, sinceSupported: true });
  const agentsWaiting = useRef<AgentsReport | null>(null);
  const sinceWaiting = useRef<SinceReport | null>(null);
  // STATIONS: what main last answered with, for a renderer that was not there yet; whether main keeps them at all; the last reason it gave.
  const stationsWaiting = useRef<StationFile | null>(null);
  const stationsKept = useRef(false);
  const stationsSaid = useRef<string | null>(null);
  const askRef = useRef<(req: WorkbenchRequest) => Promise<WorkbenchStatus | null>>(() => Promise.resolve(null));
  const takeStationsRef = useRef<(st: WorkbenchStatus | null) => void>(() => undefined);
  const filterRef = useRef(options.filterSession);
  filterRef.current = options.filterSession;
  // 2026-12-05: whose act the way out now under way is, and who is told once the window is back.
  const leaveBy = useRef<OutBy | null>(null);
  const outMark = useRef<OutBy | null>(null);
  const onOutRef = useRef(options.onOut);
  onOutRef.current = options.onOut;
  const ports = useRef<BenchPorts | null>(null);

  // THE PORTS: every way the controller reaches outside this window, made once. Each is asked of the bridge as it IS
  // (an older main has fewer channels), and what is not there is null: the controller then says so in words.
  if (!ports.current) {
    const bridge = (): Record<string, ((...args: never[]) => Promise<unknown>) | undefined> => window.skynet as unknown as Record<string, ((...args: never[]) => Promise<unknown>) | undefined>;
    const has = (channel: string): boolean => { try { return typeof bridge()[channel] === 'function'; } catch { return false; } };
    ports.current = {
      deed: has('hologram:deed') ? (deed: WorkbenchDeed, by: DeedBy) => (bridge()['hologram:deed'] as unknown as (deed: WorkbenchDeed, by: DeedBy) => Promise<DeedResult>)(deed, by) : null,
      // The wrist: asked and forgotten. Main answers a boolean nobody here needs, and refuses whatever is not one of its six words.
      tick: has('hologram:tick') ? (kind: WindowTickKind) => { void (bridge()['hologram:tick'] as unknown as (kind: WindowTickKind) => Promise<boolean>)(kind).catch(() => undefined); } : null,
      say: note,
      // The answer to a sentence is SHOWN, in the caption. This window asks main for nothing but the Workbench's own
      // three channels, and none of them speaks: until main says the line itself, nothing here does.
      speak: null,
      // STATIONS: main keeps them, through the layout's own channel. What it answers is taken back in (`takeStations`),
      // and when it answers with neither stations nor a reason it does not keep them, which is said.
      stations: has('hologram:setWorkbench') ? (file: StationFile) => {
        void askRef.current({ stations: file }).then((st) => {
          if (!st || (st.stations === undefined && st.stationsNote === undefined)) { note('THE STATION IS NOT KEPT — THIS MAIN DOES NOT SAVE STATIONS. IT LASTS THIS RUN OF THE WINDOW', 6000); return; }
          takeStationsRef.current(st);
        }, (err: unknown) => note(`THE STATIONS WERE NOT SAVED — ${message(err)}`, 6000));
      } : null,
      // One session's files only: the session picker this window already has (HologramApp hands its own setter in).
      filter: (id: string | null) => { filterRef.current?.(id); }
    };
  }

  // THE SESSIONS and WHAT CHANGED: main's two reports, each read here and taken whole or refused whole, in words.
  useEffect(() => {
    const on = window.skynet.on as unknown as (event: string, handler: (payload: unknown) => void) => () => void;
    const offs: (() => void)[] = [];
    try {
      offs.push(on('workbench:agents', (raw) => {
        const read = readAgentsReport(raw);
        if (!read.ok) {
          // Refused, in words, and the orbs go on showing what they had: a report that does not read is never half-drawn.
          seamRef.current.agentsRefused = read.reason;
          console.warn(`[workbench] the sessions' report from main was refused: ${read.reason}`);
          note(`THE SESSIONS' REPORT FROM MAIN WAS REFUSED — ${read.reason}`, 8000);
          return;
        }
        const report = streamMode ? streamAgents(read.report) : read.report;
        seamRef.current.agentsRefused = null;
        seamRef.current.agents = agentsWords(report);
        const r = renderer.current;
        if (r) r.setAgents(report); else agentsWaiting.current = report;
      }));
    } catch { seamRef.current.agentsSupported = false; }
    try {
      offs.push(on('workbench:since', (raw) => {
        const read = readSinceReport(raw);
        if (!read.ok) {
          seamRef.current.sinceRefused = read.reason;
          console.warn(`[workbench] what changed, from main, was refused: ${read.reason}`);
          note(`WHAT CHANGED SINCE YOU LEFT WAS REFUSED — ${read.reason}`, 8000);
          return;
        }
        const report = streamMode ? streamSince(read.report) : read.report;
        seamRef.current.sinceRefused = null;
        seamRef.current.since = sinceLine(report, -new Date().getTimezoneOffset());
        const r = renderer.current;
        if (r) r.setSince(report); else sinceWaiting.current = report;
      }));
    } catch { seamRef.current.sinceSupported = false; }
    return () => { for (const off of offs) off(); };
  }, [note, renderer, streamMode]);

  // THE LATCH's feed (packages/shared/workbench-latch.ts): events this window already had. Nothing here is new to main.
  useEffect(() => {
    const on = window.skynet.on as unknown as (event: string, handler: (payload: never) => void) => () => void;
    const offs: (() => void)[] = [];
    let mic: TurnState['mic'] = 'closed';
    let phase: TurnState['phase'] = 'idle';
    const bench = (): HologramRenderer['workbench'] | null => (onRef.current ? renderer.current?.workbench ?? null : null);
    try {
      offs.push(on('voice:wake', () => bench()?.wake()));
      offs.push(on('voice:heard', (sentence: { text?: string }) => bench()?.heard(typeof sentence?.text === 'string' ? sentence.text : '')));
      offs.push(on('turn:state', (state: TurnState) => {
        const wb = bench();
        // The microphone opened by any other door (a press, a hotkey, the follow-up window): the same latch.
        if (wb && state.mic !== 'closed' && mic === 'closed') wb.wake();
        if (wb && state.mic === 'speech') wb.speech();
        if (wb && state.phase !== phase && (state.phase === 'done' || state.phase === 'failed' || state.phase === 'idle')) wb.turnDone();
        mic = state.mic;
        phase = state.phase;
      }));
    } catch { /* an older preload: a sentence still binds to what is SELECTED, the keyboard's "this" */ }
    return () => { for (const off of offs) off(); };
  }, [renderer]);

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
  // The wrist, for the hand's frame: no watch streaming, one that ticks, or one that is there with detents off (workbench-ticks.ts).
  const wrist = useGestureOsSelect((snap) => wristOf(snap.status?.watch ?? null));
  useEffect(() => { const r = renderer.current; if (r) r.workbench.motion.input.wrist = wrist; }, [renderer, wrist, on]);

  const ask = useCallback(async (req: WorkbenchRequest): Promise<WorkbenchStatus | null> => {
    const fn = (window.skynet as unknown as Record<string, ((r: WorkbenchRequest) => Promise<{ workbench?: WorkbenchStatus }>) | undefined>)['hologram:setWorkbench'];
    if (typeof fn !== 'function') return null;
    return (await fn(req)).workbench ?? null;
  }, []);

  askRef.current = ask;

  /**
   * THE STATIONS in an answer from main: checked (`readStations`) and handed to the controller whole, or refused in
   * words with the ones he has left as they were. `stationsNote`: main could not read its file, or refused a save;
   * said once for each reason, in main's words.
   */
  const takeStations = useCallback((st: WorkbenchStatus | null): void => {
    if (!st) return;
    if (st.stationsNote !== undefined || st.stations !== undefined) stationsKept.current = true;
    if (st.stationsNote && st.stationsNote !== stationsSaid.current) { stationsSaid.current = st.stationsNote; note(`STATIONS — ${st.stationsNote}`, 8000); }
    if (!st.stationsNote) stationsSaid.current = null;
    if (st.stations === undefined) return;
    const read = readStations(st.stations);
    if (!read.ok) { note(`THE STATIONS FROM MAIN WERE REFUSED — ${read.reason}`, 8000); return; }
    for (const line of read.notes) note(line, 6000);
    const r = renderer.current;
    if (r) r.workbench.setStations(read.file); else stationsWaiting.current = read.file;
  }, [note, renderer]);
  takeStationsRef.current = takeStations;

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
    // 2026-12-05: main has the window back; whose act took the globe out decides whether the hands go on on the desktop.
    const by = leaveBy.current;
    leaveBy.current = null;
    if (by) onOutRef.current?.(by);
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
    // Going in (or turning back from a way out): no way out is under way, by anybody.
    leaveBy.current = null;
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
    // WAVE 3: main, the wrist, the caption and the voice, to the controller; and whether the screen is being shared.
    if (ports.current) r.workbench.ports = ports.current;
    r.workbench.stream = streamMode;
    let fraction = WORKBENCH_DEFAULT_FRACTION;
    let said: string | null = null;
    let filled = false;
    try {
      const st = await ask({ on: true });
      if (st) { setLayout(st); fraction = st.fraction; said = st.note ?? null; filled = st.on; takeSound(st); takeStations(st); }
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
  }, [ask, note, putBack, renderer, streamMode, takeSound, takeStations]);

  /** The sound, one step on: subtle, full, off. Heard at once; main is asked to remember it. */
  const cycleSound = useCallback((): void => {
    const next = nextSoundMode(soundModeRef.current);
    soundModeRef.current = next;
    setSoundMode(next);
    sound.current?.setMode(next);
    note(`WORKBENCH SOUND ${SOUND_WORDS[next]}`, 2000);
    void ask({ sound: next }).then((st) => setSoundSaved(st?.sound === next), () => setSoundSaved(false));
  }, [ask, note]);

  const comeOut = useCallback((by?: OutBy): void => {
    const r = renderer.current;
    const who = by ?? outMark.current;
    outMark.current = null;
    if (!r || !(onRef.current || busy.current)) return;
    if (who) leaveBy.current = who;
    r.workbench.leave(performance.now());
    leaving.current = true;
  }, [renderer]);

  // For the very next `comeOut` only, in this same task: an Escape that only closed the options ring leaves no mark behind.
  const markOut = useCallback((by: OutBy): void => {
    outMark.current = by;
    queueMicrotask(() => { outMark.current = null; });
  }, []);

  const toggle = useCallback((by?: OutBy): void => {
    if (onRef.current && !leaving.current) comeOut(by);
    else void goInside();
  }, [comeOut, goInside]);

  /** Escape, after the window's STOP (HologramApp): an open options ring closes, and that is all; otherwise it is the way out. */
  const escape = useCallback((): void => {
    const r = renderer.current;
    if (r && onRef.current && !leaving.current && r.workbench.escape(performance.now())) return;
    comeOut();
  }, [comeOut, renderer]);

  /** A sentence for the Workbench: bound where "this", the map and the sessions are. Outside, it is refused in words. */
  const said = useCallback((sentence: WorkbenchSaid): void => {
    const r = renderer.current;
    if (!r || !onRef.current || leaving.current) { note('THAT IS FOR INSIDE THE GLOBE — GO INSIDE FIRST', 5000); return; }
    r.workbench.said(sentence);
  }, [note, renderer]);

  const nextDisplay = useCallback(async (): Promise<void> => {
    try {
      const st = await ask({ on: true, display: 'next' });
      if (!st) { note('RESTART SKYNETOS TO MOVE THE WORKBENCH'); return; }
      setLayout(st);
      renderer.current?.workbench.setLayout(true, st.fraction);
      takeStations(st);
      note(st.note ?? `WORKBENCH ON DISPLAY ${st.display ?? '?'} OF ${st.displays.length}`, 2500);
    } catch (err) {
      note(`THE WORKBENCH DID NOT MOVE — ${message(err)}`, 6000);
    }
  }, [ask, note, renderer, takeStations]);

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
      // WAVE 3: the same for the two reports, the stations and the ports. The map first: the reports are placed on it.
      if (ports.current && r.workbench.ports !== ports.current) { r.workbench.ports = ports.current; r.workbench.stream = streamMode; }
      if (agentsWaiting.current) { r.setAgents(agentsWaiting.current); agentsWaiting.current = null; }
      if (sinceWaiting.current) { r.setSince(sinceWaiting.current); sinceWaiting.current = null; }
      if (stationsWaiting.current) { r.workbench.setStations(stationsWaiting.current); stationsWaiting.current = null; }
      const s = seamRef.current;
      const since = r.since.stats();
      const next: SeamWords = {
        agents: s.agents, agentsRefused: s.agentsRefused, agentsSupported: s.agentsSupported, since: s.since, sinceRefused: s.sinceRefused, sinceSupported: s.sinceSupported,
        sincePlaying: since.phase === 'playing', sinceUnseen: r.workbench.sinceShown ? since.unseen : 0, deeds: ports.current?.deed != null, stations: stationsKept.current
      };
      setSeam((prev) => (sameSeam(prev, next) ? prev : next));
      const world = r.world.stats();
      const words: MapWords = { fromMain: world.fromMain, files: world.files, countries: world.countries, refused: mapRefused.current, supported: mapSupported.current, nodesLeftOut: world.nodesLeftOut };
      setMap((prev) => (sameMap(prev, words) ? prev : words));
      const device = sound.current ? sound.current.stats().state : null;
      setSoundState((prev) => (prev === device ? prev : device));
      if (perf) setPasses(r.stats().passes);
      if (leaving.current && !busy.current && ro.enter <= OUT_ENOUGH) void putBack();
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => window.clearInterval(timer);
  }, [on, perf, putBack, renderer, streamMode]);

  // The keyboard: F11 from anywhere; the rest only while the Workbench is on and nobody is typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);
      const active = onRef.current;
      const wb = renderer.current?.workbench ?? null;
      const pressed: WorkbenchKey = { key: event.key, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey, code: event.code };
      // THE OPEN RING's keys are its own, and it is asked first: the arrows aim it, Enter or a digit takes, C closes.
      // (Not Escape: that is the window's STOP first, and then `escape` closes the ring.)
      if (active && !typing && wb && wb.ringOpen && wb.ringKey(pressed, event.timeStamp)) { event.preventDefault(); return; }
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault();
        // The page's own three keys are acts of his like any other: "since you left" gives way to them at once.
        wb?.touched();
        void nextDisplay();
        return;
      }
      // S: the sound, one step on. H: the whole help. The page's own keys, as D is (workbench-control.ts `WORKBENCH_KEYS`).
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 's' || event.key === 'S')) {
        event.preventDefault();
        wb?.touched();
        cycleSound();
        return;
      }
      if (active && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 'h' || event.key === 'H')) {
        event.preventDefault();
        wb?.touched();
        setHelp((open) => !open);
        return;
      }
      // Enter on a focused button presses that button, as it always has.
      if (event.key === 'Enter' && el instanceof HTMLButtonElement) return;
      const ring = wb !== null && wb.ringOpen;
      // THIS WAVE's keys (workbench-meet.ts): the lens, the thread and its way back, a station, since you left, the next waiting agent.
      const command = benchKey(pressed, { active, typing, ring });
      if (command && wb) { event.preventDefault(); wb.command(command); return; }
      // Enter with a waiting agent chosen and the ray on nothing: the one thing its mark leads to, its terminal.
      if (active && !typing && event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey && wb && wb.enterOnWait()) { event.preventDefault(); return; }
      const action = workbenchKey(pressed, { active, typing, ring }, event.timeStamp);
      if (!action) return;
      // Escape is the window's STOP first (HologramApp's own handler); it calls `comeOut` after.
      if (action.kind === 'leave' && event.key === 'Escape') return;
      event.preventDefault();
      if (action.kind === 'enter') void goInside();
      else if (action.kind === 'leave') comeOut(event.isTrusted ? 'hand' : 'sentence');
      else renderer.current?.workbench.act(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [comeOut, cycleSound, goInside, nextDisplay, renderer]);

  return { on, readout, layout, passes, map, soundMode, soundSaved, soundState, cycleSound, sound, help, seam, goInside, comeOut, toggle, markOut, escape, said };
}
