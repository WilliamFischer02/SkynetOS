import type { HandFrame } from '@shared/hand-frame.js';
import type { AgentsReport } from '@shared/workbench-agents.js';
import { TickGovernor, isWindowTick, newWaits, tickStrength, wristOf, type HapticPattern, type TickFacts, type TickKind, type TickVerdict, type WatchWord } from '@shared/workbench-ticks.js';

/**
 * The wrist inside the Workbench: main's side (docs/14-WORKBENCH-IDEAS § 4; the rules are
 * packages/shared/workbench-ticks.ts, and its header says which events tick and why).
 *
 * WHAT IT DOES. Takes a request for a tick and, when every rule allows it, sends the gesture
 * daemon's EXISTING `haptic` request (docs/13 Contract A: `{ type: 'haptic', pattern, strength? }`)
 * through the sender it was handed. That is the whole of what it can do: it holds no injector, opens
 * nothing, writes nothing, and the daemon has no request that is input.
 *
 * WHERE REQUESTS COME FROM. Two places, and no third:
 *
 *   - THE JARVIS WINDOW, for its own hand's feels (`request`): one of a closed set of six words
 *     (`WINDOW_TICK_KINDS`). Anything else is refused and counted; `wait` is not among them, so a
 *     page cannot make the wrist say an agent is waiting.
 *   - MAIN ITSELF, for the one message (`agents`): the agents report, each time it is built. A wait
 *     that BEGAN since the last report ticks once; one that was already there does not.
 *
 * WHEN IT SENDS, all of these at once, each asked at the moment of sending:
 *
 *   - the hands' route is the Workbench (`deps.route()`), and has been for 300 ms: so nothing here can
 *     tick while the desktop machine could, and the two are never confused (the rules' header);
 *   - a watch is streaming: the newest FRAME says so (`frame`, from the same tap the feed has) and is
 *     under a second old. No watch, no request to the daemon at all;
 *   - the rates hold: eight a second at the very most, detents six;
 *   - nobody is speaking or being listened to (`deps.quiet`), or it is the message, which then waits.
 *
 * A FLOOD from the window is cut BEFORE any of that: requests are read at `REQUESTS_PER_SECOND` at
 * the most (with `REQUESTS_BURST` at once, for the frame in which two things happen), and the rest
 * are counted and dropped unread, so a page gone wrong costs main a subtraction a request. It is a
 * steady trickle and not a window that fills: under a flood the wrist still gets its eight a second.
 *
 * No Electron import: everything it touches is a dependency, so the tests run it with fakes.
 *
 * WHERE IT GOES (for whoever wires it; nothing here is called by the app yet):
 *   src/main/services/gesture-os.ts, one more export beside `setGestureOsRoute` (the daemon is the
 *   service's own; this is the only door to its haptic request that is not the machine's):
 *     haptic(pattern, strength) on the service: `daemon?.haptic(pattern, strength) ?? false`
 *     export function gestureOsHaptic(pattern, strength) { return service ? service.haptic(pattern, strength) : false; }
 *   src/main/index.ts, beside `initWorkbenchHands`:
 *     const workbenchTicks = initWorkbenchTicks({
 *       haptic: (pattern, strength) => gestureOsHaptic(pattern, strength),
 *       route: () => workbenchFeed.route(),
 *       strength: () => gestureOsConfig(getSettings().gesture).watch.hapticStrength,
 *       quiet: () => <the microphone is open or JARVIS is speaking>,
 *       now: Date.now,                      // the clock the frame tap's `atMs` is on
 *       log: (line) => console.warn(`[workbench-ticks] ${line}`)
 *     });
 *     setGestureOsFrameTap((frame, atMs) => { workbenchFeed.frame(frame, atMs); workbenchTicks.frame(frame, atMs); });
 *   src/main/ipc.ts: `'hologram:tick': (kind) => workbenchTick(kind)`, the JARVIS window's sender only
 *   (the channel is specified in packages/shared/workbench-ticks.ts).
 *   wherever main builds the agents report (services/workbench-agents.ts): `workbenchTicksAgents(report)`.
 */

export interface WorkbenchTicksDeps {
  /** The gesture daemon's haptic request (services/gesture-daemon.ts `haptic`). False when it could not be sent. May throw. */
  haptic(pattern: HapticPattern, strength: number | null): boolean;
  /** Who has the hands now (services/workbench-hands.ts `workbenchHandsRoute`). May throw: not knowing is `desktop`. */
  route(): 'desktop' | 'workbench';
  /** `gesture.watch.hapticStrength`, read now: 1..255, or null for the watch's own. May throw: null. */
  strength(): number | null;
  /** The microphone is open, or JARVIS is speaking. Absent: never quiet. May throw: quiet. */
  quiet?(): boolean;
  /** Main's monotonic clock, ms: the one the frames are stamped with. */
  now(): number;
  log(line: string): void;
}

export interface TickAnswer {
  /** A haptic was handed to the daemon. */
  sent: boolean;
  /** Why not, when it was not: for the tests and the log, never shown. */
  why: TickVerdict | 'flood' | 'send-failed';
}

