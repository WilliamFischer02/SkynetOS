import { WORKBENCH_HANDS, WORKBENCH_KEYS } from '@shared/workbench-control.js';
import type { WorkbenchSoundMode } from '@shared/workbench-layout.js';
import { BENCH_KEYS, BENCH_KEYS_LINE } from '@shared/workbench-meet.js';
import { NAV } from '@shared/workbench-nav.js';
import { RING, RING_HELP } from '@shared/workbench-ring.js';

/**
 * The Workbench's own words (docs/14-WORKBENCH.md): the lines of its readout that are decided, not
 * measured. Pure, so a test can hold every one of them (test/workbench-meet.test.ts) and so the
 * readout (./WorkbenchHud.tsx) only prints.
 *
 * THE MAP. The wall is main's map (the `workbench:world` event). There are five things that can be
 * true of it, and each is said, in the board's voice, so that a wall with few files on it is never
 * mistaken for a machine with few files:
 *
 *   main       the map came from main and was read: how much is on it
 *   refused    a map came and could not be read: why, and what is shown instead (the last good map,
 *              or this session's files). A map that does not parse is never half-drawn.
 *   waiting    no map has come yet: the wall holds only what the feed touched this session
 *   empty      no map, and nothing touched: an empty wall, said to be one
 *   old        this window's bridge has no such event (an older main): restart for it
 *
 * And one thing main says of its own map that the wall cannot show: how many board nodes are NOT on it
 * (`nodesLeftOutLine`: bound outside the trusted folders, or to a secret). Said on the map's line, as a count.
 *
 * THE SOUND. `off`, `subtle`, `full`, and whether main remembers the choice or it holds for this run.
 *
 * THE HELP. One line of keys and one of hands, always; the whole table on H. Both are read from the
 * tables in packages/shared/workbench-control.ts, the one place the controls are written down.
 *
 * WAVE 3 (2026-11-30). Two more things arrive from main, and each has the same honest states the map
 * has (`SeamWords`, `agentsLine`, `sinceLine`): read, refused (why, and that what is shown is the last
 * good one), not come yet, and not in this build. A second line of keys (`KEYS_LINE_2`) and three
 * more groups of the help: this wave's keys, the options ring's eight directions, and how to choose
 * from it. And one line of where he is in getting around (`navLine`).
 */

export interface MapWords {
  /** Main's map is on the wall. */
  fromMain: boolean;
  /** Files on the wall, and countries. */
  files: number;
  countries: number;
  /** The last map that came could not be read: why. Null when the last one could, or none has come. */
  refused: string | null;
  /** The bridge has the `workbench:world` event. */
  supported: boolean;
  /**
   * How many board nodes main left OFF the map it sent (`WorldSnapshot.nodesLeftOut`: each is bound to a
   * path outside the trusted folders, or to a secret). Absent or 0: none, and nothing is said.
   */
  nodesLeftOut?: number;
}

export interface WordLine { text: string; warn: boolean }

/** What main has said of the sessions and of what changed, as far as the readout says it (./useWorkbench.ts keeps it). */
export interface SeamWords {
  /** The sessions' report, in one line; null until one has been read. */
  agents: string | null;
  /** The last one that came could not be read: why. */
  agentsRefused: string | null;
  /** The bridge has the `workbench:agents` event. */
  agentsSupported: boolean;
  /** What changed since he left, in one line; null until a report has been read. */
  since: string | null;
  sinceRefused: string | null;
  sinceSupported: boolean;
  /** The entry is playing; and how many changed places still wear their mark. */
  sincePlaying: boolean;
  sinceUnseen: number;
  /** The bridge has `hologram:deed`: a deed that reaches outside this window can be asked of main. */
  deeds: boolean;
  /** The bridge has `hologram:stations`: main keeps the stations. */
  stations: boolean;
}

