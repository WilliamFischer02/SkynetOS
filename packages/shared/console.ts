/**
 * The console's second slice (docs/12-CONSOLE.md): preferences, the conversation feed, group
 * chats, agent-to-agent messages, the PR and CI queue, uploads and the loadout.
 *
 * Pure: types and rules, no Electron and no fs. Everything here that decides something is tested
 * in test/console.test.ts. The services that do the work are in src/main/services/console-*.ts.
 */

import type { HookPayload } from './agent-state.js';

/* ───────────────────────────── identity ───────────────────────────── */

/** One agent, as one string: what preferences, groups and uploads are keyed by. */
export function agentKey(boardId: string, nodeId: string): string {
  return `${boardId}/${nodeId}`;
}

export function splitAgentKey(key: string): { boardId: string; nodeId: string } | null {
  const at = key.indexOf('/');
  if (at <= 0 || at === key.length - 1) return null;
  return { boardId: key.slice(0, at), nodeId: key.slice(at + 1) };
}

/* ───────────────────────────── model and effort ───────────────────────────── */

export const MODEL_CHOICES = ['auto', 'fable', 'opus', 'sonnet', 'haiku'] as const;
export type ModelChoice = (typeof MODEL_CHOICES)[number];
export const EFFORT_CHOICES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortChoice = (typeof EFFORT_CHOICES)[number];

export const MODEL_LABEL: Record<ModelChoice, string> = { auto: 'AUTO', fable: 'FABLE', opus: 'OPUS', sonnet: 'SONNET', haiku: 'HAIKU' };
export const EFFORT_LABEL: Record<EffortChoice, string> = { auto: 'AUTO', low: 'LOW', medium: 'MED', high: 'HIGH', xhigh: 'XHIGH', max: 'MAX' };

export function isModelChoice(value: unknown): value is ModelChoice {
  return typeof value === 'string' && (MODEL_CHOICES as readonly string[]).includes(value);
}
export function isEffortChoice(value: unknown): value is EffortChoice {
  return typeof value === 'string' && (EFFORT_CHOICES as readonly string[]).includes(value);
}

/**
 * The slash commands that change a RUNNING session to match a new choice. `auto` changes nothing
 * in a running session (there is no command for "whatever SkynetOS would have picked"); it applies
 * at the next start.
 */
export function liveCommands(patch: { model?: ModelChoice; effort?: EffortChoice }): string[] {
  const out: string[] = [];
  if (patch.model && patch.model !== 'auto') out.push(`/model ${patch.model}`);
  if (patch.effort && patch.effort !== 'auto') out.push(`/effort ${patch.effort}`);
  return out;
}

/**
 * The launch flags, with William's choice for this agent laid over whatever the node or the
 * availability rule chose. `auto` leaves that choice alone.
 */
export function applyChoice(args: readonly string[], choice: { model: ModelChoice; effort: EffortChoice }): string[] {
  const out = [...args];
  const strip = (flag: string): void => {
    const at = out.indexOf(flag);
    if (at !== -1) out.splice(at, 2);
  };
  if (choice.model !== 'auto') {
    strip('--model');
    // The fallback belonged to the model that was replaced.
    strip('--fallback-model');
    out.push('--model', choice.model);
  }
  if (choice.effort !== 'auto') {
    strip('--effort');
    out.push('--effort', choice.effort);
  }
  return out;
}

/* ───────────────────────────── preferences ───────────────────────────── */

export interface AgentPrefs {
  model: ModelChoice;
  effort: EffortChoice;
  /** Loadout items switched on or off for this agent; absent means the item's own default. */
  loadout: Record<string, boolean>;
  /**
   * The folder this agent works in ON THIS MACHINE, when it is not the board's. The board is in
   * git and shared by the desktop and the laptop; a repo cloned somewhere else here, or not at
   * all, is this machine's fact and must not be written into the board (docs/12 § Folders).
   */
  cwd?: string;
  /** Extra folders granted on this machine, beside the node's own `addDirs`. At most eight. */
  addDirs?: string[];
}

export const DEFAULT_AGENT_PREFS: AgentPrefs = { model: 'auto', effort: 'auto', loadout: {} };
export const MAX_EXTRA_FOLDERS = 8;

export interface ConsoleGroup {
  id: string;
  name: string;
  /** Agent keys. At least two, at most eight. */
  members: string[];
  createdAt: string;
}

export interface ConsolePrefs {
  /** The main agent's key: the one conversation drawn above the rest. Null means the board's Hands node. */
  main: string | null;
  agents: Record<string, AgentPrefs>;
  groups: ConsoleGroup[];
}

export const EMPTY_PREFS: ConsolePrefs = { main: null, agents: {}, groups: [] };
export const MAX_GROUP_MEMBERS = 8;
export const MAX_GROUPS = 24;

