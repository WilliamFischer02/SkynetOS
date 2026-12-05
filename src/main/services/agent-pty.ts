import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { app } from 'electron';
import {
  agentReduce,
  childEnv,
  hookSettings,
  initialStatus,
  MAX_PROMPT_CHARS,
  OPENS_A_MODE,
  opensAMode,
  pasteSequence,
  pasteText,
  TOO_SHORT_TO_SEND,
  tooShortToSend,
  typedAsKeys,
  withStaleness,
  type AgentEvent,
  type AgentPhase,
  type AgentStatus,
  type HookPayload
} from '@shared/agent-state.js';
import { atRest, HOOK_ONLY_REFUSAL, refusesEveryLine, restRefusal, type NotAtRest, type RestVerdict } from '@shared/agent-rest.js';
import { readAgentScreen, SCREEN_ASKS, type ScreenBox, type ScreenReading, type ScreenState } from '@shared/agent-screen.js';
import { appendFeed, feedFromHook, type FeedEntry } from '@shared/console.js';
import { TermScreen } from '@shared/term-screen.js';
import { createAgentQueue, type DeliverResult, type Delivery, type QueueVerdict, type SendResult } from './agent-queue.js';
import { withWorkbenchHooks } from './claude-hooks.js';
import { createConsoleHooks } from './console-hooks.js';
import { processAlive, purgeHookSettings, removeHookSettings, writeHookSettings } from './launch-settings.js';
import { noteVaultRead } from './vault-graph.js';
import { which } from './which.js';

/**
 * Embedded sessions: Claude Code in a terminal SkynetOS owns (docs/12-CONSOLE.md).
 *
 * A popout session runs in a Windows Terminal window SkynetOS can only look at from outside: it
 * knows the shell is alive and nothing more, and the only way in is to bring the window forward
 * and simulate keys. An embedded session is the same interactive `claude`, in a real pseudo-console
 * (ConPTY, through node-pty), held by this process. So:
 *
 *   - what it prints is ours to show, in any window and on any paired device;
 *   - what it is sent is a write to its input, with no window focus and no simulated keyboard;
 *   - what it is DOING comes from Claude Code's own hooks, passed for this launch by `--settings`
 *     and POSTed to a listener on 127.0.0.1 (services/console-hooks.ts), AND from its screen, which
 *     main follows byte by byte (packages/shared/term-screen.ts).
 *
 * THE ONE FUNCTION THAT TYPES A LINE AND PRESSES ENTER IS `typeLine`, AND THE GUARD LIVES IN IT
 * (review 3 and review 4, 2026-11-30; docs/07 § The console). Nothing but William, at that terminal,
 * ever answers a question a session is asking, and a line with its Enter into a session that is
 * asking answers it. Two doors lead to it and nothing else does: `sendToAgent` (a line from OUTSIDE
 * the terminal: the spoken "tell", the Workbench's brief, a group post, a task, one agent's message
 * to another, the queue, the live slash commands) and `sendOwnLine` (his own line from the console's
 * prompt box: `console:send`, and nobody else).
 *
 * THE RULE: DEFAULT DENY, ONE RULE FOR EVERY TYPED LINE (review 4 reversed review 3's "nothing looks
 * wrong"; packages/shared/agent-rest.ts is the rule, packages/shared/agent-screen.ts the reading).
 *   1. THE WORDS go in only when the screen was read, shows no question, its prompt box is SEEN and
 *      EMPTY, and no witness says waiting. Not "nothing looks wrong": the box, positively, empty.
 *   2. ENTER is pressed only when the screen is still clear AND the box is seen holding the words
 *      just typed. Otherwise no Enter, and the caller is told TYPED, NOT SENT.
 *   3. A line from OUTSIDE also needs the session AT REST by every witness: the phase, the screen's
 *      own sign that a turn is running, and what the last `Stop` said is still running behind the
 *      turn. It is refused here, never held (the queue holds; it calls here when its moment comes).
 *      A hook is never what permits it: a forged `Stop` over a turn in flight says DONE, and the
 *      screen still offers to interrupt.
 *   4. HIS OWN line may go in mid-turn, as a key at the terminal does, under 1 and 2 like the rest.
 *   5. RAW KEYS (`writeAgent`) are not guarded, on purpose: they are his own hands in the terminal
 *      view, at the desk or on a paired device, and Enter at a prompt there is him answering it.
 *
 * THE WORDS ARE NEVER KEYS A DIALOG COULD TAKE AS AN ANSWER. Typed words are keys, and a dialog
 * that mounts while they arrive takes them: in the 2.1.332 program a digit at a list of choices
 * chooses it at once with no Enter, `j` and `k` move its pointer, and a letter chooses in some
 * pickers. So a line from outside is always PASTED (a bracketed paste is not keys), a line that
 * holds a digit is pasted whoever sent it, and a line of one character is refused outright (the
 * session survey and the transcript question are answered by one character in the box). Only his
 * own digit-free one-line prompt is typed raw: a paste reaches the agent marked as pasted, which it
 * reads with more care, and his own words should not arrive wearing that.
 *
 * EVERY LOOK IS AT THE SCREEN AS IT IS, NOT AS IT WAS. A look runs after pending terminal output has
 * been read (`drained`: Node runs expired timers before it reads I/O, so after any stall of main's
 * loop a timer's look was at a screen as old as the stall); a look whose timer woke late does not
 * count and the looks start again; and the last look and the write are one step with no await
 * between them.
 *
 * WHAT IS STILL OPEN, said plainly. A key written in the few milliseconds between a dialog taking
 * the keyboard and its frame reaching main cannot be called back: the frame crosses the session's
 * renderer, the pseudo-console, node-pty's relay thread and a pipe before main can read it. What
 * can land there is an Enter (the words having been seen in the box a moment before), or the words
 * themselves: as a paste, which a list of choices does not take as keys (an "Other" text row takes
 * it as text; no Enter follows it, by rule 2), or for his own digit-free line as letters (`j`/`k`
 * may move the pointer before he looks). The program has a refusal of its own for keys that arrive
 * just after some dialogs mount (150 ms by its constants); which dialogs use it for Enter is not
 * established: docs/07 says what a live run must measure. NONE OF THIS HAS MET A LIVE SESSION.
 *
 * A refusal says WHICH condition failed, and with `SKYNET_SCREEN_DEBUG=1` (never otherwise) the
 * screen as main's model had it is written under userData at each refusal, and the refusal says
 * where. That file holds an agent's screen. Nothing else here ever logs screen text.
 *
 * Nothing here decides whether a session may start: that is session-manager.ts, which calls
 * `startAgentPty` in place of `openTerminal` for the `embedded` launch mode.
 */

/** node-pty's surface, as much of it as is used. Loaded lazily: it is a native module. */
export interface Pty {
  pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}
export interface PtyModule {
  spawn(file: string, args: string[], options: Record<string, unknown>): Pty;
}

let ptyModule: PtyModule | null | undefined;
let ptyLoadError: string | null = null;

