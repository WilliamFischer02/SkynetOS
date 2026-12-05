import { useEffect, useState } from 'react';
import { WORKER_TICK_MS, type AgentWorker } from '@shared/agent-state.js';
import './workers.css';

/**
 * An agent's subagents, drawn (William, 2026-12-05): "a little claude worker bot types on a computer
 * for each deployed agent to visualize those agents working live. When the agent completes their work
 * they should get a simple little checkmark animation and disappear. And along the agents tabs a
 * little worker icon should appear next to an agents name for each subagent within that worker is
 * running."
 *
 * The data is the session's own hooks (`workers` on its status, packages/shared/agent-state.ts): one
 * bot per subagent from its SubagentStart, ticked off at its SubagentStop. Nothing here is invented:
 * no bot without a subagent, no tick without a stop.
 *
 * The art is bitmaps in code, as the chrome's icons are (ui/Icon.tsx): every pixel a whole-pixel SVG
 * rect in a palette colour, so it stays crisp at every scale (docs/02 § Anti-mush). One letter, one
 * colour, six colours a frame: c copper, d copper dark, e eye (the background), m monitor, b screen
 * text, k desk; and o, the tick, in the OK green.
 */

const COLOUR: Record<string, string> = {
  c: 'var(--cx-copper)',
  d: 'var(--cx-copper-dark)',
  e: 'var(--cx-bg)',
  m: 'var(--cx-line)',
  b: 'var(--cx-ink)',
  k: 'var(--cx-dim)',
  o: 'var(--cx-ok)'
};

/** A worker at its desk, 16 x 11: the bot on the left facing its monitor, hands on the keyboard. */
const TYPING: readonly (readonly string[])[] = [
  [
    '................',
    '..cccc...mmmmmmm',
    '.cccccc..m.....m',
    '.ccccec..m.b...m',
    '.ccccec..m.....m',
    '.cccccc..m.....m',
    '..cccc...mmmmmmm',
    '..cccc......m...',
    '.dccccdddbbbbb..',
    'kkkkkkkkkkkkkkkk',
    '..d..d..k.....k.'
  ],
  [
    '................',
    '..cccc...mmmmmmm',
    '.cccccc..m.....m',
    '.ccccec..m.bbb.m',
    '.ccccec..m.....m',
    '.cccccc..m.....m',
    '..cccc...mmmmmmm',
    '..ccccdd....m...',
    '.dcccc...bbbbb..',
    'kkkkkkkkkkkkkkkk',
    '..d..d..k.....k.'
  ],
  [
    '................',
    '..cccc...mmmmmmm',
    '.cccccc..m.....m',
    '.ccccec..m.bbb.m',
    '.ccccec..m.bb..m',
    '.cccccc..m.....m',
    '..cccc...mmmmmmm',
    '..cccc......m...',
    '.dccccdddbbbbb..',
    'kkkkkkkkkkkkkkkk',
    '..d..d..k.....k.'
  ]
];

/** Done: hands off the keys (which go dark: six colours a frame), the screen draws a tick in two strokes, and the bot hops. */
const TICKING: readonly (readonly string[])[] = [
  [
    '................',
    '..cccc...mmmmmmm',
    '.cccccc..m.....m',
    '.ccccec..m.....m',
    '.ccccec..mo....m',
    '.cccccc..m.o...m',
    '..cccc...mmmmmmm',
    '..cccc......m...',
    '.dccccd..mmmmm..',
    'kkkkkkkkkkkkkkkk',
    '..d..d..k.....k.'
  ],
  [
    '..cccc..........',
    '.cccccc..mmmmmmm',
    '.ccccec..m....om',
    '.ccccec..m...o.m',
    '.cccccc..mo.o..m',
    '..cccc...m.o...m',
    '..cccc...mmmmmmm',
    '.dccccd.....m...',
    '..d..d...mmmmm..',
    'kkkkkkkkkkkkkkkk',
    '........k.....k.'
  ]
];

/** The tab's mark: a worker's head, 5 x 4. */
const HEAD: readonly string[] = ['.ccc.', 'cecec', 'ccccc', '.d.d.'];

/** How often a typing bot changes frame, and how long each half of the tick takes. */
export const TYPE_FRAME_MS = 240;
const TICK_STROKE_MS = 260;

interface Rect { x: number; y: number; w: number; fill: string }

