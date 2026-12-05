import { BrowserWindow, screen, shell } from 'electron';
import { join } from 'node:path';
import type { ConsoleAgent } from '@shared/agent-state.js';
import type { EventName } from '@shared/ipc.js';
import type { BoardNode } from '@shared/types.js';
import { listBoards, loadBoard } from './board-store.js';
import { resolveNodeTarget } from './target-resolver.js';
import { onAgentData, onAgentFeed, onAgentStatus, startStaleWatch } from './agent-pty.js';
import { onConsolePrefs } from './console-prefs.js';
import { remoteBroadcast } from './remote.js';
import { smokeNode, smokeRosterEntries } from './console-smoke.js';
import { agentKey } from '@shared/console.js';
import { pickHandsNode } from '@shared/face-brief.js';
import { agentPrefs, consolePrefs, stacksFor, withMachineFolders } from './console-prefs.js';
import { agentStatusLine, consoleReport, spokenName, type AgentLine, type ConsoleOp } from '@shared/console-voice.js';
import { agentStatus } from './agent-pty.js';
import { findNode } from './board-store.js';
import { listSessions, startSession, stopSession } from './session-manager.js';
import { atRest, tellRefusal } from '@shared/agent-rest.js';
import { workbenchAgents } from './workbench-agents.js';

/**
 * The console window: what opens when SkynetOS starts (docs/12-CONSOLE.md).
 *
 * William, 2026-11-28: "the SkynetOS board itself is less valuable and [I] want it to no longer be
 * the main window that opens when launching SkynetOS, and instead I want Jarvis Voice … along with
 * the interface I'm describing here to be the primary interface."
 *
 * The same renderer bundle as the board, at `#console` (src/renderer/main.tsx), with the same
 * preload. The board window still exists, hidden until asked for: it is the one place a spoken
 * sentence is turned into an action (docs/11 "the board window still decides"), so closing it
 * would take JARVIS's hands with it.
 */

let consoleWin: BrowserWindow | null = null;

export function consoleWindow(): BrowserWindow | undefined {
  return consoleWin && !consoleWin.isDestroyed() ? consoleWin : undefined;
}

export function isConsoleSender(sender: Electron.WebContents): boolean {
  return consoleWindow()?.webContents === sender;
}

const isDev = !!process.env['ELECTRON_RENDERER_URL'];

export function createConsoleWindow(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1500, Math.max(960, Math.round(area.width * 0.8)));
  const height = Math.min(980, Math.max(640, Math.round(area.height * 0.86)));
  const win = new BrowserWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#04090F', // the hologram's near-black, so the first paint is already the console
    title: 'SkynetOS',
    autoHideMenuBar: true,
    webPreferences: {
      // docs/07: the same four hard requirements as every window with the bridge.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(__dirname, '../preload/index.cjs')
    }
  });

  /*
   * The OS display scale is cancelled, as the board and the hologram cancel it (index.ts
   * `neutralizeDisplayScaling`): one CSS pixel is one device pixel, so the pixel font and every
   * one-pixel rule in the chrome land on whole pixels at 125% and 150%. The page gets the scale in
   * its hash and sizes itself: a whole-number chrome scale, and the true scale for terminal text.
   */
  const cancelScale = (): number => {
    const scale = screen.getDisplayNearestPoint(win.getBounds()).scaleFactor || 1;
    win.webContents.setZoomFactor(1 / scale);
    return scale;
  };
  win.once('ready-to-show', () => { cancelScale(); win.show(); });
  win.on('moved', () => { cancelScale(); });

  win.webContents.on('will-navigate', (event, url) => {
    const devServer = process.env['ELECTRON_RENDERER_URL'];
    if (isDev && devServer && url.startsWith(devServer)) return;
    event.preventDefault();
    console.warn(`[security] blocked in-window navigation to ${url}`);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const devServer = process.env['ELECTRON_RENDERER_URL'];
  const scale = screen.getPrimaryDisplay().scaleFactor || 1;
  const hash = `console?ui=${Math.max(1, Math.round(scale + 0.25))}&sf=${scale}`;
  if (isDev && devServer) void win.loadURL(`${devServer}#${hash}`);
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash });

  consoleWin = win;
  win.on('closed', () => { if (consoleWin === win) consoleWin = null; });
  return win;
}

export function showConsole(): void {
  const win = consoleWindow();
  if (!win) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
}

/** Show the console with one agent's tab in front. False when this run has no console window. */
export function showAgentInConsole(boardId: string, nodeId: string): boolean {
  const win = consoleWindow();
  if (!win) return false;
  showConsole();
  win.webContents.send('console:focus', { boardId, nodeId });
  return true;
}