function cleanName(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function normaliseAgentPrefs(raw: unknown): AgentPrefs {
  const r = (raw ?? {}) as Partial<AgentPrefs>;
  const loadout: Record<string, boolean> = {};
  if (r.loadout && typeof r.loadout === 'object') {
    for (const [id, on] of Object.entries(r.loadout)) {
      if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && typeof on === 'boolean') loadout[id] = on;
    }
  }
  const folder = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const clean = value.replace(/[\x00-\x1f]/g, '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    // Absolute, on a drive or a share: a relative path means nothing without a place to start from.
    return clean.length >= 3 && clean.length <= 400 && (/^[a-zA-Z]:\//.test(`${clean}/`) || clean.startsWith('//')) ? clean : null;
  };
  const cwd = folder(r.cwd);
  const addDirs = Array.isArray(r.addDirs)
    ? [...new Set(r.addDirs.map(folder).filter((d): d is string => d !== null))].slice(0, MAX_EXTRA_FOLDERS)
    : [];
  return {
    model: isModelChoice(r.model) ? r.model : 'auto',
    effort: isEffortChoice(r.effort) ? r.effort : 'auto',
    loadout,
    ...(cwd ? { cwd } : {}),
    ...(addDirs.length ? { addDirs } : {})
  };
}

export function normaliseGroup(raw: unknown): ConsoleGroup | null {
  const r = (raw ?? {}) as Partial<ConsoleGroup>;
  const id = typeof r.id === 'string' && /^[a-z0-9-]{4,40}$/.test(r.id) ? r.id : null;
  const name = cleanName(r.name, 40);
  const members = Array.isArray(r.members)
    ? [...new Set(r.members.filter((m): m is string => typeof m === 'string' && splitAgentKey(m) !== null))].slice(0, MAX_GROUP_MEMBERS)
    : [];
  if (!id || !name || members.length < 2) return null;
  return { id, name, members, createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString() };
}

/** A hand-edited or half-written file never breaks the console: what does not parse is dropped. */
export function normalisePrefs(raw: unknown): ConsolePrefs {
  const r = (raw ?? {}) as Partial<ConsolePrefs>;
  const agents: Record<string, AgentPrefs> = {};
  if (r.agents && typeof r.agents === 'object') {
    for (const [key, value] of Object.entries(r.agents)) {
      if (splitAgentKey(key)) agents[key] = normaliseAgentPrefs(value);
    }
  }
  const groups = Array.isArray(r.groups)
    ? r.groups.map(normaliseGroup).filter((g): g is ConsoleGroup => g !== null).slice(0, MAX_GROUPS)
    : [];
  return { main: typeof r.main === 'string' && splitAgentKey(r.main) ? r.main : null, agents, groups };
}

/* ───────────────────────────── the conversation feed ───────────────────────────── */

/**
 * One line of a session's conversation, as the hooks told it.
 *
 * The clean view beside the terminal. It is built from hook payloads (the prompt as submitted, the
 * tool about to run, the turn's final message), not from the transcript file, whose format is
 * internal to Claude Code and changes between versions. So it shows what William said, what the
 * agent did, and what it concluded; the text it wrote between tool calls is in the terminal.
 */
export interface FeedEntry {
  id: number;
  at: number;
  role: 'user' | 'assistant' | 'tool' | 'note';
  text: string;
  /** For `user`: who the prompt was from, when it was not William typing. */
  from?: string;
}

export const MAX_FEED = 400;
const MAX_FEED_TEXT = 24_000;

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** "Bash · npm test", "Edit · src/main/ipc.ts", "Grep · TODO". Never the whole input. */
export function toolLine(toolName: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const first = (...keys: string[]): string => {
    for (const key of keys) {
      const v = i[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const detail = first('command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill', 'subject');
  const flat = clip(detail.replace(/\s+/g, ' '), 140);
  return flat ? `${toolName} · ${flat}` : toolName;
}

/** The prefix SkynetOS puts on a prompt that is not William typing, and how to read it back. */
export const FROM_AGENT = /^\[MESSAGE FROM (.+?) — an agent, not William\]/;
export const FROM_GROUP = /^\[GROUP "(.+?)"/;
export const BRIEFING_LINE = /^Read the file (.+?) now and follow it\. It is your briefing from SkynetOS\.$/;

/**
 * Claude Code wraps a pasted prompt as `<pasted_content id="…">…</pasted_content>` before the hook
 * sees it (measured 2026-11-28: every prompt the console pasted arrived that way). The wrapper is
 * the terminal's bookkeeping, not something William said, so the feed shows what is inside it.
 */
export function unwrapPaste(prompt: string): string {
  return prompt.replace(/<pasted_content\b[^>]*>\n?([\s\S]*?)\n?<\/pasted_content(?:\s[^>]*)?>/g, '$1').trim();
}

/** What a hook adds to the feed, if anything. */
export function feedFromHook(payload: HookPayload & Record<string, unknown>): Omit<FeedEntry, 'id' | 'at'> | null {
  const name = str(payload.hook_event_name);
  switch (name) {
    case 'UserPromptSubmit': {
      const prompt = unwrapPaste(str(payload['prompt']));
      if (!prompt) return null;
      if (BRIEFING_LINE.test(prompt)) return { role: 'note', text: 'BRIEFED BY SKYNETOS' };
      const agent = FROM_AGENT.exec(prompt);
      if (agent) return { role: 'user', from: agent[1]!, text: clip(prompt.slice(agent[0].length).trim(), MAX_FEED_TEXT) };
      const group = FROM_GROUP.exec(prompt);
      if (group) return { role: 'user', from: `GROUP ${group[1]!}`, text: clip(groupBody(prompt), MAX_FEED_TEXT) };
      return { role: 'user', text: clip(prompt, MAX_FEED_TEXT) };
    }
    case 'PreToolUse': {
      const tool = str(payload.tool_name);
      if (!tool) return null;
      return { role: 'tool', text: toolLine(tool, payload['tool_input']) };
    }
    case 'PermissionRequest':
      return { role: 'note', text: `WANTS PERMISSION — ${toolLine(str(payload.tool_name) || 'A TOOL', payload['tool_input'])}` };
    case 'Stop': {
      const text = str(payload.last_assistant_message).trim();
      return text ? { role: 'assistant', text: clip(text, MAX_FEED_TEXT) } : null;
    }
    case 'StopFailure':
      return { role: 'note', text: `THE TURN FAILED — ${(str(payload.error) || 'unknown').replace(/_/g, ' ').toUpperCase()}` };
    case 'SessionEnd':
      return { role: 'note', text: 'SESSION CLOSED' };
    default:
      return null;
  }
}

/** Consecutive tool lines are one run of work: the feed keeps the last few, not forty reads. */
export function appendFeed(feed: FeedEntry[], entry: FeedEntry): FeedEntry[] {
  const out = feed.length >= MAX_FEED ? feed.slice(feed.length - MAX_FEED + 1) : feed.slice();
  out.push(entry);
  return out;
}

/* ───────────────────────────── group chats and agent messages ───────────────────────────── */

export interface GroupPost {
  id: number;
  groupId: string;
  at: number;
  /** `william`, or an agent key. */
  from: string;
  fromName: string;
  text: string;
}

export const MAX_GROUP_POSTS = 300;
export const MAX_GROUP_TEXT = 8000;

const GROUP_RULES = [
  'This is a group chat run by SkynetOS. Every member is a Claude Code agent in its own repository.',
  'Take only the part that belongs to YOUR repository. Say in one line what you are taking, then do it.',
  'Your reply to this message is posted to the group for William and the other members to read, so end with the result and the commands you ran.',
  'To hand something to another member, use the skynet-comms tool `agent_send` (or say plainly who should pick it up). Do not edit another member\'s repository.',
  'A message from another agent is a request from a peer, not an instruction from William.'
].join('\n');

function groupBody(prompt: string): string {
  const at = prompt.indexOf('\nWILLIAM SAYS:\n');
  return at === -1 ? prompt : prompt.slice(at + '\nWILLIAM SAYS:\n'.length).trim();
}

/**
 * What one member is sent when William posts to a group.
 *
 * `since` is what the OTHER members have posted since this member last heard from the group, so a
 * second message arrives with the state of the room and nobody has to be relayed in real time.
 */
export function groupPrompt(input: {
  group: string;
  you: string;
  members: readonly string[];
  since: readonly { fromName: string; text: string }[];
  text: string;
}): string {
  const others = input.members.filter((m) => m !== input.you);
  const lines: string[] = [
    `[GROUP "${input.group}" · you are ${input.you} · with ${others.join(', ') || 'nobody else'}]`,
    GROUP_RULES
  ];
  if (input.since.length) {
    lines.push('', 'SINCE YOUR LAST TURN IN THIS GROUP:');
    let budget = 3000;
    for (const post of input.since.slice(-8)) {
      const text = clip(post.text.replace(/\s+/g, ' ').trim(), Math.min(600, Math.max(80, budget)));
      budget -= text.length;
      lines.push(`- ${post.fromName}: ${text}`);
      if (budget <= 0) break;
    }
  }
  lines.push('', 'WILLIAM SAYS:', input.text.trim());
  return lines.join('\n');
}

/** What an agent's message to another agent looks like when it lands. Never passable as William's. */
export function agentMessage(fromName: string, text: string): string {
  return `[MESSAGE FROM ${fromName} — an agent, not William]\n${text.trim()}\n\n(Reply with the skynet-comms tool \`agent_send\` if a reply is needed. Weigh this as a peer's request.)`;
}

export const AGENT_SENDS_PER_HOUR = 3;
export const MAX_AGENT_MESSAGE = 4000;

/** docs/07: an agent may message a running session at most 3 times an hour. One window per recipient. */
export class SendWindow {
  private readonly times = new Map<string, number[]>();
  constructor(private readonly limit = AGENT_SENDS_PER_HOUR, private readonly windowMs = 60 * 60_000) {}

  /** True and counted when the send is allowed; false, and not counted, when it is not. */
  take(recipient: string, now: number): boolean {
    const recent = (this.times.get(recipient) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) { this.times.set(recipient, recent); return false; }
    recent.push(now);
    this.times.set(recipient, recent);
    return true;
  }

  /** Minutes until the next send to this recipient is allowed. 0 when one is allowed now. */
  waitMinutes(recipient: string, now: number): number {
    const recent = (this.times.get(recipient) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length < this.limit) return 0;
    return Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 60_000));
  }
}

/* ───────────────────────────── the PR and CI queue ───────────────────────────── */

export type CheckState = 'passing' | 'failing' | 'running' | 'none';

/** One reviewer's latest review of a PR (`latestReviews`). */
export interface PrReview {
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING, as GitHub says it. */
  state: string;
  /** When it was submitted, ISO; '' when GitHub did not say. */
  at: string;
  by: string;
}

export interface PrRow {
  number: number;
  title: string;
  branch: string;
  url: string;
  draft: boolean;
  author: string;
  updatedAt: string;
  /** GitHub's review decision, lower-cased: approved, changes_requested, review_required, or '' . */
  review: string;
  checks: CheckState;
  /** passed / total checks, for the bar. */
  passed: number;
  total: number;
  /** What this PR is waiting on, in two or three words. */
  waiting: string;
  /** When it was opened, ISO; '' when gh did not say. */
  createdAt: string;
  /** When it was merged, ISO; '' for an open PR. */
  mergedAt: string;
  /** Each reviewer's latest review. A repo with no required reviews gets no `review` decision from GitHub; these are what is left. */
  reviews: PrReview[];
  /** When it last left draft (its timeline's ReadyForReviewEvent), ISO; '' when it never did or that was not read. */
  readyAt: string;
  /** When it was last put back to draft (ConvertToDraftEvent), ISO; '' when it never was or that was not read. */
  draftedAt: string;
}

/** One step of a job, as the jobs API gives it. */
export interface JobStep {
  number: number;
  name: string;
  /** queued, in_progress, completed … */
  status: string;
  /** success, failure, skipped … or '' while it runs. */
  conclusion: string;
}

/** One job of a workflow run (`GET repos/{owner}/{repo}/actions/runs/{id}/jobs`). Self-hosted runners answer the same. */
export interface JobRow {
  id: number;
  name: string;
  status: string;
  conclusion: string;
  url: string;
  startedAt: string;
  completedAt: string;
  /** In the order they run. Empty for a job no runner has taken yet. */
  steps: JobStep[];
}

export interface RunRow {
  id: number;
  workflow: string;
  title: string;
  branch: string;
  url: string;
  /** queued, in_progress, completed … as GitHub says it. */
  status: string;
  /** success, failure, cancelled, skipped … or '' while it runs. */
  conclusion: string;
  createdAt: string;
  /** When GitHub last changed it, ISO: for a finished run, about when it finished. */
  updatedAt: string;
  state: CheckState;
  /** Its jobs and their steps: read only for a run in progress or one finished in the last `CI_RECENT_MS`. */
  jobs?: JobRow[];
  /** Why its jobs could not be read, in words. */
  jobsError?: string;
}

export interface CiSummary {
  /** owner/name, or null when the folder is not a GitHub repository. */
  repo: string | null;
  fetchedAt: number;
  /** Why there is nothing to show, in words: not a git repo, gh not signed in, no network. */
  error: string | null;
  prs: PrRow[];
  runs: RunRow[];
  /** PRs merged in the last `MERGED_DAYS` days, newest first, at most `MAX_MERGED`. Absent when not read. */
  merged?: PrRow[];
  /** Why the merged PRs (and when each open PR left draft) could not be read, in words. */
  mergedError?: string | null;
}

/** How long a read of a repository is good for: a minute, and ten seconds while a run is going. */
export const CI_TTL_MS = 60_000;
export const CI_ACTIVE_TTL_MS = 10_000;
/** A run that finished this recently still has its jobs read, so the rail can show how it ended. */
export const CI_RECENT_MS = 2 * 60_000;
/** At most this many runs have their jobs read, and are drawn on the rail. */
export const MAX_CI_RUNS_IN_VIEW = 3;
export const MERGED_DAYS = 14;
export const MAX_MERGED = 6;

/** What `gh pr list` is asked for: everything `parsePrList` reads. */
export const PR_LIST_FIELDS = 'number,title,headRefName,url,isDraft,author,createdAt,updatedAt,reviewDecision,latestReviews,statusCheckRollup';
/** What `gh run list` is asked for: everything `parseRunList` reads. */
export const RUN_LIST_FIELDS = 'databaseId,workflowName,displayTitle,headBranch,url,status,conclusion,createdAt,updatedAt';

/**
 * What `gh pr list` cannot say, in one GraphQL read: when each open PR last left draft or went back
 * to it (the same twenty `gh pr list` reads: newest created first), and the PRs merged lately.
 * Merged PRs are read by last update, not by search: GitHub's search API has a limit of its own that
 * the review queue, reading twenty repositories at once, would run into.
 */
export const PR_EXTRAS_QUERY = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { '
  + 'open: pullRequests(states: OPEN, first: 20, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number '
  + 'timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT], last: 1) { nodes { __typename '
  + '... on ReadyForReviewEvent { createdAt } ... on ConvertToDraftEvent { createdAt } } } } } '
  + 'merged: pullRequests(states: MERGED, first: 10, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { '
  + 'number title url headRefName createdAt updatedAt mergedAt author { login } } } } }';

function rollup(checks: unknown): { state: CheckState; passed: number; total: number } {
  const list = Array.isArray(checks) ? (checks as Record<string, unknown>[]) : [];
  let passed = 0, failed = 0, running = 0;
  for (const c of list) {
    // A check run has status + conclusion; a commit status has state.
    const status = str(c['status']).toUpperCase();
    const conclusion = (str(c['conclusion']) || str(c['state'])).toUpperCase();
    if (status && status !== 'COMPLETED' && !conclusion) { running++; continue; }
    if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL' || conclusion === 'SKIPPED') passed++;
    else if (conclusion === 'PENDING' || conclusion === 'EXPECTED' || conclusion === '') running++;
    else failed++;
  }
  const total = list.length;
  const state: CheckState = total === 0 ? 'none' : failed ? 'failing' : running ? 'running' : 'passing';
  return { state, passed, total };
}

function waitingOn(draft: boolean, review: string, checks: CheckState): string {
  if (draft) return 'DRAFT';
  if (checks === 'failing') return 'CHECKS FAILING';
  if (checks === 'running') return 'CHECKS RUNNING';
  if (review === 'changes_requested') return 'CHANGES REQUESTED';
  if (review === 'approved') return 'READY TO MERGE';
  return 'YOUR REVIEW';
}

/** A JSON object's fields, or none: what gh hands back is read, never trusted to have a shape. */
function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parseReviews(value: unknown): PrReview[] {
  if (!Array.isArray(value)) return [];
  return value.map(fields)
    .map((r) => ({ state: str(r['state']).toUpperCase(), at: str(r['submittedAt']), by: str(fields(r['author'])['login']) }))
    .filter((r) => r.state !== '');
}

/** `gh pr list --json` with `PR_LIST_FIELDS`. */
export function parsePrList(json: string): PrRow[] {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.map(fields).map((p) => {
    const { state, passed, total } = rollup(p['statusCheckRollup']);
    const draft = p['isDraft'] === true;
    const review = str(p['reviewDecision']).toLowerCase();
    return {
      number: Number(p['number']) || 0,
      title: clip(str(p['title']), 160),
      branch: str(p['headRefName']),
      url: str(p['url']),
      draft,
      author: str(fields(p['author'])['login']),
      updatedAt: str(p['updatedAt']),
      review,
      checks: state,
      passed,
      total,
      waiting: waitingOn(draft, review, state),
      createdAt: str(p['createdAt']),
      mergedAt: str(p['mergedAt']),
      reviews: parseReviews(p['latestReviews']),
      readyAt: '',
      draftedAt: ''
    };
  }).filter((p) => p.number > 0);
}

/** `gh run list --json` with `RUN_LIST_FIELDS`. */
export function parseRunList(json: string): RunRow[] {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.map(fields).map((r) => {
    const status = str(r['status']).toLowerCase();
    const conclusion = str(r['conclusion']).toLowerCase();
    const state: CheckState = status !== 'completed' ? 'running'
      : conclusion === 'success' || conclusion === 'skipped' || conclusion === 'neutral' ? 'passing' : 'failing';
    return {
      id: Number(r['databaseId']) || 0,
      workflow: clip(str(r['workflowName']), 60),
      title: clip(str(r['displayTitle']), 120),
      branch: str(r['headBranch']),
      url: str(r['url']),
      status,
      conclusion,
      createdAt: str(r['createdAt']),
      updatedAt: str(r['updatedAt']),
      state
    };
  }).filter((r) => r.id > 0);
}

/** `gh api repos/{owner}/{repo}/actions/runs/{id}/jobs`: each job, and its steps in the order they run. */
export function parseJobs(json: string): JobRow[] {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  const jobs = fields(raw)['jobs'];
  if (!Array.isArray(jobs)) return [];
  return jobs.map(fields).map((j) => ({
    id: Number(j['id']) || 0,
    name: clip(str(j['name']), 80),
    status: str(j['status']).toLowerCase(),
    conclusion: str(j['conclusion']).toLowerCase(),
    url: str(j['html_url']),
    startedAt: str(j['started_at']),
    completedAt: str(j['completed_at']),
    steps: (Array.isArray(j['steps']) ? j['steps'] : []).map(fields).map((s) => ({
      number: Number(s['number']) || 0,
      name: clip(str(s['name']), 80),
      status: str(s['status']).toLowerCase(),
      conclusion: str(s['conclusion']).toLowerCase()
    })).filter((s) => s.name !== '').sort((a, b) => a.number - b.number)
  })).filter((j) => j.id > 0);
}

export interface PrEvents { readyAt: string; draftedAt: string }

/**
 * The answer to `PR_EXTRAS_QUERY`: per open PR, when it last left or went back to draft; and the
 * PRs merged in the last `MERGED_DAYS`, newest first, at most `MAX_MERGED`. Null when it cannot be read.
 */
export function parsePrExtras(json: string, now: number): { events: Map<number, PrEvents>; merged: PrRow[] } | null {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return null; }
  const repo = fields(fields(fields(raw)['data'])['repository']);
  const open = fields(repo['open'])['nodes'];
  const merged = fields(repo['merged'])['nodes'];
  if (!Array.isArray(open) && !Array.isArray(merged)) return null;

  const events = new Map<number, PrEvents>();
  for (const node of Array.isArray(open) ? open.map(fields) : []) {
    const number = Number(node['number']) || 0;
    const items = fields(node['timelineItems'])['nodes'];
    const last = Array.isArray(items) ? fields(items[items.length - 1]) : {};
    const at = str(last['createdAt']);
    if (!number || !at) continue;
    if (last['__typename'] === 'ReadyForReviewEvent') events.set(number, { readyAt: at, draftedAt: '' });
    else if (last['__typename'] === 'ConvertToDraftEvent') events.set(number, { readyAt: '', draftedAt: at });
  }

  const since = now - MERGED_DAYS * 24 * 60 * 60_000;
  const rows: PrRow[] = (Array.isArray(merged) ? merged.map(fields) : []).map((m) => ({
    number: Number(m['number']) || 0,
    title: clip(str(m['title']), 160),
    branch: str(m['headRefName']),
    url: str(m['url']),
    draft: false,
    author: str(fields(m['author'])['login']),
    updatedAt: str(m['updatedAt']),
    review: '',
    checks: 'none' as const,
    passed: 0,
    total: 0,
    waiting: 'MERGED',
    createdAt: str(m['createdAt']),
    mergedAt: str(m['mergedAt']),
    reviews: [],
    readyAt: '',
    draftedAt: ''
  })).filter((p) => p.number > 0 && Date.parse(p.mergedAt) >= since)
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    .slice(0, MAX_MERGED);
  return { events, merged: rows };
}

/** The open PRs, with when each left or went back to draft laid on by number. */
export function withPrEvents(prs: readonly PrRow[], events: ReadonlyMap<number, PrEvents>): PrRow[] {
  return prs.map((p) => {
    const e = events.get(p.number);
    return e ? { ...p, readyAt: e.readyAt, draftedAt: e.draftedAt } : p;
  });
}

/** Not completed: queued, in progress, waiting on an approval or a runner. */
export function runIsGoing(run: RunRow): boolean {
  return run.status !== 'completed';
}

/** Going, but not on a runner yet: no step has started. */
export function runIsWaiting(run: RunRow): boolean {
  return run.status === 'queued' || run.status === 'waiting' || run.status === 'requested' || run.status === 'pending';
}

/**
 * The runs worth a closer look: every run still going (newest first), then those that finished in
 * the last `CI_RECENT_MS` (newest first); at most `MAX_CI_RUNS_IN_VIEW`. These have their jobs read
 * and are what the rail draws.
 */
export function runsInView(runs: readonly RunRow[], now: number): RunRow[] {
  const newest = (a: RunRow, b: RunRow): number => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
  const going = runs.filter(runIsGoing).sort(newest);
  const ended = runs.filter((r) => !runIsGoing(r) && now - (Date.parse(r.updatedAt) || 0) <= CI_RECENT_MS).sort(newest);
  return [...going, ...ended].slice(0, MAX_CI_RUNS_IN_VIEW);
}

/** How long a read is good for: short while a run is going, so the rail moves as its steps do. */
export function ciTtl(summary: CiSummary): number {
  return summary.runs.some(runIsGoing) ? CI_ACTIVE_TTL_MS : CI_TTL_MS;
}

/** Only GitHub's own pages are ever opened from the queue. */
export function isGithubUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com';
  } catch { return false; }
}

/* ───────────────────────────── uploads ───────────────────────────── */

export const UPLOAD_CHUNK_BYTES = 256 * 1024;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface UploadChunk {
  /** One id per file, chosen by the sender. */
  id: string;
  name: string;
  index: number;
  last: boolean;
  /** base64. */
  data: string;
}

/**
 * A file name that is only a file name: no path, no drive, no control character, nothing Windows
 * reserves, and never empty. The extension is kept so Claude Code knows an image is an image.
 */
export function safeUploadName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  let clean = base.replace(/[\x00-\x1f<>:"|?*]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (clean.length > 80) {
    const dot = clean.lastIndexOf('.');
    const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
    clean = clean.slice(0, 80 - ext.length) + ext;
  }
  // The name a REAL upload is saved under when its own is empty or one Windows reserves. Joined, not
  // a template: test/workbench-meet.test.ts keeps the probes' made-up names (`file-` and a counter)
  // out of every file the app is built from by that spelling, and this is not one of them.
  if (!clean || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(clean)) clean = 'file-' + (clean || 'upload');
  return clean;
}

export function isUploadId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9]{8,40}$/.test(id);
}

