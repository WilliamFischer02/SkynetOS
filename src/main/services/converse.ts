import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, screen } from 'electron';
import {
  conversePrompt,
  fallbackReply,
  pushTurn,
  trimReply,
  type ConverseContext,
  type ConverseTurn
} from '@shared/converse.js';
import { boardBlock, type BoardContextSession } from '@shared/board-context.js';
import {
  JARVIS_TAIL_BYTES,
  agentsBlock,
  composeSight,
  honestInstead,
  jarvisSystemPrompt,
  joinAgents,
  mainAgentName,
  parseConversationTail,
  promisedAction,
  tailLimit,
  todayBlock,
  type SightAgent,
  type SightCard,
  type SightTask
} from '@shared/jarvis-sight.js';
import { boardContext } from './board-context.js';
import { listSessions } from './session-manager.js';
import { agentStatuses } from './agent-pty.js';
import { consoleRoster, consoleWindow } from './console-window.js';
import { listBoards, loadBoard } from './board-store.js';
import { taskStatus } from './scheduler.js';
import { expandPath } from './target-resolver.js';
import { getSettings } from './settings.js';
import { askClaude, onPrewarmClaude, prewarmClaude, type HeadlessCall } from './headless-claude.js';
import { markTurn } from './turn-timing.js';
import { say } from './speech.js';
import { desktopStatus } from './desktop.js';
import { currentTurnId, dispatch as turnDispatch, finishTurn, onTurn, turnState } from './turn.js';
import { prewarmPlanner } from './planner.js';

/**
 * JARVIS answers back (docs/11-JARVIS-VOICE.md § Conversation; rules in docs/07 § JARVIS Voice).
 *
 * A sentence the grammar does not understand is answered by a headless `claude -p` with the JARVIS
 * register as its system prompt, no tools and no MCP servers, and then SPOKEN from here. Since
 * 2026-11-11 the process stays up between sentences (headless-claude.ts `WarmClaude`, cleared after
 * every turn), and is started when a microphone opens (`prewarmVoiceModels`).
 * That call to `say` is main answering William's own sentence, which he began with the wake word or
 * typed himself; it is not an agent putting words in JARVIS's mouth. The model can compose a reply.
 * It cannot start speech on its own, open the Face, or act: the only channel is `converse:ask`,
 * user-only, and the only thing the process is given is the prompt on stdin.
 *
 * The exchange is appended to `userData/conversation.jsonl`, never to the repo.
 *
 * 2026-12-05 (packages/shared/jarvis-sight.ts): beside the BOARD block the prompt carries an AGENTS
 * block (each console agent's live status, joined with the roster) and a TODAY block (the scheduled
 * tasks and schedule/today.md), all three in the one slot, under 3,000 characters. The system text
 * says it cannot act and names the spoken command that can, and a reply that promises an action
 * anyway is replaced before it is spoken. Each turn appended to the log is also pushed to the console
 * window (`console:jarvis`), whose JARVIS pane shows the conversation read-only; it is not sent to a
 * paired device (docs/07 § JARVIS Voice: nothing of JARVIS Voice is a phone's).
 */

const MAX_TEXT_CHARS = 600;
/** The day's card, as the ScheduleOS board names it. */
const TODAY_CARD = '%SKYNET%/schedule/today.md';
/** How much of the card is read: it is four lines; anything past this is not a card. */
const CARD_BYTES = 16 * 1024;

let history: ConverseTurn[] = [];
let inFlight: Promise<{ reply: string; source: 'model' | 'fallback'; ms: number }> | null = null;

function logFile(): string {
  return join(app.getPath('userData'), 'conversation.jsonl');
}

/** An MCP config that loads nothing: with `--strict-mcp-config` it is the whole server set. */
function emptyMcpConfig(): string {
  const dir = app.getPath('userData');
  const file = join(dir, 'converse-mcp.json');
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ mcpServers: {} }, null, 2) + '\n', 'utf8');
  }
  return file;
}

