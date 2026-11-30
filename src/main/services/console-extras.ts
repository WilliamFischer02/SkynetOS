import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs';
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
  parsePrList,
  parseRunList,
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
import type { ConsoleAgent } from '@shared/agent-state.js';
import { matchAgent, spokenName } from '@shared/console-voice.js';
import { addFeedNote, agentStatus, onAgentTurnEnd, sendToAgent } from './agent-pty.js';
import { agentPrefs, consolePrefs, setAgentFolders, setAgentPrefs, writeConsolePrefs } from './console-prefs.js';
import { agentNode, consoleRoster } from './console-window.js';
import { listSessions, startSession, stopSession } from './session-manager.js';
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

const CI_TTL_MS = 60_000;
const ciCache = new Map<string, CiSummary>();
const ciInFlight = new Map<string, Promise<CiSummary>>();
/** owner/name per folder. A folder's remote does not change under us; an empty answer is retried. */
const repoNames = new Map<string, string>();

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
  if (e.includes('auth') || e.includes('gh auth login')) return 'GITHUB CLI NOT SIGNED IN — RUN gh auth login ON THE PC';
  if (e.includes('could not resolve') || e.includes('dial tcp') || e.includes('timeout') || e.includes('etimedout')) return 'GITHUB NOT REACHABLE';
  return (err.split('\n')[0] ?? 'GITHUB DID NOT ANSWER').toUpperCase().slice(0, 140);
}

async function fetchCi(cwd: string): Promise<CiSummary> {
  const base: CiSummary = { repo: repoNames.get(cwd) ?? null, fetchedAt: Date.now(), error: null, prs: [], runs: [] };
  if (!existsSync(cwd)) return { ...base, error: 'FOLDER NOT ON THIS MACHINE' };
  if (!base.repo) {
    const view = await gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], cwd);
    if (!view.ok || !view.out.trim()) return { ...base, error: ciError(view.err || 'no repository') };
    base.repo = view.out.trim();
    repoNames.set(cwd, base.repo);
  }
  const [prs, runs] = await Promise.all([
    gh(['pr', 'list', '--state', 'open', '--limit', '20', '--json', 'number,title,headRefName,url,isDraft,author,updatedAt,reviewDecision,statusCheckRollup'], cwd),
    gh(['run', 'list', '--limit', '8', '--json', 'databaseId,workflowName,displayTitle,headBranch,url,status,conclusion,createdAt'], cwd)
  ]);
  return {
    ...base,
    fetchedAt: Date.now(),
    error: !prs.ok && !runs.ok ? ciError(prs.err || runs.err) : null,
    prs: prs.ok ? parsePrList(prs.out) : [],
    runs: runs.ok ? parseRunList(runs.out) : []
  };
}

