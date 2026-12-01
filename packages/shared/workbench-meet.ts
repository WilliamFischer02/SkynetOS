/**
 * WHERE WAVE 3 MEETS (2026-11-30; docs/14-WORKBENCH.md § Together). Eight features were built apart:
 * the lens and age, getting around (bring, the thread, stations, the latch, sentences), the options
 * ring, agents and "since you left", and a hand that can be trusted (the frame, the snap, the reach,
 * the wrist). This file holds what is DECIDED where they meet, as data and pure functions, so that
 * a test can hold each decision (test/workbench-wave3-meet.test.ts) and the window only carries them out
 * (src/renderer/hologram/workbench.ts, renderer.ts, useWorkbench.ts).
 *
 *   THE KEYS        one set, no collisions: `BENCH_KEYS` and `benchKey` for what this wave added,
 *                   beside the scene actions' own (workbench-control.ts `workbenchKey`), the page's
 *                   three (S, D, H) and the open ring's (workbench-ring.ts `WorkbenchRing.key`).
 *   THE ORDER       who is drawn over whom (`DRAW_ORDER`), and so who takes the ray (`RAY_ORDER`).
 *   WHOSE A DEED IS a view deed is the window's own; every other is main's to perform or refuse.
 *   STREAM MODE     what the new plates show when the screen is being shared.
 *
 * Pure and timerless, as every `workbench-*.ts` here is.
 */
import type { AgentOrb, AgentsReport } from './workbench-agents.js';
import type { WorkbenchKey, WorkbenchKeyState } from './workbench-control.js';
import { DEED_RULES, type DeedName, type WorkbenchDeed } from './workbench-deeds.js';
import type { LatchSubject } from './workbench-latch.js';
import { NAV } from './workbench-nav.js';
import type { SinceReport } from './workbench-since.js';

/* ────────────────────────── the keys this wave added ────────────────────────── */

/**
 * What a key of this wave asks for. Each is a VIEW of this window and nothing else: the lens, the
 * thread and its way back, a station, "since you left", the next agent that is waiting. None reaches
 * main by itself (going to a waiting agent's terminal is a second, separate act: Enter on it).
 */
export type BenchCommand =
  /** The lens: on, or off again. */
  | { cmd: 'lens' }
  /** The thread: drawn, or not. */
  | { cmd: 'thread' }
  /** One place back along the thread. */
  | { cmd: 'back' }
  /** Go to station `n` (1..8), or save the view as it stands there. */
  | { cmd: 'station'; n: number; save: boolean }
  /** "Since you left": play it again, or put it away. */
  | { cmd: 'since'; on: boolean }
  /** The next agent that is waiting on him: chosen, and brought to face him. */
  | { cmd: 'waiting' };

/**
 * A digit that names a station: the row's `Digit1`..`Digit8` or the numpad's, by the physical key
 * when the source has it (Shift turns the row's `1` into `!`, and on another layout into something
 * else: the CODE does not move), else by the character.
 */
function stationOf(e: WorkbenchKey): number {
  const code = e.code ?? '';
  const m = /^(?:Digit|Numpad)([1-8])$/.exec(code);
  if (m) return Number(m[1]);
  // A code that is some other key's is not a digit, whatever character it made.
  if (code && !/^(?:Digit|Numpad)[0-9]$/.test(code)) return 0;
  return e.key.length === 1 && e.key >= '1' && e.key <= '8' ? e.key.charCodeAt(0) - 48 : 0;
}

/**
 * The keys this wave added, while the Workbench is on and nobody is typing:
 *
 *   I            the lens
 *   T            the thread, on and off
 *   B, Backspace back along the thread
 *   1 to 8       go to that station;  Shift + 1 to 8  save this view there
 *   R            since you left, again;  Shift + R  put it away
 *   W            the next agent that is waiting on him
 *
 * Null for every other key, for a chord, and while the options ring is open: the ring's keys are its
 * own (the digits name its sectors, the arrows aim it) and it is asked first.
 */