/** Send one event to the console window and to every paired device. */
export function toConsole(event: EventName, payload: unknown): void {
  const win = consoleWindow();
  if (win) win.webContents.send(event, payload);
  remoteBroadcast(event, payload);
}

/** Session status and terminal output, pushed as they happen. Called once, at startup. */
export function wireConsoleEvents(): void {
  onAgentStatus((statuses) => toConsole('console:status', statuses));
  onAgentData((chunk) => toConsole('console:data', chunk));
  onAgentFeed((item) => toConsole('console:feed', item));
  onConsolePrefs((prefs) => toConsole('console:prefs', prefs));
  startStaleWatch();
}

/**
 * Every agent the console can show: each `agent.code` node on each board.
 *
 * Read from the board files on every call (they are small, and an agent added on the board must
 * appear without a restart). A board that does not load contributes nothing and is logged; a node
 * whose directory does not resolve is listed, marked, with the resolver's reason. Prime directive
 * 1: show it broken.
 */
export function consoleRoster(): ConsoleAgent[] {
  const agents: ConsoleAgent[] = [];
  /*
   * The main agent: the one William chose, else the root board's Hands node (JARVIS Prime). Exactly
   * one agent is main whenever that node exists; a choice that names an agent no longer on any
   * board falls back to the Hands rather than leaving the console with no main conversation.
   */
  const chosenMain = consolePrefs().main;
  let handsKey: string | null = null;
  for (const boardId of listBoards()) {
    const load = loadBoard(boardId);
    if (!load.ok) { console.warn(`[console] board "${boardId}" did not load: ${load.error}`); continue; }
    const boardName = load.board.engraving ?? load.board.name;
    if (boardId === 'root') {
      const hands = pickHandsNode(load.board.nodes);
      if (hands) handsKey = agentKey('root', hands.id);
    }
    for (const node of load.board.nodes) {
      if (node.kind !== 'agent.code') continue;
      // As this machine runs it: the folder William set here, if he did (console-prefs.ts).
      const local = withMachineFolders(boardId, node);
      const target = resolveNodeTarget(local);
      const mine = agentPrefs(boardId, node.id);
      const resolves = target.state === 'ok' || target.state === 'outside-dev-root';
      agents.push({
        boardId,
        boardName,
        nodeId: node.id,
        name: node.name,
        designator: node.designator ?? null,
        cwd: target.resolved ?? (typeof local.cwd === 'string' ? local.cwd : null),
        resolves,
        problem: resolves ? null : (target.detail ?? 'WORKING DIRECTORY DID NOT RESOLVE'),
        provisional: node.provisional === true,
        main: false,
        model: agentPrefs(boardId, node.id).model,
        effort: agentPrefs(boardId, node.id).effort,
        stacks: stacksFor(target.resolved ?? null),
        boardCwd: typeof node.cwd === 'string' ? node.cwd : null,
        moved: Boolean(mine.cwd),
        extraDirs: mine.addDirs ?? [],
        outsideRoots: target.state === 'outside-dev-root'
      });
    }
  }
  const mainKey = chosenMain && agents.some((a) => agentKey(a.boardId, a.nodeId) === chosenMain) ? chosenMain : handsKey;
  for (const agent of agents) agent.main = agentKey(agent.boardId, agent.nodeId) === mainKey;
  // A console smoke run adds its probe (services/console-smoke.ts); nothing else ever does.
  agents.push(...smokeRosterEntries());
  return agents;
}

/** The board node behind a roster row. Undefined when it has left the board since the roster was read. */
export function agentNode(boardId: string, nodeId: string): BoardNode | undefined {
  const probe = smokeNode(boardId, nodeId);
  if (probe) return probe;
  const load = loadBoard(boardId);
  return load.ok ? findNode(load.board, nodeId) : undefined;
}

/* ───────────────────────────── the console by voice ───────────────────────────── */

function liveSessionFor(agent: ConsoleAgent) {
  return listSessions().find((s) => s.boardId === agent.boardId && s.nodeId === agent.nodeId
    && (s.state === 'running' || s.state === 'starting'));
}

function lineFor(agent: ConsoleAgent): AgentLine {
  const session = liveSessionFor(agent);
  if (!session) return { name: agent.name, phase: null, detail: null, lastMessage: null };
  if (session.mode !== 'embedded') return { name: agent.name, phase: 'external', detail: null, lastMessage: null };
  const status = agentStatus(session.id);
  return {
    name: agent.name,
    phase: status?.phase ?? 'starting',
    detail: status?.detail ?? null,
    lastMessage: status?.lastMessage ?? null
  };
}