/** The sessions' one line. */
export function agentsLine(s: SeamWords): WordLine {
  if (s.agentsRefused) return { text: `SESSIONS REFUSED — ${s.agentsRefused} — SHOWING ${s.agents ? 'THE LAST GOOD REPORT' : 'NO SESSION'}`, warn: true };
  if (s.agents) return { text: `AGENTS · ${s.agents}`, warn: false };
  if (!s.agentsSupported) return { text: 'RESTART SKYNETOS FOR THE SESSIONS — NO AGENT IS SHOWN', warn: true };
  return { text: 'NO WORD OF THE SESSIONS FROM MAIN YET — NO AGENT IS SHOWN, WHICH IS NOT THE SAME AS NONE RUNNING', warn: false };
}

/** "Since you left", in one line: it stays for exact figures after the entry has gone. */
export function sinceWordsLine(s: SeamWords): WordLine {
  if (s.sinceRefused) return { text: `WHAT CHANGED WAS REFUSED — ${s.sinceRefused}${s.since ? ' — SHOWING THE LAST GOOD REPORT' : ''}`, warn: true };
  if (s.since) return { text: `${s.since}${s.sincePlaying ? '' : s.sinceUnseen > 0 ? ` · ${s.sinceUnseen} NOT LOOKED AT YET` : ''}`, warn: false };
  if (!s.sinceSupported) return { text: 'RESTART SKYNETOS FOR WHAT CHANGED SINCE YOU LEFT', warn: true };
  return { text: 'SINCE YOU LEFT — NOTHING HAS COME FROM MAIN YET', warn: false };
}

/** Getting around, in one line: the thread, the stations that hold a view, a turn in flight. */
export function navLine(nav: { thread: number; threadOn: boolean; stations: string; turning: boolean }, kept: boolean): string {
  const thread = nav.threadOn ? (nav.thread ? `THREAD · ${nav.thread} BACK` : 'THREAD · NOWHERE TO GO BACK TO YET') : 'THREAD OFF';
  const stations = nav.stations ? `STATIONS ${nav.stations}${nav.stations.includes('!') ? ' (! ITS PLACE HAS LEFT THE MAP)' : ''}${kept ? '' : ' · FOR THIS RUN ONLY'}` : `NO STATION SAVED (SHIFT + 1 TO ${NAV.stations})`;
  return `${thread} · ${stations}${nav.turning ? ' · TURNING' : ''}`;
}

const count = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * WHAT IS NOT ON THE MAP IS SAID (2026-12-01; CLAUDE.md, prime directive 1: what cannot be shown is said in
 * words, never hidden). A board node bound to a path outside the trusted folders, or to a secret, is on the
 * board and is NOT on main's map. How many there are is all the window is told, and all it says: no node's
 * name and no path. Null when there is nothing to say (none, or a count that is not a whole number above zero).
 */
export function nodesLeftOutLine(left: number | undefined | null): string | null {
  if (typeof left !== 'number' || !Number.isInteger(left) || left <= 0) return null;
  return left === 1
    ? '1 BOARD NODE IS OUTSIDE YOUR TRUSTED FOLDERS OR IS A SECRET — NOT ON THE MAP'
    : `${left.toLocaleString('en-US')} BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP`;
}

/**
 * The map's one line. When it is MAIN'S map on the wall (the one that came, or the last good one), what main
 * left off it is said on the same line, after what is on it: it is a fact about that map, and the line is
 * already where he reads what the wall holds.
 */
export function mapLine(m: MapWords): WordLine {
  const session = m.files > 0 ? `THIS SESSION'S ${count(m.files, 'FILE', 'FILES')}` : 'AN EMPTY WALL';
  const left = m.fromMain ? nodesLeftOutLine(m.nodesLeftOut) : null;
  const leftOut = left ? ` · ${left}` : '';
  if (m.refused) {
    return { text: `MAP REFUSED — ${m.refused} — SHOWING ${m.fromMain ? `THE LAST GOOD MAP, ${count(m.files, 'FILE', 'FILES')}` : session}${leftOut}`, warn: true };
  }
  if (m.fromMain) return { text: `MAP · ${count(m.files, 'FILE', 'FILES')} · ${count(m.countries, 'COUNTRY', 'COUNTRIES')}${leftOut}`, warn: false };
  if (!m.supported) return { text: `RESTART SKYNETOS FOR THE MAP — SHOWING ${session}`, warn: true };
  return m.files > 0
    ? { text: `NO MAP FROM MAIN YET — SHOWING ${session}`, warn: false }
    : { text: 'NO MAP YET — NOTHING HAS BEEN TOUCHED. THE WALL IS EMPTY', warn: false };
}