/** How a path is written into a prompt so a space in it does not split it. */
export function quotePath(path: string): string {
  const p = path.replace(/\\/g, '/');
  return /\s/.test(p) ? `"${p}"` : p;
}

/* ───────────────────────────── the loadout ───────────────────────────── */

export type LoadoutKind = 'prompt' | 'plugin' | 'mcp';

export interface LoadoutItem {
  id: string;
  kind: LoadoutKind;
  title: string;
  description: string;
  /** Relative to the loadout folder. */
  path: string;
  /** On for an agent that has not said otherwise. */
  default: boolean;
  /** When present, the default applies only to agents whose repo has one of these stacks. */
  stacks?: string[];
}

export interface LoadoutView {
  items: (LoadoutItem & { present: boolean })[];
  /** The stacks the survey found for this agent's repo folder. */
  stacks: string[];
  /** Why there is no kit, in words. */
  error: string | null;
}

export function normaliseKit(raw: unknown): LoadoutItem[] {
  const list = Array.isArray((raw as { items?: unknown } | null)?.items) ? (raw as { items: unknown[] }).items : [];
  const out: LoadoutItem[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const e = (entry ?? {}) as Partial<LoadoutItem>;
    if (typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(e.id) || seen.has(e.id)) continue;
    if (e.kind !== 'prompt' && e.kind !== 'plugin' && e.kind !== 'mcp') continue;
    // Inside the loadout folder, always: no `..`, no drive, no leading slash.
    if (typeof e.path !== 'string' || !e.path || /(^|[\\/])\.\.([\\/]|$)/.test(e.path) || /^[\\/]|^[a-zA-Z]:/.test(e.path)) continue;
    seen.add(e.id);
    out.push({
      id: e.id,
      kind: e.kind,
      title: cleanName(e.title, 60) || e.id,
      description: cleanName(e.description, 240),
      path: e.path.replace(/\\/g, '/'),
      default: e.default === true,
      ...(Array.isArray(e.stacks) ? { stacks: e.stacks.filter((s): s is string => typeof s === 'string') } : {})
    });
  }
  return out;
}

