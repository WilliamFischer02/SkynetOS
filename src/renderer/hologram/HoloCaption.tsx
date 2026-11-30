import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { captionSpans, captionWords, revealAt, spokenCaptionShows, type CaptionWord, type Reveal, type WordSpan } from '@shared/holo-caption.js';
import type { SpeechState, SpeechVia, SpeechWord } from '@shared/speech.js';
import type { AudioLevels } from '@shared/speech-levels.js';
import type { TurnState } from '@shared/turn.js';

/**
 * The line JARVIS is saying, word by word, as the words are said (William, 2026-11-11; docs/11
 * § The window, "The caption, word by word"). Timing is `packages/shared/holo-caption.ts`; the
 * look is `.holo-say` in hologram.css.
 *
 * It listens to two events main already pushes, and adds none: `speech:state` (the line, who says
 * it, and its word onsets in `words`) and `speech:levels` (whose `t`, ms from the line's start on
 * main's clock, keeps this window's clock honest). Each line is laid out whole from the start, every
 * word hidden, so the caption's height is set once per line; a frame loop runs only while a line is
 * being said and touches the DOM only when a word arrives, the current word moves, or the current
 * word's bar steps an eighth. Under `prefers-reduced-motion` the line shows at once, still.
 *
 * It takes the caption's place only where the caption would print the line being said
 * (`spokenCaptionShows`), and the plain caption is hidden while it does (`.holo-caption:has(+
 * .holo-say)`); everywhere else it renders as a hidden box and the plain caption says what it
 * always said. In stream mode it renders nothing.
 *
 * Since the chrome (2026-11-11) the page mounts it in the caption's own box (`.holo-captions`),
 * straight after the plain caption, instead of TurnStrip doing so. That box is one line tall and
 * never changes height; a line that needs more rows rises over the foot of the stage on a dark scrim,
 * so the globe is never re-measured because a line was said. Its size, tracking and measure come
 * from the window (`captionTypeFor`, packages/shared/holo-caption.ts), set on the page's root.
 */

/** How long the finished line stays, fully shown, when the turn has nothing else to say. */
const LINGER_MS = 1200;
/** A Windows line whose first word boundary has not come by now reveals on a timer instead. */
const OVERDUE_MS = 700;
/** The current word's bar moves in eighths: a style write at most eight times a word. */
const PROGRESS_STEPS = 8;

interface LineView {
  id: number;
  text: string;
  words: CaptionWord[];
  via: SpeechVia | undefined;
  ended: boolean;
}

interface LiveLine {
  id: number;
  text: string;
  words: CaptionWord[];
  via: SpeechVia | undefined;
  /** Every onset heard for this line, merged by position. */
  marks: SpeechWord[];
  /** Main sent a `words` field at all (false from an older main: a timed reveal). */
  reported: boolean;
  /** `performance.now()` at the line's t = 0: the push's arrival, pulled earlier by any levels frame that says so. */
  base: number;
  endedAt: number | null;
  instant: boolean;
  spans: WordSpan[] | null;
  spansKey: string;
  /** What is on screen: words shown (never fewer, within a line), the current word, its bar. */
  shown: number;
  current: number;
  k: number;
  els: HTMLSpanElement[] | null;
}

function reducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** Add onsets not yet held (by position), in time order. True if anything was added. */
function mergeMarks(into: SpeechWord[], more: readonly SpeechWord[] | undefined): boolean {
  if (!Array.isArray(more) || !more.length) return false;
  let added = false;
  for (const m of more) {
    if (!m || !Number.isFinite(m.at) || !Number.isFinite(m.position)) continue;
    if (into.some((x) => x.position === m.position)) continue;
    into.push({ at: m.at, position: m.position, length: Number.isFinite(m.length) ? m.length : 0 });
    added = true;
  }
  if (added) into.sort((a, b) => a.at - b.at);
  return added;
}

