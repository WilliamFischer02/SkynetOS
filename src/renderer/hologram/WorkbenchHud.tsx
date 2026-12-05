import type { HoloItem } from '@shared/holo-scene.js';
import type { AgentOrb } from '@shared/workbench-agents.js';
import { waitLine } from '@shared/workbench-agents-view.js';
import type { WorkbenchSoundMode, WorkbenchStatus } from '@shared/workbench-layout.js';
import { WB_BUDGET, budgetLine } from '@shared/workbench-budget.js';
import type { HandsPhase } from '@shared/workbench-hands.js';
import { PRESENCE_WORDS } from '@shared/workbench-motion.js';
import type { PassTimes } from './renderer.js';
import type { HandsReadout, WorkbenchReadout } from './workbench.js';
import { HANDS_LINE, KEYS_LINE, KEYS_LINE_2, agentsLine, helpRows, helpRowsWave3, mapLine, navLine, sinceWordsLine, soundLine, soundTitle, type MapWords, type SeamWords } from './workbench-words.js';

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
 *
 * WAVE 3 (2026-11-30). Five more lines, each a fact and none a control: what changed since he left;
 * the sessions; getting around (the thread, the stations); the options ring while it is open (what is
 * aimed at and what it would do, or why it cannot); and what "this" is while he speaks. An agent under
 * the ray or chosen is named with its state, and a WAITING one with what it waits for and the one
 * thing that leads to: its terminal. There is no control here that answers it.
 *
 * STREAM MODE (docs/07 § Streaming safety): no full path is printed. The facts show the name.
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

/**
 * An agent, in one line: who, what it is doing, where it last worked; waiting, what for, and what that leads to. HOW LONG it has
 * waited is on the wall, beside its orb, where it is counted every frame: this line is redrawn only when something changes, and a
 * duration that stood still would be a wrong one.
 */
export function orbLine(orb: AgentOrb, stream: boolean): string {
  const name = orb.label ?? 'AN UNNAMED SESSION';
  const at = orb.at ? ` · LAST ON ${(stream ? orb.at.split('/').pop() ?? orb.at : orb.at).toUpperCase()}` : ' · NO KNOWN PLACE';
  const late = orb.source === 'hook' ? '' : ' · READ FROM ITS TRANSCRIPT, SECONDS LATE';
  if (orb.state !== 'waiting' || !orb.wait) return `${name} · ${orb.state === 'unknown' ? 'STATE NOT KNOWN' : orb.state.toUpperCase()}${at}${late}`;
  const leads = orb.console ? 'ENTER, OR CLICK IT AGAIN: ITS TERMINAL. ANSWER IT THERE' : 'IT HAS NO TAB IN THE CONSOLE: ANSWER IT WHERE IT WAS STARTED';
  return `${name} · WAITING: ${waitLine(orb.wait.kind, orb.wait.tool)}${late} — ${leads}`;
}

function Facts({ item, stream }: { item: HoloItem; stream: boolean }): React.JSX.Element {
  return (
    <dl className="holo-bench-facts">
      <dt>{stream ? 'NAME' : 'PATH'}</dt><dd>{stream ? item.name : item.path}</dd>
      <dt>KIND</dt><dd>{item.kind.toUpperCase()}</dd>
      <dt>AT</dt><dd>{item.moon ? `MOON ${item.moon.toUpperCase()}` : coord(item.lat, item.lon)}</dd>
      <dt>TOUCHED</dt><dd>{ago(item.lastSeen)}</dd>
    </dl>
  );
}

