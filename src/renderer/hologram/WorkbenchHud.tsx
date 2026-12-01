import type { HoloItem } from '@shared/holo-scene.js';
import type { WorkbenchSoundMode, WorkbenchStatus } from '@shared/workbench-layout.js';
import { WB_BUDGET, budgetLine } from '@shared/workbench-budget.js';
import type { HandsPhase } from '@shared/workbench-hands.js';
import { PRESENCE_WORDS } from '@shared/workbench-motion.js';
import type { PassTimes } from './renderer.js';
import type { HandsReadout, WorkbenchReadout } from './workbench.js';
import { HANDS_LINE, KEYS_LINE, helpRows, mapLine, soundLine, soundTitle, type MapWords } from './workbench-words.js';

/**
 * The Workbench's words (docs/14-WORKBENCH.md § The ray): where the camera is, what the ray is on,
 * what is selected, and, with the options ring open, what is known about it. DOM chrome text in the
 * window's own face and tokens, on the field colour so the dither behind does not eat it; the marks
 * themselves are light on the globe (workbench-marks.ts).
 *
 * Everything shown is a fact main already sent in the scene (`HoloItem`): a name, a path, a kind, a
 * coordinate, when it was last touched. In stream mode the scene arrives redacted, so this shows no
 * more than the globe does. The ring has no commands in this phase.
 *
 * THE HANDS' LINE (2026-11-30, docs/14 § Presence): what the hands are, always, in one line. Switched
 * off, starting, no camera, no data, no hand, a hand seen and not engaged, tracking unsure, engaged
 * (and then what the hand is doing). Each of those is also drawn differently inside the globe
 * (presence-layer.ts); the words are here so that neither has to be guessed from the other.
 *
 * THE MAP'S LINE, THE SOUND, THE HELP (2026-11-30, when the layers met; ./workbench-words.ts has the
 * words). The map's line says whose map is on the wall, or why the one main sent was refused. The
 * sound is the one CONTROL here: a button (and the S key) through off, subtle and full. H opens the
 * whole table of keys, mouse and hands; one line of each is always there.
 */

const REST_WORDS: Record<WorkbenchReadout['rest'], string> = {
  outside: 'OUTSIDE',
  entering: 'GOING IN',
  inside: 'INSIDE',
  leaving: 'COMING OUT'
};

function coord(lat: number, lon: number): string {
  const la = `${Math.abs(Math.round(lat))}${lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(Math.round(lon))}${lon >= 0 ? 'E' : 'W'}`;
  return `${la} ${lo}`;
}

function ago(lastSeen: number): string {
  const s = Math.max(0, Math.round((Date.now() - lastSeen) / 1000));
  if (s < 90) return `${s} S AGO`;
  if (s < 5400) return `${Math.round(s / 60)} MIN AGO`;
  return `${Math.round(s / 3600)} H AGO`;
}

/** What an engaged hand is doing, and with a pose that waits for something, what it waits for. */
const PHASE_WORDS: Record<HandsPhase, string> = {
  idle: '',
  seen: '',
  pointing: 'RAY',
  pinched: 'TAP',
  spent: 'OPEN YOUR HAND TO GO ON',
  hold: 'TWO FINGERS — TAKING HOLD',
  dragging: 'DRAGGING — OPEN YOUR HAND TO LET GO',
  fist: 'FIST',
  zooming: 'TWO HANDS — SIZE'
};

export function handsLine(hands: HandsReadout): string {
  const words = PRESENCE_WORDS[hands.state];
  if (hands.state !== 'engaged' && hands.state !== 'unsure') return words;
  if (hands.phase === 'idle' || hands.phase === 'seen') return words;
  const doing = hands.phase === 'fist' ? (hands.dwell >= 1 ? 'FIST — OPTIONS' : `FIST ${Math.round(hands.dwell * 100)}%`) : PHASE_WORDS[hands.phase];
  return `${words} · ${doing}`;
}

/** What the ray is on, in words: a place on the wall, a card in orbit, or nothing. */
export function rayLine(readout: WorkbenchReadout): string {
  if (readout.card && readout.hover) return `RAY · CARD · ${readout.hover.name}`;
  if (!readout.hit) return 'RAY — OFF THE GLOBE';
  return `RAY ${coord(readout.lat, readout.lon)}${readout.hover ? ` · ${readout.hover.name}` : ''}`;
}