export function benchKey(e: WorkbenchKey, state: WorkbenchKeyState): BenchCommand | null {
  if (e.ctrl || e.alt || e.meta) return null;
  if (!state.active || state.typing || state.ring) return null;
  switch (e.key) {
    case 'i': case 'I': return { cmd: 'lens' };
    case 't': case 'T': return { cmd: 'thread' };
    case 'b': case 'B': case 'Backspace': return { cmd: 'back' };
    case 'r': case 'R': return { cmd: 'since', on: e.shift !== true };
    case 'w': case 'W': return { cmd: 'waiting' };
    default: break;
  }
  const n = stationOf(e);
  if (n >= 1 && n <= NAV.stations) return { cmd: 'station', n, save: e.shift === true };
  return null;
}

/** The keys this wave added, for the help and the doc: one place. In the order `benchKey` reads them. */
export const BENCH_KEYS: readonly { keys: string; does: string }[] = Object.freeze([
  { keys: 'I', does: 'the lens: every file round the ray named, and the facts of the one under it; again, off' },
  { keys: 'T', does: 'the thread: where you have been this visit, drawn on the wall; again, off' },
  { keys: 'B  Backspace', does: 'back one place along the thread' },
  { keys: '1 to 8', does: 'go to that station' },
  { keys: 'Shift + 1 to 8', does: 'save this view as that station' },
  { keys: 'R', does: 'since you left: play it again (Shift + R: put it away)' },
  { keys: 'W', does: 'the next agent that is waiting on you: chosen and brought to face you; Enter then goes to its terminal' }
]);

/** The second line of keys that is always on the readout: this wave's. */
export const BENCH_KEYS_LINE = 'I LENS · T THREAD · B BACK · 1-8 STATION (SHIFT SAVES) · R SINCE YOU LEFT · W NEXT WAITING';

/**
 * EVERY key the Workbench reads, by who reads it, as the characters a test presses: so that "no
 * collisions" is a thing that can be checked rather than believed. `scene` are workbench-control.ts's;
 * `page` are useWorkbench.ts's own three; `bench` are this file's; `ring` are the open ring's, which
 * are asked FIRST and only while it is open (so they may reuse the arrows, Enter, C, Esc and digits).
 */
export const KEY_OWNERS = Object.freeze({
  scene: ['F11', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '_', 'Enter', 'c', 'C', 'ContextMenu', 'Escape'],
  page: ['s', 'S', 'd', 'D', 'h', 'H'],
  bench: ['i', 'I', 't', 'T', 'b', 'B', 'Backspace', 'r', 'R', 'w', 'W', '1', '2', '3', '4', '5', '6', '7', '8'],
  ring: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'c', 'C', 'ContextMenu', 'Escape', '1', '2', '3', '4', '5', '6', '7', '8']
} as const);

/* ────────────────────────── who is drawn over whom, and who takes the ray ────────────────────────── */

/**
 * THE FINAL ORDER, bottom to top, of everything drawn while the Workbench has the camera. The first
 * block is LIGHT in the intensity pass (dithered onto the palette by the post pass); the second is
 * drawn on the canvas after it, at the canvas's own resolution, in exact palette colours.
 * src/renderer/hologram/renderer.ts draws in exactly this order, and its header says why each sits
 * where it does; test/workbench-wave3-meet.test.ts holds the two to each other.
 */
export const DRAW_ORDER: readonly { pass: 'light' | 'canvas'; what: string; by: string }[] = Object.freeze([
  { pass: 'light', what: 'the grid, the wisps', by: 'globe' },
  { pass: 'light', what: "the world's ground and borders, the lens's ring", by: 'world.drawSurface' },
  { pass: 'light', what: 'marks 0: the cell under the ray', by: 'marks0' },
  { pass: 'light', what: 'the old pins (gone as the world arrives)', by: 'pins' },
  { pass: 'light', what: "the world's tiles: age in the fill, the three touch signs", by: 'world.drawTiles' },
  { pass: 'light', what: 'marks 1: the selection, the ripple, the ring round what the ray is on', by: 'marks1' },
  { pass: 'light', what: 'the thread, the stations, the latch, a bring in flight', by: 'nav.draw' },
  { pass: 'light', what: 'the orbit: trajectories, tendrils, cards', by: 'orbits.draw' },
  { pass: 'light', what: "the agents' orbs, trails, waiting plates and marks at the edge", by: 'agents.draw' },
  { pass: 'light', what: 'since you left: the changed places, and the words at the head of the view', by: 'since.draw' },
  { pass: 'light', what: 'the options ring', by: 'ring.draw' },
  { pass: 'light', what: "marks 2: the pointer, the hands, the hand's frame", by: 'marks2' },
  { pass: 'light', what: 'the old HUD (only on the way in)', by: 'hud' },
  { pass: 'canvas', what: 'the old icons and the centre panel (handed over in Workbench mode)', by: 'scene.draw' },
  { pass: 'canvas', what: "the lens's rows and plate, the chosen file's name plate, the ray's", by: 'world.drawOverlay' }
]);