function loadPty(): PtyModule | null {
  if (ptyModule !== undefined) return ptyModule;
  try {
    // A native module, optional in package.json: required at run time so a machine without it
    // still starts, and says so on the tab instead of at boot.
    const require = createRequire(import.meta.url);
    ptyModule = require('node-pty') as PtyModule;
  } catch (err) {
    ptyModule = null;
    ptyLoadError = (err as Error).message.split('\n')[0] ?? 'node-pty did not load';
    console.warn(`[console] node-pty unavailable: ${ptyLoadError}`);
  }
  return ptyModule;
}

/**
 * FOR TESTS ONLY: stand a pseudo-console in for node-pty, so the real `sendToAgent` can be run
 * against a terminal whose screen the test draws. `undefined` puts the real one back.
 */
export function usePtyModule(module: PtyModule | null | undefined): void {
  ptyModule = module;
  ptyLoadError = null;
}

/** How much of a session's output is kept to redraw a tab that opens late. */
const BUFFER_BYTES = 400_000;
/** Output is pushed in batches: a busy terminal writes thousands of small chunks a second. */
const FLUSH_MS = 16;
/** STARTING becomes READY once the first screen has been quiet this long. */
const READY_QUIET_MS = 2500;
/** After output, how soon the screen is looked at for a question. A busy terminal is looked at this often, not per byte. */
const WATCH_MS = 100;
/** A screen seen asking is believed to have STOPPED only once it has read clear for this long. Asking is believed at once. */
export const CLEAR_HOLD_MS = 120;
/** Enter is its own write, this long after the words: inside the paste it would be text. */
export const ENTER_AFTER_MS = 350;
/** Two looks this far apart must both allow a write: one look can land in the middle of a redraw. */
export const STEADY_MS = 60;
/** How many more looks a screen that could not be read is given before the answer is no. */
const UNREADABLE_LOOKS = 3;
/** A look whose timer woke later than this past its due time does not count: main stalled, and the looks start again. */
export const LATE_MS = 25;
/** How many times the looks may start again after a late one before the answer is no. */
const LATE_RESTARTS = 4;
/** Turns of the loop given to pending terminal output before a look, at most. Two are always taken. */
const DRAIN_TURNS = 8;
/** How long after a hook raised a wait main says the screen shows no question. The dialog is drawn ~100 ms after its hook. */
export const HOOK_ONLY_AFTER_MS = 1500;
/** Screens written under `SKYNET_SCREEN_DEBUG`, at most, in one run. */
const DEBUG_SCREENS_MAX = 300;

/** Who a typed line is from: his own line from the console's prompt box, or anything else. */
type LineFrom = 'outside' | 'own';
/** Which of the two writes a look is for. */
type Stage = 'words' | 'enter';
/**
 * Why a write was withheld: the rule's reasons, one of the Enter's own (`unseen`: the words are not
 * seen in the box), and one of main's (`late`: its loop kept stalling, and no pair of looks was in time).
 */
type Withheld = NotAtRest | 'unseen' | 'late';

/** One look the rule took for a line, as the smoke run prints it. No word of the screen is in it. */
export interface TraceStep {
  stage: Stage;
  look: number;
  phase: AgentPhase;
  screen: ScreenState;
  box: ScreenBox;
  busy: boolean;
  background: number;
  /** How late the look's timer woke, ms. */
  lateMs: number;
  /** Why this look said no; null when it said yes. */
  why: Withheld | null;
  /** The look said yes and did not count: its timer woke late. */
  discounted: boolean;
}

interface Live {
  pty: Pty;
  status: AgentStatus;
  buffer: string;
  pending: string;
  flush: NodeJS.Timeout | null;
  ready: NodeJS.Timeout | null;
  cols: number;
  rows: number;
  onExit: (code: number | null) => void;
  /** The conversation as the hooks told it (packages/shared/console.ts § the conversation feed). */
  feed: FeedEntry[];
  feedSeq: number;
  /** What its terminal is showing: every byte it writes is followed here. */
  screen: TermScreen;
  /** The screen could not be followed (the model faulted on what was written): from then on it cannot be read. */
  blind: boolean;
  /** A look at the screen is due. */
  watch: NodeJS.Timeout | null;
  /** Since when the screen, having been seen asking, has read clear. Null while it has not. */
  clearSince: number | null;
  /** One line at a time: the next waits for this one's Enter. */
  sending: Promise<void>;
  /** This launch's `--settings` file: removed when the session ends. */
  settingsFile: string | null;
  /** Counts every chunk the terminal has written: how `drained` knows a turn of the loop brought nothing new. */
  chunks: number;
  /** A look is due for a wait that only a hook raised. */
  hookLook: NodeJS.Timeout | null;
  /** A `SessionEnd` hook for a process that is still running has been noted in its conversation. */
  endNoted: boolean;
  /** What the rule saw at each look of the last line typed (or refused). */
  trace: TraceStep[];
  /** How many writes `typeLine` has made to this session's input: the words and the Enters. Raw keys are not counted. */
  wrote: number;
}

const live = new Map<string, Live>();
/** Statuses of sessions that have closed, kept until the session manager forgets the session. */
const closed = new Map<string, AgentStatus>();

/** Feeds of sessions that have closed, kept as long as their status is. */
const closedFeeds = new Map<string, FeedEntry[]>();

type FeedListener = (item: { sessionId: string; entry: FeedEntry }) => void;
type TurnEndListener = (turn: { sessionId: string }) => void;
const feedListeners = new Set<FeedListener>();
const turnEndListeners = new Set<TurnEndListener>();

export function onAgentFeed(listener: FeedListener): () => void {
  feedListeners.add(listener);
  return () => feedListeners.delete(listener);
}

/**
 * A hook says a turn finished. THAT it ended, and nothing of what was said: a `Stop` can be posted by
 * any process of his, with any words in it, so the words are not handed on (review 4, 2026-11-30:
 * a forged `Stop` wrote a group member's "reply"). Whoever wants the reply reads the session's own
 * transcript, and asks `agentTurnOver` first.
 */
export function onAgentTurnEnd(listener: TurnEndListener): () => void {
  turnEndListeners.add(listener);
  return () => turnEndListeners.delete(listener);
}

export function agentFeed(sessionId: string): FeedEntry[] {
  return live.get(sessionId)?.feed ?? closedFeeds.get(sessionId) ?? [];
}

function pushFeed(sessionId: string, partial: Omit<FeedEntry, 'id' | 'at'>): void {
  const entry = live.get(sessionId);
  if (!entry) return;
  const item: FeedEntry = { ...partial, id: ++entry.feedSeq, at: Date.now() };
  entry.feed = appendFeed(entry.feed, item);
  for (const listener of feedListeners) listener({ sessionId, entry: item });
}

/** A line SkynetOS itself adds to a session's conversation: a file attached, a message delivered. */
export function addFeedNote(sessionId: string, text: string): void {
  pushFeed(sessionId, { role: 'note', text });
}

