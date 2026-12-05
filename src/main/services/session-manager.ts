import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve as resolvePath } from 'node:path';
import { briefingModeOf, buildBriefing, claudeArgs } from './launch-args.js';
import { confirmThemed } from './confirm-window.js';
import { SENT_NOTE, TASK_HOLD, heldNote } from '@shared/agent-rest.js';
import { NOTE_NOT_DELIVERED, agentsToReopen, launchModeFor, launchRoute, type OpenAgent } from '@shared/launch-route.js';
import type { BoardNode, LaunchMode } from '@shared/types.js';
import type { SessionInfo, SessionStartResult } from '@shared/ipc.js';
import { primeStepsFor } from '@shared/prime-steps.js';
import {
  claudeSessionIdsForNode,
  endSession,
  insertSession,
  isProcessAlive,
  liveSessions,
  recordEvent,
  setSessionPid
} from './db.js';
import { resolveMcpConfigs } from './mcp-config.js';
import { launchModelNow } from './model-availability.js';
import { awaySessionModel } from './activity.js';
import { conversationExists } from './conversations.js';
import { mailForBriefing } from './mailbox.js';
import { standingOrdersForBriefing } from './face-brief.js';
import { boardWindow } from './main-window.js';
import { refuseDialogWhenRemote } from './remote-context.js';
import { auditLaunchNode } from './drive-audit.js';
import { obsidianBriefing } from './obsidian.js';
import { pickHandsNode } from '@shared/face-brief.js';
import { openTerminal, readLivePid, stagePrompt } from './terminal.js';
import { deliverToAgent, embeddedAvailable, forgetAgent, isEmbeddedLive, killAgent, startAgentPty } from './agent-pty.js';
import { agentPrefs, commsConfig, loadoutArgs, withMachineFolders } from './console-prefs.js';
import { controlFile } from './control-server.js';
import { agentKey, applyChoice } from '@shared/console.js';
import { resolveNodeTarget } from './target-resolver.js';
import { getSettings, trustedRoots, normaliseRoot } from './settings.js';
import { loadBoard } from './board-store.js';

/**
 * Launching real Claude Code sessions, and tracking the ones that are alive.
 *
 * The whole project stands or falls on this: clicking a chip has to open a terminal in the right
 * repo, on *that node's own conversation*, not a fresh one and not nothing at all.
 *
 * The mechanics live next door and are tested on their own — ./launch-args.ts decides what the
 * command says, ./launch-script.ts writes the script that runs, ./terminal.ts opens the window
 * and proves it opened, ./conversations.ts answers whether a conversation is real. This module
 * is the policy in between: confirmation dialogs, the database rows, and reconciling what the OS
 * is actually running against what we think it is.
 */

interface Tracked {
  info: SessionInfo;
  /** The pid file the staged script maintains. Liveness comes from here, not from a child handle. */
  pidFile?: string;
  /**
   * An embedded session (services/agent-pty.ts): SkynetOS holds the terminal, so its exit is an
   * event and the sweep leaves it alone.
   */
  embedded?: boolean;
}

const tracked = new Map<string, Tracked>();

/**
 * Each embedded launch's own KEY, and the session row it was minted for (review 4, 2026-11-30).
 *
 * The comms tools a session calls (tools/skynet-comms-mcp.mjs, over the control pipe) have to say
 * which session is calling. They used to send the session's row id, which is a name anybody can
 * read, so whoever held the pipe's token could send a message "from" any agent. Now each launch is
 * given a random key in its environment, held here and in no file, and the caller presents that:
 * main looks the row up itself (`sessionForKey`). The key is forgotten when its process goes.
 */
const launchKeys = new Map<string, string>();

/** The row id of the live session this launch key was minted for; null for anything else. */
export function sessionForKey(key: unknown): string | null {
  if (typeof key !== 'string' || !key) return null;
  const rowId = launchKeys.get(key);
  if (!rowId) return null;
  const state = tracked.get(rowId)?.info.state;
  return state === 'running' || state === 'starting' ? rowId : null;
}

export type SessionListener = (sessions: SessionInfo[]) => void;
const listeners = new Set<SessionListener>();

export function onSessionsChanged(listener: SessionListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  const list = listSessions();
  for (const listener of listeners) listener(list);
}