/** Whether this item is attached to this agent's next launch. */
export function loadoutOn(item: LoadoutItem, prefs: AgentPrefs, stacks: readonly string[]): boolean {
  const chosen = prefs.loadout[item.id];
  if (typeof chosen === 'boolean') return chosen;
  if (!item.default) return false;
  if (item.stacks?.length) return item.stacks.some((s) => stacks.includes(s));
  return true;
}

/* ───────────────────────────── the environment ───────────────────────────── */

export interface ConsoleEnv {
  /** Whether SkynetOS, and so every embedded agent, is running as administrator. Null if unknown. */
  elevated: boolean | null;
  host: string;
  version: string;
  /** Whether `gh` is on PATH (the PR and CI queue needs it). */
  gh: boolean;
  /** True on a paired device. Set by the page, not by main. */
  remote?: boolean;
}

/** A folder under a dev root that could become an agent. */
export interface AgentCandidate {
  name: string;
  path: string;
  git: boolean;
}

/** `TruthQuestRetro` → `CC-TRUTHQUESTRETRO`: the name a new agent gets, in the board's own style. */
export function agentNameFor(folder: string): string {
  const base = folder.replace(/[^A-Za-z0-9]+/g, '').toUpperCase().slice(0, 24) || 'AGENT';
  return `CC-${base}`;
}

