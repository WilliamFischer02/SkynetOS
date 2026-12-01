/**
 * The seam between main and the window, for the agents report: what main BUILDS
 * (packages/shared/workbench-agents-build.ts, src/main/services/workbench-agents.ts) is read by the
 * window's own reader (packages/shared/workbench-agents-view.ts `readAgentsReport`) whole, and
 * comes out as it went in: nothing refused, nothing mended, nothing cut.
 *
 * Kept in a file of its own because it holds two builders' work to each other: if it fails, one
 * side of the seam moved, and the fold's own tests (test/workbench-agents.test.ts) still say which.
 *
 * Sessions and names are made up for the test.
 */

import { describe, expect, it } from 'vitest';
import { AGENTS_MAX, type AgentsReport } from '@shared/workbench-agents.js';
import { buildAgentsReport, hookReduce, type AgentsInput, type HookSession } from '@shared/workbench-agents-build.js';
import { readAgentsReport } from '@shared/workbench-agents-view.js';

const T0 = 1_800_000_000_000;
const row = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const conv = (n: number): string => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;

function house(): AgentsInput {
  const launched = [0, 1, 2, 3, 4, 5].map((n) => ({
    session: row(n), claude: conv(n), node: `u${n}_made_up`, label: `CC-MADE-UP-${n}`, console: n !== 5, startedAt: T0 - 60_000,
    cwd: `c:/dev/made-up-${n}`, ...(n === 4 ? { endedAt: T0 - 5000 } : {})
  }));
  const fold = (n: number, events: Parameters<typeof hookReduce>[1]['event'][], tool?: string): HookSession => {
    let s: HookSession | undefined;
    events.forEach((event, i) => { s = hookReduce(s, { session: row(n), event, at: T0 - 10_000 + i * 1000, claude: conv(n), ...(tool ? { tool } : {}) }); });
    return s!;
  };
  return {
    now: T0,
    launched,
    hooks: [
      fold(0, ['UserPromptSubmit', 'PermissionRequest'], 'Bash'),
      fold(1, ['PreToolUse'], 'AskUserQuestion'),
      fold(2, ['UserPromptSubmit']),
      fold(3, ['UserPromptSubmit', 'Stop']),
      fold(4, ['UserPromptSubmit']),
      { ...fold(6, ['Notification:elicitation_dialog']), session: row(6) }
    ],
    seen: [{ id: conv(5), lastSeen: T0 - 2000 }, { id: 'dddddddd-0000-4000-8000-000000000001', lastSeen: T0 - 400_000, cwd: 'c:/dev/elsewhere' }],
    touches: [{ session: conv(0), path: 'c:/dev/made-up-0/src/a.ts', at: T0 - 100 }, { session: conv(3), path: 'c:/dev/made-up-3/b.md', at: T0 - 9000 }],
    heard: true,
    note: 'THE TRANSCRIPT FEED COULD NOT BE READ — ONLY SESSIONS SKYNETOS STARTED ARE SHOWN'
  };
}

const overTheWire = (report: AgentsReport): unknown => JSON.parse(JSON.stringify(report));

describe('what main builds, the window reads', () => {
  it('a full house, every state and both sources, comes out of the window\'s reader exactly as it went in', () => {
    const report = buildAgentsReport(house());
    expect(new Set(report.orbs.map((o) => o.state))).toEqual(new Set(['waiting', 'working', 'idle', 'ended', 'unknown']));
    expect(new Set(report.orbs.map((o) => o.source))).toEqual(new Set(['hook', 'transcript']));
    expect(new Set(report.orbs.map((o) => o.wait?.kind))).toEqual(new Set(['permission', 'question', 'input', undefined]));
    expect(readAgentsReport(overTheWire(report))).toEqual({ ok: true, report });
  });

  it('so does an empty one, and one at the cap', () => {
    const empty = buildAgentsReport({ now: T0, launched: [], hooks: [], seen: [], touches: [], heard: false });
    expect(readAgentsReport(overTheWire(empty))).toEqual({ ok: true, report: empty });
    const many = buildAgentsReport({ now: T0, launched: [], hooks: [], seen: Array.from({ length: 60 }, (_, n) => ({ id: conv(n), lastSeen: T0 - n })), touches: [], heard: true });
    expect(many.orbs).toHaveLength(AGENTS_MAX);
    expect(readAgentsReport(overTheWire(many))).toEqual({ ok: true, report: many });
  });

  it('the hallmark the window draws is the number main sent: it is not worked out a second time', () => {
    const report = buildAgentsReport(house());
    const read = readAgentsReport(overTheWire(report));
    expect(read.ok && read.report.orbs.map((o) => o.hallmark)).toEqual(report.orbs.map((o) => o.hallmark));
  });
});
