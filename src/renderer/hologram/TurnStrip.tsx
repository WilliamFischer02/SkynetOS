import { useEffect, useState } from 'react';
import { elapsedLabel, turnView, type TurnState } from '@shared/turn.js';

/**
 * The status strip under the caption (docs/11 § One turn at a time): what JARVIS is doing in this
 * exact moment, from the turn engine alone (services/turn.ts, pushed as `turn:state`).
 *
 *   ● LISTENING   SPEAK NOW
 *   ❝ HEARD       “open firefox and notepad”
 *   … THINKING    PLANNING                              0:04   [PENDING] [STOP]
 *   ▶ ACTING      2 / 5 · FOCUS FIREFOX                  0:07             [STOP]
 *   ? WAITING FOR YOU   Which monitor, sir?
 *   ✓ DONE        ✕ FAILED  FIREFOX WOULD NOT START
 *
 * A held sentence shows as PENDING (its words in the tooltip). STOP (Esc) is there whenever
 * something is thinking, speaking or acting; it halts the desktop, stops speech and drops a held
 * sentence (`turn:stop`). In stream mode nothing he said is printed.
 *
 * The chrome (2026-11-11, docs/11 § The window, "The chrome"): the strip is a fixed-height status bar
 * that is ALWAYS laid out, so a phase change never moves the globe. With nothing to say (idle, no
 * open microphone, nothing held) it is `quiet`: its box stays and shows nothing, as the table's
 * "hidden" has always meant. Each phase sets its own colour token and motion cue in hologram.css
 * (`.holo-turn.phase-*`); the one-cell-per-step bar rides in a lane inside the box, so starting a
 * plan does not grow it either.
 *
 * `standby` is the pre-roll ring's microphone (docs/07 § Voice, 2026-11-11): tracks open, no
 * sentence heard. services/turn.ts `reportMic` maps it to `micClosed` before any `turn:state`
 * leaves main, so the word never reaches `turn.mic` today and the dim dot below is never drawn
 * (review 2026-11-12). It stays as the one honest rendering should that mapping ever change: a
 * standby microphone is NOT an open one (no ● MIC, the strip stays quiet). The comparison is on
 * the string, so the type need not know the word.
 *
 * The word-by-word caption (HoloCaption.tsx) used to be mounted here; since 2026-11-11 the page
 * mounts it in the caption's own box. `TurnStrip` keeps its name and props.
 */
export function TurnStrip({ turn, streamMode, onStop }: { turn: TurnState | null; streamMode: boolean; onStop: () => void }): React.JSX.Element {
  return <TurnStatus turn={turn} streamMode={streamMode} onStop={onStop} />;
}

/** A microphone in standby (a pre-roll buffer, no sentence being taken): a dim dot, never ● MIC. */
export function micStandby(mic: unknown): boolean {
  return String(mic) === 'standby';
}

function TurnStatus({ turn, streamMode, onStop }: { turn: TurnState | null; streamMode: boolean; onStop: () => void }): React.JSX.Element {
  const view = turn ? turnView(turn, streamMode) : null;
  const timed = view?.timed === true;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timed) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [timed, turn?.since]);

  const standby = turn ? micStandby(turn.mic) : false;
  const micOpen = view ? view.mic && !standby : false;
  const quiet = !turn || !view || (turn.phase === 'idle' && !micOpen && !view.pending);
  const phase = turn?.phase ?? 'idle';
  const dot = standby ? <span className="holo-turn-standby" title="The microphone is keeping a short buffer, waiting for the wake phrase" /> : null;

  if (quiet || !turn || !view) {
    return (
      <div className={`holo-turn phase-${phase} quiet`} role="status" aria-live="polite" data-control="turn-strip">
        {dot}
      </div>
    );
  }

  const detail = turn.phase === 'heard' && view.transcript ? `“${view.transcript}”` : view.progress ?? view.detail;
  const segments = turn.step && view.progress ? Array.from({ length: Math.min(12, Math.max(1, turn.step.of)) }, (_, i) => i <= turn.step!.index) : null;
  const current = turn.step ? turn.step.index : -1;

  return (
    <div className={`holo-turn phase-${phase}${micOpen && phase !== 'listening' ? ' mic' : ''}`} role="status" aria-live="polite" data-control="turn-strip">
      <div className="holo-turn-row">
        <span className="holo-turn-glyph" aria-hidden="true">{view.glyph}</span>
        <span className="holo-turn-word">{view.word}</span>
        {detail ? <span className="holo-turn-detail" title={detail}>{detail}</span> : <span className="holo-turn-detail" />}
        {dot}
        {timed ? <span className="holo-turn-time" title="How long this has been going">{elapsedLabel(now - turn.since)}</span> : null}
        {micOpen && turn.phase !== 'listening' ? <span className="holo-turn-chip mic" title="The microphone is open">● MIC</span> : null}
        {view.pending ? (
          <span className="holo-turn-chip pending" title={`Heard, and held until this one is finished: ${view.pending}`}>PENDING</span>
        ) : null}
        {view.stoppable ? (
          <button type="button" className="btn holo-btn holo-turn-stop" data-control="btn-stop" onClick={onStop} title="Stop what JARVIS is doing (Esc)">
            STOP
          </button>
        ) : null}
      </div>
      <div className="holo-turn-bar" aria-hidden="true">
        {segments ? segments.map((on, i) => <span key={i} className={i === current ? 'on now' : on ? 'on' : ''} />) : null}
      </div>
    </div>
  );
}