/** One agent's open pull requests and recent workflow runs, read with William's own `gh`. Read-only. */
export function ciFor(agent: ConsoleAgent | undefined, force: boolean): Promise<CiSummary> {
  if (!agent || !agent.cwd || !agent.resolves) {
    return Promise.resolve({ repo: null, fetchedAt: Date.now(), error: agent?.problem ?? 'NO FOLDER', prs: [], runs: [] });
  }
  const cwd = agent.cwd;
  const hit = ciCache.get(cwd);
  if (hit && !force && Date.now() - hit.fetchedAt < CI_TTL_MS) return Promise.resolve(hit);
  const running = ciInFlight.get(cwd);
  if (running) return running;
  const job = fetchCi(cwd)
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
/** Per session: the groups waiting on its reply, and the turn count at which the reply is due. */
const awaiting = new Map<string, { groupId: string; dueTurn: number }[]>();
const postListeners = new Set<(post: GroupPost) => void>();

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
 * Each member's reply (its next finished turn) is posted back to the group when it lands.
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
  const names = members.map((a) => a.name);
  const before = postsOf(groupId).slice();
  const mine = addPost(groupId, 'william', 'WILLIAM', words);
  const seen = heard.get(groupId) ?? new Map<string, number>();
  heard.set(groupId, seen);

  let delivered = 0;
  for (const agent of members) {
    const key = agentKey(agent.boardId, agent.nodeId);
    const last = seen.get(key) ?? 0;
    const since = before.filter((p) => p.id > last && p.from !== key && p.from !== 'william' && p.from !== 'skynet');
    const prompt = groupPrompt({ group: group.name, you: agent.name, members: names, since, text: words });
    try {
      if (!agent.resolves) throw new Error(agent.problem ?? 'its folder is missing');
      const node = agentNode(agent.boardId, agent.nodeId);
      if (!node) throw new Error('no longer on the board');
      const was = liveEmbedded(agent);
      const phaseBefore = was ? agentStatus(was.id) : null;
      const result = await startSession(agent.boardId, node, { embedded: true, deliver: true, prompt });
      if (!result.ok) throw new Error(result.error);
      if (result.focused && result.note !== 'SENT TO THE RUNNING SESSION') throw new Error('running in its own window, out of reach');
      // Its reply is the turn this prompt starts: the next to finish, or the one after if it was mid-turn.
      const turns = phaseBefore?.turns ?? 0;
      const midTurn = phaseBefore?.phase === 'working' || phaseBefore?.phase === 'needs-input';
      const list = awaiting.get(result.session.id) ?? [];
      list.push({ groupId, dueTurn: turns + (midTurn ? 2 : 1) });
      awaiting.set(result.session.id, list);
      seen.set(key, mine.id);
      delivered++;
    } catch (err) {
      addPost(groupId, 'skynet', 'SKYNETOS', `${agent.name} DID NOT GET THIS — ${(err as Error).message.toUpperCase()}`);
    }
  }
  return { ok: delivered > 0, delivered, ...(delivered ? {} : { error: 'NO MEMBER COULD TAKE IT' }) };
}

/* ───────────────────────────── agent to agent ───────────────────────────── */

const sends = new SendWindow();
/** Messages for a session that was mid-turn when they arrived. Delivered when the turn ends. */
const queued = new Map<string, string[]>();

function agentBySession(sessionId: string | undefined): ConsoleAgent | undefined {
  if (!sessionId) return undefined;
  const session = listSessions().find((s) => s.id === sessionId);
  return session ? consoleRoster().find((a) => a.boardId === session.boardId && a.nodeId === session.nodeId) : undefined;
}

/**
 * One agent messages another (the skynet-comms tool `agent_send`; docs/07 § The console).
 *
 * The message lands in the recipient's session as a prompt that says, in its first line, that it
 * is from an agent and not from William. At most 3 an hour per recipient, at most 4,000
 * characters, only to a session the console is running, and never as a way to answer a
 * permission prompt: a session waiting on William is not sent anything until he has answered.
 */
export function agentSend(to: unknown, message: unknown, fromSession: unknown): { ok: boolean; error?: string; note?: string } {
  const sender = agentBySession(typeof fromSession === 'string' ? fromSession : undefined);
  if (!sender) return { ok: false, error: 'ONLY A SESSION STARTED FROM THE SKYNETOS CONSOLE CAN SEND' };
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

  const session = liveEmbedded(recipient);
  if (!session) return { ok: false, error: `${recipient.name} IS NOT RUNNING IN THE CONSOLE — ASK WILLIAM TO START IT` };
  const key = agentKey(recipient.boardId, recipient.nodeId);
  const now = Date.now();
  if (!sends.take(key, now)) {
    return { ok: false, error: `${recipient.name} HAS HAD ITS 3 MESSAGES THIS HOUR — TRY AGAIN IN ${sends.waitMinutes(key, now)} MIN, OR ASK WILLIAM` };
  }

  const body = agentMessage(sender.name, text);
  const senderSession = typeof fromSession === 'string' ? fromSession : '';
  addFeedNote(senderSession, `SENT TO ${recipient.name}: ${text.slice(0, 300)}`);
  const phase = agentStatus(session.id)?.phase;
  if (phase === 'idle' || phase === 'done') {
    const sent = sendToAgent(session.id, body);
    return sent.ok ? { ok: true, note: `DELIVERED TO ${recipient.name}` } : { ok: false, error: sent.error ?? 'NOT DELIVERED' };
  }
  const list = queued.get(session.id) ?? [];
  if (list.length >= 5) return { ok: false, error: `${recipient.name} ALREADY HAS 5 MESSAGES WAITING` };
  list.push(body);
  queued.set(session.id, list);
  return { ok: true, note: `${recipient.name} IS BUSY — IT WILL GET THIS WHEN ITS TURN ENDS` };
}