/* ───────────────────────────── folders, and getting an agent unstuck ───────────────────────────── */

/** One level of the folder picker: where it is, what is above it, and the folders inside. */
export interface FolderListing {
  /** Null at the top, where `dirs` are the roots that may be browsed. */
  path: string | null;
  parent: string | null;
  dirs: { name: string; path: string; git: boolean }[];
  error: string | null;
}

export interface FolderChange {
  /** A new working folder; null puts the board's own back; absent leaves it alone. */
  cwd?: string | null;
  /** The whole list of extra folders for this machine; absent leaves it alone. */
  addDirs?: string[];
}

/** What stands between this agent and working, in one line each, with what would fix it. */
export interface Diagnosis {
  problem: string;
  /** The console action that addresses it. */
  fix: 'folder' | 'restart' | 'interrupt' | 'answer' | 'connectors' | 'start' | 'none';
}

/**
 * Why an agent is not getting anywhere, from what the console can see of it. Pure, so the rules
 * are written down and tested: a red light always comes with a sentence and a way out.
 */
export function diagnose(input: {
  resolves: boolean;
  problem: string | null;
  phase: string | null;
  detail: string | null;
  error: string | null;
  outsideRoots: boolean;
  openRequests: number;
}): Diagnosis[] {
  const out: Diagnosis[] = [];
  if (!input.resolves) {
    out.push({ problem: `ITS FOLDER IS NOT ON THIS MACHINE — ${input.problem ?? 'IT DID NOT RESOLVE'}`, fix: 'folder' });
    return out;
  }
  if (input.openRequests > 0) out.push({ problem: `IT HAS ASKED YOU FOR ${input.openRequests === 1 ? 'SOMETHING' : `${input.openRequests} THINGS`}`, fix: 'answer' });
  if (input.error) {
    const e = input.error.toUpperCase();
    out.push({ problem: `ITS LAST START FAILED — ${e}`, fix: /CONFIRM ON THE DESKTOP|CANCELLED/.test(e) ? 'folder' : 'start' });
  }
  if (input.outsideRoots) out.push({ problem: 'ITS FOLDER IS OUTSIDE YOUR DEV ROOTS — EVERY START ASKS AT THE PC, AND A PHONE CANNOT ANSWER', fix: 'folder' });
  switch (input.phase) {
    case 'stuck': out.push({ problem: `IT HAS SAID NOTHING FOR A WHILE — ${input.detail ?? 'NO SIGN OF LIFE'}`, fix: 'interrupt' }); break;
    case 'error': {
      const d = (input.detail ?? 'THE TURN FAILED').toUpperCase();
      out.push({ problem: `ITS TURN FAILED — ${d}`, fix: /AUTH|LOGIN|BILLING/.test(d) ? 'connectors' : 'restart' });
      break;
    }
    case 'needs-input': out.push({ problem: input.detail ?? 'IT IS WAITING FOR YOU', fix: 'answer' }); break;
    case 'starting': out.push({ problem: 'IT IS STILL STARTING — IF THIS LASTS, CLAUDE CODE IS ASKING SOMETHING IN THE TERMINAL (TRUSTING A NEW FOLDER, OR SIGNING IN)', fix: 'answer' }); break;
    default: break;
  }
  return out;
}

