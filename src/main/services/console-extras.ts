import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, promises as fsp, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import {
  MAX_AGENT_MESSAGE,
  MAX_GROUP_POSTS,
  MAX_GROUP_TEXT,
  MAX_GROUPS,
  MAX_UPLOAD_BYTES,
  MAX_OPEN_REQUESTS,
  REQUESTS_PER_HOUR,
  SendWindow,
  normaliseRequest,
  quotePath,
  requestAnswer,
  agentKey,
  agentMessage,
  groupPrompt,
  isUploadId,
  liveCommands,
  normaliseGroup,
  CI_TTL_MS,
  PR_EXTRAS_QUERY,
  PR_LIST_FIELDS,
  RUN_LIST_FIELDS,
  ciTtl,
  parseJobs,
  parsePrExtras,
  parsePrList,
  parseRunList,
  runIsGoing,
  runIsWaiting,
  runsInView,
  withPrEvents,
  type JobRow,
  type PrRow,
  type RunRow,
  safeUploadName,
  splitAgentKey,
  type AccessRequest,
  type AgentCandidate,
  type FolderChange,
  type CiSummary,
  type ConsoleEnv,
  type ConsoleGroup,
  type GroupPost,
  type UploadChunk
} from '@shared/console.js';
import { SENT_NOTE, isHeldNote } from '@shared/agent-rest.js';
import type { ConsoleAgent } from '@shared/agent-state.js';
import { matchAgent, spokenName } from '@shared/console-voice.js';
import { addFeedNote, agentAtRest, agentStatus, agentTurnOver, deliverToAgent, heldForAgent, onAgentTurnEnd, sendToAgent } from './agent-pty.js';
import { agentPrefs, consolePrefs, setAgentFolders, setAgentPrefs, writeConsolePrefs } from './console-prefs.js';
import { agentNode, consoleRoster } from './console-window.js';
import { conversationFile } from './conversations.js';
import { listSessions, sessionForKey, startSession, stopSession } from './session-manager.js';
import { getSettings, normaliseRoot } from './settings.js';
import { which } from './which.js';

/**
 * The console's second slice (docs/12): what the window and a paired device can ask for beyond a
 * terminal. The environment, the PR and CI queue, uploads, group chats, and the door one agent
 * reaches another through. The rules each of these follows are in docs/07 § The console.
 */

/* ───────────────────────────── the environment ───────────────────────────── */

let elevated: boolean | null = null;

/** Ask Windows once whether this process is an administrator's. `net session` succeeds only then. */
export function probeElevation(): void {
  if (process.platform !== 'win32') { elevated = false; return; }
  execFile('net', ['session'], { windowsHide: true, timeout: 8000 }, (error) => {
    elevated = !error;
    console.log(`[console] running ${elevated ? 'ELEVATED: every embedded agent is an administrator' : 'without elevation'}`);
  });
}

export function consoleEnv(): ConsoleEnv {
  return { elevated, host: hostname(), version: app.getVersion(), gh: which('gh.exe') !== null || which('gh') !== null };
}

/* ───────────────────────────── the PR and CI queue ───────────────────────────── */

const ciCache = new Map<string, CiSummary>();
const ciInFlight = new Map<string, Promise<CiSummary>>();
/** owner/name per folder. A folder's remote does not change under us; an empty answer is retried. */
const repoNames = new Map<string, string>();

/**
 * The pull-request half of a read, per folder: re-read at most once a minute (`CI_TTL_MS`) even
 * while a run is going and the run half is re-read every ten seconds. PRs do not move with a run's
 * steps, and three `gh` calls every ten seconds would be most of GitHub's hourly allowance.
 */
interface PrRead { at: number; ok: boolean; err: string; prs: PrRow[]; merged?: PrRow[]; mergedError: string | null }
const prReads = new Map<string, PrRead>();
/** A finished run's jobs do not change. Kept by run AND last update, so a re-run of the same run is read again. */
const finishedJobs = new Map<string, JobRow[]>();
const MAX_FINISHED_JOBS = 60;
/** What a repository's name may be before it goes into an API path or a query variable. */
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function gh(args: string[], cwd: string): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const exe = which('gh.exe') ?? which('gh');
    if (!exe) { resolve({ ok: false, out: '', err: 'THE GITHUB CLI (gh) IS NOT INSTALLED' }); return; }
    execFile(exe, args, { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout), err: String(stderr).trim() || (error?.message ?? '') }));
  });
}

function ciError(err: string): string {
  const e = err.toLowerCase();
  if (e.includes('not a git repository')) return 'NOT A GIT REPOSITORY';
  if (e.includes('no git remotes') || e.includes('none of the git remotes')) return 'NO GITHUB REMOTE';
  // `\bauth\b`, not `auth`: a GraphQL error about a field called `author` is not a sign-in problem.
  if (/\bauth\b|gh auth login|authenticat|bad credentials|http 401|not logged in/.test(e)) return 'GITHUB CLI NOT SIGNED IN — RUN gh auth login ON THE PC';
  if (e.includes('could not resolve') || e.includes('dial tcp') || e.includes('timeout') || e.includes('etimedout')) return 'GITHUB NOT REACHABLE';
  return (err.split('\n')[0] ?? 'GITHUB DID NOT ANSWER').toUpperCase().slice(0, 140);
}

/**
 * Open PRs (`gh pr list`), and in one GraphQL read (`PR_EXTRAS_QUERY`) what `gh pr list` cannot
 * say: when each left draft or went back to it, and the PRs merged in the last two weeks. When that
 * second read fails the open PRs are still shown, dated by when they were opened, and `mergedError`
 * says why the merged ones are missing.
 */
async function readPrs(cwd: string, repo: string): Promise<PrRead> {
  const [owner, name] = repo.split('/');
  const [open, extras] = await Promise.all([
    gh(['pr', 'list', '--state', 'open', '--limit', '20', '--json', PR_LIST_FIELDS], cwd),
    REPO_NAME.test(repo) && owner && name
      // `-f`, never `-F`: a raw string, with none of gh's type guessing or `@file` reading.
      ? gh(['api', 'graphql', '-f', `query=${PR_EXTRAS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`], cwd)
      : Promise.resolve({ ok: false, out: '', err: 'NOT A GITHUB REPOSITORY NAME' })
  ]);
  const extra = extras.ok ? parsePrExtras(extras.out, Date.now()) : null;
  const prs = open.ok ? parsePrList(open.out) : [];
  return {
    at: Date.now(),
    ok: open.ok,
    err: open.err,
    prs: extra ? withPrEvents(prs, extra.events) : prs,
    ...(extra ? { merged: extra.merged } : {}),
    mergedError: extra ? null : ciError(extras.err || 'GITHUB DID NOT SAY WHAT WAS MERGED')
  };
}

