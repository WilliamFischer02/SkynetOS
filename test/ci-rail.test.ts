import { describe, expect, it } from 'vitest';
import type { AgentTests } from '@shared/agent-state.js';
import {
  CI_ACTIVE_TTL_MS, CI_RECENT_MS, CI_TTL_MS, MAX_CI_RUNS_IN_VIEW, MAX_MERGED, ciTtl, parseJobs, parsePrExtras, parsePrList,
  parseRunList, runsInView, withPrEvents, type CiSummary, type PrRow, type RunRow
} from '@shared/console.js';
import {
  LINGER_MS, QUEUE_WORD, apportion, classifyPr, layoutBar, localGroup, prQueue, railCaption, railGroups, railShown, runGroup,
  shortDate, stepTone, type RailGroup
} from '@shared/ci-rail.js';

/**
 * The CI rail (William, 2026-12-05): a vertical bar along the right edge of the open agent's window
 * for tests running, which tucks itself away when nothing runs, and a queue of that repository's pull
 * requests by state (merged, ready to merge, unreviewed) with the date each state began.
 *
 * Everything here is pure: what gh said goes in, segments, a tuck decision and a queue come out.
 */

const NOW = Date.parse('2026-12-05T20:00:00Z');
const iso = (msAgo: number): string => new Date(NOW - msAgo).toISOString();
const S = 1000;
const MIN = 60 * S;
const DAY = 24 * 60 * MIN;

function run(patch: Partial<RunRow>): RunRow {
  return {
    id: 1, workflow: 'build', title: 't', branch: 'main', url: 'https://github.com/o/r/actions/runs/1', status: 'completed',
    conclusion: 'success', createdAt: iso(10 * MIN), updatedAt: iso(9 * MIN), state: 'passing', ...patch
  };
}

function pr(patch: Partial<PrRow>): PrRow {
  return {
    number: 1, title: 'A change', branch: 'b', url: 'https://github.com/o/r/pull/1', draft: false, author: 'will',
    updatedAt: iso(1 * MIN), review: '', checks: 'passing', passed: 1, total: 1, waiting: 'YOUR REVIEW',
    createdAt: iso(3 * DAY), mergedAt: '', reviews: [], readyAt: '', draftedAt: '', ...patch
  };
}

function summary(patch: Partial<CiSummary>): CiSummary {
  return { repo: 'o/r', fetchedAt: NOW, error: null, prs: [], runs: [], ...patch };
}

function tests(patch: Partial<AgentTests>): AgentTests {
  return { runner: 'vitest', state: 'running', passed: null, failed: null, skipped: null, since: NOW - 30 * S, at: null, ...patch };
}

/* ───────────────────────────── what gh says ───────────────────────────── */

