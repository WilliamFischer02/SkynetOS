/**
 * The CI rail (William, 2026-12-05): "a vertical progress bar that dynamically changes as tests
 * complete and failed tests become red parts of the bar, running tests become represented by a
 * yellow part of the bar, and finished passed tests a green part of the bar … along the right edge
 * of a window for the open agent", which tucks itself away when nothing is running and comes back
 * when something starts; beside it, the repository's pull requests as a queue: merged, ready to
 * merge, unreviewed (and changes requested, draft), each with the date that state began.
 *
 * Pure: what gh said (packages/shared/console.ts `CiSummary`) and what the agent's own hooks said
 * of its last local test run (`AgentTests`) go in; segments, the tuck decision, whole-pixel heights
 * and the ordered queue come out. Tested in test/ci-rail.test.ts. Drawn by
 * src/renderer/ui/console/ci-rail.tsx, which decides nothing.
 *
 * WHAT A "TEST" IS ON THE BAR. GitHub Actions does not report single tests, only jobs and their
 * steps, so for CI the bar's units are STEPS (a job no runner has taken yet, with no steps, counts
 * as one). For a local run they are the runner's own counts, read from its summary when it ends;
 * while it runs there are no counts, and the bar shows an indeterminate yellow section rather than
 * numbers it does not have. Every caption says which.
 */

import type { AgentTests } from './agent-state.js';
import { CI_RECENT_MS, runIsGoing, runIsWaiting, runsInView, type CheckState, type CiSummary, type PrReview, type PrRow, type RunRow } from './console.js';

/* ───────────────────────────── words ───────────────────────────── */