function onHook(sessionId: string, payload: HookPayload & Record<string, unknown>): void {
  apply(sessionId, { kind: 'hook', payload });
  const item = feedFromHook(payload);
  if (item) pushFeed(sessionId, item);
  const entry = live.get(sessionId);
  // A wait only a hook has raised: main looks at the screen once the dialog has had time to be drawn, and says what it sees.
  if (entry && entry.status.phase === 'needs-input' && entry.status.wait && !entry.status.wait.screen && !entry.status.wait.unseen && !entry.hookLook) {
    entry.hookLook = setTimeout(() => { entry.hookLook = null; if (live.get(sessionId) === entry) look(sessionId, entry); }, HOOK_ONLY_AFTER_MS + 20);
    entry.hookLook.unref?.();
  }
  if (payload.hook_event_name === 'SessionEnd' && entry && !entry.endNoted) {
    // Only the process going ends it, and main sees that for itself. The hook is said, once, and changes nothing.
    entry.endNoted = true;
    pushFeed(sessionId, { role: 'note', text: 'A HOOK SAYS THIS SESSION ENDED; ITS PROCESS IS STILL RUNNING, SO IT HAS NOT' });
  }
  if (payload.hook_event_name === 'Stop') {
    for (const listener of turnEndListeners) {
      try { listener({ sessionId }); } catch (err) { console.warn('[console] a turn-end listener failed:', (err as Error).message); }
    }
    // What is held for it is looked at now that a turn has ended; whether it is typed is the rule's to say, then.
    queue.poke(sessionId);
  }
  // A note an agent has read grows its dot in the vault's cloud (services/vault-graph.ts: cheap, never
  // throws, and ignores a path in no vault). A forged hook can make a dot bigger, and nothing else.
  if (payload.hook_event_name === 'PostToolUse' && payload.tool_name === 'Read') {
    const path = (payload.tool_input as { file_path?: unknown } | null | undefined)?.file_path;
    if (typeof path === 'string' && path.length <= 1024) noteVaultRead(path);
  }
}

type StatusListener = (statuses: AgentStatus[]) => void;
type DataListener = (chunk: { sessionId: string; data: string }) => void;
const statusListeners = new Set<StatusListener>();
const dataListeners = new Set<DataListener>();

export function onAgentStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function onAgentData(listener: DataListener): () => void {
  dataListeners.add(listener);
  return () => dataListeners.delete(listener);
}

/** A status as it leaves this file: the bookkeeping that ties a permission request to its call stays here. */
function shown(status: AgentStatus): AgentStatus {
  return status.calls.length ? { ...status, calls: [] } : status;
}

/** Every embedded session's status as it should be shown now (STUCK is derived here). */
export function agentStatuses(): AgentStatus[] {
  const now = Date.now();
  return [
    ...[...live.values()].map((l) => shown(withStaleness(l.status, now))),
    ...[...closed.values()].map(shown)
  ];
}

export function agentStatus(sessionId: string): AgentStatus | null {
  const entry = live.get(sessionId);
  if (entry) return shown(withStaleness(entry.status, Date.now()));
  const old = closed.get(sessionId);
  return old ? shown(old) : null;
}

let lastPushed = '';
function pushStatus(): void {
  const statuses = agentStatuses();
  // `lastSignal` moves with every byte of output; a push per byte would be the firehose again.
  const key = JSON.stringify(statuses.map((s) => ({ ...s, lastSignal: 0 })));
  if (key === lastPushed) return;
  lastPushed = key;
  for (const listener of statusListeners) listener(statuses);
}

function apply(sessionId: string, event: AgentEvent): void {
  const entry = live.get(sessionId);
  if (!entry) {
    // `seen` is the one event a closed session still takes: its DONE must be clearable.
    const old = closed.get(sessionId);
    if (old && event.kind === 'seen') { closed.set(sessionId, agentReduce(old, event, Date.now())); pushStatus(); }
    return;
  }
  const before = entry.status.phase;
  entry.status = agentReduce(entry.status, event, Date.now());
  const after = entry.status.phase;
  pushStatus();
  // It has come to rest: what is held for it is looked at, a moment from now.
  if (after !== before && (after === 'idle' || after === 'done')) queue.poke(sessionId);
}

/* ───────────────────────────── the screen: main's own witness ───────────────────────────── */

const UNREADABLE = (sign: string): ScreenReading => ({ state: 'unreadable', detail: null, sign, busy: false, box: 'none' });

const immediate = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

/**
 * Let what the session has ALREADY written reach the model before it is looked at.
 *
 * Node runs expired timers before it reads I/O. A look made from a timer's callback after main's
 * loop had stalled (synchronous disk work, SQLite) therefore read a screen as old as the stall, and
 * the Enter went onto a dialog that had been up for 300 ms (review 4, b1.ts X, five of five). The
 * terminal's bytes come to main on a pipe node-pty reads on the loop (through its relay thread on
 * Windows): a turn of the loop reads what has arrived on it. TWO turns are always taken, because the
 * first can be the tail of the turn this was called in (its reading already done); then more, while
 * each brings something new, up to a bound. What is still on its way through the pseudo-console and
 * the relay thread is not here yet and cannot be waited for: that is the window the header names.
 */
async function drained(entry: Live): Promise<void> {
  await immediate();
  for (let n = 1; n < DRAIN_TURNS; n++) {
    const seen = entry.chunks;
    await immediate();
    if (entry.chunks === seen) return;
  }
}

/** What the session's terminal is showing NOW. `own`: a line just typed into its prompt box and not yet sent. */
function read(entry: Live, own?: string): ScreenReading {
  // A sequence that never ended has swallowed everything since: the grid is not what is on the glass.
  if (entry.blind || entry.screen.adrift()) return UNREADABLE('THE TERMINAL COULD NOT BE FOLLOWED');
  try {
    // The glass: the rows, and which characters are faint. An empty prompt box shows a faint placeholder, and that is not a draft.
    return readAgentScreen(entry.screen.glass(), own);
  } catch (err) {
    return UNREADABLE(`THE SCREEN COULD NOT BE READ — ${(err as Error).message}`);
  }
}

function armWatch(sessionId: string, entry: Live, ms: number): void {
  if (entry.watch) return;
  entry.watch = setTimeout(() => { entry.watch = null; look(sessionId, entry); }, ms);
}

/**
 * A last look once the first screen has gone quiet. READY IS NOT SAID FOR QUIET ALONE any more
 * (review 4): `look` says it when it SEES the prompt box, and a quiet screen with no box on it is
 * still STARTING. Before, quiet was the only way out of STARTING, so a session that kept printing
 * was never ready, and one that was quiet at a screen nobody recognised was called ready.
 */
function armReady(sessionId: string, entry: Live): void {
  if (entry.ready) clearTimeout(entry.ready);
  entry.ready = setTimeout(() => {
    entry.ready = null;
    if (live.get(sessionId) === entry) look(sessionId, entry);
  }, READY_QUIET_MS);
}

/**
 * Look at the screen, and bring the phase in line with it: a session whose terminal shows a question
 * NEEDS YOU, whatever its hooks last said, and stays so until the terminal is seen to stop asking.
 * Asking is believed at once. Having stopped is believed only when it has stayed stopped for
 * `CLEAR_HOLD_MS`: one look can land between a dialog being erased and being drawn again.
 */