/** The Workbench's agents report on a session, when that service is running: the second witness that it is waiting. */
function orbStateOf(sessionId: string, claudeSessionId: string | null): ReturnType<NonNullable<ReturnType<typeof workbenchAgents>>['orbState']> {
  try {
    const agents = workbenchAgents();
    if (!agents) return null;
    return agents.orbState(sessionId) ?? (claudeSessionId ? agents.orbState(claudeSessionId) : null);
  } catch {
    return null;
  }
}

/**
 * Carry out a spoken console command and word the answer (packages/shared/console-voice.ts).
 *
 * Reached only from the board window, as William (ipc.ts). It can show a tab, say what an agent is
 * doing, start or stop one, and hand one a prompt: what the console's own buttons do, and nothing
 * the buttons cannot. It never answers a permission prompt: "yes" said to a microphone is not a
 * hand on that dialog, here as everywhere else in the voice path (docs/07 § JARVIS Voice). And since
 * 2026-11-30 a "tell" cannot answer one by accident either: it is typed only into a session at rest.
 */
export async function runConsoleVoice(op: ConsoleOp): Promise<{ ok: boolean; say: string }> {
  const roster = consoleRoster();
  if (op.type === 'open') { showConsole(); return { ok: true, say: 'The console.' }; }
  if (op.type === 'report') return { ok: true, say: consoleReport(roster.map(lineFor)) };

  const agent = roster.find((a) => a.boardId === op.boardId && a.nodeId === op.nodeId);
  if (!agent) return { ok: false, say: 'That agent is no longer on the board.' };
  const name = spokenName(agent.name);

  if (op.type === 'status') return { ok: true, say: agentStatusLine(lineFor(agent)) };

  if (op.type === 'show') {
    showConsole();
    consoleWindow()?.webContents.send('console:focus', { boardId: agent.boardId, nodeId: agent.nodeId });
    return { ok: true, say: `${name}.` };
  }

  if (op.type === 'stop') {
    const session = liveSessionFor(agent);
    if (!session) return { ok: false, say: `${name} is not running.` };
    const result = stopSession(session.id);
    return result.ok ? { ok: true, say: `${name} stopped.` } : { ok: false, say: result.error ?? `${name} did not stop.` };
  }

  // start, and tell: both go through the same door a click on START does.
  if (!agent.resolves) return { ok: false, say: `${name} cannot start here: ${(agent.problem ?? 'its folder is missing').toLowerCase()}.` };
  const node = agentNode(agent.boardId, agent.nodeId);
  if (!node) return { ok: false, say: 'That agent is no longer on the board.' };
  const prompt = op.type === 'tell' ? op.text.trim() : '';
  if (op.type === 'tell' && !prompt) return { ok: false, say: `Tell ${name} what, sir?` };
  if (op.type === 'tell') {
    /*
     * A SENTENCE NEVER ANSWERS AN AGENT'S PROMPT (docs/13 S6; found 2026-11-30). Into a session that is
     * already running, "tell" types the words and presses Enter; at a permission prompt that Enter
     * accepts the highlighted answer. So the words go in only when the session is known to be AT
     * REST, by the same check the Workbench's brief asks (packages/shared/agent-rest.ts): waiting,
     * mid-turn, starting, failed or not known, nothing is typed and he is told why. With no session
     * running nothing is typed at all: the task is its opening briefing, a file.
     */
    const running = liveSessionFor(agent);
    if (running && running.mode === 'embedded') {
      const verdict = atRest(agentStatus(running.id)?.phase ?? null, orbStateOf(running.id, running.claudeSessionId));
      if (!verdict.rest) return { ok: false, say: tellRefusal(name, verdict.why) };
    }
  }
  try {
    // A sentence is never HELD for later (`whenBusy: 'refuse'`): `startSession` types it only if the
    // session is at rest by its screen as well, at the moment of typing, and otherwise says why.
    const result = await startSession(agent.boardId, node, { embedded: true, deliver: true, ...(prompt ? { prompt, whenBusy: 'refuse' as const } : {}) });
    if (!result.ok) return { ok: false, say: `${name} did not take it: ${result.error.toLowerCase()}.` };
    consoleWindow()?.webContents.send('console:focus', { boardId: agent.boardId, nodeId: agent.nodeId });
    if (op.type === 'start') return { ok: true, say: result.focused ? `${name} is already running.` : `${name} is starting.` };
    if (result.focused && result.note !== 'SENT TO THE RUNNING SESSION') {
      // Running in its own window: there is no way in, and saying "sent" would be a lie.
      return { ok: false, say: `${name} is running in its own window; I cannot reach it there.` };
    }
    return { ok: true, say: result.focused ? `Sent to ${name}.` : `${name} is starting on it.` };
  } catch (err) {
    return { ok: false, say: `${name} did not start: ${(err as Error).message.toLowerCase()}.` };
  }
}