/** `42s`, `3m`, `2h 5m`, `4d`: the console's own way of saying how long. */
export function agoWords(ms: number): string {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d`;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const pad = (n: number): string => String(n).padStart(2, '0');

/** `TODAY 09:07`, `YESTERDAY 23:59`, `NOV 28 14:05`, `JAN 03 2025`, in this machine's time. '' when it is not a date. */
export function shortDate(iso: string, now: number): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const n = new Date(now);
  const same = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (same(d, n)) return `TODAY ${hm}`;
  if (same(d, new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1))) return `YESTERDAY ${hm}`;
  const md = `${MONTHS[d.getMonth()]!} ${pad(d.getDate())}`;
  return d.getFullYear() === n.getFullYear() ? `${md} ${hm}` : `${md} ${d.getFullYear()}`;
}

/* ───────────────────────────── the bar's segments ───────────────────────────── */

/** ok green, fault red, skip dim, run yellow, wait not started yet. */
export type Tone = 'ok' | 'fault' | 'skip' | 'run' | 'wait';

/** Bottom to top within a group: what is done, then what is running, then what is still to come. */
const TONE_ORDER: readonly Tone[] = ['ok', 'fault', 'skip', 'run', 'wait'];

export interface RailSegment {
  tone: Tone;
  /** Its share of the group, in units (steps, jobs, or tests). */
  weight: number;
  /** A run with no counts yet: drawn as moving stripes, never as a proportion. */
  indeterminate: boolean;
}

/** One thing on the bar: the agent's local test run, or one CI run. */
export interface RailGroup {
  /** `local`, or `run-<id>`. */
  id: string;
  source: 'local' | 'ci';
  /** Still going (a CI run queued or in progress counts). */
  active: boolean;
  /** When it finished, ms since the epoch; null while it is going, or when that is not known. */
  endedAt: number | null;
  segments: RailSegment[];
  /** What it is, in words, with its counts. */
  caption: string;
  /** Where it is on GitHub, for a CI run. */
  url: string | null;
}

/** How long the bar stays out showing how things ended, once nothing is running. */
export const LINGER_MS = 20_000;

/** A step (or a job with no steps) by what GitHub says of it. */
export function stepTone(status: string, conclusion: string): Tone {
  const s = status.toLowerCase();
  const c = conclusion.toLowerCase();
  if (s === 'completed' || c) {
    if (c === 'success' || c === 'neutral') return 'ok';
    // Cancelled is not a pass and not a failure of the code: it did not run to an end.
    if (c === 'skipped' || c === 'cancelled' || c === '') return 'skip';
    return 'fault';
  }
  return s === 'in_progress' ? 'run' : 'wait';
}

type Counts = Record<Tone, number>;
const noCounts = (): Counts => ({ ok: 0, fault: 0, skip: 0, run: 0, wait: 0 });

function segmentsOf(counts: Counts): RailSegment[] {
  return TONE_ORDER.filter((tone) => counts[tone] > 0).map((tone) => ({ tone, weight: counts[tone], indeterminate: false }));
}

const one = (tone: Tone, indeterminate = false): RailSegment[] => [{ tone, weight: 1, indeterminate }];

/** The agent's own last test run, while it runs and for `CI_RECENT_MS` after. Null otherwise. */
export function localGroup(tests: AgentTests | null | undefined, now: number): RailGroup | null {
  if (!tests) return null;
  const head = `LOCAL ${tests.runner.toUpperCase()}`;
  const base = { id: 'local', source: 'local' as const, url: null };
  if (tests.state === 'running') {
    return { ...base, active: true, endedAt: null, segments: one('run', true), caption: `${head} · RUNNING ${agoWords(now - tests.since)} — COUNTS WHEN IT ENDS` };
  }
  const endedAt = tests.at ?? tests.since;
  if (!(now - endedAt <= CI_RECENT_MS)) return null;
  const when = `${agoWords(now - endedAt)} AGO`;
  if (tests.state === 'unknown') {
    return { ...base, active: false, endedAt, segments: one('skip'), caption: `${head} · FINISHED ${when} — RESULT UNKNOWN: NO SUMMARY IT COULD READ` };
  }
  const verdict = tests.state === 'failed' ? 'FAILED' : 'PASSED';
  const counted = tests.passed !== null || tests.failed !== null || tests.skipped !== null;
  if (!counted) {
    return { ...base, active: false, endedAt, segments: one(tests.state === 'failed' ? 'fault' : 'ok'), caption: `${head} · ${verdict} ${when} · NO COUNTS IN ITS OUTPUT` };
  }
  const counts = { ...noCounts(), ok: tests.passed ?? 0, fault: tests.failed ?? 0, skip: tests.skipped ?? 0 };
  const total = counts.ok + counts.fault + counts.skip;
  return {
    ...base, active: false, endedAt,
    segments: total ? segmentsOf(counts) : one('skip'),
    caption: `${head} · ${verdict} ${when} · ${counts.ok} PASSED · ${counts.fault} FAILED · ${counts.skip} SKIPPED`
  };
}

const VERDICT: Record<string, string> = { success: 'PASSED', failure: 'FAILED', cancelled: 'CANCELLED', skipped: 'SKIPPED', timed_out: 'TIMED OUT', neutral: 'NEUTRAL', action_required: 'NEEDS ACTION', startup_failure: 'FAILED TO START' };

function verdictTone(conclusion: string): Tone {
  return stepTone('completed', conclusion || 'failure');
}

/** One CI run: its steps by state, or (with no steps read) its own verdict, and the words for it. */
export function runGroup(run: RunRow, now: number): RailGroup {
  const going = runIsGoing(run);
  const waiting = runIsWaiting(run);
  const ended = Date.parse(run.updatedAt);
  const endedAt = going || Number.isNaN(ended) ? null : ended;
  const counts = noCounts();
  const failedAt: string[] = [];
  const runningAt: string[] = [];
  let steps = 0;
  let jobs = 0;
  const several = (run.jobs?.length ?? 0) > 1;
  for (const job of run.jobs ?? []) {
    const parts = job.steps.length ? job.steps.map((s) => ({ tone: stepTone(s.status, s.conclusion), name: several ? `${job.name} / ${s.name}` : s.name })) : [{ tone: stepTone(job.status, job.conclusion), name: job.name }];
    if (job.steps.length) steps += parts.length; else jobs += 1;
    for (const part of parts) {
      counts[part.tone] += 1;
      if (part.tone === 'fault') failedAt.push(part.name);
      if (part.tone === 'run') runningAt.push(part.name);
    }
  }
  const total = TONE_ORDER.reduce((n, tone) => n + counts[tone], 0);
  const segments = total ? segmentsOf(counts)
    : going ? (waiting ? one('wait') : one('run', true))
      : one(verdictTone(run.conclusion));

  const created = Date.parse(run.createdAt);
  const since = Number.isNaN(created) ? '' : ` ${agoWords(now - created)}`;
  const words: string[] = [`CI ${run.workflow.toUpperCase() || 'WORKFLOW'}${run.branch ? ` · ${run.branch}` : ''}`];
  if (waiting && !counts.run) words.push(`${run.status.toUpperCase()}${since}${run.status === 'queued' ? ' — NO RUNNER HAS TAKEN IT YET' : ''}`);
  else if (going) words.push(`RUNNING${since}`);
  else words.push(`${VERDICT[run.conclusion] ?? (run.conclusion.replace(/_/g, ' ').toUpperCase() || 'FINISHED')}${endedAt === null ? '' : ` ${agoWords(now - endedAt)} AGO`}`);
  if (total) {
    const unit = steps && jobs ? 'STEPS AND JOBS' : steps ? 'STEPS' : 'JOBS';
    words.push(`${unit}: ${counts.ok} OF ${total} PASSED`);
    const named = (list: string[]): string => (list.length ? ` (${list.slice(0, 2).join(', ')}${list.length > 2 ? ', …' : ''})` : '');
    if (counts.fault) words.push(`${counts.fault} FAILED${named(failedAt)}`);
    if (counts.run) words.push(`${counts.run} RUNNING${named(runningAt)}`);
    if (counts.skip) words.push(`${counts.skip} SKIPPED`);
    if (counts.wait) words.push(`${counts.wait} WAITING`);
  }
  if (run.jobsError) words.push(`STEPS NOT READ — ${run.jobsError}`);
  return { id: `run-${run.id}`, source: 'ci', active: going, endedAt, segments, caption: words.join(' · '), url: run.url || null };
}

/** Everything on the bar, top to bottom: the local run first, then the CI runs in view (`runsInView`). */
export function railGroups(input: { ci: CiSummary | null; tests: AgentTests | null | undefined; now: number }): RailGroup[] {
  const out: RailGroup[] = [];
  const local = localGroup(input.tests, input.now);
  if (local) out.push(local);
  if (input.ci && !input.ci.error) for (const run of runsInView(input.ci.runs, input.now)) out.push(runGroup(run, input.now));
  return out;
}

/**
 * THE TUCK RULE. Out while anything on it is going; once nothing is, it stays out for `lingerMs`
 * after the last thing ended, showing how it ended, then tucks away (`tuckAt` says when, so the view
 * can wake then). It comes back out the moment something starts.
 */
export function railShown(groups: readonly RailGroup[], now: number, lingerMs = LINGER_MS): { shown: boolean; active: boolean; tuckAt: number | null } {
  if (groups.some((g) => g.active)) return { shown: true, active: true, tuckAt: null };
  const ends = groups.map((g) => g.endedAt).filter((t): t is number => t !== null);
  if (!ends.length) return { shown: false, active: false, tuckAt: null };
  const tuckAt = Math.max(...ends) + lingerMs;
  return now < tuckAt ? { shown: true, active: false, tuckAt } : { shown: false, active: false, tuckAt: null };
}

/** The bar in words: its tooltip, and what a screen reader hears. */
export function railCaption(groups: readonly RailGroup[]): string {
  return groups.length ? groups.map((g) => g.caption).join(' | ') : 'NO TESTS RUNNING';
}

/* ───────────────────────────── whole pixels ───────────────────────────── */

/**
 * Whole numbers adding up to exactly `total`, in proportion to `weights` (largest remainder, ties to
 * the earlier one). With `min`, every positive weight gets at least that many when there is room,
 * taken from the largest: a single failed step among five hundred is still a red pixel.
 */
export function apportion(weights: readonly number[], total: number, min = 0): number[] {
  const t = Math.max(0, Math.floor(total));
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const sum = w.reduce((a, b) => a + b, 0);
  if (!w.length || sum === 0 || t === 0) return w.map(() => 0);
  const raw = w.map((x) => (x / sum) * t);
  const out = raw.map((r) => Math.floor(r));
  const positive = w.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
  const order = positive.slice().sort((a, b) => (raw[b]! - out[b]!) - (raw[a]! - out[a]!) || a - b);
  let left = t - out.reduce((a, b) => a + b, 0);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length) { out[order[k]!]! += 1; left -= 1; }
  if (min > 0 && t >= min * positive.length) {
    for (const i of positive) {
      while (out[i]! < min) {
        let from = -1;
        for (const j of positive) if (out[j]! > min && (from === -1 || out[j]! > out[from]!)) from = j;
        if (from === -1) break;
        out[from]! -= 1;
        out[i]! += 1;
      }
    }
  }
  return out;
}

export interface PlacedSegment {
  /** Index into the groups given, and into that group's segments. */
  group: number;
  segment: number;
  /** From the top of the bar, whole pixels. */
  top: number;
  height: number;
}

/**
 * The bar in whole pixels: groups share the height equally, top to bottom, `gap` pixels apart; each
 * group fills from the BOTTOM up in its segments' order (done, then running, then to come), like a
 * gauge. Never a fraction of a pixel (docs/02 § Anti-mush): a fractional height is floored.
 */
export function layoutBar(groups: readonly { segments: readonly { weight: number }[] }[], height: number, gap: number): PlacedSegment[] {
  const h = Math.max(0, Math.floor(height));
  let g = Math.max(0, Math.floor(gap));
  const live = groups
    .map((grp, i) => ({ i, segs: grp.segments.map((s, j) => ({ j, w: Number.isFinite(s.weight) && s.weight > 0 ? s.weight : 0 })).filter((s) => s.w > 0) }))
    .filter((grp) => grp.segs.length > 0);
  if (!live.length || h === 0) return [];
  if (h - g * (live.length - 1) < live.length) g = 0;
  const heights = apportion(live.map(() => 1), h - g * (live.length - 1), 1);
  const out: PlacedSegment[] = [];
  let top = 0;
  live.forEach((grp, k) => {
    const gh = heights[k] ?? 0;
    const sizes = apportion(grp.segs.map((s) => s.w), gh, 1);
    let bottom = top + gh;
    grp.segs.forEach((s, m) => {
      const size = sizes[m] ?? 0;
      if (size <= 0) return;
      out.push({ group: grp.i, segment: s.j, top: bottom - size, height: size });
      bottom -= size;
    });
    top += gh + g;
  });
  return out;
}

/* ───────────────────────────── the PR queue ───────────────────────────── */

export type QueueState = 'ready' | 'unreviewed' | 'changes' | 'draft' | 'merged';

export const QUEUE_WORD: Record<QueueState, string> = {
  ready: 'READY TO MERGE',
  unreviewed: 'UNREVIEWED',
  changes: 'CHANGES REQUESTED',
  draft: 'DRAFT',
  merged: 'MERGED'
};

/** What he can act on first: merge it, then review it; then what waits on the agent; then history. */
const QUEUE_RANK: Record<QueueState, number> = { ready: 0, unreviewed: 1, changes: 2, draft: 3, merged: 4 };

export interface QueueItem {
  number: number;
  title: string;
  url: string;
  branch: string;
  author: string;
  checks: CheckState;
  state: QueueState;
  /** When this state began, ISO; null when GitHub gave nothing to date it by. */
  since: string | null;
  /** What `since` is the date of: APPROVED, CHANGES REQUESTED, READY FOR REVIEW, OPENED, MARKED DRAFT, MERGED, UPDATED. */
  sinceWord: string;
}

function newestReview(reviews: readonly PrReview[], state: string): string {
  let best = '';
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const r of reviews) {
    if (r.state !== state || !r.at) continue;
    const at = Date.parse(r.at);
    const t = Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
    if (!best || t > bestAt) { best = r.at; bestAt = t; }
  }
  return best;
}

/**
 * Where a PR is, and since when.
 *
 * GitHub's own review decision is believed when the repository asks for one (branch protection).
 * William's repos mostly do not, and then GitHub gives no decision at all: what is left is each
 * reviewer's latest review, where one asking for changes outweighs another's approval (as GitHub
 * itself would weigh them). A comment or a dismissed review is not a review.
 */
export function classifyPr(pr: PrRow): Pick<QueueItem, 'state' | 'since' | 'sinceWord'> {
  const updated = (state: QueueState): Pick<QueueItem, 'state' | 'since' | 'sinceWord'> => ({ state, since: pr.updatedAt || null, sinceWord: 'UPDATED' });
  if (pr.mergedAt) return { state: 'merged', since: pr.mergedAt, sinceWord: 'MERGED' };
  if (pr.draft) {
    if (pr.draftedAt) return { state: 'draft', since: pr.draftedAt, sinceWord: 'MARKED DRAFT' };
    return pr.createdAt ? { state: 'draft', since: pr.createdAt, sinceWord: 'OPENED' } : updated('draft');
  }
  const approved = newestReview(pr.reviews, 'APPROVED');
  const changes = newestReview(pr.reviews, 'CHANGES_REQUESTED');
  const asked = pr.reviews.some((r) => r.state === 'CHANGES_REQUESTED');
  const okd = pr.reviews.some((r) => r.state === 'APPROVED');
  const state: QueueState = pr.review === 'changes_requested' ? 'changes'
    : pr.review === 'approved' ? 'ready'
      : pr.review === 'review_required' ? 'unreviewed'
        : asked ? 'changes' : okd ? 'ready' : 'unreviewed';
  if (state === 'ready') return approved ? { state, since: approved, sinceWord: 'APPROVED' } : updated(state);
  if (state === 'changes') return changes ? { state, since: changes, sinceWord: 'CHANGES REQUESTED' } : updated(state);
  if (pr.readyAt) return { state, since: pr.readyAt, sinceWord: 'READY FOR REVIEW' };
  return pr.createdAt ? { state, since: pr.createdAt, sinceWord: 'OPENED' } : updated(state);
}

/**
 * The repository's queue, in order: ready to merge, unreviewed, changes requested, drafts, each the
 * longest waiting first; then the PRs merged lately, newest first. A PR read as open and then as
 * merged (it was merged between the two reads) is listed once, as merged.
 */
export function prQueue(ci: CiSummary | null): QueueItem[] {
  if (!ci || ci.error) return [];
  const merged = ci.merged ?? [];
  const gone = new Set(merged.map((p) => p.number));
  const items: QueueItem[] = [...ci.prs.filter((p) => !gone.has(p.number)), ...merged].map((p) => ({
    number: p.number, title: p.title, url: p.url, branch: p.branch, author: p.author, checks: p.checks, ...classifyPr(p)
  }));
  const at = (s: string | null): number => (s ? Date.parse(s) : Number.NaN);
  return items.sort((a, b) => {
    const rank = QUEUE_RANK[a.state] - QUEUE_RANK[b.state];
    if (rank) return rank;
    const ta = at(a.since);
    const tb = at(b.since);
    const na = Number.isNaN(ta);
    const nb = Number.isNaN(tb);
    if (na !== nb) return na ? 1 : -1;
    if (!na && ta !== tb) return a.state === 'merged' ? tb - ta : ta - tb;
    return a.number - b.number;
  });
}