function look(sessionId: string, entry: Live, own?: string): ScreenReading {
  const reading = read(entry, own);
  if (live.get(sessionId) !== entry) return reading;
  const seen = entry.status.phase === 'needs-input' && entry.status.wait?.screen === true;
  if (reading.state === 'asking') {
    entry.clearSince = null;
    if (!seen) apply(sessionId, { kind: 'asking', detail: reading.detail ?? SCREEN_ASKS });
    return reading;
  }
  if (reading.state === 'clear') {
    /*
     * STARTING ENDS ON EVIDENCE: the prompt box is on the screen. Before (review 4) only a first
     * screen gone quiet for 2.5 s ended it, so a session that showed and cleared a question before
     * its first turn, and then printed more often than that, was STILL STARTING for minutes.
     */
    if (entry.status.phase === 'starting' && reading.box !== 'none') apply(sessionId, { kind: 'ready' });
    // A wait only a hook raised, and the screen shows no question: still a wait, and the tab says which it is.
    const wait = entry.status.phase === 'needs-input' ? entry.status.wait : null;
    if (wait && !wait.screen && !wait.unseen && Date.now() - entry.status.since >= HOOK_ONLY_AFTER_MS) apply(sessionId, { kind: 'unseen' });
  }
  if (reading.state !== 'clear' || !seen) { entry.clearSince = null; return reading; }
  const now = Date.now();
  if (entry.clearSince === null) entry.clearSince = now;
  if (now - entry.clearSince < CLEAR_HOLD_MS) { armWatch(sessionId, entry, CLEAR_HOLD_MS); return reading; }
  entry.clearSince = null;
  apply(sessionId, { kind: 'answered', busy: reading.busy });
  // Answered before it ever had a turn: READY at once if the prompt box is there to be seen, else once the screen has settled.
  if (entry.status.phase === 'starting') {
    if (reading.box !== 'none') apply(sessionId, { kind: 'ready' });
    else armReady(sessionId, entry);
  }
  return reading;
}

/**
 * THE ONE RULE for a line from OUTSIDE the terminal, with every witness: the phase, the screen read
 * now (its question, its busy sign, its prompt box), and what the last `Stop` said is still running.
 * Everything that sends a line from outside asks this (the queue, the group post, a task, the live
 * slash commands); `typeLine` asks the same rule, again, for each of its two writes.
 */
export function agentAtRest(sessionId: string): RestVerdict {
  const entry = live.get(sessionId);
  if (!entry) return { rest: false, why: 'ended' };
  const reading = look(sessionId, entry);
  return atRest(entry.status.phase, null, reading, entry.status.background ?? 0);
}

/**
 * Is its turn OVER, as its own screen shows it: read, no question on it, no turn running, the prompt
 * box there? A hook may say THAT a turn ended; this is main seeing that it has. A session whose
 * process has gone has no turn running.
 */
export function agentTurnOver(sessionId: string): boolean {
  const entry = live.get(sessionId);
  if (!entry) return closed.has(sessionId);
  const reading = look(sessionId, entry);
  return reading.state === 'clear' && !reading.busy && reading.box !== 'none';
}

/** What the rule sees for a session NOW, for the smoke run's log. Not a word of the screen is in it. */
export function agentTypingView(sessionId: string): { phase: AgentPhase; screen: ScreenState; box: ScreenBox; busy: boolean; background: number; wrote: number; verdict: RestVerdict } | null {
  const entry = live.get(sessionId);
  if (!entry) return null;
  const reading = look(sessionId, entry);
  const background = entry.status.background ?? 0;
  return { phase: entry.status.phase, screen: reading.state, box: reading.box, busy: reading.busy, background, wrote: entry.wrote, verdict: atRest(entry.status.phase, null, reading, background) };
}

/** What the rule saw at each look of the last line typed into a session, or refused. For the smoke run's log. */
export function agentSendTrace(sessionId: string): readonly TraceStep[] {
  return live.get(sessionId)?.trace ?? [];
}

/* ───────────────────────────── a refusal he can diagnose ───────────────────────────── */

let debugScreens = 0;

/**
 * With `SKYNET_SCREEN_DEBUG=1`, and never otherwise: write the screen as main's model has it, with
 * what the reader made of it, to a file under userData, and say where. THE FILE HOLDS AN AGENT'S
 * SCREEN (whatever it had on it: paths, a reply, a command). It exists so that one live run can show
 * what the reader got wrong; nothing else in this program logs screen text.
 */
