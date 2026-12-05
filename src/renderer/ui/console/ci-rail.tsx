import { useCallback, useEffect, useRef, useState } from 'react';
import {
  QUEUE_WORD, agoWords, layoutBar, prQueue, railCaption, railGroups, railShown, shortDate,
  type QueueItem, type RailGroup, type Tone
} from '@shared/ci-rail.js';
import type { CheckState, CiSummary } from '@shared/console.js';
import type { SkynetBridge } from '@shared/ipc.js';
import { isRemote, type Row } from './util.js';
import './ci-rail.css';

/**
 * The CI rail (William, 2026-12-05; the logic is packages/shared/ci-rail.ts, which decides; this
 * draws). Along the right edge of the open agent's window:
 *
 *   - a vertical bar of its tests: the agent's own local run (from its hooks, `row.status.tests`)
 *     and the repository's CI runs going or just finished (`console:ci`, steps from the jobs API).
 *     Green passed, red failed, yellow running, dim skipped or still to come. It slides out when
 *     something starts and tucks itself away twenty seconds after the last thing ended. Whole-pixel
 *     heights (`layoutBar`), whole-pixel steps when it moves, no fades (docs/02 § Anti-mush);
 *   - just left of it, the repository's pull requests as a queue: READY TO MERGE, UNREVIEWED,
 *     CHANGES REQUESTED, DRAFT, MERGED, each with the date that state began. It folds to a narrow
 *     strip; folded by default when nothing is open.
 *
 * MOUNTING. The last child of a flex row that holds the agent's stage:
 *   <div className="cx-stage-row"><div className="cx-stage-wrap">…</div><CiRail … /></div>
 * It sizes itself (its own width, nearly nothing when the bar is tucked and the queue folded), so
 * the terminal beside it is resized, never covered. It reads `console:ci` for `row` itself, faster
 * while something runs, not at all while the page is hidden, and starts afresh when `row.key` does.
 */

type Api = SkynetBridge;

/** How often main is asked while something runs, and while nothing does. Main caches (`ciTtl`): these are not gh calls. */
const FAST_MS = 5_000;
const SLOW_MS = 30_000;
/** Time words on the bar move once a second while it is out. */
const TICK_MS = 1_000;

/** His own choice of open or folded for each agent's queue, for the life of the page. */
const queueChoice = new Map<string, boolean>();
/**
 * The last answer for each agent, shown again the moment he comes back to it while a fresh one is
 * asked for: otherwise the queue folds and unfolds, and the terminal beside it resizes twice, on
 * every switch. It is the last thing GitHub said, never something made up, and it is replaced at once.
 */
const lastAnswer = new Map<string, CiSummary>();

const CHECK_WORD: Record<CheckState, string> = { passing: 'PASSING', failing: 'FAILING', running: 'RUNNING', none: 'NONE' };