/**
 * One run's jobs and their steps (`GET repos/{owner}/{repo}/actions/runs/{id}/jobs`; a self-hosted
 * runner's jobs answer the same). A run still waiting for a runner has no steps to read, so it is
 * not asked; a finished run's jobs are read once.
 */
async function readJobs(cwd: string, repo: string, run: RunRow): Promise<RunRow> {
  if (runIsWaiting(run)) return run;
  const finished = !runIsGoing(run);
  const key = `${repo}#${run.id}@${run.updatedAt}`;
  const kept = finished ? finishedJobs.get(key) : undefined;
  if (kept) return { ...run, jobs: kept };
  const res = await gh(['api', `repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`], cwd);
  if (!res.ok) return { ...run, jobsError: ciError(res.err) };
  const jobs = parseJobs(res.out);
  if (finished) {
    finishedJobs.set(key, jobs);
    if (finishedJobs.size > MAX_FINISHED_JOBS) { const oldest = finishedJobs.keys().next().value; if (oldest !== undefined) finishedJobs.delete(oldest); }
  }
  return { ...run, jobs };
}

async function fetchCi(cwd: string, force: boolean): Promise<CiSummary> {
  const base: CiSummary = { repo: repoNames.get(cwd) ?? null, fetchedAt: Date.now(), error: null, prs: [], runs: [] };
  if (!existsSync(cwd)) return { ...base, error: 'FOLDER NOT ON THIS MACHINE' };
  let repo = base.repo;
  if (!repo) {
    const view = await gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], cwd);
    if (!view.ok || !view.out.trim()) return { ...base, error: ciError(view.err || 'no repository') };
    repo = view.out.trim();
    repoNames.set(cwd, repo);
  }
  const kept = prReads.get(cwd);
  const fresh = kept && !force && Date.now() - kept.at < CI_TTL_MS ? kept : null;
  const [pr, runs] = await Promise.all([
    fresh ? Promise.resolve(fresh) : readPrs(cwd, repo).then((read) => { prReads.set(cwd, read); return read; }),
    gh(['run', 'list', '--limit', '8', '--json', RUN_LIST_FIELDS], cwd)
  ]);
  let rows = runs.ok ? parseRunList(runs.out) : [];
  // The runs on the rail (going, or just finished; at most three) have their jobs read, in parallel.
  if (REPO_NAME.test(repo)) {
    const look = new Set(runsInView(rows, Date.now()).map((r) => r.id));
    rows = await Promise.all(rows.map((r) => (look.has(r.id) ? readJobs(cwd, repo, r) : Promise.resolve(r))));
  }
  return {
    ...base,
    repo,
    fetchedAt: Date.now(),
    error: !pr.ok && !runs.ok ? ciError(pr.err || runs.err) : null,
    prs: pr.ok ? pr.prs : [],
    runs: rows,
    ...(pr.merged ? { merged: pr.merged } : {}),
    mergedError: pr.mergedError
  };
}

/**
 * One agent's pull requests (open, and merged lately) and recent workflow runs (with the jobs and
 * steps of those going or just finished), read with William's own `gh`. Read-only. Cached a minute,
 * ten seconds while a run is going (`ciTtl`).
 */
export function ciFor(agent: ConsoleAgent | undefined, force: boolean): Promise<CiSummary> {
  if (!agent || !agent.cwd || !agent.resolves) {
    return Promise.resolve({ repo: null, fetchedAt: Date.now(), error: agent?.problem ?? 'NO FOLDER', prs: [], runs: [] });
  }
  const cwd = agent.cwd;
  const hit = ciCache.get(cwd);
  if (hit && !force && Date.now() - hit.fetchedAt < ciTtl(hit)) return Promise.resolve(hit);
  const running = ciInFlight.get(cwd);
  if (running) return running;
  const job = fetchCi(cwd, force)
    .catch((err: Error): CiSummary => ({ repo: null, fetchedAt: Date.now(), error: ciError(err.message), prs: [], runs: [] }))
    .then((summary) => { ciCache.set(cwd, summary); ciInFlight.delete(cwd); return summary; });
  ciInFlight.set(cwd, job);
  return job;
}

/* ───────────────────────────── uploads ───────────────────────────── */

interface Incoming { fd: number; path: string; bytes: number; next: number; at: number }
const incoming = new Map<string, Incoming>();