function debugScreen(sessionId: string, entry: Live, stage: string, why: string, reading: ScreenReading | null): string {
  if (process.env['SKYNET_SCREEN_DEBUG'] !== '1' || debugScreens >= DEBUG_SCREENS_MAX) return '';
  try {
    const dir = join(app.getPath('userData'), 'screen-debug');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${sessionId.slice(0, 8)}-${stage}-${why}-${++debugScreens}.txt`);
    let lines: string[] = [];
    try { lines = entry.screen.lines(); } catch { lines = ['(the model could not give its lines)']; }
    const head = [
      `session ${sessionId}  stage ${stage}  refused: ${why}`,
      `phase ${entry.status.phase}  background ${entry.status.background ?? 0}  blind ${entry.blind}  size ${entry.cols}x${entry.rows}`,
      `reading ${reading ? JSON.stringify({ state: reading.state, box: reading.box, busy: reading.busy, sign: reading.sign }) : '(none)'}`,
      '──────── the screen as the model has it, one row a line ────────'
    ];
    writeFileSync(file, `${[...head, ...lines].join('\n')}\n`, 'utf8');
    return ` (SCREEN SAVED: ${file.replace(/\\/g, '/')})`;
  } catch (err) {
    return ` (THE SCREEN COULD NOT BE SAVED: ${(err as Error).message})`;
  }
}

/** Where the words may be when Enter was withheld: a paste that arrives as a question mounts can land in the question's own text row. */
const WHERE = 'THE WORDS MAY BE IN ITS PROMPT BOX OR IN A QUESTION\'S OWN TEXT ROW: LOOK AT ITS TERMINAL BEFORE YOU PRESS ENTER THERE';

const TYPED_NOT_SENT: Record<Withheld | 'gone', string> = {
  waiting: `TYPED, NOT SENT — IT BEGAN ASKING SOMETHING BEFORE ENTER, AND ENTER WOULD HAVE ANSWERED IT. ${WHERE}`,
  unknown: `TYPED, NOT SENT — ITS SCREEN COULD NOT BE READ BEFORE ENTER. ${WHERE}`,
  unseen: `TYPED, NOT SENT — THE WORDS WERE NOT SEEN IN ITS PROMPT BOX, SO ENTER WAS NOT PRESSED. ${WHERE}`,
  draft: `TYPED, NOT SENT — THE WORDS WERE NOT SEEN IN ITS PROMPT BOX, SO ENTER WAS NOT PRESSED. ${WHERE}`,
  'no-box': `TYPED, NOT SENT — THE WORDS WERE NOT SEEN IN ITS PROMPT BOX, SO ENTER WAS NOT PRESSED. ${WHERE}`,
  starting: `TYPED, NOT SENT — IT WENT BACK TO STARTING BEFORE ENTER. ${WHERE}`,
  ended: 'TYPED, NOT SENT — THE SESSION CLOSED FIRST',
  gone: 'TYPED, NOT SENT — THE SESSION CLOSED FIRST',
  failed: `TYPED, NOT SENT — ITS TURN FAILED BEFORE ENTER. ${WHERE}`,
  'mid-turn': `TYPED, NOT SENT — A TURN BEGAN BEFORE ENTER. ${WHERE}`,
  background: `TYPED, NOT SENT — ITS HOOKS SAY SOMETHING BEGAN RUNNING BEHIND IT BEFORE ENTER. ${WHERE}`,
  late: `TYPED, NOT SENT — SKYNETOS WAS TOO BUSY TO LOOK AT ITS SCREEN IN TIME BEFORE ENTER. ${WHERE}`
};

/** Still starting because the prompt box has not been seen: said, so that a reader that cannot see the box is found out. */
const STARTING_NO_BOX = 'STILL STARTING — ITS PROMPT BOX HAS NOT BEEN SEEN ON ITS SCREEN YET. TRY AGAIN IN A MOMENT, OR LOOK AT ITS TERMINAL. NOTHING WAS SENT';

/** Main's loop kept stalling: no two looks in a row were in time, so nothing was written on the strength of them. */
const LATE_REFUSAL = 'SKYNETOS WAS TOO BUSY TO LOOK AT ITS SCREEN IN TIME — TRY AGAIN IN A MOMENT. NOTHING WAS SENT';

/** What the box read as, when the words were not seen in it: the one fact that tells a misread layout from a real refusal. */
const BOX_READ: Record<ScreenBox, string> = {
  none: 'THE BOX WAS NOT FOUND ON THE SCREEN',
  empty: 'THE BOX READ AS EMPTY',
  draft: 'THE BOX HELD SOMETHING ELSE',
  own: 'THE BOX HELD THE WORDS'
};

/** The words for a refusal: which condition failed, by which witness, and (under the debug variable) where the screen went. */
function refusalWords(sessionId: string, entry: Live, stage: Stage, why: Withheld, reading: ScreenReading | null): string {
  let words: string;
  if (stage === 'enter') {
    words = TYPED_NOT_SENT[why];
    if (why === 'unseen' && reading) words = `${words} (${BOX_READ[reading.box]})`;
  } else if (why === 'waiting' && reading && reading.state !== 'asking') {
    // No question on the screen: it is a hook that says so (or one main saw and has not seen go).
    words = entry.status.wait?.screen ? restRefusal('waiting') : HOOK_ONLY_REFUSAL;
  } else if (why === 'late') {
    words = LATE_REFUSAL;
  } else if (why === 'starting' && reading?.state === 'clear' && reading.box === 'none') {
    // Read, nothing asking, and no prompt box: STARTING ends when the box is seen, so this is the fact to say.
    words = STARTING_NO_BOX;
  } else {
    words = restRefusal(why === 'unseen' ? 'no-box' : why);
  }
  return `${words}${debugScreen(sessionId, entry, stage, why, reading)}`;
}

/**
 * ONE LOOK, for one write of one line. The screen is read NOW (and the phase brought in line with
 * it), and the rule answers: for the WORDS, the box must be seen empty; for the ENTER, it must be
 * seen holding exactly these words (`own`). His own line is let through the three reasons that stop
 * only a line from outside (a turn in flight, a failed one, something running behind it).
 */
function judge(sessionId: string, entry: Live, from: LineFrom, stage: Stage, own?: string): { why: Withheld | null; reading: ScreenReading } {
  const reading = look(sessionId, entry, stage === 'enter' ? own : undefined);
  // At the Enter, the box holding the words just typed is what "empty" was before them: the only thing in it is ours.
  const box: ScreenBox = stage === 'enter' && reading.box === 'own' ? 'empty' : reading.box;
  const verdict = atRest(entry.status.phase, null, { state: reading.state, busy: reading.busy, box }, entry.status.background ?? 0);
  let why: Withheld | null = verdict.rest ? null : verdict.why;
  if (why !== null && from === 'own' && !refusesEveryLine(why as NotAtRest)) why = null;
  // No Enter unless the words are SEEN in the box, whatever else is true.
  if (stage === 'enter' && reading.box !== 'own' && (why === null || why === 'draft' || why === 'no-box')) why = 'unseen';
  return { why, reading };
}

/** The queue's question: the rule for a line from outside, with the words for a no. */
function outsideVerdict(sessionId: string, first: boolean): QueueVerdict {
  const entry = live.get(sessionId);
  if (!entry) return { rest: false, why: 'ended' };
  const { why, reading } = judge(sessionId, entry, 'outside', 'words');
  if (why === null) return { rest: true };
  const reason: NotAtRest = why === 'unseen' || why === 'late' ? 'no-box' : why;
  // Words (and, under the debug variable, the screen) only for a line that is being handed in and is then REFUSED: not for one that is held, nor at every look at one already held.
  return first ? { rest: false, why: reason, say: () => refusalWords(sessionId, entry, 'words', reason, reading) } : { rest: false, why: reason };
}

/* ───────────────────────────── the hook listener ───────────────────────────── */

const hooks = createConsoleHooks({
  random: (n) => randomBytes(n),
  onHook: (sessionId, payload) => onHook(sessionId, payload),
  // An unreadable hook is still a sign of life.
  onSign: (sessionId) => apply(sessionId, { kind: 'output' }),
  log: (line) => console.log(`[console] ${line}`)
});

/**
 * Listen for hooks on 127.0.0.1, on a port the OS picks (services/console-hooks.ts).
 *
 * A hook only ever REPORTS; the answer is always `{}`, so nothing this listener says can allow a
 * tool, block one, or put words in a session's context. And nothing it HEARS is what lets a line be
 * typed: its token is in every launched session's settings, where any process of his can read it.
 */
export function startHookServer(): Promise<number> {
  return hooks.start();
}

function launchDir(): string {
  return join(app.getPath('userData'), 'launch');
}

/**
 * At startup: remove the `--settings` files of launches whose SkynetOS has gone. Each holds a hook
 * token (services/launch-settings.ts says why they are not removed sooner than their session ends).
 */
export function purgeLaunchSettings(): void {
  try {
    const result = purgeHookSettings(launchDir(), processAlive, process.pid);
    if (result.removed.length || result.failed.length) {
      console.log(`[console] removed ${result.removed.length} old hook settings file(s)${result.failed.length ? `; ${result.failed.length} could not be removed` : ''}`);
    }
  } catch (err) {
    console.warn(`[console] old hook settings were not removed: ${(err as Error).message}`);
  }
}

export function stopAgentPtys(): void {
  for (const [id, entry] of live) {
    try { entry.pty.kill(); } catch { /* already gone */ }
    if (entry.watch) clearTimeout(entry.watch);
    if (entry.ready) clearTimeout(entry.ready);
    if (entry.hookLook) clearTimeout(entry.hookLook);
    // Its exit handler may never run: SkynetOS is closing. The file with its token goes now.
    if (entry.settingsFile) removeHookSettings(entry.settingsFile);
    queue.forget(id);
    live.delete(id);
  }
  hooks.stop();
}

/* ───────────────────────────── a session ───────────────────────────── */

export interface AgentPtyRequest {
  /** The SkynetOS session row id. */
  sessionId: string;
  /** Names this launch's staged files, as terminal.ts does. */
  key: string;
  cwd: string;
  /** `claudeArgs().args`: flags and their values, never free text. */
  args: readonly string[];
  /** The staged briefing, if there is one. Named to the session, never put on the command line. */
  promptFile?: string;
  /** Called once, when the process has gone. */
  onExit: (code: number | null) => void;
  /** More flags, already resolved: the loadout's files, the comms server's config (services/loadout.ts). */
  extraArgs?: readonly string[];
  /** Added to the session's environment: who it is, for the comms tools. Never a secret. */
  env?: Record<string, string>;
}

export type AgentPtyResult = { ok: true; pid: number } | { ok: false; error: string };

export function embeddedAvailable(): { ok: boolean; reason: string | null } {
  if (!loadPty()) return { ok: false, reason: `NODE-PTY DID NOT LOAD — ${ptyLoadError ?? 'unknown'}` };
  if (!which('claude.exe')) return { ok: false, reason: 'CLAUDE.EXE IS NOT ON PATH — INSTALL CLAUDE CODE' };
  return { ok: true, reason: null };
}

export async function startAgentPty(request: AgentPtyRequest): Promise<AgentPtyResult> {
  const pty = loadPty();
  if (!pty) return { ok: false, error: `EMBEDDED TERMINAL UNAVAILABLE — ${ptyLoadError ?? 'node-pty did not load'}` };
  // ConPTY starts a real executable. `claude.cmd` (the npm shim) is a batch file and would need a
  // shell in between, which is the quoting problem launch-script.ts exists to avoid.
  const claude = which('claude.exe');
  if (!claude) return { ok: false, error: 'CLAUDE.EXE IS NOT ON PATH — INSTALL CLAUDE CODE (THE NATIVE INSTALLER)' };

  let url: string | null;
  try {
    await startHookServer();
    url = hooks.urlFor(request.sessionId);
  } catch (err) {
    return { ok: false, error: `HOOK SERVER DID NOT START — ${(err as Error).message}` };
  }
  if (!url) return { ok: false, error: 'HOOK SERVER DID NOT START — IT IS NOT LISTENING' };

  // The Workbench's hooks ride in the same file (services/claude-hooks.ts). When they cannot be
  // added, `withWorkbenchHooks` hands back the very settings it was given: the launch is unchanged.
  const settings = withWorkbenchHooks(hookSettings(url), request.sessionId);
  let settingsFile: string;
  try {
    settingsFile = writeHookSettings(launchDir(), request.key, process.pid, settings);
  } catch (err) {
    return { ok: false, error: `THE HOOK SETTINGS COULD NOT BE WRITTEN — ${(err as Error).message}` };
  }

  const args = [...request.args, ...(request.extraArgs ?? []), '--settings', settingsFile];
  /*
   * The briefing is a FILE the session is told to read, as it is for a popout. One short, fixed
   * sentence goes on the command line; the briefing's own text (quotes, newlines, paths) never does.
   */
  if (request.promptFile) {
    args.push(`Read the file ${request.promptFile.replace(/\\/g, '/')} now and follow it. It is your briefing from SkynetOS.`);
  }

  const cols = 120;
  const rows = 34;
  let child: Pty;
  try {
    child = pty.spawn(claude, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: request.cwd,
      env: { ...childEnv(process.env), CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1', ...(request.env ?? {}) }
    });
  } catch (err) {
    removeHookSettings(settingsFile);
    return { ok: false, error: `THE TERMINAL DID NOT START — ${(err as Error).message}` };
  }

  const entry: Live = {
    pty: child,
    status: initialStatus(request.sessionId, Date.now()),
    buffer: '',
    pending: '',
    flush: null,
    ready: null,
    cols,
    rows,
    onExit: request.onExit,
    feed: [],
    feedSeq: 0,
    screen: new TermScreen(cols, rows),
    blind: false,
    watch: null,
    clearSince: null,
    sending: Promise.resolve(),
    settingsFile,
    chunks: 0,
    hookLook: null,
    endNoted: false,
    trace: [],
    wrote: 0
  };
  closedFeeds.delete(request.sessionId);
  live.set(request.sessionId, entry);
  closed.delete(request.sessionId);

  child.onData((data) => {
    entry.chunks++;
    entry.buffer += data;
    if (entry.buffer.length > BUFFER_BYTES) entry.buffer = entry.buffer.slice(-BUFFER_BYTES);
    entry.pending += data;
    // The witness: what is on its screen is known from here on, in every phase. Bytes from a terminal
    // must never take main down: if they cannot be followed, the screen is from then on one that cannot be read.
    try { entry.screen.write(data); } catch (err) {
      if (!entry.blind) console.warn(`[console] a terminal could not be followed, and is no longer read: ${(err as Error).message}`);
      entry.blind = true;
    }
    entry.status = agentReduce(entry.status, { kind: 'output' }, Date.now());
    if (!entry.flush) {
      entry.flush = setTimeout(() => {
        entry.flush = null;
        const chunk = entry.pending;
        entry.pending = '';
        for (const listener of dataListeners) listener({ sessionId: request.sessionId, data: chunk });
      }, FLUSH_MS);
    }
    // The first screen keeps drawing for a second or two. READY is that drawing gone quiet.
    if (entry.status.phase === 'starting') armReady(request.sessionId, entry);
    // A question can appear in any phase: mid-turn (a permission prompt), or between turns (a folder to trust).
    armWatch(request.sessionId, entry, WATCH_MS);
  });

  child.onExit((event) => {
    if (entry.watch) { clearTimeout(entry.watch); entry.watch = null; }
    if (entry.hookLook) { clearTimeout(entry.hookLook); entry.hookLook = null; }
    /*
     * node-pty gives no exit code at all (undefined, not null) for a process that was killed
     * rather than one that returned. That undefined reached the sessions table as a bound
     * parameter and SQLite refused it, as an uncaught exception in main: William's "Provided
     * value cannot be bound to SQLite parameter 2", 2026-11-28, on pressing STOP.
     */
    const exitCode = typeof event?.exitCode === 'number' && Number.isFinite(event.exitCode) ? event.exitCode : null;
    if (entry.ready) { clearTimeout(entry.ready); entry.ready = null; }
    if (entry.flush) { clearTimeout(entry.flush); entry.flush = null; }
    if (entry.pending) {
      const chunk = entry.pending;
      entry.pending = '';
      for (const listener of dataListeners) listener({ sessionId: request.sessionId, data: chunk });
    }
    // The file with this session's hook addresses has no further use, and holds a token.
    if (entry.settingsFile) { removeHookSettings(entry.settingsFile); entry.settingsFile = null; }
    if (live.get(request.sessionId) === entry) {
      // Whatever was held for it will not be delivered: said in its conversation while it still has one.
      queue.forget(request.sessionId);
      const ended = agentReduce(entry.status, { kind: 'exit', code: exitCode }, Date.now());
      live.delete(request.sessionId);
      closed.set(request.sessionId, ended);
      endedBuffers.set(request.sessionId, entry.buffer);
      closedFeeds.set(request.sessionId, entry.feed);
      pushStatus();
    }
    // Bookkeeping about a process that has already gone must never take main down with it.
    try { entry.onExit(exitCode); } catch (err) { console.error('[console] exit handler failed:', (err as Error).message); }
  });

  pushStatus();
  return { ok: true, pid: child.pid };
}

/** What a closed session last showed, so its tab still reads after the process has gone. */
const endedBuffers = new Map<string, string>();

/** Drop everything remembered about a session the session manager has forgotten. */
export function forgetAgent(sessionId: string): void {
  closed.delete(sessionId);
  endedBuffers.delete(sessionId);
  closedFeeds.delete(sessionId);
  pushStatus();
}

/** The session's recent output and its size, for a tab that opens after the output was sent. */
export function agentBuffer(sessionId: string): { data: string; cols: number; rows: number } | null {
  const entry = live.get(sessionId);
  if (entry) return { data: entry.buffer, cols: entry.cols, rows: entry.rows };
  const old = endedBuffers.get(sessionId);
  return old === undefined ? null : { data: old, cols: 120, rows: 34 };
}

/**
 * Raw keys from the terminal view: exactly what the keyboard produced. NOT guarded, on purpose:
 * this is William's own typing in that terminal, at the desk or from a paired device, and Enter at
 * a prompt here is him answering it. Nothing but a terminal view calls it (`console:write`).
 *
 * His Enter is also what ends a wait that only a hook raised (review 4, 2026-11-30): one forged
 * `PermissionRequest` over a clear screen read NEEDS YOU for ever and refused his own line. If the
 * screen reads clear at the moment he presses Enter there, he has looked and there is nothing to
 * answer: the wait is over. A wait the screen has shown is not ended this way; that one ends when the
 * screen is seen to stop asking.
 */
export function writeAgent(sessionId: string, data: string): { ok: boolean; error?: string } {
  const entry = live.get(sessionId);
  if (!entry) return { ok: false, error: 'THAT SESSION IS NOT RUNNING' };
  if (typeof data !== 'string' || data.length > 100_000) return { ok: false, error: 'TOO MUCH INPUT AT ONCE' };
  const enter = data.includes('\r');
  // The screen as he saw it when he pressed: read before the key has any effect.
  const hookOnly = enter && entry.status.phase === 'needs-input' && entry.status.wait?.screen === false ? read(entry) : null;
  entry.pty.write(data);
  if (hookOnly?.state === 'clear') apply(sessionId, { kind: 'dismissed', busy: hookOnly.busy });
  // Enter is what answers a prompt or submits a line; the hooks and the screen say what it became.
  else if (enter) apply(sessionId, { kind: 'sent' });
  // And the screen is looked at again once the key has had its effect: a question answered is seen to be gone.
  armWatch(sessionId, entry, WATCH_MS);
  return { ok: true };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Reasons a later look might not give: a screen caught mid-redraw has no box on it, or cannot be read at all. */
const looksAgain = (why: Withheld): boolean => why === 'unknown' || why === 'no-box' || why === 'unseen';

interface Steady { why: Withheld | 'gone' | null; reading: ScreenReading | null }

/**
 * May a write go in NOW? Two looks `STEADY_MS` apart must both say yes, and the second one returns
 * in the same step as the caller's write: nothing the session draws can come between them.
 *
 * EVERY LOOK IS MADE AFTER PENDING TERMINAL OUTPUT HAS BEEN READ (`drained`). And a look whose timer
 * woke more than `LATE_MS` past its due time does not count as a yes: main's loop stalled, what it
 * read may be a moment behind what the session has drawn, and the looks start again (a few times;
 * then it is a no). A screen that cannot be read, or shows no box (or, at the Enter, not the words)
 * is looked at a few more times, since one look can land in a redraw; then it is a no. Any other
 * no is a no at once. `gone`: the session closed.
 */
async function steady(sessionId: string, entry: Live, from: LineFrom, stage: Stage, own?: string): Promise<Steady> {
  let yes = 0;
  let again = 0;
  let late = 0;
  let last: Steady = { why: 'unknown', reading: null };
  for (let n = 0; ; n++) {
    const due = performance.now() + (n === 0 ? 0 : STEADY_MS);
    if (n > 0) await sleep(STEADY_MS);
    await drained(entry);
    if (live.get(sessionId) !== entry) return { why: 'gone', reading: null };
    const lateMs = Math.max(0, performance.now() - due);
    // FROM HERE TO THE RETURN THERE IS NO AWAIT: the look that says yes and the caller's write are one step.
    const judged = judge(sessionId, entry, from, stage, own);
    const discounted = judged.why === null && lateMs > LATE_MS;
    if (entry.trace.length < 40) {
      entry.trace.push({
        stage, look: n + 1, phase: entry.status.phase, screen: judged.reading.state, box: judged.reading.box, busy: judged.reading.busy,
        background: entry.status.background ?? 0, lateMs: Math.round(lateMs), why: judged.why, discounted
      });
    }
    if (judged.why === null) {
      if (!discounted) { if (++yes >= 2) return { why: null, reading: judged.reading }; continue; }
      // Woken late: this look does not count, and neither does the one before it.
      yes = 0;
      last = { why: 'late', reading: judged.reading };
      if (++late > LATE_RESTARTS) return last;
      continue;
    }
    if (!looksAgain(judged.why)) return judged;
    yes = 0;
    last = judged;
    if (++again > UNREADABLE_LOOKS) return last;
  }
}

/**
 * THE ONE FUNCTION THAT TYPES A LINE AND PRESSES ENTER. Three writes to a session's input exist in
 * this file: raw keys (`writeAgent`, his own hands), and the two here.
 */
async function typeLine(sessionId: string, entry: Live, text: string, from: LineFrom): Promise<SendResult> {
  entry.trace = [];
  // BEFORE A CHARACTER: the screen read, no question on it, the prompt box SEEN and EMPTY, no witness waiting; and from outside, at rest.
  const before = await steady(sessionId, entry, from, 'words');
  if (before.why === 'gone') return { ok: false, error: 'THAT SESSION IS NOT RUNNING' };
  if (before.why) return { ok: false, error: refusalWords(sessionId, entry, 'words', before.why, before.reading) };
  // THE WORDS ARE NEVER KEYS A DIALOG COULD TAKE: pasted, unless they are his own digit-free line.
  entry.pty.write(from === 'own' && typedAsKeys(text) ? text : pasteSequence(text));
  entry.wrote++;

  // Enter as its own write, after the paste has been taken: inside the paste it would be text.
  await sleep(ENTER_AFTER_MS);

  // AGAIN, IN THE SAME STEP AS THE ENTER: the screen clear, and the box SEEN HOLDING THESE WORDS. Otherwise no Enter.
  const now = await steady(sessionId, entry, from, 'enter', text);
  if (now.why) {
    if (now.why === 'gone') return { ok: false, typed: true, error: TYPED_NOT_SENT.gone };
    const error = refusalWords(sessionId, entry, 'enter', now.why, now.reading);
    addFeedNote(sessionId, `A LINE WAS TYPED AND NOT SENT. ${error.slice('TYPED, NOT SENT — '.length)}`);
    return { ok: false, typed: true, error };
  }
  entry.pty.write('\r');
  entry.wrote++;
  /*
   * A built-in slash command (/model, /effort, /mcp, /compact) is not a turn: no hook follows it,
   * so claiming WORKING here left the tab WORKING for ever. A skill invoked by slash does start a
   * turn, and then `UserPromptSubmit` says so itself.
   */
  if (!text.startsWith('/')) apply(sessionId, { kind: 'sent' });
  return { ok: true };
}

/** What every door refuses before a look is taken, and then one line at a time. */
function typed(sessionId: string, text: string, from: LineFrom): Promise<SendResult> {
  const entry = live.get(sessionId);
  if (!entry) return Promise.resolve({ ok: false, error: 'THAT SESSION IS NOT RUNNING' });
  // The words as they will stand in its prompt box (no control character but a line break and a tab): what is written, and what is looked for before the Enter.
  const trimmed = typeof text === 'string' ? pasteText(text).trim() : '';
  if (!trimmed) return Promise.resolve({ ok: false, error: 'NOTHING TO SEND' });
  if (trimmed.length > MAX_PROMPT_CHARS) {
    return Promise.resolve({ ok: false, error: `TOO LONG — ${trimmed.length} CHARACTERS, THE LIMIT IS ${MAX_PROMPT_CHARS}` });
  }
  // One character in the prompt box answers Claude Code's survey and its transcript question, with no Enter.
  if (tooShortToSend(trimmed)) return Promise.resolve({ ok: false, error: TOO_SHORT_TO_SEND });
  // A first character that would switch its prompt box to shell mode (or open its help) is never typed from here.
  if (opensAMode(trimmed)) return Promise.resolve({ ok: false, error: OPENS_A_MODE });
  // One line at a time: a second one's words must not land between the first one's words and its Enter.
  const run = entry.sending.then(() => typeLine(sessionId, entry, trimmed, from));
  entry.sending = run.then(() => undefined, () => undefined);
  return run.catch((err: unknown): SendResult => ({ ok: false, error: `NOT SENT — ${(err as Error)?.message ?? 'IT COULD NOT BE TYPED'}` }));
}

/**
 * A whole prompt FROM OUTSIDE THE TERMINAL: pasted as one block, then submitted, and only into a
 * session at rest by every witness, its screen included (the header's rule 3). REFUSED when it is
 * not; nothing is held here. There is no argument that makes this anything else: a caller cannot
 * reach a turn in flight by leaving something out. `ok: false` with `typed: true` means the words
 * went in and the Enter did not.
 */
export function sendToAgent(sessionId: string, text: string): Promise<SendResult> {
  return typed(sessionId, text, 'outside');
}

/**
 * HIS OWN LINE from the console's prompt box (`console:send`, and no other caller: a test reads the
 * source for that). It may go in while a turn is running, as a key at the terminal does, and is
 * otherwise under the same rule as every line: the box seen empty for the words, the words seen in
 * the box for the Enter, never into a question. A one-line prompt with no digit in it is typed; the
 * rest is pasted.
 */
export function sendOwnLine(sessionId: string, text: string): Promise<SendResult> {
  return typed(sessionId, text, 'own');
}

/* ───────────────────────────── held until it is at rest ───────────────────────────── */

const queue = createAgentQueue({
  now: () => Date.now(),
  rest: (sessionId, first) => outsideVerdict(sessionId, first === true),
  send: (sessionId, text) => sendToAgent(sessionId, text),
  setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
  clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  note: (sessionId, line) => addFeedNote(sessionId, line),
  log: (line) => console.warn(`[console] ${line}`)
});

/**
 * Hand a session a line from OUTSIDE its terminal (a group post, a task, an agent's message, the
 * answer to a request): typed now if it is at rest, otherwise HELD and typed when it next is, or
 * refused, as `how.hold` says (services/agent-queue.ts). Never typed mid-turn, never into a question,
 * never into a prompt box that holds something.
 */
export function deliverToAgent(sessionId: string, text: string, how?: Delivery): Promise<DeliverResult> {
  const trimmed = typeof text === 'string' ? pasteText(text).trim() : '';
  if (!trimmed) return Promise.resolve({ ok: false, error: 'NOTHING TO SEND' });
  if (trimmed.length > MAX_PROMPT_CHARS) {
    return Promise.resolve({ ok: false, error: `TOO LONG — ${trimmed.length} CHARACTERS, THE LIMIT IS ${MAX_PROMPT_CHARS}` });
  }
  if (tooShortToSend(trimmed)) return Promise.resolve({ ok: false, error: TOO_SHORT_TO_SEND });
  if (opensAMode(trimmed)) return Promise.resolve({ ok: false, error: OPENS_A_MODE });
  if (!live.has(sessionId)) return Promise.resolve({ ok: false, error: 'THAT SESSION IS NOT RUNNING' });
  return queue.deliver(sessionId, trimmed, how);
}

/** How many lines are held for a session. */
export function heldForAgent(sessionId: string): number {
  return queue.held(sessionId);
}

export function resizeAgent(sessionId: string, cols: number, rows: number): { ok: boolean } {
  const entry = live.get(sessionId);
  if (!entry) return { ok: false };
  const c = Math.max(40, Math.min(400, Math.floor(cols)));
  const r = Math.max(10, Math.min(200, Math.floor(rows)));
  if (!Number.isFinite(c) || !Number.isFinite(r)) return { ok: false };
  if (c === entry.cols && r === entry.rows) return { ok: true };
  entry.cols = c;
  entry.rows = r;
  try { entry.pty.resize(c, r); } catch { return { ok: false }; }
  // The witness is resized with the terminal it follows; the session then redraws for the new size.
  try { entry.screen.resize(c, r); } catch { entry.blind = true; }
  return { ok: true };
}

export function markAgentSeen(sessionId: string): void {
  apply(sessionId, { kind: 'seen' });
}

export function killAgent(sessionId: string): boolean {
  const entry = live.get(sessionId);
  if (!entry) return false;
  try { entry.pty.kill(); } catch { /* already gone */ }
  return true;
}

export function isEmbeddedLive(sessionId: string): boolean {
  return live.has(sessionId);
}

/** STUCK is derived from the clock, so somebody has to look at the clock. Once a minute is enough. */
let staleTimer: NodeJS.Timeout | null = null;
export function startStaleWatch(): void {
  if (staleTimer) return;
  staleTimer = setInterval(pushStatus, 60_000);
  staleTimer.unref?.();
}