describe('reading gh for the rail', () => {
  it('reads each open PR\'s opening date and its reviewers\' latest reviews', () => {
    const rows = parsePrList(JSON.stringify([{
      number: 7, title: 'x', headRefName: 'b', url: 'u', isDraft: false, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-04T10:00:00Z',
      reviewDecision: '', statusCheckRollup: [],
      latestReviews: [
        { author: { login: 'william' }, state: 'APPROVED', submittedAt: '2026-12-03T09:00:00Z' },
        { author: { login: 'bot' }, state: 'COMMENTED', submittedAt: '2026-12-02T09:00:00Z' },
        'garbage'
      ]
    }]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.createdAt).toBe('2026-12-01T10:00:00Z');
    expect(rows[0]!.mergedAt).toBe('');
    expect(rows[0]!.reviews).toEqual([
      { state: 'APPROVED', at: '2026-12-03T09:00:00Z', by: 'william' },
      { state: 'COMMENTED', at: '2026-12-02T09:00:00Z', by: 'bot' }
    ]);
    expect([rows[0]!.readyAt, rows[0]!.draftedAt]).toEqual(['', '']);
  });

  it('reads when each run was last updated', () => {
    const rows = parseRunList(JSON.stringify([{ databaseId: 5, workflowName: 'CI', status: 'completed', conclusion: 'success', updatedAt: '2026-12-05T19:59:00Z' }]));
    expect(rows[0]!.updatedAt).toBe('2026-12-05T19:59:00Z');
  });

  it('reads a run\'s jobs and their steps, as the jobs API gives them', () => {
    const jobs = parseJobs(JSON.stringify({
      total_count: 2,
      jobs: [
        {
          id: 11, name: 'build', status: 'in_progress', conclusion: null, html_url: 'https://github.com/o/r/actions/runs/1/job/11',
          started_at: '2026-12-05T19:58:00Z', completed_at: null,
          steps: [
            { number: 3, name: 'Verify', status: 'in_progress', conclusion: null },
            { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
            { number: 2, name: 'Install', status: 'completed', conclusion: 'success' },
            { number: 4, name: 'Build installer', status: 'queued', conclusion: null }
          ]
        },
        { id: 12, name: 'lint', status: 'queued', conclusion: null, html_url: 'u', steps: [] },
        { name: 'no id' }
      ]
    }));
    expect(jobs.map((j) => [j.id, j.name, j.status, j.conclusion])).toEqual([[11, 'build', 'in_progress', ''], [12, 'lint', 'queued', '']]);
    // In the order they run, whatever order they came in.
    expect(jobs[0]!.steps.map((s) => s.name)).toEqual(['Set up job', 'Install', 'Verify', 'Build installer']);
    expect(jobs[0]!.url).toBe('https://github.com/o/r/actions/runs/1/job/11');
  });

  it('garbage from the jobs API is no jobs, never a crash', () => {
    for (const bad of ['', 'not json', '{}', 'null', '[]', '{"jobs": 3}', '{"jobs": [1, null]}']) expect(parseJobs(bad)).toEqual([]);
  });

  it('reads when each open PR left draft or went back to draft, and the PRs merged lately', () => {
    const extras = parsePrExtras(JSON.stringify({
      data: {
        repository: {
          open: {
            nodes: [
              { number: 4, timelineItems: { nodes: [{ __typename: 'ReadyForReviewEvent', createdAt: '2026-12-04T08:00:00Z' }] } },
              { number: 5, timelineItems: { nodes: [{ __typename: 'ConvertToDraftEvent', createdAt: '2026-12-04T09:00:00Z' }] } },
              { number: 6, timelineItems: { nodes: [] } }
            ]
          },
          merged: {
            nodes: [
              { number: 3, title: 'older', url: 'https://github.com/o/r/pull/3', headRefName: 'c', createdAt: iso(5 * DAY), updatedAt: iso(2 * DAY), mergedAt: iso(2 * DAY), author: { login: 'will' } },
              { number: 2, title: 'newest', url: 'https://github.com/o/r/pull/2', headRefName: 'b', createdAt: iso(3 * DAY), updatedAt: iso(1 * DAY), mergedAt: iso(1 * DAY), author: { login: 'will' } },
              { number: 1, title: 'too old', url: 'u', headRefName: 'a', createdAt: iso(40 * DAY), updatedAt: iso(1 * DAY), mergedAt: iso(30 * DAY) }
            ]
          }
        }
      }
    }), NOW);
    expect(extras).not.toBeNull();
    expect(extras!.events.get(4)).toEqual({ readyAt: '2026-12-04T08:00:00Z', draftedAt: '' });
    expect(extras!.events.get(5)).toEqual({ readyAt: '', draftedAt: '2026-12-04T09:00:00Z' });
    expect(extras!.events.has(6)).toBe(false);
    // Newest first, and only the last two weeks: a PR merged a month ago and commented on yesterday is not "lately".
    expect(extras!.merged.map((p) => [p.number, p.waiting])).toEqual([[2, 'MERGED'], [3, 'MERGED']]);
    expect(extras!.merged[0]!.mergedAt).toBe(iso(1 * DAY));
  });

  it('keeps at most a handful of merged PRs', () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({ number: i + 1, title: `m${i}`, url: 'u', headRefName: 'b', createdAt: iso(2 * DAY), updatedAt: iso(i * MIN), mergedAt: iso(i * MIN) }));
    const extras = parsePrExtras(JSON.stringify({ data: { repository: { open: { nodes: [] }, merged: { nodes } } } }), NOW);
    expect(extras!.merged).toHaveLength(MAX_MERGED);
  });

  it('a GraphQL answer it cannot read is null, never a crash', () => {
    for (const bad of ['', 'nope', '{}', '{"data": null}', '{"errors": [{"message": "x"}]}']) expect(parsePrExtras(bad, NOW)).toBeNull();
  });

  it('lays the timeline\'s dates onto the open PRs by number', () => {
    const out = withPrEvents([pr({ number: 4 }), pr({ number: 9 })], new Map([[4, { readyAt: '2026-12-04T08:00:00Z', draftedAt: '' }]]));
    expect(out.map((p) => p.readyAt)).toEqual(['2026-12-04T08:00:00Z', '']);
  });

  it('the runs worth a closer look: going (newest first), then finished in the last two minutes, at most three', () => {
    const runs = [
      run({ id: 1, status: 'in_progress', conclusion: '', createdAt: iso(1 * MIN), updatedAt: iso(10 * S), state: 'running' }),
      run({ id: 2, status: 'completed', createdAt: iso(5 * MIN), updatedAt: iso(CI_RECENT_MS - 5 * S) }),
      run({ id: 3, status: 'completed', createdAt: iso(20 * MIN), updatedAt: iso(15 * MIN) }),
      run({ id: 4, status: 'queued', conclusion: '', createdAt: iso(30 * S), updatedAt: iso(30 * S), state: 'running' }),
      run({ id: 5, status: 'in_progress', conclusion: '', createdAt: iso(40 * MIN), updatedAt: iso(5 * S), state: 'running' })
    ];
    const seen = runsInView(runs, NOW);
    expect(seen.length).toBeLessThanOrEqual(MAX_CI_RUNS_IN_VIEW);
    // A run still going outranks one that has finished, however long it has been going.
    expect(seen.map((r) => r.id)).toEqual([4, 1, 5]);
    expect(runsInView(runs.filter((r) => r.id !== 5), NOW).map((r) => r.id)).toEqual([4, 1, 2]);
  });

  it('watches closely only while a run is going', () => {
    expect(ciTtl(summary({ runs: [run({ status: 'in_progress', state: 'running' })] }))).toBe(CI_ACTIVE_TTL_MS);
    expect(ciTtl(summary({ runs: [run({ status: 'queued', state: 'running' })] }))).toBe(CI_ACTIVE_TTL_MS);
    expect(ciTtl(summary({ runs: [run({})] }))).toBe(CI_TTL_MS);
    expect(ciTtl(summary({}))).toBe(CI_TTL_MS);
    expect(CI_ACTIVE_TTL_MS).toBeLessThan(CI_TTL_MS);
  });
});