function Help(): React.JSX.Element {
  return (
    <div className="holo-bench-help" id="holo-bench-help">
      {[...helpRows(), ...helpRowsWave3()].map((group) => (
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
  /** WAVE 3: what main has said of the sessions and of what changed. Left out, those two lines are not drawn. */
  seam?: SeamWords;
  /** Stream mode: no full path is printed. */
  streamMode?: boolean;
}

export function WorkbenchHud({ readout, layout, passes, map, sound, help, seam, streamMode }: WorkbenchHudProps): React.JSX.Element | null {
  if (!readout) return null;
  const stream = streamMode === true;
  const sinceWords = seam ? sinceWordsLine(seam) : null;
  const agentsWords = seam ? agentsLine(seam) : null;
  const orb = readout.selectedOrb ?? readout.orb;
  const where = layout?.on && layout.display !== null ? ` · DISPLAY ${layout.display} · 1/${layout.fraction}` : ' · IN THE WINDOW';
  const inside = readout.rest === 'inside';
  const selected = readout.selected;
  const mapWords = mapLine(map);
  const soundWords = soundLine(sound.mode, sound.saved, sound.state);
  return (
    <div className="holo-bench" role="status" aria-live="polite">
      <div className="holo-bench-line holo-bench-state">{REST_WORDS[readout.rest]} · RADIUS {readout.radius.toFixed(2)}{where}</div>
      <div className={`holo-bench-line${mapWords.warn ? ' holo-bench-over' : ''}`} data-map={map.refused ? 'refused' : map.fromMain ? 'main' : map.files ? 'session' : 'empty'}>{mapWords.text}</div>
      {inside && sinceWords ? <div className={`holo-bench-line${sinceWords.warn ? ' holo-bench-over' : ''}`} data-since={seam?.sinceRefused ? 'refused' : seam?.since ? (seam.sincePlaying ? 'playing' : 'read') : 'none'}>{sinceWords.text}</div> : null}
      {inside && agentsWords ? <div className={`holo-bench-line${agentsWords.warn || readout.waiting > 0 ? ' holo-bench-over' : ''}`} data-agents={seam?.agentsRefused ? 'refused' : seam?.agents ? 'read' : 'none'}>{agentsWords.text}</div> : null}
      {inside ? <div className="holo-bench-line">{readout.orb ? `RAY · AGENT · ${readout.orb.label ?? 'AN UNNAMED SESSION'}` : rayLine(readout)}{readout.lens ? ' · LENS ON' : ''}{readout.only ? ' · ONE SESSION ONLY' : ''}</div> : null}
      {inside && readout.latch ? <div className="holo-bench-line holo-bench-selected" data-latch="held">THIS IS {readout.latch} — SAY WHAT TO DO WITH IT</div> : null}
      {inside ? <div className={`holo-bench-line${readout.hands.state === 'unsure' || readout.hands.state === 'camera-off' || readout.hands.state === 'no-feed' ? ' holo-bench-over' : ''}`} data-hands={readout.hands.state}>{handsLine(readout.hands)}{readout.hands.second ? ' · SECOND HAND SEEN' : ''}</div> : null}
      {selected ? <div className="holo-bench-line holo-bench-selected">SELECTED · {selected.name}</div> : null}
      {orb ? <div className={`holo-bench-line${orb.state === 'waiting' ? ' holo-bench-over' : ''}`} data-orb={orb.state}>{readout.selectedOrb ? 'SELECTED · ' : ''}{orbLine(orb, stream)}</div> : null}
      {readout.ring ? <div className="holo-bench-line holo-bench-selected" data-ring="open">{readout.ring}</div> : null}
      {selected && readout.context ? <Facts item={selected} stream={stream} /> : null}
      {inside ? <div className="holo-bench-line">{navLine(readout, seam?.stations === true)}</div> : null}
      {inside && seam && !seam.deeds ? <div className="holo-bench-line holo-bench-over">RESTART SKYNETOS TO REACH A TERMINAL, THE EDITOR OR THE BOARD FROM IN HERE — THE VIEW'S OWN OPTIONS STILL WORK</div> : null}
      {passes ? <div className={`holo-bench-line${passes.total > WB_BUDGET.totalMs ? ' holo-bench-over' : ''}`}>{budgetLine(passes)}</div> : null}
      {/* The one control here: the sound. A real button, in the tab order; S does the same from anywhere in the Workbench. */}
      <button type="button" className={`holo-bench-btn${soundWords.warn ? ' holo-bench-over' : ''}`} data-control="btn-workbench-sound" data-sound={sound.mode} onClick={sound.cycle} title={soundTitle(sound.mode)} aria-label={soundTitle(sound.mode)}>
        {soundWords.text}
      </button>
      {help ? <Help /> : null}
      {/*
        One line of keys is always here, and it names H. The wave-3 keys and the hands' line come with
        the help (2026-12-05: with all three always on, the readout ran across the view; the help's
        table has every key and every hand either way).
      */}
      <div className="holo-bench-line holo-bench-keys" aria-controls="holo-bench-help">{KEYS_LINE}</div>
      {inside && help ? <div className="holo-bench-line holo-bench-keys">{KEYS_LINE_2}</div> : null}
      {inside && help && readout.hands.state !== 'switch-off' ? <div className="holo-bench-line holo-bench-keys">{HANDS_LINE}</div> : null}
    </div>
  );
}