export interface WorkbenchTicks {
  /** From the JARVIS window: one of `WINDOW_TICK_KINDS`. Anything else is refused. */
  request(kind: unknown): TickAnswer;
  /** Every parsed frame from the daemon, with main's clock: what it says of the watch, and the moment a held message may go. */
  frame(frame: HandFrame, atMs: number): void;
  /** The agents report, each time main has built one. */
  agents(report: AgentsReport): void;
  /** The wrist as the frame should draw it: 0 no watch streaming, 1 it ticks, 2 detents off. */
  wrist(): 0 | 1 | 2;
  stats(): { sent: number; dropped: number; flooded: number; refused: number };
}

/** Requests from the window are read no faster than this, a second; and this many may come at once. */
export const REQUESTS_PER_SECOND = 40;
export const REQUESTS_BURST = 8;

export function createWorkbenchTicks(deps: WorkbenchTicksDeps): WorkbenchTicks {
  const governor = new TickGovernor();
  const facts: TickFacts = { workbench: false, quiet: false };
  const waits = new Map<string, number>();
  let firstReport = true;
  /** The flood's bucket: how many requests may be read now, and when that was last worked out. */
  let tokens = REQUESTS_BURST;
  let tokensAt = Number.NEGATIVE_INFINITY;
  let flooded = 0;
  let refused = 0;
  let failed = 0;
  let wrist: 0 | 1 | 2 = 0;
  let wristAt = Number.NEGATIVE_INFINITY;
  /** The newest frame's word on the watch, refilled: sixty frames a second make no garbage here. */
  const word: WatchWord = { rateHz: 0, delayMs: 0, battery: null };

  const readFacts = (): TickFacts => {
    try { facts.workbench = deps.route() === 'workbench'; } catch { facts.workbench = false; }
    // Not knowing whether he is speaking is treated as: he is.
    try { facts.quiet = deps.quiet ? deps.quiet() === true : false; } catch { facts.quiet = true; }
    return facts;
  };

  /** The governor said yes: the daemon is asked. A sender that fails or throws is counted and nothing else. */
  const send = (pattern: HapticPattern, kind: TickKind): boolean => {
    let his: number | null = null;
    try { his = deps.strength(); } catch { his = null; }
    try {
      if (deps.haptic(pattern, tickStrength(kind, his))) return true;
    } catch (err) {
      deps.log(`a tick could not be sent: ${(err as Error).message}`);
    }
    failed++;
    return false;
  };

  const ask = (kind: TickKind, at: number): TickAnswer => {
    const decision = governor.ask(kind, at, readFacts());
    if (decision.verdict !== 'sent' || !decision.pattern) return { sent: false, why: decision.verdict };
    return send(decision.pattern, kind) ? { sent: true, why: 'sent' } : { sent: false, why: 'send-failed' };
  };

  return {
    request(kind) {
      const at = deps.now();
      // The flood, first: the bucket fills at forty a second, and a request with nothing in it is dropped unread.
      if (at > tokensAt) { tokens = Math.min(REQUESTS_BURST, tokens + (Number.isFinite(tokensAt) ? ((at - tokensAt) * REQUESTS_PER_SECOND) / 1000 : REQUESTS_BURST)); tokensAt = at; }
      if (tokens < 1) { flooded++; return { sent: false, why: 'flood' }; }
      tokens -= 1;
      if (!isWindowTick(kind)) { refused++; return { sent: false, why: 'not-a-tick' }; }
      return ask(kind, at);
    },

    frame(frame, atMs) {
      const w = frame.watch;
      if (w) { word.rateHz = w.rate_hz; word.delayMs = w.delay_ms; word.battery = w.battery; }
      governor.hear(w ? word : null, atMs);
      wrist = wristOf(w ? word : null);
      wristAt = atMs;
      // A message that waited for him to stop speaking goes now, if it may.
      const held = governor.pump(atMs, readFacts());
      if (held && held.pattern) send(held.pattern, 'wait');
    },

    agents(report) {
      const fresh = newWaits(waits, report, firstReport);
      firstReport = false;
      // Several at once are one message: the mark on each says which.
      if (fresh > 0) ask('wait', deps.now());
    },

    wrist: () => (deps.now() - wristAt <= 1000 ? wrist : 0),

    stats: () => ({ sent: governor.count - failed, dropped: governor.dropped, flooded, refused })
  };
}

/* What index.ts and ipc.ts call. One for the app, made by index.ts beside the feed. */

let ticks: WorkbenchTicks | null = null;

export function initWorkbenchTicks(deps: WorkbenchTicksDeps): WorkbenchTicks {
  ticks = createWorkbenchTicks(deps);
  return ticks;
}

/** The window's request: answers whether a haptic went out. Before the service exists, it did not. */
export function workbenchTick(kind: unknown): boolean {
  return ticks ? ticks.request(kind).sent : false;
}

/** The agents report was built: a new wait may tick. */
export function workbenchTicksAgents(report: AgentsReport): void {
  ticks?.agents(report);
}