export const HoloCaption = memo(function HoloCaption({ turn, streamMode }: { turn: TurnState | null; streamMode: boolean }): React.JSX.Element | null {
  const [line, setLine] = useState<LineView | null>(null);
  const live = useRef<LiveLine | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const seq = useRef(0);

  // The two streams. A line starts on a speaking state with new text, or with progress 0 (the
  // START of a Windows line, or a server line's one push); it ends on any state that is not speaking.
  useEffect(() => {
    const api = window.skynet;
    if (typeof api?.on !== 'function') return;
    const offs = [
      api.on('speech:state', (s: SpeechState) => {
        const now = performance.now();
        const cur = live.current;
        if (!s.speaking || !s.text) {
          if (cur && cur.endedAt === null) {
            cur.endedAt = now;
            const id = cur.id;
            setLine((l) => (l && l.id === id ? { ...l, ended: true } : l));
          }
          return;
        }
        if (!cur || cur.endedAt !== null || cur.text !== s.text || s.progress === 0) {
          const id = ++seq.current;
          const words = captionWords(s.text);
          const next: LiveLine = {
            id, text: s.text, words, via: s.via, marks: [], reported: Array.isArray(s.words), base: now, endedAt: null,
            instant: reducedMotion(), spans: null, spansKey: '', shown: 0, current: -1, k: -1, els: null
          };
          mergeMarks(next.marks, s.words);
          live.current = next;
          setLine({ id, text: s.text, words, via: s.via, ended: false });
          return;
        }
        if (s.via) cur.via = s.via;
        if (Array.isArray(s.words)) cur.reported = true;
        mergeMarks(cur.marks, s.words);
      }),
      // A frame at `t` that arrives at `now` says t = 0 was no later than `now - t`. The earliest
      // such claim wins, so a frame held up by a busy page never drags the clock back.
      api.on('speech:levels', (l: AudioLevels) => {
        const cur = live.current;
        if (!cur || cur.endedAt !== null || !(l.t > 0)) return;
        const base = performance.now() - l.t;
        if (base < cur.base) cur.base = base;
      })
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  // The frame loop for one line: while it is said, then one paint and a timer for the linger.
  const lineId = line?.id;
  useEffect(() => {
    if (lineId === undefined) return;
    let raf = 0;
    let linger = 0;

    const paint = (cur: LiveLine, r: Reveal): void => {
      if (!cur.els || cur.els.length !== cur.words.length || (cur.els[0] && !cur.els[0].isConnected)) {
        cur.els = Array.from(box.current?.querySelectorAll<HTMLSpanElement>('.holo-w') ?? []);
      }
      const els = cur.els;
      const shown = Math.min(cur.words.length, Math.max(cur.shown, r.revealed));
      for (let i = cur.shown; i < shown; i++) els[i]?.classList.add('in');
      cur.shown = shown;
      const current = r.current < 0 ? -1 : shown - 1;
      const progress = current === r.current ? r.progress : 1;
      if (current !== cur.current) {
        if (cur.current >= 0) els[cur.current]?.classList.remove('now');
        if (current >= 0) els[current]?.classList.add('now');
        cur.current = current;
        cur.k = -1;
      }
      if (current >= 0) {
        const k = Math.round(progress * PROGRESS_STEPS) / PROGRESS_STEPS;
        if (k !== cur.k) {
          els[current]?.style.setProperty('--k', String(k));
          cur.k = k;
        }
      }
    };

    const frame = (): void => {
      raf = 0;
      const cur = live.current;
      if (!cur || cur.id !== lineId) return;
      const now = performance.now();
      if (cur.endedAt !== null) {
        // Said: every word shows, none is current, and it stays a moment.
        paint(cur, { revealed: cur.words.length, current: -1, progress: 1 });
        linger = window.setTimeout(() => {
          if (live.current?.id !== lineId) return;
          live.current = null;
          setLine(null);
        }, Math.max(0, LINGER_MS - (now - cur.endedAt)));
        return;
      }
      if (cur.instant) {
        paint(cur, { revealed: cur.words.length, current: -1, progress: 1 });
      } else {
        const t = now - cur.base;
        const overdue = cur.via === 'sapi' && cur.marks.length === 0 && t >= OVERDUE_MS;
        const key = `${cur.marks.length}|${cur.reported ? 1 : 0}|${cur.via ?? ''}|${overdue ? 1 : 0}`;
        if (!cur.spans || cur.spansKey !== key) {
          cur.spans = captionSpans(cur.words, { ...(cur.via ? { via: cur.via } : {}), words: cur.reported ? cur.marks : undefined }, { overdue });
          cur.spansKey = key;
        }
        paint(cur, revealAt(cur.spans, t));
      }
      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (linger) window.clearTimeout(linger);
    };
  }, [lineId, line?.ended]);

  if (!line || streamMode) return null;
  // A microphone in `standby` (the pre-roll ring, docs/07 § Voice) is not taking a sentence: read it
  // as closed, so the finished line still lingers. Today main's `reportMic` already maps it to
  // closed before `turn:state` is pushed, so this branch is a guard, not a path (review 2026-11-12).
  const mic = String(turn?.mic) === 'standby' ? 'closed' : turn?.mic ?? 'closed';
  const shows = spokenCaptionShows({ turn: turn ? { phase: turn.phase, mic } : null, speaking: !line.ended, via: line.via, streamMode });
  return (
    <div
      key={line.id}
      ref={box}
      className={shows ? 'holo-say' : 'holo-say-off'}
      hidden={!shows}
      role={shows ? 'status' : undefined}
      aria-live={shows ? 'polite' : undefined}
    >
      <span className="holo-sr">{line.text}</span>
      <span aria-hidden="true">
        {line.words.map((w, i) => (
          <Fragment key={i}>
            {i > 0 ? ' ' : null}
            <span className="holo-w">{w.text}</span>
          </Fragment>
        ))}
      </span>
    </div>
  );
});