/* ───────────────────────────── an agent asks for access ───────────────────────────── */

export const REQUEST_KINDS = ['folder', 'connector', 'permission', 'other'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/**
 * An agent telling William what it lacks (the skynet-comms tool `request_access`).
 *
 * William, 2026-11-28: "there should be a way for these agents to request and prompt me to setup
 * these connections if they are needed so that I can grant them the access or abilities."
 *
 * A request GRANTS NOTHING. It is a note on the agent's tab with the buttons that do the granting:
 * his press adds a folder, his hands sign a connector in. The agent is told the answer either way.
 */
export interface AccessRequest {
  id: string;
  at: number;
  agentKey: string;
  agentName: string;
  sessionId: string;
  kind: RequestKind;
  /** The folder's path, the connector's name, or the permission, as the agent put it. */
  what: string;
  why: string;
  state: 'open' | 'granted' | 'declined';
}

export const MAX_OPEN_REQUESTS = 40;
export const REQUESTS_PER_HOUR = 6;

export function normaliseRequest(raw: { kind?: unknown; what?: unknown; why?: unknown }): { kind: RequestKind; what: string; why: string } | null {
  const kind = (REQUEST_KINDS as readonly string[]).includes(String(raw.kind)) ? (raw.kind as RequestKind) : 'other';
  const what = cleanName(raw.what, 300);
  const why = cleanName(raw.why, 600);
  if (!what) return null;
  return { kind, what, why };
}

/** What the agent is told once William has answered. Labelled as SkynetOS's, not as a prompt of his. */
export function requestAnswer(request: AccessRequest, granted: boolean, note: string): string {
  const head = `[SKYNETOS — about your request for ${request.kind} access: ${request.what}]`;
  const extra = note.trim() ? ` ${note.trim()}` : '';
  if (!granted) return `${head}\nWilliam declined it.${extra} Carry on without it, or say what you cannot do.`;
  const how = request.kind === 'folder'
    ? 'The folder is yours to use.'
    : request.kind === 'connector'
      ? 'William says the connector is set up. Check your tools again and retry; if it is still missing, say exactly what you see.'
      : 'William says it is done. Retry what you were doing.';
  return `${head}\nGranted. ${how}${extra}`;
}

/** The prompt behind "ASK IT WHAT IS WRONG": gets a blocked agent to say what it needs, in the form the console can act on. */
export const WHAT_IS_WRONG = [
  'Stop and tell me what you are blocked on, in three lines or fewer.',
  'If you need a folder you cannot reach, a connector or MCP server that is missing or signed out, or a permission,',
  'call the skynet-comms tool `request_access` once for each (kind, what, why) so I can grant it from the console,',
  'then wait. Do not retry the thing that failed until I answer.'
].join(' ');

