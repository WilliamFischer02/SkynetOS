import type { GestureOsStatus } from '@shared/gesture-os-status.js';
import {
  GESTURE_SAY,
  PHASE_WORDS,
  SWITCH_WORDS,
  checkRows,
  checkSummary,
  gestureButtons,
  gestureFigures,
  gestureProblems,
  gestureView,
  isShowHand,
  pausedLine,
  stopKeyOf,
  type CheckMark,
  type CheckRow
} from '@shared/gesture-os-words.js';
import type { HandsOnlyControl } from '@shared/hologram-control.js';
import { Icon } from '../ui/Icon.js';
import type { GestureOsSnapshot } from './gestureOs.js';

/**
 * The GESTURE panel (docs/13 § Systems check; docs/11 § Gesture control): a sibling of DESK and
 * TRAIN, over the stage. From the top: the switch, what main last said, anything plainly wrong, ARM
 * / PAUSE / CHECK (and RE-ARM while the emergency stop is latched), the ten lines of the systems
 * check, the live figures.
 *
 * It is a view over `GestureOsStatus`. Every word in it comes from packages/shared/gesture-os-words.ts,
 * so what a state reads as is tested without this file. What IS decided here, because it can only be
 * decided at the element:
 *
 * ── THE SWITCH AND RE-ARM TAKE A HAND ────────────────────────────────────────────────────────────
 *
 * docs/13 § Safety: `gesture.os.enabled` is never flipped by a sentence (S5), and an emergency stop
 * is never cleared by a voice or a gesture (S3). So those two elements, and only those two:
 *
 *   - carry NO `data-control` attribute, so the window's voice path, which finds a control by that
 *     attribute and clicks it, cannot find them (their ids are not in HOLOGRAM_CONTROLS either);
 *   - act through `handsOnlyClick`, which does nothing unless the browser itself vouches for the
 *     click (`isTrusted`): a mouse button, or Enter or Space on the focused control. A click made by
 *     script, which is what a spoken "press" is, is refused in words.
 *
 * ARM, PAUSE and CHECK are ordinary controls with ids: a sentence may ask for all three. But a
 * sentence only ASKS to arm (2026-11-29, after the security review): ARM arms at once for a click
 * the browser vouches for, and a click made by script is passed on as what it is, a sentence, for
 * which main waits until a hand is shown.
 *
 * Every control is a real <button>, so Tab reaches it and Enter or Space presses it. Esc closes the
 * panel (the page's own handler). Nothing here is mouse-only.
 *
 * Every state is drawn, none is blank: the running copy has no gesture bridge; main has not answered
 * yet; the switch is off; starting; checking, the lines filling in; paused; armed; stopped; a fault,
 * with main's sentence and whatever the status itself shows to be missing (the daemon, the camera,
 * the injector).
 */

/** Does the browser vouch that a person made this event? Nothing else may move the switch or clear a stop. */
export function byHand(event: { isTrusted?: unknown } | null | undefined): boolean {
  return event?.isTrusted === true;
}

/**
 * A click handler for a hands-only control: `act` for a person's click or key press on it, `refuse`
 * for anything else. Both hands-only controls are built with this and with nothing else.
 */
export function handsOnlyClick(act: () => void, refuse: () => void): (event: { nativeEvent?: { isTrusted?: unknown } | null }) => void {
  return (event) => {
    if (byHand(event?.nativeEvent)) act();
    else refuse();
  };
}

const MARK_ICON: Record<CheckMark, 'ok' | 'close' | 'minus' | 'help' | null> = { tick: 'ok', cross: 'close', dash: 'minus', query: 'help', dots: null };
const MARK_WORD: Record<CheckMark, string> = { tick: 'pass', cross: 'failed', dash: 'skipped', query: 'not proven', dots: 'not measured' };

/** "Not measured": three pixels, drawn the way the chrome's icons are (9 x 9, whole-pixel rects, the text's colour). */
function Dots(): React.JSX.Element {
  return (
    <svg className="ui-icon" viewBox="0 0 9 9" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <rect x={1} y={4} width={1} height={1} /><rect x={4} y={4} width={1} height={1} /><rect x={7} y={4} width={1} height={1} />
    </svg>
  );
}

function CheckLineRow({ row }: { row: CheckRow }): React.JSX.Element {
  const icon = MARK_ICON[row.mark];
  return (
    <li className={`holo-gest-row gt-${row.tone} is-${row.state}`} data-check={row.id} data-state={row.state} title={`${row.n}. ${row.title}: ${row.what}`}>
      <span className="holo-gest-n">{row.n}</span>
      <span className="holo-gest-mark" role="img" aria-label={MARK_WORD[row.mark]}>
        {icon ? <Icon name={icon} /> : <Dots />}
      </span>
      <span className="holo-gest-title">{row.title}</span>
      <span className="holo-gest-value">{row.value}</span>
      {row.instruction ? <span className="holo-gest-say">{row.instruction}</span> : null}
    </li>
  );
}