const uiScale = (): number => Math.max(1, Math.round(Number(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1));

export function CiRail({ api, row, compact }: { api: Api; row: Row; compact: boolean }): React.JSX.Element | null {
  return <RailFor key={row.key} api={api} row={row} compact={compact} />;
}

/** The same as the panes' own link: a device follows it itself; the desk asks main, which opens github.com pages only. */
function GithubLink({ api, url, title, children }: { api: Api; url: string; title: string; children: React.ReactNode }): React.JSX.Element {
  if (isRemote()) return <a className="cx-link ci-link" href={url} target="_blank" rel="noreferrer noopener" title={title}>{children}</a>;
  return <button type="button" className="cx-link ci-link" title={title} onClick={() => { void api['console:openUrl'](url).catch(() => undefined); }}>{children}</button>;
}

/** The one colour that says how a group stands, for its key in the list. */
function groupTone(group: RailGroup): Tone {
  const has = (tone: Tone): boolean => group.segments.some((s) => s.tone === tone);
  if (has('fault')) return 'fault';
  if (group.active) return has('run') ? 'run' : 'wait';
  return has('ok') ? 'ok' : 'skip';
}

function lastRunWords(ci: CiSummary | null, now: number): string | null {
  const run = ci && !ci.error ? ci.runs[0] : undefined;
  if (!run) return null;
  const at = Date.parse(run.updatedAt || run.createdAt);
  const verdict = run.status !== 'completed' ? run.status.replace(/_/g, ' ').toUpperCase()
    : run.conclusion === 'success' ? 'PASSED' : (run.conclusion.replace(/_/g, ' ').toUpperCase() || 'FINISHED');
  return `LAST CI RUN: ${verdict} · ${run.workflow.toUpperCase()}${Number.isNaN(at) ? '' : ` · ${agoWords(now - at)} AGO`}`;
}

function PrCard({ api, item, now }: { api: Api; item: QueueItem; now: number }): React.JSX.Element {
  const at = item.since ? Date.parse(item.since) : Number.NaN;
  const date = item.since ? shortDate(item.since, now) : '';
  const when = Number.isNaN(at)
    ? 'NO DATE FROM GITHUB'
    : `${item.sinceWord}${date ? ` ${date}` : ''} · ${agoWords(now - at)} AGO`;
  return (
    <div className={`ci-pr ck-${item.checks}`}>
      <span className={`ci-chip q-${item.state}`}>{QUEUE_WORD[item.state]}</span>
      <GithubLink api={api} url={item.url} title={`Open #${item.number} on GitHub`}>#{item.number} {item.title}</GithubLink>
      <span className="ci-when" title={item.since ?? ''}>{when}</span>
      {item.state !== 'merged' && (item.checks === 'failing' || item.checks === 'running') && <span className="ci-checks">CHECKS {CHECK_WORD[item.checks]}</span>}
    </div>
  );
}

function RailFor({ api, row, compact }: { api: Api; row: Row; compact: boolean }): React.JSX.Element {
  const { boardId, nodeId } = row.agent;
  const [ci, setCi] = useState<CiSummary | null>(() => lastAnswer.get(row.key) ?? null);
  const [loading, setLoading] = useState(false);
  const [, setTick] = useState(0);
  const [choice, setChoice] = useState<boolean | null>(() => queueChoice.get(row.key) ?? null);
  const [barHeight, setBarHeight] = useState(0);
  const readRef = useRef<(force: boolean) => void>(() => undefined);
  const fastRef = useRef(false);
  const openButton = useRef<HTMLButtonElement | null>(null);
  const foldButton = useRef<HTMLButtonElement | null>(null);
  const focusAfter = useRef<'open' | 'fold' | null>(null);
  const observer = useRef<ResizeObserver | null>(null);

  const now = Date.now();
  const tests = row.status?.tests ?? null;
  const groups = railGroups({ ci, tests, now });
  const bar = railShown(groups, now);
  const caption = railCaption(groups);
  const items = prQueue(ci);
  const openCount = ci && !ci.error ? ci.prs.length : 0;
  const open = !compact && (choice ?? openCount > 0);

  useEffect(() => { fastRef.current = bar.active; });
  useEffect(() => { if (ci) lastAnswer.set(row.key, ci); }, [ci, row.key]);

  // Read main for this agent: now, then again and again, faster while something runs; never while hidden.
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let last = 0;
    const schedule = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, fastRef.current ? FAST_MS : SLOW_MS);
    };
    const read = (force: boolean): void => {
      last = Date.now();
      setLoading(true);
      api['console:ci'](boardId, nodeId, force)
        .then((summary) => { if (live) setCi(summary); })
        .catch((err: Error) => {
          if (live) setCi({ repo: null, fetchedAt: Date.now(), error: (err.message || 'THE PC DID NOT ANSWER').toUpperCase(), prs: [], runs: [] });
        })
        .finally(() => { if (live) { setLoading(false); schedule(); } });
    };
    function tick(): void {
      if (document.hidden) { schedule(); return; }
      read(false);
    }
    const wake = (): void => {
      if (document.hidden || Date.now() - last < FAST_MS) return;
      window.clearTimeout(timer);
      read(false);
    };
    readRef.current = read;
    read(false);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('skynet:reconnected', wake);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('skynet:reconnected', wake);
    };
  }, [api, boardId, nodeId]);

  // While the bar is out its words move with the clock, and the tuck happens on time.
  useEffect(() => {
    if (!bar.shown) return undefined;
    const timer = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [bar.shown]);

  // The bar's height in whole pixels, whenever it changes.
  const barRef = useCallback((el: HTMLDivElement | null): void => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const measure = (): void => setBarHeight(el.clientHeight);
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
    measure();
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  // Folding moves the focus to the control that undoes it, so the keyboard is never left nowhere.
  useEffect(() => {
    if (focusAfter.current === 'fold') foldButton.current?.focus();
    else if (focusAfter.current === 'open') openButton.current?.focus();
    focusAfter.current = null;
  }, [open]);

  const toggle = (): void => {
    const next = !open;
    queueChoice.set(row.key, next);
    focusAfter.current = next ? 'fold' : 'open';
    setChoice(next);
  };

  const placed = layoutBar(groups, barHeight, 2 * uiScale());
  const queueId = `ci-queue-${row.key.replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const mergedCount = ci?.merged?.length ?? 0;
  const stripWords = !ci ? 'ASKING GITHUB'
    : ci.error ? ci.error
      : `${openCount} OPEN${mergedCount ? `, ${mergedCount} MERGED LATELY` : ''}`;
  const lastRun = lastRunWords(ci, now);

  return (
    <div className={`ci-rail${compact ? ' compact' : ''}`}>
      {!compact && open && (
        <section className="ci-queue" id={queueId} aria-label={`Tests and pull requests of ${ci?.repo ?? row.agent.name}`}>
          <div className="ci-queue-head">
            <span className="ci-queue-repo" title={ci?.repo ?? ''}>{ci?.repo ?? 'PULL REQUESTS'}</span>
            <button type="button" className="ci-mini" disabled={loading} title="Read GitHub again now" aria-label="Read GitHub again now" onClick={() => readRef.current(true)}>{loading ? '…' : 'READ'}</button>
            <button
              type="button" className="ci-mini" ref={foldButton}
              aria-expanded="true" aria-controls={queueId} aria-label="Fold the pull requests away" title="Fold the pull requests away"
              onClick={toggle}
            >&gt;</button>
          </div>

          <div className="ci-sub">TESTS</div>
          {groups.length > 0
            ? groups.map((group) => (
              <div key={group.id} className="ci-test">
                <span className={`ci-key ci-${groupTone(group)}`} aria-hidden="true" />
                {group.url
                  ? <GithubLink api={api} url={group.url} title="Open this run on GitHub">{group.caption}</GithubLink>
                  : <span>{group.caption}</span>}
              </div>
            ))
            : <div className="ci-note">NO TESTS RUNNING{lastRun ? <><br />{lastRun}</> : null}</div>}

          <div className="ci-sub">PULL REQUESTS · {openCount} OPEN</div>
          {!ci && <div className="ci-note">ASKING GITHUB…</div>}
          {ci?.error && <div className="ci-note warn">{ci.error}</div>}
          {ci && !ci.error && items.length === 0 && <div className="ci-note">NONE</div>}
          {items.map((item) => <PrCard key={`${item.state}-${item.number}`} api={api} item={item} now={now} />)}
          {ci && !ci.error && ci.mergedError && <div className="ci-note warn">MERGED PULL REQUESTS NOT READ — {ci.mergedError}</div>}
        </section>
      )}
      {!compact && !open && (
        <button
          type="button" ref={openButton}
          className={`ci-strip${openCount ? ' has' : ''}${ci?.error ? ' fault' : ''}`}
          aria-expanded="false" aria-label={`Show the pull requests — ${stripWords}`} title={`Pull requests — ${stripWords}`}
          onClick={toggle}
        >
          <span aria-hidden="true">&lt;</span>
          <span aria-hidden="true">P</span>
          <span aria-hidden="true">R</span>
          <span aria-hidden="true" className="ci-strip-n">{!ci ? '·' : ci.error ? '!' : openCount}</span>
        </button>
      )}
      {compact && openCount > 0 && (
        <span className="ci-count" role="status" aria-label={`${openCount} open pull request${openCount === 1 ? '' : 's'}`} title={`${openCount} OPEN PULL REQUEST${openCount === 1 ? '' : 'S'}`}>{openCount}</span>
      )}
      <div className={`ci-bar-slot${bar.shown ? '' : ' tucked'}`} aria-hidden={!bar.shown}>
        <div className="ci-bar" ref={barRef} role="img" aria-label={caption} title={caption}>
          {placed.map((p) => {
            const segment = groups[p.group]!.segments[p.segment]!;
            return (
              <span
                key={`${groups[p.group]!.id}-${segment.tone}`}
                className={`ci-seg ci-${segment.tone}${segment.indeterminate ? ' indet' : ''}`}
                style={{ top: `${p.top}px`, height: `${p.height}px` }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