export function listSessions(): SessionInfo[] {
  return [...tracked.values()]
    .map((t) => t.info)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function sessionForNode(boardId: string, nodeId: string): SessionInfo | undefined {
  return [...tracked.values()]
    .map((t) => t.info)
    .find((s) => s.boardId === boardId && s.nodeId === nodeId && (s.state === 'running' || s.state === 'starting'));
}

/** Windows spelling, so everything downstream compares like with like. */
function win(path: string): string {
  return path.replace(/\//g, '\\');
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function underTrustedRoot(path: string): boolean {
  const normalised = normaliseRoot(path);
  return trustedRoots().some((root) => normalised === root || normalised.startsWith(`${root}/`));
}

/**
 * Resolve the extra directories a chip has been granted, and drop the ones that are not real.
 *
 * A granted directory that does not exist is not an error worth refusing a launch over — the
 * repo may simply not be cloned on this machine yet — but it must not be passed to `--add-dir`
 * either, because Claude Code rejects the whole invocation over one bad path. So it is dropped,
 * and the caller says so. Prime directive 1: show it broken, do not pretend.
 */
export interface ResolvedAddDirs {
  granted: string[];
  missing: string[];
  /** Granted directories that fall outside every dev root — docs/07 wants these confirmed. */
  untrusted: string[];
}

export function resolveAddDirs(node: BoardNode): ResolvedAddDirs {
  const granted: string[] = [];
  const missing: string[] = [];
  const untrusted: string[] = [];
  for (const raw of node.addDirs ?? []) {
    const path = win(raw.trim());
    if (!path) continue;
    if (!isAbsolute(path) || !existsSync(path) || !isDirectory(path)) { missing.push(path); continue; }
    granted.push(path);
    if (!underTrustedRoot(path)) untrusted.push(path);
  }
  return { granted, missing, untrusted };
}

/**
 * What this session reads before it does anything.
 *
 * Derived from what the node already declares, so binding a chip to a persona file is the same
 * act as telling it to read one. Every entry is checked against the disk here rather than in the
 * prompt, so the briefing can state what is missing instead of sending the agent after it.
 */
export function resolveReading(node: BoardNode, cwd: string): { reading: string[]; missing: string[] } {
  const declared = node.readOnLaunch ?? [
    'CLAUDE.md',
    ...(node.persona ? [node.persona] : []),
    ...(node.codexRef ? [node.codexRef] : [])
  ];

  const reading: string[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();

  for (const raw of declared) {
    const rel = raw.trim().replace(/\\/g, '/');
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const abs = isAbsolute(rel) ? win(rel) : join(cwd, win(rel));
    // Never let a board file reach outside its own repo by way of `..` — docs/07 §Path policy.
    if (!resolvePath(abs).toLowerCase().startsWith(resolvePath(cwd).toLowerCase())) { missing.push(rel); continue; }
    if (existsSync(abs)) reading.push(rel);
    else missing.push(rel);
  }
  return { reading, missing };
}

/**
 * Start (or focus) a session for an `agent.code` node.
 *
 * docs/03: "If a session already exists, focus it instead of spawning a second one." Two Claude
 * Code processes in the same repo on the same conversation is a genuinely bad outcome — they
 * would fight over the same session file — so this refuses rather than racing.
 */
export async function startSession(
  boardId: string,
  node: BoardNode,
  /**
   * `prompt` is the task this session should open already holding.
   *
   * William: "I could ask jarvis prime to fix a mod I'm working on, and it initiates the claude
   * code window in the correct repo and feeds it a tailored prompt to do the task, opening the
   * window right here on my desktop."
   *
   * It is appended to the briefing and staged to the same prompt FILE the briefing uses. It never
   * goes on the command line: a task can contain quotes, newlines and paths with spaces, and the
   * command line is the one place where that becomes a quoting bug with a shell on the other end.
   * See services/launch-script.ts — the command line carries file paths and nothing else.
   */
  options: {
    fresh?: boolean;
    prompt?: string;
    /**
     * Open it in a terminal SkynetOS owns (the console, docs/12) whatever the node's `launch` says.
     * The node's own mode is how a click on the BOARD opens it; the console always embeds.
     */
    embedded?: boolean;
    /**
     * With `prompt`, and a session already running embedded: send the task into it instead of
     * refusing. Only the console's own start asks for this; an agent's `session:start` does not.
     */
    deliver?: boolean;
    /**
     * With `deliver`, when the running session is not at rest. `hold` (the default): a session that
     * is mid-turn keeps the task and is typed it when it is next at rest. `refuse`: nothing is typed
     * and nothing is kept, and the answer says why (a spoken sentence is not one to send later).
     */
    whenBusy?: 'hold' | 'refuse';
    /** With `deliver`: Enter was pressed on the task, now or after it was held. */
    onDelivered?: () => void;
    /** With `deliver`: the task was held and will not be delivered, and why. */
    onDropped?: (why: string) => void;
  } = {}
): Promise<SessionStartResult> {
  // A drive audit is a chip rooted at a drive, launched by the same machinery. See drive-audit.ts.
  if (node.kind === 'agent.audit') node = auditLaunchNode(node);
  if (node.kind !== 'agent.code') {
    return { ok: false, error: `${node.kind} IS NOT A CLAUDE CODE AGENT` };
  }
  // Every launch that would have opened a Windows Terminal window opens in the console when the
  // console can run here, and one agent has one session (packages/shared/launch-route.ts, 2026-12-05).
  const canEmbed = embeddedAvailable().ok;
  const toConsole = launchModeFor(node.launch, options.embedded === true, canEmbed) === 'embedded';
  // A console launch runs where William put this agent ON THIS MACHINE, when that is not where
  // the board says (docs/12 § Folders).
  if (toConsole) node = withMachineFolders(boardId, node);

  const existing = sessionForNode(boardId, node.id);
  const route = launchRoute({
    nodeLaunch: node.launch,
    embedded: options.embedded === true,
    embeddedAvailable: canEmbed,
    hasPrompt: Boolean(options.prompt?.trim()),
    deliver: options.deliver === true,
    running: !existing ? 'none' : existing.mode === 'embedded' ? 'console' : 'window'
  });
  // `route.do === 'deliver'` already means `options.deliver`; the guard is kept whole as test/workbench-seam.test.ts pins it.
  if (route.do === 'deliver' && existing && options.deliver && options.prompt?.trim() && isEmbeddedLive(existing.id)) {
    /*
     * An embedded session CAN be handed a task: its input is ours to write to (docs/12). But only AT
     * REST, by the one rule (packages/shared/agent-rest.ts), which `deliverToAgent` asks with the
     * session's phase AND its screen, at the moment anything is typed. Mid-turn the task is HELD and
     * typed when the turn ends, never typed into the turn: a permission prompt can open under the
     * Enter (review 3, 2026-11-30). It is held too while its prompt box holds something of his, and
     * while its hooks say something is still running behind its last turn (review 4). WAITING for an
     * answer, failed, or not readable: refused in words, nothing typed, nothing kept. This file
     * types nothing itself.
     */
    const handed = await deliverToAgent(existing.id, options.prompt, {
      what: 'A TASK',
      hold: options.whenBusy === 'refuse' ? [] : TASK_HOLD,
      ...(options.onDelivered ? { onSent: options.onDelivered } : {}),
      ...(options.onDropped ? { onDropped: options.onDropped } : {})
    });
    if (!handed.ok) return { ok: false, error: handed.error };
    // Held: the note says what for (`heldNote`; every one begins "HELD FOR THE RUNNING SESSION").
    return { ok: true, session: existing, focused: true, note: handed.state === 'sent' ? SENT_NOTE : heldNote(handed.why) };
  }
  if (existing && route.do !== 'launch') {
    /*
     * Running already, and nothing new starts: not even for `fresh`, which chooses the conversation
     * a NEW session opens and never licensed a second one beside a running one (2026-12-05: the
     * secretary opened twice). A popout's terminal has no channel in from here, and a caller that
     * may not hand a task over does not get one typed; either way it is said, never dropped quietly.
     */
    return { ok: true, session: existing, focused: true, note: route.do === 'already' ? route.note : NOTE_NOT_DELIVERED };
  }

  const target = resolveNodeTarget(node);
  if (target.state !== 'ok' && target.state !== 'outside-dev-root') {
    return { ok: false, error: target.detail ?? 'WORKING DIRECTORY DID NOT RESOLVE' };
  }
  const cwd = target.resolved ? win(target.resolved) : null;
  if (!cwd) return { ok: false, error: 'WORKING DIRECTORY DID NOT RESOLVE' };

  const mode: LaunchMode = route.do === 'launch' ? route.mode : launchModeFor(node.launch, options.embedded === true, canEmbed);

  if (mode === 'embedded') {
    // Built 2026-11-28 (services/agent-pty.ts). Said plainly when this machine cannot do it,
    // rather than opening a popout in its place.
    const available = embeddedAvailable();
    if (!available.ok) return { ok: false, error: available.reason ?? 'EMBEDDED TERMINAL UNAVAILABLE' };
  }
  if (mode === 'headless') {
    return { ok: false, error: 'HEADLESS SESSIONS ARRIVE WITH THE SUPERVISION LOOP — SET LAUNCH TO POPOUT' };
  }

  const label = `${node.designator ? node.designator + ' — ' : ''}${node.name}`;

  // docs/07: outside a dev root means confirm on EVERY activation. A session is the most
  // consequential thing a click can do, so this is not cached.
  if (target.state === 'outside-dev-root') {
    const approved = await confirm(
      'Launch a session outside your dev roots?',
      label,
      `${cwd}\n\nNot under any configured dev root (${getSettings().devRoots.join(', ')}) or your user profile.`
    );
    if (!approved) return { ok: false, error: 'CANCELLED' };
  }

  const addDirs = resolveAddDirs(node);
  if (addDirs.untrusted.length) {
    // A granted directory is a second working directory with the same powers. It gets the same
    // question the working directory itself gets.
    const approved = await confirm(
      'Grant this agent directories outside your dev roots?',
      label,
      `${addDirs.untrusted.join('\n')}\n\nThe agent will be able to read and write these exactly as if they were part of ${cwd}.`
    );
    if (!approved) return { ok: false, error: 'CANCELLED' };
  }

  if (mode === 'popout-elevated') {
    // docs/07: elevation is opt-in per node, and SkynetOS itself never runs elevated — it asks
    // Windows to launch an elevated child, which is a UAC prompt every single time.
    const approved = await confirm(
      'Launch this session ELEVATED?',
      label,
      `${cwd}\n\nWindows will show a UAC prompt. An elevated agent can change anything on this machine.\nSkynetOS itself stays non-elevated.`
    );
    if (!approved) return { ok: false, error: 'CANCELLED' };
  }

  /*
   * Pick the conversation to resume: the newest recorded id that is actually on disk.
   *
   * Walking the list rather than taking the newest is what recovers a chip whose last launch
   * failed. The id was recorded before the spawn (so a crash cannot orphan a conversation), which
   * means a failure leaves a phantom at the top of the list with the real history underneath it.
   * See conversations.ts for how that went unnoticed for two sessions.
   */
  let storedSessionId: string | null = null;
  let phantomCount = 0;
  if (!options.fresh && node.resume !== false) {
    for (const id of claudeSessionIdsForNode(boardId, node.id)) {
      if (conversationExists(id, cwd)) { storedSessionId = id; break; }
      phantomCount++;
    }
  }

  const invocation = claudeArgs({
    node,
    storedSessionId,
    storedIsReal: storedSessionId !== null,
    fresh: options.fresh ?? false,
    addDirs: addDirs.granted,
    // "skynet" becomes the generated config that points Claude Code at tools/skynet-mcp.mjs, so
    // this session can read and change the board it was launched from. See services/mcp-config.ts.
    mcpConfigs: resolveMcpConfigs(node.mcpServers),
    // Fable while it is available, Opus while it is out. Decided now, per launch: a terminal that
    // is already open keeps the model it started with, because nothing can reach into it.
    // During an away run, the sessions it starts open on the away model: low-resource by design.
    launchModel: node.model ? null : (awaySessionModel() ?? launchModelNow())
  });

  const { reading, missing } = resolveReading(node, cwd);
  const boardName = boardNameFor(boardId);
  const briefing = buildBriefing({
    node,
    boardName,
    cwd,
    reading,
    missing: [...missing, ...addDirs.missing.map((d) => `${d} (granted directory, not on disk)`)],
    addDirs: addDirs.granted,
    fresh: !invocation.resumed
  });

  /*
   * The last mile of the mailbox, with the Face's standing orders above it.
   *
   * Unread post for the Hands is appended to the briefing, so a session opens already holding it
   * rather than being asked to remember to check a directory. A mailbox nobody checks is a drawer.
   * Only for agents that get a briefing at all — a chip with `briefing: 'none'` asked for silence.
   *
   * Standing orders go between the two, and only to the Hands. The Face: "mail is a queue and a
   * plan is a state." They are what is still true rather than what has happened since, so they
   * come after who-you-are and before the news, labelled as standing so a session does not act on
   * them as a fresh request. They are addressed to every future Hands session, not to every agent
   * on the board.
   */
  const load = briefing ? loadBoard(boardId) : null;
  const isHands = !!load && load.ok && pickHandsNode(load.board.nodes)?.id === node.id;
  const standing = isHands ? standingOrdersForBriefing() : null;
  const mail = briefing ? mailForBriefing() : null;
  /*
   * Obsidian knowledge, built in. William: "any agentic or node otherwise compatible with obsidian
   * should have that knowledge profile built-in." An agent tagged `obsidian`, or bound inside a
   * vault, opens holding codex/personas/obsidian.md, right after who-and-where it is.
   */
  const obsidian = briefing ? obsidianBriefing(node) : null;
  const withMail = briefing
    ? [briefing, obsidian, standing, mail].filter((part): part is string => Boolean(part)).join('\n\n---\n\n')
    : briefing;

  /*
   * The task goes LAST, after the briefing and after the post.
   *
   * Order is the whole point: the briefing says where you are and what you are looking at, the
   * mail says what has happened since, and the task says what to do about it. A task that arrived
   * before its context would be read first and acted on without any.
   *
   * It is also labelled with who asked. A session that cannot tell "William typed this" from
   * "another agent decided this" cannot apply judgement about which it is, and docs/07 is built
   * on that difference.
   */
  const task = options.prompt?.trim();
  const fullBriefing = task
    ? `${withMail ?? ''}\n\n---\n\n## YOUR TASK\n\n${task}\n`
    : withMail;

  const rowId = randomUUID();
  /*
   * One set of staged files per chip, unless the chip already has a live session. Then this launch
   * (a fresh session, a summons, a PROMPT → NODE build) gets files of its own. Sharing them meant
   * the new launch deleted the running session's pid file and overwrote its script, so the old
   * session looked dead and the new one was waited for on a file two shells were fighting over.
   */
  const key = existing ? `${boardId}.${node.id}.${rowId.slice(0, 8)}` : `${boardId}.${node.id}`;
  const promptFile = fullBriefing ? stagePrompt(key, fullBriefing) : undefined;

  const startedAt = new Date().toISOString();

  // Recorded BEFORE the launch. If the machine dies mid-launch the conversation id is still on
  // disk; the resume walk above is what makes an unproven id harmless rather than poisonous.
  insertSession({
    id: rowId,
    node_id: node.id,
    board_id: boardId,
    kind: mode,
    cwd,
    claude_session_id: invocation.sessionId,
    pid: null,
    started_at: startedAt
  });

  const info: SessionInfo = {
    id: rowId,
    boardId,
    nodeId: node.id,
    nodeName: node.name,
    designator: node.designator ?? null,
    mode,
    cwd,
    claudeSessionId: invocation.sessionId,
    pid: null,
    startedAt,
    state: 'starting',
    resumed: invocation.resumed
  };
  tracked.set(rowId, { info });
  // Pushed before the await: the dock shows STARTING while the terminal is coming up, and an
  // elevated launch sitting on a UAC prompt looks like what it is instead of like a hang.
  notify();

  const primeSteps = mode === 'embedded' ? [] : primeStepsFor(node.prelaunch);

  /*
   * An embedded launch carries what William chose in the console (docs/12): this agent's model and
   * effort over the node's or the availability rule's, its loadout (knowledge packs, the skills
   * plugin, connectors), and the comms server every console session gets. A popout launch is
   * unchanged: it is the board's, and the board's rules have not moved.
   */
  let embeddedArgs: string[] = invocation.args;
  let extraArgs: string[] = [];
  if (mode === 'embedded') {
    const prefs = agentPrefs(boardId, node.id);
    embeddedArgs = applyChoice(invocation.args, prefs);
    const kit = loadoutArgs(key, prefs, cwd);
    extraArgs = [...kit.args];
    const comms = commsConfig();
    if (comms) extraArgs.push('--mcp-config', comms);
    if (kit.skipped.length) console.warn(`[loadout] ${node.name}: skipped ${kit.skipped.join(', ')} (files missing)`);
    if (node.prelaunch === undefined || node.prelaunch.includes('git-fetch')) backgroundFetch(cwd);
  }

  const result = mode === 'embedded'
    ? await startEmbedded(rowId, key, cwd, embeddedArgs, promptFile, boardId, node, extraArgs)
    : await openTerminal({
    key,
    cwd,
    elevated: mode === 'popout-elevated',
    spec: {
      title: `SkynetOS — ${label}`,
      banner: [
        cwd,
        `board ${boardName}  ·  ${invocation.resumed ? `resuming conversation ${invocation.sessionId.slice(0, 8)}` : 'new conversation'}`,
        ...(addDirs.granted.length ? [`granted: ${addDirs.granted.join('  ')}`] : [])
      ],
      prime: primeSteps,
      ...(promptFile ? { claude: { args: invocation.args, promptFile } } : { claude: { args: invocation.args } })
    }
  });

  if (!result.ok) {
    const entry = tracked.get(rowId);
    if (entry) { entry.info.state = 'error'; entry.info.error = result.error ?? 'LAUNCH FAILED'; }
    endSession(rowId, null, result.error ?? 'launch failed');
    recordEvent(boardId, node.id, 'session.failed', 2, { error: result.error });
    // Kept in the dock briefly so a failure is readable rather than a toast that has already gone.
    setTimeout(() => { tracked.delete(rowId); notify(); }, 30_000);
    notify();
    return { ok: false, error: result.error ?? 'LAUNCH FAILED' };
  }

  const entry = tracked.get(rowId);
  // An embedded session that died while starting has already been marked by its exit handler.
  if (entry && entry.info.state === 'starting') {
    entry.info.state = 'running';
    entry.info.pid = result.pid;
    if (result.pidFile) entry.pidFile = result.pidFile;
    if (mode === 'embedded') entry.embedded = true;
  }
  setSessionPid(rowId, result.pid);
  recordEvent(boardId, node.id, 'session.start', 2, { mode, resumed: invocation.resumed });
  notify();

  const notes: string[] = [];
  notes.push(invocation.resumed
    ? `RESUMED CONVERSATION ${invocation.sessionId.slice(0, 8)}`
    : `NEW CONVERSATION ${invocation.sessionId.slice(0, 8)}`);
  if (invocation.recoveredFrom) {
    notes.push(`PREVIOUS CONVERSATION ${invocation.recoveredFrom.slice(0, 8)} NO LONGER EXISTS — STARTED OVER`);
  } else if (phantomCount > 0) {
    notes.push(`SKIPPED ${phantomCount} DEAD CONVERSATION ID${phantomCount === 1 ? '' : 'S'}`);
  }
  if (primeSteps.length) notes.push(`PRIMING: ${primeSteps.map((s) => s.id).join(', ')}`);

  return {
    ok: true,
    session: tracked.get(rowId)?.info ?? info,
    focused: false,
    note: notes.join(' · ')
  };
}

/**
 * Stop a session.
 *
 * The pid is the SHELL the staged script runs in, not a launcher stub, so `taskkill /T` really
 * does take the session and its child `claude` with it — which is what "Kill" has to mean.
 */
export function stopSession(sessionId: string): { ok: boolean; error?: string } {
  const entry = tracked.get(sessionId);
  if (!entry) return { ok: false, error: 'NO SUCH SESSION' };

  if (entry.embedded) {
    // The exit handler in startEmbedded does the bookkeeping when the process actually goes.
    if (!killAgent(sessionId)) { entry.info.state = 'exited'; endSession(sessionId, null, 'no process'); notify(); }
    else recordEvent(entry.info.boardId, entry.info.nodeId, 'session.stop', 1);
    return { ok: true };
  }

  const pid = entry.info.pid;
  if (pid === null) {
    entry.info.state = 'exited';
    endSession(sessionId, null, 'no pid');
    notify();
    return { ok: true };
  }

  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
    entry.info.state = 'exited';
    endSession(sessionId, null, 'stopped by user');
    recordEvent(entry.info.boardId, entry.info.nodeId, 'session.stop', 1);
    notify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Drop sessions whose shell has gone.
 *
 * There is no child-process `exit` event to rely on any more, and there never really was: the
 * process SkynetOS spawns is a launcher that exits within a second of a successful launch. The
 * pid file the staged script maintains is the actual signal, and this is the only thing that
 * moves a session out of `running`.
 */
export function sweepSessions(): void {
  let changed = false;
  for (const [id, entry] of tracked) {
    if (entry.info.state !== 'running' || entry.embedded) continue;
    const alive = entry.pidFile
      ? readLivePid(entry.pidFile) !== null
      : entry.info.pid !== null && isProcessAlive(entry.info.pid);
    if (!alive) {
      entry.info.state = 'exited';
      endSession(id, null, 'shell closed');
      recordEvent(entry.info.boardId, entry.info.nodeId, 'session.exit', 1);
      // Held briefly so a session that dies on startup is visible rather than vanishing.
      setTimeout(() => { tracked.delete(id); notify(); }, 30_000);
      changed = true;
    }
  }
  if (changed) notify();
}

/**
 * The console sessions the database still had open at start: they were running when the last
 * SkynetOS closed (or crashed), and `reopenAfterRestart` reopens them. Newest first.
 */
let openWhenLastClosed: OpenAgent[] = [];

/** Re-adopt sessions the database says are live and whose processes really are. */
export function restoreSessions(): number {
  let restored = 0;
  openWhenLastClosed = [];
  for (const row of liveSessions()) {
    // An embedded session lived inside the SkynetOS that started it and went with it. A pid that
    // happens to be alive now belongs to something else. It is reopened (resumed) once the console is up.
    if (row.kind === 'embedded') {
      endSession(row.id, null, 'SkynetOS closed');
      openWhenLastClosed.push({ boardId: row.board_id, nodeId: row.node_id });
      continue;
    }
    if (row.pid === null || !isProcessAlive(row.pid)) continue;
    tracked.set(row.id, {
      info: {
        id: row.id,
        boardId: row.board_id,
        nodeId: row.node_id,
        nodeName: row.node_id,
        designator: null,
        mode: row.kind as LaunchMode,
        cwd: row.cwd,
        claudeSessionId: row.claude_session_id,
        pid: row.pid,
        startedAt: row.started_at,
        state: 'running',
        resumed: true
      }
    });
    restored++;
  }
  if (restored) console.log(`[sessions] re-adopted ${restored} still-running session(s)`);
  return restored;
}

/**
 * At close, before the console's terminals go: which agents were open in it. Written to `file`
 * (in the app's data folder) so the next start reopens them even when their exit handlers ran during
 * the close and the database calls them closed. Names only: a board id and a node id each.
 */
export function noteOpenAtClose(file: string): void {
  const open = [...tracked.values()]
    .map((t) => t.info)
    .filter((s) => s.mode === 'embedded' && (s.state === 'running' || s.state === 'starting'))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((s) => ({ boardId: s.boardId, nodeId: s.nodeId }));
  try {
    if (open.length) writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), open }, null, 2), 'utf8');
    else if (existsSync(file)) rmSync(file, { force: true });
  } catch (err) {
    console.warn('[sessions] could not note the agents open at close:', (err as Error).message);
  }
}

/**
 * At start, once the console is up: reopen every agent that was open in it when SkynetOS last
 * closed, RESUMING its conversation in its tab (William, 2026-12-05: they "should reattach themselves
 * to skynetOS console on restart of the program"). One at a time, so a question one of them asks
 * (a folder outside the dev roots) is asked alone. An agent no longer on the board, or already
 * running, is skipped. The file is read once and removed. Returns one line per agent, for the log.
 */
export async function reopenAfterRestart(file: string): Promise<string[]> {
  let fromFile: unknown = null;
  try {
    if (existsSync(file)) {
      fromFile = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      rmSync(file, { force: true });
    }
  } catch (err) {
    console.warn('[sessions] the list of agents open at the last close could not be read:', (err as Error).message);
  }
  const wanted = agentsToReopen(fromFile, openWhenLastClosed);
  openWhenLastClosed = [];
  const said: string[] = [];
  for (const { boardId, nodeId } of wanted) {
    const load = loadBoard(boardId);
    const node = load.ok ? load.board.nodes.find((n) => n.id === nodeId) : undefined;
    if (!node || node.kind !== 'agent.code') { said.push(`${boardId}/${nodeId}: no longer an agent on the board`); continue; }
    if (sessionForNode(boardId, nodeId)) { said.push(`${node.name}: already running`); continue; }
    try {
      const result = await startSession(boardId, node, { embedded: true });
      said.push(result.ok ? `${node.name}: reopened${result.session.resumed ? ', resuming its conversation' : ''}` : `${node.name}: not reopened — ${result.error}`);
    } catch (err) {
      said.push(`${node.name}: not reopened — ${(err as Error).message}`);
    }
  }
  return said;
}

/**
 * Start an embedded session and wire its exit back into the tracked list.
 *
 * Shaped like `openTerminal`'s result so the caller's success and failure paths are the same for
 * both kinds of terminal. There is no pid file: the process is a child of this one.
 */
async function startEmbedded(
  rowId: string,
  key: string,
  cwd: string,
  args: readonly string[],
  promptFile: string | undefined,
  boardId: string,
  node: BoardNode,
  extraArgs: readonly string[]
): Promise<{ ok: true; pid: number; pidFile?: string } | { ok: false; error?: string }> {
  const nodeId = node.id;
  /*
   * THIS LAUNCH'S KEY (see `launchKeys`). It goes in `SKYNET_SESSION_ID`, the one variable the comms
   * tools read and send back with each call (tools/skynet-comms-mcp.mjs), so that file needs no
   * change: what it sends is now a key only this session was given, where it used to be the row id,
   * which is a name. Minted per launch, never written to a file, forgotten when the process goes.
   */
  const launchKey = randomBytes(24).toString('base64url');
  launchKeys.set(launchKey, rowId);
  const forgetKey = (): void => { launchKeys.delete(launchKey); };
  const started = await startAgentPty({
    sessionId: rowId,
    key,
    cwd,
    args,
    extraArgs,
    // Who this session is, for the comms tools: its launch key (above), and two names.
    // And WHICH SkynetOS started it: the comms and board servers it spawns read this to find the
    // pipe of this copy, not whichever copy last wrote the default control file.
    env: {
      SKYNET_SESSION_ID: launchKey,
      SKYNET_AGENT_KEY: agentKey(boardId, nodeId),
      SKYNET_AGENT_NAME: node.name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim(),
      SKYNET_CONTROL_FILE: controlFile()
    },
    ...(promptFile ? { promptFile } : {}),
    onExit: (code) => {
      forgetKey();
      const entry = tracked.get(rowId);
      if (!entry || entry.info.state === 'exited' || entry.info.state === 'error') return;
      entry.info.state = 'exited';
      entry.info.exitCode = code;
      endSession(rowId, code, code === 0 || code === null ? 'closed' : `exit code ${code}`);
      recordEvent(boardId, nodeId, 'session.exit', 1);
      // Kept a while so the tab can still be read: what it last said is why it closed.
      setTimeout(() => { tracked.delete(rowId); forgetAgent(rowId); notify(); }, 10 * 60_000).unref?.();
      notify();
    }
  });
  // It never started: there is no session for the key to name.
  if (!started.ok) forgetKey();
  return started;
}

/**
 * `git fetch`, beside an embedded launch rather than before it.
 *
 * A popout runs its prelaunch steps in its own shell, where William watches them. An embedded
 * session has no shell in front of Claude Code, so the one step that matters (knowing what the
 * remote has) runs here, quietly, bounded, and never holds the launch up. A folder that is not a
 * repository, or a machine with no network, fails in silence: the agent's own `git status` says so.
 */
function backgroundFetch(cwd: string): void {
  try {
    const child = spawn('git', ['fetch', '--quiet', '--all', '--prune'], { cwd, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 30_000);
    child.on('exit', () => clearTimeout(timer));
    child.on('error', () => clearTimeout(timer));
  } catch { /* git is not installed: nothing to fetch with */ }
}

/** The room's display name, for the briefing's first line. Falls back to the id. */
function boardNameFor(boardId: string): string {
  const load = loadBoard(boardId);
  return load.ok ? (load.board.engraving ?? load.board.name) : boardId;
}

/** True when this node's briefing would be sent on the next launch. For the inspector. */
export function briefingActive(node: BoardNode): boolean {
  return briefingModeOf(node) !== 'none';
}

async function confirm(title: string, message: string, detail: string): Promise<boolean> {
  refuseDialogWhenRemote(`"${title}"`);
  const win_ = boardWindow();
  // SkynetOS's own window since 2026-09-26 (services/confirm-window.ts): same refusal default.
  const { response } = await confirmThemed(win_ ?? null, {
    kind: 'launch',
    buttons: ['Launch', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title,
    message,
    detail
  });
  return response === 0;
}