export interface GesturePanelProps {
  snap: GestureOsSnapshot;
  onSwitch: (on: boolean) => void;
  /**
   * ARM was pressed. `byHand`: the browser vouches that a person pressed it, and it arms at once.
   * False is a click made by script (a spoken "press"): that is a SENTENCE, and a sentence only
   * asks. Main then waits for a hand to be shown (docs/13 § Voice).
   */
  onArm: (byHand: boolean) => void;
  onPause: () => void;
  onRearm: () => void;
  onCheck: () => void;
  /** A click that was not a person's reached the switch or RE-ARM. */
  onRefused: (which: HandsOnlyControl) => void;
  onDone: () => void;
}

export function GesturePanel(props: GesturePanelProps): React.JSX.Element {
  const { snap, onSwitch, onArm, onPause, onRearm, onCheck, onRefused, onDone } = props;
  const close = <button type="button" className="btn holo-btn" onClick={onDone} aria-label="Close the panel">✕</button>;

  // ── the running copy has no gesture bridge ─────────────────────────────────────────────────────
  if (!snap.supported) {
    return (
      <div className="holo-panel holo-gest-panel" role="dialog" aria-label="Gesture control">
        <div className="holo-train-row"><span className="holo-count">GESTURE CONTROL</span>{close}</div>
        <div className="holo-gest-state gt-fault">
          <div className="holo-gest-state-label">NOT IN THIS COPY</div>
          <div className="holo-gest-state-detail">{GESTURE_SAY.notInBuild}</div>
        </div>
      </div>
    );
  }

  // ── main has not answered yet ──────────────────────────────────────────────────────────────────
  const status: GestureOsStatus | null = snap.status;
  if (!status) {
    return (
      <div className="holo-panel holo-gest-panel" role="dialog" aria-label="Gesture control" aria-busy="true">
        <div className="holo-train-row"><span className="holo-count">GESTURE CONTROL</span>{close}</div>
        <div className="holo-gest-state gt-quiet">
          <div className="holo-gest-state-label">READING</div>
          <div className="holo-gest-state-detail">asking main what state gesture control is in</div>
        </div>
        {snap.message ? <div className={`holo-gest-msg gt-${snap.message.tone}`} role="alert">{snap.message.text}</div> : null}
      </div>
    );
  }

  const on = status.enabled === true;
  const view = gestureView(status);
  const buttons = gestureButtons(status);
  const rows = checkRows(status.check, status.phase);
  const summary = checkSummary(rows);
  const problems = gestureProblems(status);
  const stopKey = stopKeyOf(status);
  const busy = snap.busy;
  // Main's own sentence about the state (a fault, what to do). Not repeated when the reply just said it.
  const standing = typeof status.say === 'string' && status.say.trim() && status.say.trim() !== snap.message?.text ? status.say.trim() : null;
  // Why it left ARMED, when he did not ask (2026-12-05): the short line, then main's sentence for it unless it was just said.
  const why = pausedLine(status);
  const whySaid = why && why.say !== standing && why.say !== snap.message?.text ? why.say : null;

  return (
    <div className="holo-panel holo-gest-panel" role="dialog" aria-label="Gesture control of the desktop" data-phase={status.phase}>
      <div className="holo-train-row">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          data-hands-only="gesture-switch"
          className={on ? 'btn holo-btn on' : 'btn holo-btn primary'}
          disabled={busy === 'switch'}
          onClick={handsOnlyClick(() => onSwitch(!on), () => onRefused('gesture-switch'))}
          title={`${on ? SWITCH_WORDS.toOff : SWITCH_WORDS.toOn}. ${SWITCH_WORDS.handsOnly}`}
        >
          {busy === 'switch' ? 'GESTURES …' : on ? 'GESTURES ON ●' : 'GESTURES OFF'}
        </button>
        {/* With the switch off the state is said large, just below: not twice. */}
        <span className={`holo-count gt-${view.tone}`} title={view.sentence}>{on ? `${PHASE_WORDS[status.phase]?.label ?? view.label}${view.label !== PHASE_WORDS[status.phase]?.label ? ` · ${view.label}` : ''}` : ''}</span>
        {close}
      </div>
      <div className="holo-gest-note">{on ? SWITCH_WORDS.on : SWITCH_WORDS.off}</div>

      {snap.message ? <div className={`holo-gest-msg gt-${snap.message.tone}`} role="alert">{snap.message.text}</div> : null}

      {/*
        What is wrong, one state per fault. A fault main NAMED (`status.fault`, or a stop key Windows
        refused) is drawn large: its name, what is missing, and THE ONE THING TO DO, which can be
        selected and copied. What the status shows and no code covers follows, smaller.
      */}
      {problems.length ? (
        <ul className="holo-gest-problems" aria-label="What is wrong, and what to do about it">
          {problems.map((problem) => (
            <li key={problem.id} className={`holo-gest-problem gt-${problem.tone}${problem.named ? ' named' : ''}`} data-problem={problem.id} {...(problem.named ? { 'data-fault': problem.id } : {})}>
              <span className="holo-gest-problem-title"><Icon name={problem.tone === 'fault' ? 'fault' : 'warn'} />{problem.title}</span>
              <span className="holo-gest-problem-detail">{problem.detail}</span>
              {problem.fix ? <span className="holo-gest-fix"><span className="holo-gest-fix-do">DO THIS</span>{problem.fix}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {/* Main's own sentence, after the designed state: it has the particulars (which chord, which port). */}
      {standing ? <div className={`holo-gest-msg gt-${status.phase === 'fault' || problems.some((p) => p.named) ? 'fault' : 'bright'}`} role="status">{standing}</div> : null}
      {why ? (
        <div className="holo-gest-note gt-bright" data-paused-by={why.code} title={why.say}>
          <span className="holo-gest-why">{why.text}</span>
          {whySaid ? <span className="holo-gest-why-say">{whySaid}</span> : null}
        </div>
      ) : null}

      {/* With the switch off the indicator is not on screen, so the panel carries the state itself. */}
      {!on ? (
        <div className={`holo-gest-state gt-${view.tone}`}>
          <div className="holo-gest-state-label">{view.label}</div>
          <div className="holo-gest-state-detail">{view.detail}</div>
        </div>
      ) : null}

      <div className="holo-train-row holo-gest-actions">
        <button type="button" data-control="btn-gesture-arm" className={status.phase === 'armed' ? 'btn holo-btn on warn' : 'btn holo-btn primary'} disabled={!buttons.arm.enabled || busy !== null} onClick={(event) => onArm(byHand(event.nativeEvent))} title={buttons.arm.why}>
          {busy === 'arm' ? 'ARMING …' : status.phase === 'armed' ? 'ARMED ●' : 'ARM'}
        </button>
        <button type="button" data-control="btn-gesture-pause" className="btn holo-btn" disabled={!buttons.pause.enabled || busy === 'pause'} onClick={onPause} title={buttons.pause.why}>
          {busy === 'pause' ? 'PAUSING …' : 'PAUSE'}
        </button>
        <button type="button" data-control="btn-gesture-check" className="btn holo-btn" disabled={!buttons.check.enabled || busy !== null} onClick={onCheck} title={buttons.check.why}>
          {busy === 'check' ? 'CHECKING …' : 'CHECK'}
        </button>
        {buttons.rearm.shown ? (
          <button
            type="button"
            data-hands-only="gesture-rearm"
            className="btn holo-btn holo-gest-rearm"
            disabled={busy === 'rearm'}
            onClick={handsOnlyClick(onRearm, () => onRefused('gesture-rearm'))}
            title={buttons.rearm.why}
          >
            {busy === 'rearm' ? 'RE-ARMING …' : 'RE-ARM'}
          </button>
        ) : null}
      </div>
      {/* The hand wait: "gesture mode" was said, and a sentence arms nothing. What it is waiting for, and the other way. */}
      {isShowHand(status.indicator) ? (
        <div className="holo-gest-note gt-bright" role="status" data-wait="show-hand">
          {SWITCH_WORDS.showHand}
        </div>
      ) : null}
      {buttons.rearm.shown ? (
        <div className="holo-gest-note gt-fault">
          Stopped by the emergency stop{stopKey ? ` (${stopKey})` : ''}. That key only latches: pressing it again clears nothing. It comes back paused. {SWITCH_WORDS.rearmHandsOnly}
        </div>
      ) : null}

      <div className="holo-gest-head">
        <span>SYSTEMS CHECK</span>
        <span className={summary.fail ? 'gt-fault' : summary.allTen ? 'gt-ok' : 'gt-quiet'}>{summary.line}</span>
      </div>
      <ol className="holo-gest-check" aria-label="Systems check, ten lines">
        {rows.map((row) => <CheckLineRow key={row.id} row={row} />)}
      </ol>

      <div className="holo-gest-head"><span>LIVE</span><span className="gt-quiet">AS MEASURED</span></div>
      <dl className="holo-gest-figures">
        {gestureFigures(status).map((f) => (
          <div key={f.id} className={`holo-gest-fig gt-${f.tone}`} data-figure={f.id} title={f.title}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