/**
 * WHO TAKES THE RAY, first to last: whatever is drawn in front. The options ring while it is open and
 * the ray is on it (it is drawn over everything but the pointer); then an agent's orb or its mark at
 * the edge; then a card in orbit; then the wall. Resolved ONCE a frame, by the controller.
 */
export const RAY_ORDER: readonly ('ring' | 'orb' | 'card' | 'wall')[] = Object.freeze(['ring', 'orb', 'card', 'wall'] as const);

/** What stopped the ray, as a whole number (nothing boxed in the frame loop). */
export const STOP = Object.freeze({ wall: 0, card: 1, orb: 2, ring: 3 } as const);

/* ────────────────────────── whose a deed is ────────────────────────── */

/** A view deed changes only what this window shows: the window performs it. Every other is main's to perform, or to refuse in words. */
export const deedIsHere = (deed: DeedName): boolean => DEED_RULES[deed].class === 'view';

/** What is said in the caption while main is asked: what was ASKED, never what happened. */
export function deedAsked(deed: WorkbenchDeed): string {
  switch (deed.deed) {
    case 'go-to-terminal': return 'ITS TERMINAL — ASKED';
    case 'open-in-editor': return 'THE EDITOR — ASKED';
    case 'reveal': return 'EXPLORER — ASKED';
    case 'open-node': return 'ITS NODE ON THE BOARD — ASKED';
    case 'start-service': return 'START ITS SERVICE — ASKED';
    case 'brief': return 'TELLING IT — ASKED';
    default: return `${deed.deed.toUpperCase()} — ASKED`;
  }
}

/** The selection's key for an agent's orb: a session id can never be taken for a path. */
export const ORB_KEY = 'agent:';
export const orbKey = (id: string): string => `${ORB_KEY}${id}`;
export const isOrbKey = (key: string | null): key is string => key !== null && key.startsWith(ORB_KEY);
export const orbIdOf = (key: string): string => key.slice(ORB_KEY.length);

/** An agent as "this": its session, where it last worked when that is known, and its name. Never an invented name. */
export function orbSubject(orb: AgentOrb): LatchSubject {
  return { kind: 'agent', session: orb.id, name: orb.label ?? 'AN UNNAMED SESSION', ...(orb.at ? { path: orb.at } : {}) };
}

/* ────────────────────────── stream mode ────────────────────────── */

/**
 * STREAM MODE (docs/07 § Streaming safety; holo-scene.ts `redactScene`): on a shared screen the globe
 * shows WHAT was touched and never what it says, and no full path. The new plates obey it at the door,
 * as the scene is redacted at the door:
 *
 *   - a waiting plate keeps who is waiting and for how long, and drops the TOOL's name (what an agent
 *     was about to do is the nearest thing here to what it says); main's own note goes too;
 *   - "since you left" keeps its counts and names, and drops main's free-text note.
 *
 * Names of files and of sessions stay, as pins, icons and names always have in stream mode. The lens
 * and the ring show names and facts already (never a full path, never content), and are unchanged.
 */
export function streamAgents(report: AgentsReport): AgentsReport {
  const { note: _note, ...rest } = report;
  return { ...rest, orbs: report.orbs.map((orb) => (orb.wait ? { ...orb, wait: { since: orb.wait.since, kind: orb.wait.kind } } : orb)) };
}

export function streamSince(report: SinceReport): SinceReport {
  const { note: _note, ...rest } = report;
  // A note that was dropped was a reason the report is partial: partial is still said.
  return report.note ? { ...rest, truncated: true } : rest;
}

/** A line that may name a path, made fit for a shared screen: each full path given is cut to its last segment. */
export function streamLine(line: string, paths: readonly (string | undefined | null)[]): string {
  let out = line;
  for (const p of paths) {
    if (!p || !p.includes('/')) continue;
    out = out.split(p).join(p.split('/').pop() || p);
  }
  return out;
}