/** Runs of one colour in each row, merged into one rect each: a frame is a few dozen elements, not 176. */
export function rectsOf(rows: readonly string[]): Rect[] {
  const out: Rect[] = [];
  rows.forEach((row, y) => {
    let start = -1;
    let letter = '.';
    for (let x = 0; x <= row.length; x++) {
      const at = x < row.length ? row[x]! : '.';
      if (at === letter) continue;
      if (letter !== '.' && start >= 0) out.push({ x: start, y, w: x - start, fill: COLOUR[letter] ?? 'var(--cx-fault)' });
      letter = at;
      start = x;
    }
  });
  return out;
}

const TYPING_RECTS = TYPING.map(rectsOf);
const TICKING_RECTS = TICKING.map(rectsOf);
const HEAD_RECTS = rectsOf(HEAD);

/** The raw frames, for tests. */
export const WORKER_FRAMES = { typing: TYPING, ticking: TICKING, head: HEAD };

/** A stable small number from a worker's id, so two bots side by side do not type in step. */
function offsetOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % TYPING.length;
}

/**
 * Which frame a worker shows at `now`, or null when it is gone: typing while it works; the two
 * strokes of the tick, then the tick held, once it has stopped; nothing after `WORKER_TICK_MS`.
 */
export function workerFrame(worker: AgentWorker, now: number): { kind: 'typing' | 'ticking'; index: number } | null {
  if (worker.doneAt === null) {
    const step = Math.floor(Math.max(0, now - worker.since) / TYPE_FRAME_MS) + offsetOf(worker.id);
    return { kind: 'typing', index: step % TYPING.length };
  }
  const since = now - worker.doneAt;
  if (since >= WORKER_TICK_MS) return null;
  return { kind: 'ticking', index: since < TICK_STROKE_MS ? 0 : 1 };
}

/** A clock for the bots: ticks only while there is something to animate, and not in a hidden window. */
function useWorkerClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, TYPE_FRAME_MS / 2);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function Sprite({ rects, cols, rows, className }: { rects: Rect[]; cols: number; rows: number; className: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox={`0 0 ${cols} ${rows}`} shapeRendering="crispEdges" aria-hidden="true">
      {rects.map((r) => <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />)}
    </svg>
  );
}

function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}S` : `${Math.floor(s / 60)}M`;
}

/** The tab's marks: one head per subagent still at work; past six, a count. */
export function WorkerMarks({ workers }: { workers: readonly AgentWorker[] | undefined }): React.JSX.Element | null {
  const running = (workers ?? []).filter((w) => w.doneAt === null);
  if (!running.length) return null;
  const shown = running.slice(0, 6);
  const word = `${running.length} SUBAGENT${running.length === 1 ? '' : 'S'} AT WORK`;
  return (
    <span className="cx-worker-marks" title={word} role="img" aria-label={word}>
      {shown.map((w) => <Sprite key={w.id} rects={HEAD_RECTS} cols={5} rows={4} className="cx-worker-head" />)}
      {running.length > shown.length && <span className="cx-worker-more">+{running.length - shown.length}</span>}
    </span>
  );
}

/**
 * The workshop: a band across the agent's window, one desk per subagent, shown only while there is a
 * bot to draw. Each bot types until its subagent stops, ticks, and is gone.
 */
export function WorkerBench({ workers }: { workers: readonly AgentWorker[] | undefined }): React.JSX.Element | null {
  const list = workers ?? [];
  const now = useWorkerClock(list.length > 0);
  const shown = list
    .map((w) => ({ w, frame: workerFrame(w, now) }))
    .filter((x): x is { w: AgentWorker; frame: NonNullable<ReturnType<typeof workerFrame>> } => x.frame !== null);
  if (!shown.length) return null;
  const working = shown.filter((x) => x.w.doneAt === null).length;
  return (
    <section className="cx-bench" aria-label={`${working} subagent${working === 1 ? '' : 's'} at work`}>
      <span className="cx-bench-label">SUBAGENTS · {working}</span>
      <div className="cx-bench-desks">
        {shown.map(({ w, frame }) => (
          <div key={w.id} className={`cx-desk${frame.kind === 'ticking' ? ' done' : ''}`} title={`${w.label ?? w.type ?? 'SUBAGENT'}${w.type && w.label ? ` (${w.type})` : ''}`}>
            <Sprite
              rects={(frame.kind === 'typing' ? TYPING_RECTS : TICKING_RECTS)[frame.index]!}
              cols={16} rows={11} className="cx-desk-bot"
            />
            <span className="cx-desk-text">
              <span className="cx-desk-name">{w.label ?? w.type ?? 'SUBAGENT'}</span>
              <span className="cx-desk-sub">{frame.kind === 'ticking' ? 'DONE' : `${(w.type ?? 'AGENT').toUpperCase()} · ${ago(now - w.since)}`}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