export const SOUND_WORDS: Record<WorkbenchSoundMode, string> = { off: 'OFF', subtle: 'SUBTLE', full: 'FULL' };

/**
 * The sound's line. `saved`: main answered with the same setting (true), did not carry it back (false:
 * it holds for this run of the window), or has not been asked (null). `state` is the device's own
 * word when it is worth saying (`locked`: Chromium wants a click or a key first).
 */
export function soundLine(mode: WorkbenchSoundMode, saved: boolean | null, state: string | null = null): WordLine {
  const held = saved === false ? ' — FOR THIS RUN ONLY (MAIN DOES NOT SAVE IT YET)' : '';
  const locked = mode !== 'off' && state === 'locked' ? ' — CLICK OR PRESS A KEY TO START IT' : '';
  return { text: `SOUND ${SOUND_WORDS[mode]}${held}${locked}`, warn: locked !== '' };
}

/** What the sound button will do, for its title and its label for a screen reader. */
export function soundTitle(mode: WorkbenchSoundMode): string {
  const next: Record<WorkbenchSoundMode, string> = { subtle: 'full', full: 'off', off: 'subtle' };
  return `The Workbench's sound is ${mode}. Press for ${next[mode]} (S).`;
}

/** The one line of keys that is always there. */
export const KEYS_LINE = 'ARROWS LOOK · +/- SIZE · ENTER SELECT · C OPTIONS · S SOUND · D DISPLAY · H HELP · ESC OUT';
/** The second line of keys that is always there: wave 3's (packages/shared/workbench-meet.ts). */
export const KEYS_LINE_2 = BENCH_KEYS_LINE;
/** The one line of hands: the vocabulary since 2026-11-30 (docs/13). */
export const HANDS_LINE = 'OPEN HAND RAY · TWO FINGERS GRAB AND DRAG · TWO FINGERS TO THUMB SELECT · HELD FIST OPTIONS · TWO HANDS SIZE';

/** The whole help, as rows: what to press or show, and what it does. */
export function helpRows(): { title: string; rows: { what: string; does: string }[] }[] {
  return [
    { title: 'KEYS', rows: WORKBENCH_KEYS.map((k) => ({ what: k.keys.toUpperCase(), does: k.does })) },
    { title: 'MOUSE', rows: [
      { what: 'MOVE', does: 'the ray: what it crosses is lit' },
      { what: 'DRAG', does: 'grab the globe and turn it; it coasts on release' },
      { what: 'CLICK', does: 'select the file or the card under the ray' },
      { what: 'RIGHT CLICK', does: 'the options ring' },
      { what: 'WHEEL', does: 'make the sphere larger or smaller' }
    ] },
    { title: 'HANDS', rows: WORKBENCH_HANDS.map((h) => ({ what: h.hand.toUpperCase(), does: h.does })) }
  ];
}

/** WAVE 3's help, after the rest: its keys, the ring's eight directions (which never change), and how to choose from it. */
export function helpRowsWave3(): { title: string; rows: { what: string; does: string }[] }[] {
  return [
    { title: 'MORE KEYS', rows: BENCH_KEYS.map((k) => ({ what: k.keys.toUpperCase(), does: k.does })) },
    { title: 'THE OPTIONS RING', rows: RING.map((s) => ({ what: `${s.index + 1} ${s.dir} ${s.word}`, does: s.does })) },
    { title: 'CHOOSING FROM IT', rows: RING_HELP.map((h) => ({ what: `${h.how}: ${h.what}`, does: h.does })) },
    { title: 'AN AGENT THAT IS WAITING', rows: [
      { what: 'W, THEN ENTER', does: 'the next one that is waiting; then its terminal. It is answered THERE: nothing in here answers an agent' },
      { what: 'CLICK ITS MARK, TWICE', does: 'choose it; then go to its terminal' }
    ] }
  ];
}