function uploadDir(): string {
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(app.getPath('userData'), 'console-uploads', day);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function abandon(id: string): void {
  const entry = incoming.get(id);
  if (!entry) return;
  try { closeSync(entry.fd); } catch { /* closed */ }
  try { unlinkSync(entry.path); } catch { /* gone */ }
  incoming.delete(id);
}

/**
 * Take one piece of a file a window or a paired device is sending, and answer with the path once
 * the last piece has landed.
 *
 * It writes in exactly one place, `userData/console-uploads/<day>/`, under a name that is only a
 * name (`safeUploadName`), up to 25 MB a file, pieces in order. It never overwrites: a second
 * `shot.png` is `shot-2.png`. Nothing is executed and nothing is opened; the path is handed back
 * to be named in a prompt, where Claude Code reads it like any other file on this disk.
 */
export function receiveUpload(chunk: UploadChunk): { ok: boolean; path?: string; error?: string } {
  if (!chunk || !isUploadId(chunk.id) || typeof chunk.data !== 'string' || !Number.isInteger(chunk.index)) {
    return { ok: false, error: 'NOT AN UPLOAD' };
  }
  // A sender that went away mid-file: its half is removed after ten minutes.
  for (const [id, entry] of incoming) if (Date.now() - entry.at > 10 * 60_000) abandon(id);

  let entry = incoming.get(chunk.id);
  if (!entry) {
    if (chunk.index !== 0) return { ok: false, error: 'UPLOAD OUT OF ORDER — SEND IT AGAIN' };
    if (incoming.size >= 8) return { ok: false, error: 'TOO MANY UPLOADS AT ONCE' };
    try {
      const dir = uploadDir();
      const name = safeUploadName(String(chunk.name ?? ''));
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      let path = join(dir, name);
      for (let n = 2; existsSync(path) && n < 500; n++) path = join(dir, `${stem}-${n}${ext}`);
      // `wx`: fail rather than overwrite, whatever the loop above concluded.
      entry = { fd: openSync(path, 'wx'), path, bytes: 0, next: 0, at: Date.now() };
      incoming.set(chunk.id, entry);
    } catch (err) {
      return { ok: false, error: `COULD NOT SAVE THE FILE — ${(err as Error).message}` };
    }
  }
  if (chunk.index !== entry.next) { abandon(chunk.id); return { ok: false, error: 'UPLOAD OUT OF ORDER — SEND IT AGAIN' }; }
  const bytes = Buffer.from(chunk.data, 'base64');
  if (entry.bytes + bytes.length > MAX_UPLOAD_BYTES) { abandon(chunk.id); return { ok: false, error: 'TOO LARGE — THE LIMIT IS 25 MB A FILE' }; }
  try { writeSync(entry.fd, bytes); } catch (err) { abandon(chunk.id); return { ok: false, error: `COULD NOT SAVE THE FILE — ${(err as Error).message}` }; }
  entry.bytes += bytes.length;
  entry.next += 1;
  entry.at = Date.now();
  if (!chunk.last) return { ok: true };
  try { closeSync(entry.fd); } catch { /* closed */ }
  incoming.delete(chunk.id);
  return { ok: true, path: entry.path.replace(/\\/g, '/') };
}

/* ───────────────────────────── group chats ───────────────────────────── */

const groupPosts = new Map<string, GroupPost[]>();
/** Per group, per member: the last post that member has been told about. */
const heard = new Map<string, Map<string, number>>();
/** One reply a group is waiting on from a session: when the prompt's Enter went in, and whether its absence has been said. */
interface AwaitedReply { groupId: string; since: number; told: boolean }
/** Per session: the groups waiting on its reply. */
const awaiting = new Map<string, AwaitedReply[]>();
const postListeners = new Set<(post: GroupPost) => void>();

/**
 * A name as it goes into a line that is TYPED into a session: one line, printable. A node's name is
 * a string of up to 40 characters by the schema, and a line break in it broke the line that says who
 * a message is from (`[MESSAGE FROM <name> — an agent, not William]`), so the rest of the name read
 * as the message, or as another header (review 4, 2026-11-30).
 */
export function lineName(name: unknown): string {
  const clean = (typeof name === 'string' ? name : '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, 60) || 'AN AGENT';
}

export function onGroupPost(listener: (post: GroupPost) => void): () => void {
  postListeners.add(listener);
  return () => postListeners.delete(listener);
}

function groupFile(id: string): string {
  const dir = join(app.getPath('userData'), 'console-groups');
  mkdirSync(dir, { recursive: true });
  return join(dir, `${id}.jsonl`);
}

function postsOf(groupId: string): GroupPost[] {
  let posts = groupPosts.get(groupId);
  if (posts) return posts;
  posts = [];
  try {
    for (const line of readFileSync(groupFile(groupId), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { posts.push(JSON.parse(line) as GroupPost); } catch { /* a half-written last line */ }
    }
  } catch { /* no file yet */ }
  if (posts.length > MAX_GROUP_POSTS) posts = posts.slice(-MAX_GROUP_POSTS);
  groupPosts.set(groupId, posts);
  return posts;
}

function addPost(groupId: string, from: string, fromName: string, text: string): GroupPost {
  const posts = postsOf(groupId);
  const post: GroupPost = {
    id: (posts[posts.length - 1]?.id ?? 0) + 1,
    groupId, at: Date.now(), from, fromName,
    text: text.length > MAX_GROUP_TEXT ? `${text.slice(0, MAX_GROUP_TEXT - 1)}…` : text
  };
  posts.push(post);
  if (posts.length > MAX_GROUP_POSTS) posts.splice(0, posts.length - MAX_GROUP_POSTS);
  try { appendFileSync(groupFile(groupId), JSON.stringify(post) + '\n', 'utf8'); } catch (err) { console.warn(`[groups] not saved: ${(err as Error).message}`); }
  for (const listener of postListeners) listener(post);
  return post;
}

export function groupFeed(groupId: string): GroupPost[] {
  return consolePrefs().groups.some((g) => g.id === groupId) ? postsOf(groupId) : [];
}

export function saveGroup(raw: unknown): { ok: boolean; error?: string; group?: ConsoleGroup } {
  const input = (raw ?? {}) as Partial<ConsoleGroup>;
  const prefs = consolePrefs();
  const existing = typeof input.id === 'string' ? prefs.groups.find((g) => g.id === input.id) : undefined;
  const group = normaliseGroup({
    id: existing?.id ?? `g-${randomUUID().slice(0, 8)}`,
    name: input.name,
    members: input.members,
    createdAt: existing?.createdAt ?? new Date().toISOString()
  });
  if (!group) return { ok: false, error: 'A GROUP NEEDS A NAME AND AT LEAST TWO AGENTS' };
  const roster = new Set(consoleRoster().map((a) => agentKey(a.boardId, a.nodeId)));
  if (group.members.some((m) => !roster.has(m))) return { ok: false, error: 'ONE OF THOSE AGENTS IS NO LONGER ON THE BOARD' };
  if (!existing && prefs.groups.length >= MAX_GROUPS) return { ok: false, error: `AT MOST ${MAX_GROUPS} GROUPS` };
  const groups = existing ? prefs.groups.map((g) => (g.id === group.id ? group : g)) : [...prefs.groups, group];
  const result = writeConsolePrefs({ ...prefs, groups });
  return result.ok ? { ok: true, group } : { ok: false, error: result.error ?? 'NOT SAVED' };
}

/** Remove a group from the console. Its posts stay on disk in `console-groups/`: nothing is deleted. */
export function removeGroup(groupId: string): { ok: boolean; error?: string } {
  const prefs = consolePrefs();
  if (!prefs.groups.some((g) => g.id === groupId)) return { ok: false, error: 'NO SUCH GROUP' };
  groupPosts.delete(groupId);
  heard.delete(groupId);
  return writeConsolePrefs({ ...prefs, groups: prefs.groups.filter((g) => g.id !== groupId) });
}

function liveEmbedded(agent: ConsoleAgent) {
  return listSessions().find((s) => s.boardId === agent.boardId && s.nodeId === agent.nodeId
    && s.mode === 'embedded' && (s.state === 'running' || s.state === 'starting'));
}

/**
 * William posts to a group: every member gets it as a prompt, with what the others have said
 * since that member last heard from the group. A member that is not running is started with it.
 * Each member's reply is posted back to the group when it lands.
 *
 * A RUNNING member is typed it only AT REST (review 3, 2026-11-30). Mid-turn, it is HELD by the
 * console and typed when that turn ends; a member that is waiting on him is not sent it at all, and
 * the thread says so. Before, it was typed with its Enter into every member whatever it was doing,
 * and into one whose hooks said WORKING while a permission prompt stood on its screen.
 *
 * WHICH TURN IS THE REPLY. The one the prompt starts, and a prompt is only ever typed into a
 * session at rest: so it is the first turn to begin AFTER the Enter. The moment of the Enter is
 * written down (`onDelivered`), not when he pressed send: for a held post those are different
 * moments, and a turn that ends in between is not an answer to something the member has not been
 * shown yet.
 *
 * WHAT THE REPLY SAYS IS READ FROM THE MEMBER'S OWN TRANSCRIPT, NEVER FROM A HOOK (review 4,
 * 2026-11-30; `collectReplies` below). A `Stop` hook carries the turn's last message, and any
 * process of his can post a `Stop` for any session: a forger wrote a member's "reply" into the
 * thread, and the thread was then quoted to the other members inside his next post.
 */
export async function postToGroup(groupId: string, text: unknown): Promise<{ ok: boolean; error?: string; delivered: number }> {
  const group = consolePrefs().groups.find((g) => g.id === groupId);
  if (!group) return { ok: false, error: 'NO SUCH GROUP', delivered: 0 };
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words) return { ok: false, error: 'NOTHING TO SEND', delivered: 0 };
  if (words.length > MAX_GROUP_TEXT) return { ok: false, error: `TOO LONG — THE LIMIT IS ${MAX_GROUP_TEXT} CHARACTERS`, delivered: 0 };

  const roster = consoleRoster();
  const members = group.members
    .map((key) => roster.find((a) => agentKey(a.boardId, a.nodeId) === key))
    .filter((a): a is ConsoleAgent => Boolean(a));
  // Every name that goes into the typed line is one line: a node's name can hold a line break.
  const names = members.map((a) => lineName(a.name));
  const before = postsOf(groupId).slice();
  const mine = addPost(groupId, 'william', 'WILLIAM', words);
  const seen = heard.get(groupId) ?? new Map<string, number>();
  heard.set(groupId, seen);

  let delivered = 0;
  for (const agent of members) {
    const key = agentKey(agent.boardId, agent.nodeId);
    const name = lineName(agent.name);
    const last = seen.get(key) ?? 0;
    const since = before
      .filter((p) => p.id > last && p.from !== key && p.from !== 'william' && p.from !== 'skynet')
      .map((p) => ({ fromName: lineName(p.fromName), text: p.text }));
    const prompt = groupPrompt({ group: lineName(group.name), you: name, members: names, since, text: words });
    try {
      if (!agent.resolves) throw new Error(agent.problem ?? 'its folder is missing');
      const node = agentNode(agent.boardId, agent.nodeId);
      if (!node) throw new Error('no longer on the board');
      const was = liveEmbedded(agent);
      // Its reply is the turn this prompt starts: the first to begin after the Enter (or after the launch).
      const expectReply = (sessionId: string): void => {
        const now = Date.now();
        const list = (awaiting.get(sessionId) ?? []).filter((w) => now - w.since < REPLY_MAX_AGE_MS).slice(-REPLIES_AWAITED + 1);
        list.push({ groupId, since: now, told: false });
        awaiting.set(sessionId, list);
        seen.set(key, mine.id);
      };
      const result = await startSession(agent.boardId, node, {
        embedded: true, deliver: true, prompt,
        onDelivered: () => { if (was) expectReply(was.id); },
        onDropped: (why) => { addPost(groupId, 'skynet', 'SKYNETOS', `${name} DID NOT GET THIS — ${why.toUpperCase()}`); }
      });
      if (!result.ok) throw new Error(result.error);
      if (result.focused && result.note !== SENT_NOTE && !isHeldNote(result.note)) throw new Error('running in its own window, out of reach');
      // Started with it as its opening briefing: its first turn is the reply.
      if (!result.focused) expectReply(result.session.id);
      // Held: the note says what for (mid-turn, something in its prompt box, a background task).
      else if (isHeldNote(result.note)) addPost(groupId, 'skynet', 'SKYNETOS', `${name}: ${String(result.note)}`);
      delivered++;
    } catch (err) {
      addPost(groupId, 'skynet', 'SKYNETOS', `${name} DID NOT GET THIS — ${(err as Error).message.toUpperCase()}`);
    }
  }
  return { ok: delivered > 0, delivered, ...(delivered ? {} : { error: 'NO MEMBER COULD TAKE IT' }) };
}

/* ───────────────────────────── agent to agent ───────────────────────────── */

const sends = new SendWindow();
/** Messages from other agents held for one recipient, at most (the console's own bound is services/agent-queue.ts). */
const MAX_AGENT_MESSAGES_HELD = 5;

function agentBySession(sessionId: string | null | undefined): ConsoleAgent | undefined {
  if (!sessionId) return undefined;
  const session = listSessions().find((s) => s.id === sessionId);
  return session ? consoleRoster().find((a) => a.boardId === session.boardId && a.nodeId === session.nodeId) : undefined;
}

/**
 * WHICH SESSION IS CALLING, through the agents' door (skynet-comms, over the control pipe).
 *
 * The caller presents THIS LAUNCH'S KEY: a random value main minted when it started that session,
 * put in that session's environment and nowhere else, and maps back to the session's row itself
 * (services/session-manager.ts `sessionForKey`). Before (review 4, 2026-11-30) the caller passed a
 * session's row id, which is a name: it is in the roster, in each launch's hook address and in the
 * log, so anything that held the pipe's token (one for the run, in a file under userData) sent a
 * message "from" any agent it chose. The name on the line is now main's, not the caller's.
 *
 * WHAT THAT PROVES, and what it does not. The key is in the session's process environment, and so
 * in every command that session runs: the agent itself can read it, as it should. No file holds it.
 * A process of his that reads another process's memory can still take it; on Windows processes of
 * one user cannot be kept apart. So the line can honestly say "from the session SkynetOS started as
 * <name>, or from something that got at its environment", which is the same account boundary
 * everything else here rests on, and no longer "from whoever read a file".
 */
function callerSession(key: unknown): string | null {
  return typeof key === 'string' && key.length >= 16 && key.length <= 128 ? sessionForKey(key) : null;
}

/**
 * One agent messages another (the skynet-comms tool `agent_send`; docs/07 § The console).
 *
 * The message lands in the recipient's session as a prompt that says, in its first line, that it
 * is from an agent and not from William. At most 3 an hour per recipient, at most 4,000
 * characters, only to a session the console is running, and never as a way to answer a
 * permission prompt: it is typed only into a recipient AT REST (the one rule, with the recipient's
 * own screen: `deliverToAgent`). Otherwise it is held, and typed when the recipient is next at rest.
 * What the sender's hooks say about the recipient has no say in it.
 *
 * `fromSession` is the caller's LAUNCH KEY (`callerSession` above), not a session id: who the
 * message is from is main's to say. The sender's own conversation is told what HAPPENED to the
 * message once that is known (sent, held, or refused and why); it used to read "SENT TO ..." before
 * the delivery had been tried.
 */
export async function agentSend(to: unknown, message: unknown, fromSession: unknown): Promise<{ ok: boolean; error?: string; note?: string }> {
  const senderSession = callerSession(fromSession);
  const sender = agentBySession(senderSession);
  if (!sender || !senderSession) return { ok: false, error: 'ONLY A SESSION STARTED FROM THE SKYNETOS CONSOLE CAN SEND' };
  const text = typeof message === 'string' ? message.trim() : '';
  if (!text) return { ok: false, error: 'NOTHING TO SEND' };
  if (text.length > MAX_AGENT_MESSAGE) return { ok: false, error: `TOO LONG — ${text.length} CHARACTERS, THE LIMIT IS ${MAX_AGENT_MESSAGE}` };

  const roster = consoleRoster();
  const match = matchAgent(String(to ?? ''), roster);
  if (match.kind === 'none') return { ok: false, error: `NO AGENT CALLED "${String(to ?? '').slice(0, 40)}" — CALL agent_roster FOR THE NAMES` };
  if (match.kind === 'many') return { ok: false, error: `WHICH ONE: ${match.agents.map((a) => a.name).join(', ')}` };
  const recipient = roster.find((a) => a.boardId === match.agent.boardId && a.nodeId === match.agent.nodeId);
  if (!recipient) return { ok: false, error: 'THAT AGENT IS NO LONGER ON THE BOARD' };
  if (recipient.boardId === sender.boardId && recipient.nodeId === sender.nodeId) return { ok: false, error: 'THAT IS YOU' };

  // Names as they go into typed lines and notes: one line each.
  const toName = lineName(recipient.name);
  const fromName = lineName(sender.name);
  const session = liveEmbedded(recipient);
  if (!session) return { ok: false, error: `${toName} IS NOT RUNNING IN THE CONSOLE — ASK WILLIAM TO START IT` };
  if (heldForAgent(session.id) >= MAX_AGENT_MESSAGES_HELD) return { ok: false, error: `${toName} ALREADY HAS ${MAX_AGENT_MESSAGES_HELD} MESSAGES WAITING` };
  const key = agentKey(recipient.boardId, recipient.nodeId);
  const now = Date.now();
  if (!sends.take(key, now)) {
    return { ok: false, error: `${toName} HAS HAD ITS 3 MESSAGES THIS HOUR — TRY AGAIN IN ${sends.waitMinutes(key, now)} MIN, OR ASK WILLIAM` };
  }

  const body = agentMessage(fromName, text);
  const said = text.slice(0, 300);
  let held = false;
  const handed = await deliverToAgent(session.id, body, {
    what: `A MESSAGE FROM ${fromName}`,
    // Held, then typed (or not): the sender's conversation hears of that too, when it happens.
    onSent: () => { if (held) addFeedNote(senderSession, `SENT TO ${toName} (IT HAD BEEN HELD): ${said}`); },
    onDropped: (why) => { addFeedNote(senderSession, `NOT DELIVERED TO ${toName} — ${why}: ${said}`); }
  });
  if (!handed.ok) {
    addFeedNote(senderSession, `NOT SENT TO ${toName} — ${handed.error}: ${said}`);
    return { ok: false, error: handed.error };
  }
  if (handed.state === 'sent') {
    addFeedNote(senderSession, `SENT TO ${toName}: ${said}`);
    return { ok: true, note: `DELIVERED TO ${toName}` };
  }
  held = true;
  addFeedNote(senderSession, `HELD FOR ${toName} — IT GETS THIS WHEN IT IS NEXT AT REST: ${said}`);
  return { ok: true, note: `${toName} IS NOT AT REST — IT WILL GET THIS WHEN IT NEXT IS` };
}

/** What an agent may know about the others: names, folders and states. Never terminal contents. */
export function agentRosterForAgents(fromSession: unknown): { name: string; folder: string | null; state: string; you: boolean }[] {
  const me = agentBySession(callerSession(fromSession));
  return consoleRoster().map((a) => {
    const session = liveEmbedded(a);
    return {
      name: a.name,
      folder: a.cwd,
      state: session ? (agentStatus(session.id)?.phase ?? 'starting') : 'not running',
      you: Boolean(me && me.boardId === a.boardId && me.nodeId === a.nodeId)
    };
  });
}

/** The recent posts of the groups this agent is in. A member reads its own groups and no others. */
export function groupReadForAgent(fromSession: unknown): { group: string; posts: { from: string; text: string; at: string }[] }[] {
  const me = agentBySession(callerSession(fromSession));
  if (!me) return [];
  const key = agentKey(me.boardId, me.nodeId);
  return consolePrefs().groups.filter((g) => g.members.includes(key)).map((g) => ({
    group: g.name,
    posts: postsOf(g.id).slice(-12).map((p) => ({ from: p.fromName, text: p.text.slice(0, 1500), at: new Date(p.at).toISOString() }))
  }));
}

/* ───────────────────────────── a member's reply, from its own transcript ───────────────────────────── */

/** Replies awaited from one session, at most; and how long one is waited for. */
const REPLIES_AWAITED = 8;
const REPLY_MAX_AGE_MS = 60 * 60_000;
/** How often, and how many times, the session is looked at again after a hook says its turn ended. */
const REPLY_LOOK_MS = 400;
const REPLY_LOOKS = 150;
/** Looks at a turn that is over by its screen before it is said that its reply could not be read. */
const REPLY_UNREAD_LOOKS = 5;
/** How much of the end of a transcript is read for a reply, bytes. A reply is at its end. */
const REPLY_TAIL_BYTES = 768 * 1024;
/** The prompt's own line is written a moment after the Enter, by another clock reading: this much slack, ms. */
const REPLY_CLOCK_SLACK_MS = 300;

export type TranscriptReply =
  /** The turn the prompt started has a last message with words in it. */
  | { state: 'reply'; text: string }
  /** That turn has messages, and none of them has words. */
  | { state: 'silent' }
  /** The prompt is not in what was read, or nothing has answered it yet. */
  | { state: 'pending' };

/**
 * The reply to the prompt that went in at `since`, out of a transcript's text (JSONL, as Claude Code
 * writes it): the first prompt of his at or after that moment, and the LAST message with words in it
 * before the next prompt. Tool results, subagents' lines and lines that do not parse are passed over.
 * Pure: the text is handed in.
 */
export function replyFromTranscript(jsonl: string, since: number): TranscriptReply {
  interface Line { type?: unknown; timestamp?: unknown; isSidechain?: unknown; isMeta?: unknown; message?: { content?: unknown } }
  const rows: Line[] = [];
  for (const raw of jsonl.split('\n')) {
    if (!raw.trim()) continue;
    try { const row = JSON.parse(raw) as Line; if (row && typeof row === 'object') rows.push(row); } catch { /* a half-written line, or the cut at the start of the tail */ }
  }
  const blocks = (row: Line): { type?: unknown; text?: unknown }[] => {
    const content = row.message?.content;
    if (typeof content === 'string') return [{ type: 'text', text: content }];
    return Array.isArray(content) ? content.filter((b): b is { type?: unknown; text?: unknown } => Boolean(b) && typeof b === 'object') : [];
  };
  const words = (row: Line): string => blocks(row).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join('\n').trim();
  // A prompt: a user line of the conversation itself that is not a tool's answer.
  const isPrompt = (row: Line): boolean => row.type === 'user' && row.isSidechain !== true && row.isMeta !== true
    && blocks(row).length > 0 && !blocks(row).some((b) => b.type === 'tool_result');
  const at = (row: Line): number => (typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN);

  const start = rows.findIndex((row) => isPrompt(row) && at(row) >= since - REPLY_CLOCK_SLACK_MS);
  if (start < 0) return { state: 'pending' };
  let answered = false;
  let last = '';
  for (let i = start + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (isPrompt(row)) break;
    if (row.type !== 'assistant' || row.isSidechain === true) continue;
    answered = true;
    const said = words(row);
    if (said) last = said;
  }
  if (last) return { state: 'reply', text: last };
  return answered ? { state: 'silent' } : { state: 'pending' };
}

/** The end of a session's own transcript, as main finds it from what main itself knows of the session. Null when it cannot be read. */
async function transcriptTail(sessionId: string): Promise<string | null> {
  // The row is main's: the conversation id is the one main put on that launch's command line, and the folder the one it started in.
  const row = listSessions().find((s) => s.id === sessionId);
  if (!row || !row.claudeSessionId) return null;
  let handle: Awaited<ReturnType<typeof fsp.open>> | null = null;
  try {
    const file = conversationFile(row.claudeSessionId, row.cwd);
    if (!file) return null;
    handle = await fsp.open(file, 'r');
    const size = (await handle.stat()).size;
    const from = Math.max(0, size - REPLY_TAIL_BYTES);
    const buffer = Buffer.alloc(size - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    try { await handle?.close(); } catch { /* closed */ }
  }
}

const replyLooks = new Map<string, { timer: NodeJS.Timeout; left: number; unread: number }>();

/**
 * A hook says a session's turn ended. THAT is all a hook is believed about: the reply's words are read
 * from the session's own transcript, and only once its own screen shows the turn is no longer running
 * (`agentTurnOver`). Where the transcript cannot be read, or holds no reply to that prompt, the thread
 * says a hook reported the turn ended and to see the tab, and quotes nothing.
 */
function collectReplies(sessionId: string): void {
  const old = replyLooks.get(sessionId);
  if (old) clearTimeout(old.timer);
  replyLooks.delete(sessionId);
  const state = { left: REPLY_LOOKS, unread: 0 };

  const again = (): void => {
    if (state.left-- <= 0) return;
    const timer = setTimeout(() => { void attempt(); }, REPLY_LOOK_MS);
    timer.unref?.();
    replyLooks.set(sessionId, { timer, left: state.left, unread: state.unread });
  };

  const attempt = async (): Promise<void> => {
    replyLooks.delete(sessionId);
    const now = Date.now();
    const waiting = (awaiting.get(sessionId) ?? []).filter((w) => now - w.since < REPLY_MAX_AGE_MS);
    if (!waiting.length) { awaiting.delete(sessionId); return; }
    awaiting.set(sessionId, waiting);
    // The screen still shows the turn running (or a question, or cannot be read): whatever the hook said, it is not over.
    if (!agentTurnOver(sessionId)) { again(); return; }
    const agent = agentBySession(sessionId);
    if (!agent) { awaiting.delete(sessionId); return; }
    const key = agentKey(agent.boardId, agent.nodeId);
    const name = lineName(agent.name);
    const tail = await transcriptTail(sessionId);
    const left: AwaitedReply[] = [];
    let unread = false;
    for (const w of waiting) {
      const reply: TranscriptReply = tail === null ? { state: 'pending' } : replyFromTranscript(tail, w.since);
      if (reply.state === 'reply' || reply.state === 'silent') {
        const post = addPost(w.groupId, key, name, reply.state === 'reply' ? reply.text : '(finished without a reply)');
        heard.get(w.groupId)?.set(key, post.id);
        continue;
      }
      unread = true;
      // Over by its screen for a while now, and still nothing to read: say what is known, once, and quote nothing.
      if (!w.told && state.unread >= REPLY_UNREAD_LOOKS) {
        w.told = true;
        addPost(w.groupId, 'skynet', 'SKYNETOS', `A HOOK SAYS ${name}'S TURN ENDED; ITS REPLY COULD NOT BE READ FROM ITS TRANSCRIPT — SEE ITS TAB. NOTHING IS QUOTED`);
      }
      left.push(w);
    }
    if (left.length) awaiting.set(sessionId, left); else awaiting.delete(sessionId);
    if (unread) { state.unread++; if (left.some((w) => !w.told)) again(); }
  };

  void attempt();
}

/**
 * Wire the turn-end work: a member's reply into its group. Once. (What is held for a session is the
 * console's queue's to type, in services/agent-pty.ts, which looks at the session again when it fires.)
 */
export function wireConsoleExtras(): void {
  onAgentTurnEnd(({ sessionId }) => {
    if (awaiting.get(sessionId)?.length) collectReplies(sessionId);
  });
}

/* ───────────────────────────── an agent asks for access ───────────────────────────── */

const requests: AccessRequest[] = [];
const requestWindow = new SendWindow(REQUESTS_PER_HOUR);
const requestListeners = new Set<(list: AccessRequest[]) => void>();

export function onRequests(listener: (list: AccessRequest[]) => void): () => void {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}

/** The requests still waiting on William, oldest first. */
export function openRequests(): AccessRequest[] {
  return requests.filter((r) => r.state === 'open');
}

function pushRequests(): void {
  const list = openRequests();
  for (const listener of requestListeners) listener(list);
}

/** Send a session something as soon as it is at rest: now, or when it next is (the console's queue). */
function deliverAtRest(sessionId: string, text: string): void {
  void deliverToAgent(sessionId, text, { what: 'THE ANSWER TO ITS REQUEST' }).then((handed) => {
    if (!handed.ok) console.warn(`[console] the answer to a request was not delivered: ${handed.error}`);
  });
}

/**
 * Close an agent's session and open it again on the same conversation, optionally holding a
 * prompt. This is how a new folder (or model, or kit) reaches a running agent.
 *
 * Tried first, 2026-11-28, and withdrawn: typing Claude Code's `/add-dir` into the live session.
 * It opens a trust dialog that defaults to "No, leave it out" and raises no hook, so the tab read
 * WORKING for ever and everything typed after it went into the dialog. A restart carries the
 * folder in on the command line (`--add-dir`), where SkynetOS has already checked it and William
 * has already said yes, and the conversation resumes where it was.
 */
export async function restartAgent(boardId: string, nodeId: string, prompt?: string): Promise<{ ok: boolean; error?: string }> {
  const live = (): boolean => listSessions().some((s) => s.boardId === boardId && s.nodeId === nodeId && (s.state === 'running' || s.state === 'starting'));
  for (const s of listSessions()) {
    if (s.boardId === boardId && s.nodeId === nodeId && (s.state === 'running' || s.state === 'starting')) stopSession(s.id);
  }
  // The old process has to be gone before a new one resumes its conversation: two writers lose messages.
  for (let i = 0; i < 40 && live(); i++) await new Promise((r) => setTimeout(r, 250));
  if (live()) return { ok: false, error: 'THE OLD SESSION DID NOT CLOSE' };
  await new Promise((r) => setTimeout(r, 600));
  const node = agentNode(boardId, nodeId);
  if (!node) return { ok: false, error: 'THAT AGENT IS NO LONGER ON THE BOARD' };
  try {
    const result = await startSession(boardId, node, { embedded: true, ...(prompt ? { prompt } : {}) });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * An agent says what it lacks (skynet-comms `request_access`). Nothing is granted here: the request
 * is put on its tab for William, who grants a folder with a press or sets a connector up with his
 * own hands. At most six an hour per agent; the same request twice is one request.
 */
export function agentRequest(kind: unknown, what: unknown, why: unknown, fromSession: unknown): { ok: boolean; error?: string; note?: string } {
  // Whose request it is, is main's to say: the caller presents its launch key (`callerSession`).
  const sessionId = callerSession(fromSession) ?? '';
  const agent = agentBySession(sessionId);
  if (!agent || !sessionId) return { ok: false, error: 'ONLY A SESSION STARTED FROM THE SKYNETOS CONSOLE CAN ASK' };
  const clean = normaliseRequest({ kind, what, why });
  if (!clean) return { ok: false, error: 'SAY WHAT YOU NEED: kind (folder, connector, permission, other), what, why' };
  const key = agentKey(agent.boardId, agent.nodeId);
  const same = requests.find((r) => r.state === 'open' && r.agentKey === key && r.kind === clean.kind && r.what.toLowerCase() === clean.what.toLowerCase());
  if (same) return { ok: true, note: 'ALREADY ASKED — WILLIAM HAS NOT ANSWERED YET. WAIT; DO NOT RETRY.' };
  if (openRequests().length >= MAX_OPEN_REQUESTS) return { ok: false, error: 'TOO MANY REQUESTS ARE ALREADY WAITING ON WILLIAM' };
  if (!requestWindow.take(key, Date.now())) return { ok: false, error: `YOU HAVE ASKED ${REQUESTS_PER_HOUR} TIMES THIS HOUR — TELL WILLIAM IN YOUR REPLY INSTEAD` };
  requests.push({ id: `r-${randomUUID().slice(0, 8)}`, at: Date.now(), agentKey: key, agentName: agent.name, sessionId, state: 'open', ...clean });
  if (requests.length > 200) requests.splice(0, requests.length - 200);
  addFeedNote(sessionId, `ASKED WILLIAM FOR ${clean.kind.toUpperCase()} ACCESS — ${clean.what}`);
  pushRequests();
  return { ok: true, note: 'WILLIAM HAS BEEN ASKED. END YOUR TURN AND WAIT: YOU WILL BE TOLD WHEN HE ANSWERS.' };
}

/**
 * William answers a request. Granting a folder really grants it: it joins this machine's extra
 * folders for that agent and is added to the running session. Granting anything else records that
 * he has done it by hand. Either way the agent is told, in a message that says it is SkynetOS's.
 */
export function answerRequest(id: unknown, grant: unknown, note: unknown): { ok: boolean; error?: string } {
  const request = requests.find((r) => r.id === id && r.state === 'open');
  if (!request) return { ok: false, error: 'THAT REQUEST IS NO LONGER OPEN' };
  const granted = grant === true;
  const words = typeof note === 'string' ? note.slice(0, 400) : '';
  let restartNow = false;
  void restartNow;
  if (granted && request.kind === 'folder') {
    const where = splitAgentKey(request.agentKey);
    if (!where) return { ok: false, error: 'THAT AGENT IS NO LONGER ON THE BOARD' };
    const folder = request.what.replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/\/+$/, '');
    const before = agentPrefs(where.boardId, where.nodeId).addDirs ?? [];
    const has = before.some((d) => d.toLowerCase() === folder.toLowerCase());
    if (!has) {
      const saved = setAgentFolders(where.boardId, where.nodeId, { addDirs: [...before, folder] });
      if (!saved.ok) return { ok: false, error: saved.error ?? 'THE FOLDER WAS NOT ADDED' };
    }
    // At rest: restart it now with the folder attached, holding the answer. Mid-turn: do not
    // pull the floor from under it; it is told, and RESTART is one press in FOLDERS · FIX.
    restartNow = agentAtRest(request.sessionId).rest;
    if (restartNow) {
      request.state = 'granted';
      const answer = requestAnswer(request, true, ['You were restarted with it attached.', words].filter(Boolean).join(' '));
      void restartAgent(where.boardId, where.nodeId, answer).then((r) => { if (!r.ok) console.warn(`[console] restart after a grant failed: ${r.error}`); });
      pushRequests();
      return { ok: true };
    }
  }
  request.state = granted ? 'granted' : 'declined';
  addFeedNote(request.sessionId, `${granted ? 'GRANTED' : 'DECLINED'} — ${request.kind.toUpperCase()}: ${request.what}`);
  const how = granted && request.kind === 'folder' ? 'It takes effect when you are next restarted; tell William if you need it now.' : '';
  deliverAtRest(request.sessionId, requestAnswer(request, granted, [how, words].filter(Boolean).join(' ')));
  pushRequests();
  return { ok: true };
}

/** Set an agent's folders from the console, and add any new extra folder to its running session. */
export function setFoldersFor(boardId: string, nodeId: string, change: FolderChange): { ok: boolean; error?: string; restart: boolean } {
  const result = setAgentFolders(boardId, nodeId, change);
  if (!result.ok) return { ok: false, error: result.error ?? 'NOT SAVED', restart: false };
  const session = listSessions().find((s) => s.boardId === boardId && s.nodeId === nodeId && s.mode === 'embedded' && s.state === 'running');
  // Folders are given to Claude Code when it starts: a running session has them after RESTART.
  return { ok: true, restart: Boolean(session) && (change.cwd !== undefined || result.added.length > 0) };
}

/* ───────────────────────────── model, effort, the main agent ───────────────────────────── */

/** Save a choice and, where there is a command for it, change the running session to match. */
export function chooseForAgent(boardId: string, nodeId: string, patch: unknown): { ok: boolean; error?: string; live: boolean } {
  const result = setAgentPrefs(boardId, nodeId, patch);
  if (!result.ok) return { ok: false, error: result.error ?? 'NOT SAVED', live: false };
  const p = (patch ?? {}) as { model?: unknown; effort?: unknown };
  const commands = liveCommands({
    ...(typeof p.model === 'string' ? { model: result.prefs.model } : {}),
    ...(typeof p.effort === 'string' ? { effort: result.prefs.effort } : {})
  });
  if (!commands.length) return { ok: true, live: false };
  const session = listSessions().find((s) => s.boardId === boardId && s.nodeId === nodeId && s.mode === 'embedded' && s.state === 'running');
  // A slash command typed into a turn in flight would be queued as a prompt. Only at rest, by the one rule.
  if (!session || !agentAtRest(session.id).rest) return { ok: true, live: false };
  // Each is typed only if the session is still at rest when its own moment comes; `sendToAgent` then looks twice more.
  commands.forEach((command, i) => setTimeout(() => { if (agentAtRest(session.id).rest) void sendToAgent(session.id, command); }, i * 1500));
  return { ok: true, live: true };
}

export function setMainAgent(boardId: string, nodeId: string): { ok: boolean; error?: string } {
  const key = agentKey(boardId, nodeId);
  if (!consoleRoster().some((a) => agentKey(a.boardId, a.nodeId) === key)) return { ok: false, error: 'NO SUCH AGENT' };
  return writeConsolePrefs({ ...consolePrefs(), main: key });
}

/* ───────────────────────────── adding an agent ───────────────────────────── */

/** Folders directly under a dev root that are not an agent's folder yet. Repositories first. */
export function agentCandidates(): AgentCandidate[] {
  const taken = new Set(consoleRoster().map((a) => (a.cwd ? normaliseRoot(a.cwd).toLowerCase() : '')));
  const out: AgentCandidate[] = [];
  for (const root of getSettings().devRoots) {
    let entries: string[];
    try { entries = readdirSync(root); } catch { continue; }
    for (const name of entries) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const path = join(root, name).replace(/\\/g, '/');
      try { if (!statSync(path).isDirectory()) continue; } catch { continue; }
      if (taken.has(normaliseRoot(path).toLowerCase())) continue;
      out.push({ name, path, git: existsSync(join(path, '.git')) });
    }
  }
  return out.sort((a, b) => Number(b.git) - Number(a.git) || a.name.localeCompare(b.name)).slice(0, 200);
}

/** True when `path` is one of the candidates above: the only folders the console may bind an agent to. */
export function isCandidate(path: string): boolean {
  const wanted = normaliseRoot(path).toLowerCase();
  return agentCandidates().some((c) => normaliseRoot(c.path).toLowerCase() === wanted);
}

export { spokenName, splitAgentKey };