/* ───────────────────────────── the bar ───────────────────────────── */

describe('the bar\'s segments', () => {
  it('colours a step by what GitHub says of it', () => {
    expect(stepTone('completed', 'success')).toBe('ok');
    expect(stepTone('completed', 'neutral')).toBe('ok');
    expect(stepTone('completed', 'failure')).toBe('fault');
    expect(stepTone('completed', 'timed_out')).toBe('fault');
    expect(stepTone('completed', 'skipped')).toBe('skip');
    expect(stepTone('completed', 'cancelled')).toBe('skip');
    expect(stepTone('in_progress', '')).toBe('run');
    expect(stepTone('queued', '')).toBe('wait');
    expect(stepTone('pending', '')).toBe('wait');
  });

  it('a local run that is going is one yellow section with no numbers it does not have', () => {
    const group = localGroup(tests({}), NOW)!;
    expect(group.active).toBe(true);
    expect(group.endedAt).toBeNull();
    expect(group.segments).toEqual([{ tone: 'run', weight: 1, indeterminate: true }]);
    expect(group.caption).toMatch(/VITEST/);
    expect(group.caption).toMatch(/RUNNING 30s/);
    expect(group.caption).not.toMatch(/\d+ PASSED/);
  });

  it('a local run that finished is green, red and dim in proportion to its own counts', () => {
    const group = localGroup(tests({ state: 'failed', passed: 8, failed: 2, skipped: 1, at: NOW - 5 * S }), NOW)!;
    expect(group.active).toBe(false);
    expect(group.endedAt).toBe(NOW - 5 * S);
    expect(group.segments).toEqual([
      { tone: 'ok', weight: 8, indeterminate: false },
      { tone: 'fault', weight: 2, indeterminate: false },
      { tone: 'skip', weight: 1, indeterminate: false }
    ]);
    expect(group.caption).toMatch(/8 PASSED · 2 FAILED · 1 SKIPPED/);
  });

  it('a finished local run with no summary says so instead of guessing', () => {
    const unknown = localGroup(tests({ state: 'unknown', at: NOW - 2 * S }), NOW)!;
    expect(unknown.segments).toEqual([{ tone: 'skip', weight: 1, indeterminate: false }]);
    expect(unknown.caption).toMatch(/UNKNOWN/);
    const passed = localGroup(tests({ state: 'passed', at: NOW - 2 * S }), NOW)!;
    expect(passed.segments).toEqual([{ tone: 'ok', weight: 1, indeterminate: false }]);
    expect(passed.caption).toMatch(/NO COUNTS/);
  });

  it('an old local run is not on the bar', () => {
    expect(localGroup(tests({ state: 'passed', passed: 3, failed: 0, skipped: 0, at: NOW - CI_RECENT_MS - S }), NOW)).toBeNull();
    expect(localGroup(null, NOW)).toBeNull();
    expect(localGroup(undefined, NOW)).toBeNull();
  });

  it('a CI run in progress is its steps: passed, failed, running and still to come', () => {
    const group = runGroup(run({
      status: 'in_progress', conclusion: '', state: 'running',
      jobs: [
        {
          id: 11, name: 'build', status: 'in_progress', conclusion: '', url: 'u', startedAt: '', completedAt: '',
          steps: [
            { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
            { number: 2, name: 'Install', status: 'completed', conclusion: 'success' },
            { number: 3, name: 'Lint', status: 'completed', conclusion: 'failure' },
            { number: 4, name: 'Verify', status: 'in_progress', conclusion: '' },
            { number: 5, name: 'Build installer', status: 'queued', conclusion: '' },
            { number: 6, name: 'Publish', status: 'queued', conclusion: '' }
          ]
        },
        { id: 12, name: 'docs', status: 'queued', conclusion: '', url: 'u', startedAt: '', completedAt: '', steps: [] }
      ]
    }), NOW);
    expect(group.active).toBe(true);
    expect(group.segments).toEqual([
      { tone: 'ok', weight: 2, indeterminate: false },
      { tone: 'fault', weight: 1, indeterminate: false },
      { tone: 'run', weight: 1, indeterminate: false },
      { tone: 'wait', weight: 3, indeterminate: false }
    ]);
    expect(group.caption).toMatch(/2 OF 7 PASSED/);
    expect(group.caption).toMatch(/1 FAILED/);
    expect(group.caption).toMatch(/Lint/);
    expect(group.caption).toMatch(/1 RUNNING/);
    expect(group.caption).toMatch(/Verify/);
    expect(group.caption).toMatch(/3 WAITING/);
    expect(group.url).toBe('https://github.com/o/r/actions/runs/1');
  });

  it('a queued run with no runner yet says it is waiting, in words', () => {
    const group = runGroup(run({ status: 'queued', conclusion: '', state: 'running', createdAt: iso(12 * MIN) }), NOW);
    expect(group.active).toBe(true);
    expect(group.segments).toEqual([{ tone: 'wait', weight: 1, indeterminate: false }]);
    expect(group.caption).toMatch(/QUEUED 12m/);
    expect(group.caption).toMatch(/RUNNER/);
  });

  it('a running run whose jobs could not be read is one yellow section and the reason', () => {
    const group = runGroup(run({ status: 'in_progress', conclusion: '', state: 'running', jobsError: 'GITHUB NOT REACHABLE' }), NOW);
    expect(group.segments).toEqual([{ tone: 'run', weight: 1, indeterminate: true }]);
    expect(group.caption).toMatch(/GITHUB NOT REACHABLE/);
  });

  it('a finished run with no steps read is its verdict', () => {
    expect(runGroup(run({ conclusion: 'failure', state: 'failing', updatedAt: iso(30 * S) }), NOW).segments).toEqual([{ tone: 'fault', weight: 1, indeterminate: false }]);
    const ok = runGroup(run({ updatedAt: iso(30 * S) }), NOW);
    expect(ok.segments).toEqual([{ tone: 'ok', weight: 1, indeterminate: false }]);
    expect(ok.active).toBe(false);
    expect(ok.endedAt).toBe(NOW - 30 * S);
  });

  it('the bar holds the local run first, then the runs in view, and nothing stale', () => {
    const ci = summary({
      runs: [
        run({ id: 9, status: 'in_progress', conclusion: '', state: 'running', createdAt: iso(1 * MIN) }),
        run({ id: 8, updatedAt: iso(20 * MIN) })
      ]
    });
    const groups = railGroups({ ci, tests: tests({}), now: NOW });
    expect(groups.map((g) => g.id)).toEqual(['local', 'run-9']);
    expect(railGroups({ ci: null, tests: null, now: NOW })).toEqual([]);
    expect(railGroups({ ci: summary({ error: 'NO GITHUB REMOTE' }), tests: null, now: NOW })).toEqual([]);
  });

  it('says what is on the bar in words', () => {
    expect(railCaption([])).toBe('NO TESTS RUNNING');
    const groups = railGroups({ ci: null, tests: tests({}), now: NOW });
    expect(railCaption(groups)).toBe(groups[0]!.caption);
  });
});

describe('the bar tucks itself away', () => {
  const g = (patch: Partial<RailGroup>): RailGroup => ({ id: 'x', source: 'ci', active: false, endedAt: null, segments: [], caption: '', url: null, ...patch });

  it('is out while anything runs', () => {
    expect(railShown([g({ active: true })], NOW)).toEqual({ shown: true, active: true, tuckAt: null });
  });

  it('lingers on the final result, then tucks', () => {
    expect(LINGER_MS).toBe(20_000);
    expect(railShown([g({ endedAt: NOW - 5 * S })], NOW)).toEqual({ shown: true, active: false, tuckAt: NOW - 5 * S + LINGER_MS });
    expect(railShown([g({ endedAt: NOW - LINGER_MS - 1 })], NOW)).toEqual({ shown: false, active: false, tuckAt: null });
    // The newest ending decides.
    expect(railShown([g({ endedAt: NOW - 60 * S }), g({ endedAt: NOW - 2 * S })], NOW).tuckAt).toBe(NOW - 2 * S + LINGER_MS);
  });

  it('is tucked when there is nothing, and comes back out when something starts', () => {
    expect(railShown([], NOW)).toEqual({ shown: false, active: false, tuckAt: null });
    expect(railShown([g({ endedAt: NOW - 60 * S }), g({ active: true })], NOW).shown).toBe(true);
  });
});

describe('the bar in whole pixels', () => {
  it('shares whole pixels in proportion, adding up exactly', () => {
    expect(apportion([1, 1], 10)).toEqual([5, 5]);
    expect(apportion([3, 1], 8)).toEqual([6, 2]);
    expect(apportion([1, 2, 1], 7)).toEqual([2, 3, 2]);
    expect(apportion([0, 0], 9)).toEqual([0, 0]);
    expect(apportion([], 9)).toEqual([]);
    for (const [w, t] of [[[5, 3, 2], 97], [[1, 1, 1], 100], [[7, 0, 1], 13]] as const) {
      const out = apportion(w, t);
      expect(out.every(Number.isInteger)).toBe(true);
      expect(out.reduce((a, b) => a + b, 0)).toBe(t);
    }
  });

  it('never lets a real part vanish when there is room for it', () => {
    expect(apportion([1000, 1], 10, 1)).toEqual([9, 1]);
    expect(apportion([1000, 1, 1], 10, 1)).toEqual([8, 1, 1]);
    // No room for all three: whole pixels still, adding up, none negative.
    const tight = apportion([1, 1, 1], 2, 1);
    expect(tight.reduce((a, b) => a + b, 0)).toBe(2);
    expect(tight.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
  });

  it('stacks each group from the bottom up, groups top to bottom with a gap between', () => {
    const groups = [
      { segments: [{ weight: 1 }, { weight: 1 }] },
      { segments: [{ weight: 3 }, { weight: 0 }, { weight: 1 }] }
    ];
    const placed = layoutBar(groups, 42, 2);
    // 40 usable pixels, 20 a group.
    expect(placed).toEqual([
      { group: 0, segment: 0, top: 10, height: 10 },
      { group: 0, segment: 1, top: 0, height: 10 },
      { group: 1, segment: 0, top: 27, height: 15 },
      { group: 1, segment: 2, top: 22, height: 5 }
    ]);
    for (const p of placed) expect(Number.isInteger(p.top) && Number.isInteger(p.height)).toBe(true);
  });

  it('a fractional height is floored, never smeared, and nothing is drawn in nothing', () => {
    const placed = layoutBar([{ segments: [{ weight: 1 }] }], 99.6, 2);
    expect(placed).toEqual([{ group: 0, segment: 0, top: 0, height: 99 }]);
    expect(layoutBar([{ segments: [{ weight: 1 }] }], 0, 2)).toEqual([]);
    expect(layoutBar([], 100, 2)).toEqual([]);
    expect(layoutBar([{ segments: [] }], 100, 2)).toEqual([]);
  });
});

/* ───────────────────────────── the PR queue ───────────────────────────── */

describe('the PR queue', () => {
  it('ready to merge from the latest approval, when the repo does not ask GitHub for a decision', () => {
    const state = classifyPr(pr({
      reviews: [
        { state: 'APPROVED', at: '2026-12-02T09:00:00Z', by: 'a' },
        { state: 'APPROVED', at: '2026-12-03T09:00:00Z', by: 'b' },
        { state: 'COMMENTED', at: '2026-12-04T09:00:00Z', by: 'c' }
      ]
    }));
    expect(state).toEqual({ state: 'ready', since: '2026-12-03T09:00:00Z', sinceWord: 'APPROVED' });
  });

  it('a reviewer asking for changes outweighs another\'s approval', () => {
    const state = classifyPr(pr({
      reviews: [{ state: 'APPROVED', at: '2026-12-03T09:00:00Z', by: 'a' }, { state: 'CHANGES_REQUESTED', at: '2026-12-02T09:00:00Z', by: 'b' }]
    }));
    expect(state).toEqual({ state: 'changes', since: '2026-12-02T09:00:00Z', sinceWord: 'CHANGES REQUESTED' });
  });

  it('GitHub\'s own decision is believed when the repo asks for one', () => {
    expect(classifyPr(pr({ review: 'approved', updatedAt: '2026-12-05T01:00:00Z' }))).toEqual({ state: 'ready', since: '2026-12-05T01:00:00Z', sinceWord: 'UPDATED' });
    expect(classifyPr(pr({ review: 'review_required', reviews: [{ state: 'APPROVED', at: 'x', by: 'a' }] })).state).toBe('unreviewed');
    expect(classifyPr(pr({ review: 'changes_requested' })).state).toBe('changes');
  });

  it('unreviewed since it was opened, or since it left draft', () => {
    expect(classifyPr(pr({ createdAt: '2026-12-01T00:00:00Z' }))).toEqual({ state: 'unreviewed', since: '2026-12-01T00:00:00Z', sinceWord: 'OPENED' });
    expect(classifyPr(pr({ createdAt: '2026-12-01T00:00:00Z', readyAt: '2026-12-02T00:00:00Z' })))
      .toEqual({ state: 'unreviewed', since: '2026-12-02T00:00:00Z', sinceWord: 'READY FOR REVIEW' });
    // A dismissed review is no review.
    expect(classifyPr(pr({ reviews: [{ state: 'DISMISSED', at: 'x', by: 'a' }] })).state).toBe('unreviewed');
  });

  it('a draft, since it was opened or put back to draft', () => {
    expect(classifyPr(pr({ draft: true, createdAt: '2026-12-01T00:00:00Z' }))).toEqual({ state: 'draft', since: '2026-12-01T00:00:00Z', sinceWord: 'OPENED' });
    expect(classifyPr(pr({ draft: true, draftedAt: '2026-12-03T00:00:00Z' }))).toEqual({ state: 'draft', since: '2026-12-03T00:00:00Z', sinceWord: 'MARKED DRAFT' });
  });

  it('merged, since it was merged', () => {
    expect(classifyPr(pr({ mergedAt: '2026-12-04T00:00:00Z', draft: false }))).toEqual({ state: 'merged', since: '2026-12-04T00:00:00Z', sinceWord: 'MERGED' });
  });

  it('every state has its word', () => {
    expect(QUEUE_WORD).toEqual({ ready: 'READY TO MERGE', unreviewed: 'UNREVIEWED', changes: 'CHANGES REQUESTED', draft: 'DRAFT', merged: 'MERGED' });
  });

  it('orders the queue: ready, then unreviewed, then changes requested, then drafts, longest waiting first; merged last, newest first', () => {
    const queue = prQueue(summary({
      prs: [
        pr({ number: 10, createdAt: iso(1 * DAY) }),
        pr({ number: 11, createdAt: iso(4 * DAY) }),
        pr({ number: 12, reviews: [{ state: 'APPROVED', at: iso(2 * DAY), by: 'a' }] }),
        pr({ number: 13, reviews: [{ state: 'APPROVED', at: iso(5 * DAY), by: 'a' }] }),
        pr({ number: 14, draft: true, createdAt: iso(6 * DAY) }),
        pr({ number: 15, reviews: [{ state: 'CHANGES_REQUESTED', at: iso(1 * DAY), by: 'a' }] })
      ],
      merged: [
        pr({ number: 3, mergedAt: iso(1 * DAY) }),
        pr({ number: 2, mergedAt: iso(3 * DAY) }),
        pr({ number: 1, mergedAt: iso(2 * DAY) })
      ]
    }));
    expect(queue.map((q) => [q.number, q.state])).toEqual([
      [13, 'ready'], [12, 'ready'],
      [11, 'unreviewed'], [10, 'unreviewed'],
      [15, 'changes'],
      [14, 'draft'],
      [3, 'merged'], [1, 'merged'], [2, 'merged']
    ]);
  });

  it('a PR merged between the two reads is listed once, as merged', () => {
    const queue = prQueue(summary({ prs: [pr({ number: 7 })], merged: [pr({ number: 7, mergedAt: iso(MIN) })] }));
    expect(queue.map((q) => [q.number, q.state])).toEqual([[7, 'merged']]);
  });

  it('nothing read is an empty queue, and an older main without merged PRs still works', () => {
    expect(prQueue(null)).toEqual([]);
    expect(prQueue(summary({ error: 'NO GITHUB REMOTE' }))).toEqual([]);
    expect(prQueue(summary({ prs: [pr({ number: 4 })] })).map((q) => q.number)).toEqual([4]);
  });

  it('dates the state in words a glance can take', () => {
    const now = new Date(2026, 11, 5, 20, 0).getTime();
    expect(shortDate(new Date(2026, 11, 5, 9, 7).toISOString(), now)).toBe('TODAY 09:07');
    expect(shortDate(new Date(2026, 11, 4, 23, 59).toISOString(), now)).toBe('YESTERDAY 23:59');
    expect(shortDate(new Date(2026, 10, 28, 14, 5).toISOString(), now)).toBe('NOV 28 14:05');
    expect(shortDate(new Date(2025, 0, 3, 14, 5).toISOString(), now)).toBe('JAN 03 2025');
    expect(shortDate('', now)).toBe('');
    expect(shortDate('not a date', now)).toBe('');
  });
});