function Facts({ item }: { item: HoloItem }): React.JSX.Element {
  return (
    <dl className="holo-bench-facts">
      <dt>PATH</dt><dd>{item.path}</dd>
      <dt>KIND</dt><dd>{item.kind.toUpperCase()}</dd>
      <dt>AT</dt><dd>{item.moon ? `MOON ${item.moon.toUpperCase()}` : coord(item.lat, item.lon)}</dd>
      <dt>TOUCHED</dt><dd>{ago(item.lastSeen)}</dd>
    </dl>
  );
}

function Help(): React.JSX.Element {
  return (
    <div className="holo-bench-help" id="holo-bench-help">
      {helpRows().map((group) => (
        <dl className="holo-bench-facts" key={group.title}>
          <dt className="holo-bench-helphead">{group.title}</dt><dd />
          {group.rows.map((row) => [<dt key={`${row.what}-k`}>{row.what}</dt>, <dd key={`${row.what}-d`}>{row.does.toUpperCase()}</dd>])}
        </dl>
      ))}
    </div>
  );
}

export interface WorkbenchHudProps {
  readout: WorkbenchReadout | null;
  layout: WorkbenchStatus | null;
  passes: PassTimes | null;
  /** Whose map is on the wall (./useWorkbench.ts keeps it). */
  map: MapWords;
  /** The sound: the setting, whether main remembers it, the device's word, and the one control. */
  sound: { mode: WorkbenchSoundMode; saved: boolean | null; state: string | null; cycle: () => void };
  /** The whole help is open (H). */
  help: boolean;
}

export function WorkbenchHud({ readout, layout, passes, map, sound, help }: WorkbenchHudProps): React.JSX.Element | null {
  if (!readout) return null;
  const where = layout?.on && layout.display !== null ? ` · DISPLAY ${layout.display} · 1/${layout.fraction}` : ' · IN THE WINDOW';
  const inside = readout.rest === 'inside';
  const selected = readout.selected;
  const mapWords = mapLine(map);
  const soundWords = soundLine(sound.mode, sound.saved, sound.state);
  return (
    <div className="holo-bench" role="status" aria-live="polite">
      <div className="holo-bench-line holo-bench-state">{REST_WORDS[readout.rest]} · RADIUS {readout.radius.toFixed(2)}{where}</div>
      <div className={`holo-bench-line${mapWords.warn ? ' holo-bench-over' : ''}`} data-map={map.refused ? 'refused' : map.fromMain ? 'main' : map.files ? 'session' : 'empty'}>{mapWords.text}</div>
      {inside ? <div className="holo-bench-line">{rayLine(readout)}</div> : null}
      {inside ? <div className={`holo-bench-line${readout.hands.state === 'unsure' || readout.hands.state === 'camera-off' || readout.hands.state === 'no-feed' ? ' holo-bench-over' : ''}`} data-hands={readout.hands.state}>{handsLine(readout.hands)}{readout.hands.second ? ' · SECOND HAND SEEN' : ''}</div> : null}
      {selected ? <div className="holo-bench-line holo-bench-selected">SELECTED · {selected.name}</div> : null}
      {selected && readout.context ? <Facts item={selected} /> : null}
      {passes ? <div className={`holo-bench-line${passes.total > WB_BUDGET.totalMs ? ' holo-bench-over' : ''}`}>{budgetLine(passes)}</div> : null}
      {/* The one control here: the sound. A real button, in the tab order; S does the same from anywhere in the Workbench. */}
      <button type="button" className={`holo-bench-btn${soundWords.warn ? ' holo-bench-over' : ''}`} data-control="btn-workbench-sound" data-sound={sound.mode} onClick={sound.cycle} title={soundTitle(sound.mode)} aria-label={soundTitle(sound.mode)}>
        {soundWords.text}
      </button>
      {help ? <Help /> : null}
      <div className="holo-bench-line holo-bench-keys" aria-controls="holo-bench-help">{KEYS_LINE}</div>
      {inside && readout.hands.state !== 'switch-off' ? <div className="holo-bench-line holo-bench-keys">{HANDS_LINE}</div> : null}
    </div>
  );
}