/** What an agent may know about the others: names, folders and states. Never terminal contents. */
export function agentRosterForAgents(fromSession: unknown): { name: string; folder: string | null; state: string; you: boolean }[] {
  const me = agentBySession(typeof fromSession === 'string' ? fromSession : undefined);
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
  const me = agentBySession(typeof fromSession === 'string' ? fromSession : undefined);
  if (!me) return [];
  const key = agentKey(me.boardId, me.nodeId);
  return consolePrefs().groups.filter((g) => g.members.includes(key)).map((g) => ({
    group: g.name,
    posts: postsOf(g.id).slice(-12).map((p) => ({ from: p.fromName, text: p.text.slice(0, 1500), at: new Date(p.at).toISOString() }))
  }));
}

/** Wire the turn-end work: a member's reply into its group, and the next queued message in. Once. */
export function wireConsoleExtras(): void {
  onAgentTurnEnd(({ sessionId, text }) => {
    const turns = agentStatus(sessionId)?.turns ?? 0;
    const waiting = awaiting.get(sessionId);
    if (waiting?.length) {
      const due = waiting.filter((w) => turns >= w.dueTurn);
      const agent = agentBySession(sessionId);
      for (const w of due) {
        if (agent) {
          const key = agentKey(agent.boardId, agent.nodeId);
          const post = addPost(w.groupId, key, agent.name, text.trim() || '(finished without a reply)');
          heard.get(w.groupId)?.set(key, post.id);
        }
      }
      const rest = waiting.filter((w) => turns < w.dueTurn);
      if (rest.length) awaiting.set(sessionId, rest); else awaiting.delete(sessionId);
    }
    const list = queued.get(sessionId);
    if (list?.length) {
      const next = list.shift()!;
      if (!list.length) queued.delete(sessionId);
      // A moment for the prompt to come back before the paste.
      setTimeout(() => { sendToAgent(sessionId, next); }, 800);
    }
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

/** Send a session something as soon as it is at rest: now, or when its turn ends. */
function deliverAtRest(sessionId: string, text: string): boolean {
  const phase = agentStatus(sessionId)?.phase;
  if (!phase || phase === 'ended') return false;
  if (phase === 'idle' || phase === 'done') return sendToAgent(sessionId, text).ok;
  const list = queued.get(sessionId) ?? [];
  list.push(text);
  queued.set(sessionId, list);
  return true;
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
  const sessionId = typeof fromSession === 'string' ? fromSession : '';
  const agent = agentBySession(sessionId);
  if (!agent) return { ok: false, error: 'ONLY A SESSION STARTED FROM THE SKYNETOS CONSOLE CAN ASK' };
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
    const phase = agentStatus(request.sessionId)?.phase;
    restartNow = phase === 'idle' || phase === 'done';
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
  const phase = session ? agentStatus(session.id)?.phase : null;
  // A slash command typed into a turn in flight would be queued as a prompt. Only at rest.
  if (!session || (phase !== 'idle' && phase !== 'done')) return { ok: true, live: false };
  commands.forEach((command, i) => setTimeout(() => { sendToAgent(session.id, command); }, i * 1500));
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