function localTime(now = new Date()): string {
  return now.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

/** At most `bytes` of a file: its head, or its tail when `fromEnd`. `partial` when more was there. */
function readSlice(file: string, bytes: number, fromEnd: boolean): { text: string; size: number; partial: boolean; mtimeMs: number } {
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    const length = Math.min(stat.size, bytes);
    const start = fromEnd ? stat.size - length : 0;
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    return { text: buf.subarray(0, got).toString('utf8'), size: stat.size, partial: fromEnd ? start > 0 : stat.size > length, mtimeMs: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/** The day's card, or why there is none. */
function readTodayCard(): SightCard {
  const path = 'schedule/today.md';
  try {
    const read = readSlice(expandPath(TODAY_CARD), CARD_BYTES, false);
    return { path, text: read.text, modifiedAt: read.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { path, text: null, modifiedAt: null };
    return { path, text: null, modifiedAt: null, error: (err as Error).message };
  }
}

/** Every `task.scheduled` node on every board, as the scheduler sees it (services/scheduler.ts `taskStatus`). */
function scheduledTasks(): { tasks: SightTask[] | null; error?: string } {
  try {
    const tasks: SightTask[] = [];
    for (const boardId of listBoards()) {
      const load = loadBoard(boardId);
      if (!load.ok) continue;
      for (const node of load.board.nodes) {
        if (node.kind !== 'task.scheduled') continue;
        const view = taskStatus(boardId, node.id);
        tasks.push({
          name: node.name,
          designator: node.designator ?? null,
          enabled: view.enabled,
          next: view.next,
          ...(view.error ? { error: view.error } : {}),
          action: view.action,
          last: view.last ? { ok: view.last.ok, message: view.last.message, at: view.last.at } : null
        });
      }
    }
    return { tasks };
  } catch (err) {
    return { tasks: null, error: (err as Error).message };
  }
}

/** Every console agent and what its embedded session is doing (services/agent-pty.ts), read-only. */
function sightAgents(): SightAgent[] {
  const quietly = <T>(read: () => T[], what: string): T[] => {
    try { return read(); } catch (err) { console.warn(`[converse] could not read ${what}:`, (err as Error).message); return []; }
  };
  return joinAgents(quietly(consoleRoster, 'the roster'), quietly(listSessions, 'the sessions'), quietly(agentStatuses, 'the agents\' status'));
}

/** What the model is told of the room, and what it took to gather (ms; for the log, latency matters). */
function context(turnPhase: string): { ctx: ConverseContext; agents: SightAgent[]; ms: number } {
  const started = Date.now();
  const desktop = desktopStatus();
  const board = boardContext();
  let sessions: BoardContextSession[] = [];
  try { sessions = listSessions().map((s) => ({ designator: s.designator, name: s.nodeName, state: s.state })); } catch { sessions = []; }
  const agents = sightAgents();
  const tasks = scheduledTasks();
  const now = new Date();
  // AGENTS, TODAY and the BOARD in the one slot, under 3,000 characters (packages/shared/jarvis-sight.ts).
  const sight = composeSight({
    agents: agentsBlock(agents, now.getTime()),
    today: todayBlock({ now, tasks: tasks.tasks, ...(tasks.error ? { tasksError: tasks.error } : {}), card: readTodayCard() }),
    // What the board window last reported, read-only (services/board-context.ts, docs/11).
    board: boardBlock(board, sessions, turnPhase)
  });
  const ctx: ConverseContext = {
    desktopEnabled: desktop.enabled,
    monitors: desktop.monitors.length || screen.getAllDisplays().length,
    apps: desktop.apps,
    timeLocal: localTime(now),
    ...(board ? { boardName: board.roomName } : {}),
    board: sight
  };
  return { ctx, agents, ms: Date.now() - started };
}

function remember(who: ConverseTurn['who'], text: string): void {
  const turn: ConverseTurn = { at: new Date().toISOString(), who, text };
  history = pushTurn(history, turn, getSettings().converse.maxTurns);
  try {
    appendFileSync(logFile(), JSON.stringify(turn) + '\n', 'utf8');
  } catch (err) {
    console.warn('[converse] could not append the log:', (err as Error).message);
    return;
  }
  // The console's JARVIS pane, live (`console:jarvis`). The console window only: never a paired device.
  try { consoleWindow()?.webContents.send('console:jarvis', turn); } catch { /* the console is closing */ }
}

/**
 * The console's JARVIS pane: the last `limit` turns of conversation.jsonl, oldest first, read from
 * its last 256 KB. None when there is no log yet; an error that says so when it cannot be read.
 */
export function jarvisConversation(limit?: unknown): ConverseTurn[] {
  try {
    const read = readSlice(logFile(), JARVIS_TAIL_BYTES, true);
    return parseConversationTail(read.text, { limit: tailLimit(limit), partial: read.partial });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`COULD NOT READ JARVIS VOICE'S CONVERSATION: ${(err as Error).message}`);
  }
}

/** Conversation's headless call: the register and what it can see and cannot do, no tools, no MCP server. */
function converseCall(): HeadlessCall {
  const s = getSettings().converse;
  return { model: s.model, system: jarvisSystemPrompt(), mcpConfig: emptyMcpConfig(), timeoutMs: s.timeoutMs, tag: 'converse' };
}

/**
 * One turn on conversation's warm `claude` process (a one-shot `claude -p` when it cannot answer):
 * the prompt in, the text back, nothing else granted (headless-claude.ts). The prompt carries the
 * last turns itself; the session is cleared after every turn.
 */
function askModel(prompt: string): Promise<{ text: string | null; reason: 'missing' | 'timeout' | 'error' | null }> {
  return askClaude(prompt, converseCall());
}

/**
 * Start the planner's and conversation's warm `claude` processes, each only if it could be asked
 * and is not already up. No model call: each process starts, runs `/clear` and waits (~2 s on
 * William-Desktop, docs/11 § Where the time goes), so the sentence that follows does not pay for
 * the CLI starting. Called when a microphone opens for a sentence; voice ON and the hologram
 * opening reach it through headless-claude.ts `prewarmAllClaude`.
 */
export function prewarmVoiceModels(): void {
  try {
    if (getSettings().converse.enabled) prewarmClaude(converseCall());
    prewarmPlanner();
  } catch (err) {
    console.warn('[converse] could not pre-warm claude:', (err as Error).message);
  }
}

onPrewarmClaude(prewarmVoiceModels);

// The wake word (or a follow-up window) opening the microphone is the earliest sign a sentence is
// coming; saying it and the 1.1 s of quiet that ends it take about as long as the process takes to
// start. A press (a profile line, dictation) is not a sentence for the model, and warms nothing.
onTurn((prev, next) => {
  if (prev.mic === 'closed' && next.mic !== 'closed' && (next.micKind === 'wake' || next.micKind === 'followUp')) prewarmVoiceModels();
});

/**
 * Answer one sentence: compose (or fall back), remember, speak. Concurrent questions wait for the
 * one in flight, because two answers over each other are worse than one late.
 */
export async function converse(text: string, source: 'voice' | 'typed'): Promise<{ reply: string; source: 'model' | 'fallback'; ms: number }> {
  const clean = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
  if (!clean) return { reply: 'I heard nothing I could answer.', source: 'fallback', ms: 0 };
  if (inFlight) await inFlight.catch(() => undefined);
  // One turn at a time (services/turn.ts): THINKING · ASKING CLAUDE until the reply is composed;
  // then SPEAKING; the turn is DONE only once the reply has been said, and only then may the
  // follow-up window open.
  // What JARVIS was doing when the sentence arrived, for the BOARD block (before THINKING replaces it).
  const phaseBefore = turnState().phase;
  markTurn('intent', { path: 'converse' });
  turnDispatch({ type: 'thinking', detail: getSettings().converse.enabled ? 'ASKING CLAUDE' : 'COMPOSING A REPLY' });
  const turnId = currentTurnId();
  inFlight = (async () => {
    const started = Date.now();
    const s = getSettings().converse;
    let reply: string;
    let from: 'model' | 'fallback' = 'fallback';
    let sightNote = '';
    if (!s.enabled) {
      reply = fallbackReply(clean, 'off');
    } else {
      const seen = context(`answering William (the turn was ${phaseBefore})`);
      const prompt = conversePrompt(history, seen.ctx, clean, s.maxTurns);
      sightNote = ` (sight ${seen.ms} ms, prompt ${prompt.length} chars)`;
      markTurn('modelAsked');
      const answer = await askModel(prompt);
      markTurn('modelAnswered');
      const trimmed = trimReply(answer.text);
      if (trimmed) {
        // A promise it cannot keep ("I shall draft a document …") is not spoken: what can is (jarvis-sight.ts).
        const promised = promisedAction(trimmed);
        if (promised) {
          console.log(`[converse] the model promised an action (${promised}), replaced: ${trimmed}`);
          reply = honestInstead(promised, mainAgentName(seen.agents));
        } else reply = trimmed;
        from = 'model';
      } else reply = fallbackReply(clean, answer.reason ?? 'error');
    }
    remember('william', `${clean}${source === 'typed' ? ' (typed)' : ''}`);
    remember('jarvis', reply);
    const ms = Date.now() - started;
    console.log(`[converse] ${from} in ${ms} ms${sightNote}: ${reply}`);
    void (async () => {
      await say({ text: reply, interrupt: false }).catch((err: unknown) => console.warn('[converse] could not speak:', (err as Error).message));
      await finishTurn(turnId, reply);
    })();
    return { reply, source: from, ms };
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** For a later inspector: what has been said this run, newest last. */
export function conversationHistory(): readonly ConverseTurn[] {
  return history;
}

export function clearConversation(): void {
  history = [];
}
