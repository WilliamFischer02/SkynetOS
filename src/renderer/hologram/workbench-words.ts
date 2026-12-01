import { WORKBENCH_HANDS, WORKBENCH_KEYS } from '@shared/workbench-control.js';
import type { WorkbenchSoundMode } from '@shared/workbench-layout.js';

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
 * THE SOUND. `off`, `subtle`, `full`, and whether main remembers the choice or it holds for this run.
 *
 * THE HELP. One line of keys and one of hands, always; the whole table on H. Both are read from the
 * tables in packages/shared/workbench-control.ts, the one place the controls are written down.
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
}

export interface WordLine { text: string; warn: boolean }

const count = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The map's one line. */
export function mapLine(m: MapWords): WordLine {
  const session = m.files > 0 ? `THIS SESSION'S ${count(m.files, 'FILE', 'FILES')}` : 'AN EMPTY WALL';
  if (m.refused) {
    return { text: `MAP REFUSED — ${m.refused} — SHOWING ${m.fromMain ? `THE LAST GOOD MAP, ${count(m.files, 'FILE', 'FILES')}` : session}`, warn: true };
  }
  if (m.fromMain) return { text: `MAP · ${count(m.files, 'FILE', 'FILES')} · ${count(m.countries, 'COUNTRY', 'COUNTRIES')}`, warn: false };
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
