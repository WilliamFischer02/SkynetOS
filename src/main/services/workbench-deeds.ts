import { atRest, type NotAtRest } from '@shared/agent-rest.js';
import { typable, type AgentPhase } from '@shared/agent-state.js';
import { isCredentialPath } from '@shared/globe-atlas.js';
import type { SessionInfo } from '@shared/ipc.js';
import type { BoardNode } from '@shared/types.js';
import { normalisePath } from '@shared/usage.js';
import type { AgentState } from '@shared/workbench-agents.js';
import { DEED_RULES, deedAllowed, type DeedBy, type DeedName, type DeedResult } from '@shared/workbench-deeds.js';

/**
 * Deeds, carried out (packages/shared/workbench-deeds.ts is the contract: the closed list, who may
 * ask for each, and that nothing on it destroys, discards or grants).
 *
 * The Workbench's window asks; this is where main answers. ONE function, `perform(deed, by)`, and
 * what comes back is done-and-said or a refusal in words he can read. Never a silent no, never a
 * pretended yes.
 *
 * WHAT IS CHECKED, IN THIS ORDER, before anything outside this file is touched:
 *
 *   1. it is a deed, and `by` is somebody    the payload came over IPC: it is read as untrusted
 *   2. `deedAllowed(deed, by)`               a hand never hands an agent words
 *   3. a view deed is the window's own       refused in words: main has nothing to do for it, and
 *                                            does not answer "ok" to something it did not do
 *   4. every path is under a trusted root,   absolute, no `..`; no secret BY ITS NAME (judged before
 *      is no secret, is real, and stays      the disk is asked, so the refusal is the same whether or
 *      there                                 not the secret exists); on the disk NOW; and where its
 *                                            links really lead is under a trusted root too and is no
 *                                            secret either (`isCredentialPath`: a key, an env file, a
 *                                            credential store, a browser's profile). FOR EVERY ASKER: a secret is
 *                                            not opened and not revealed by a hand, the mouse, a key
 *                                            or a sentence (2026-11-30, after a review opened
 *                                            `~/.claude/.credentials.json`, GitHub CLI's `hosts.yml`
 *                                            and `.npmrc` in an editor by a hand)
 *   5. every session and node is one that    looked up at this moment, never trusted from the window
 *      exists NOW
 *   6. and for `brief`                       the session is embedded and AT REST; the words are one
 *                                            line he could have typed; then they are typed, as given
 *
 * WHAT IT CAN REACH is `WorkbenchDeedsDeps`, and that is all of it: every outside effect is a
 * function handed in, each one something SkynetOS already does (the names beside each say where).
 * There is no function in it that stops, kills, deletes, discards, approves or writes raw keys, so
 * no deed, no bug here and no later edit to `perform` can do any of those without first adding a
 * dependency, in the open, to the list a test holds closed (test/workbench-deeds.test.ts).
 *
 * `brief`, THE ONE WITH TEETH (docs/07 § The console; docs/13 S6: a sentence never answers a prompt).
 * It is typed only into a session that is AT REST (`idle`, `done`):
 *
 *   - waiting on him: refused. Words typed into a permission prompt, then Enter, answer it.
 *   - mid-turn: refused too, and this is stricter than "refuse a waiting session". The console types
 *     the words and presses Enter 350 ms later (agent-pty.ts `sendToAgent`); a permission prompt can
 *     open in those 350 ms, and the Enter would then land on its highlighted Yes. At rest nothing is
 *     running that could ask. It is never queued for later either: a sentence that goes in minutes
 *     after it was said, with nobody watching, is not the sentence he said.
 *   - not known: refused. A fact that was not read is not treated as fine.
 *   - it is ONE LINE of at most `BRIEF_MAX` characters with no control character (`typable`), so an
 *     Escape, an Enter or a Ctrl+C can never ride in it. Since review 4 it goes in as a PASTE like
 *     every line from outside a terminal (typed words are keys, and a dialog that mounts as they
 *     arrive takes them: agent-pty.ts); a paste this short is put in the prompt box as plain text
 *     by the 2.1.332 program, by its code as read, not as seen live.
 *   - it is a sentence, not a command to Claude Code itself: a line that begins with `/`, `!` or `#`
 *     is one (`/clear` discards a conversation; `!` runs a shell line), and is refused.
 *   - nothing is added to it and nothing is composed for him.
 *
 * Pure of Electron: this file imports no service and no `electron`, so it runs under the tests as it
 * runs in main. The wiring (which real function is each dependency) is the integrators', and is
 * written out in `WorkbenchDeedsDeps` below.
 *
 * WIRING, for whoever joins it up:
 *
 *   the channel   `hologram:deed`: `(deed: WorkbenchDeed, by: DeedBy) => DeedResult` (a promise). (Built
 *                 2026-11-30 as that name: `workbench:*` are main's events.) The handler is the door,
 *                 services/workbench-door.ts, which refuses with the globe outside and binds a brief
 *                 to a sentence the voice pipeline heard, and only then calls `deeds.perform(deed, by)`.
 *   who may call  the JARVIS window ALONE: in `HOLOGRAM_ALLOWED`, and `registerIpc` refuses every other
 *                 sender (`isHologramSender`), the board included, as it does for the six `gestureOs:*`.
 *                 In neither `AGENT_METHODS` nor `REMOTE_METHODS`: an agent that could call it could
 *                 hand another agent words, and a phone could start a service on a desk nobody is at.
 *   armedConfirm  `ARMED_DOES_NOT_ASK`: every deed opens, shows or starts, as `node:open`,
 *                 `explorer:open` and `service:start` do, and none destroys, discards or grants; a
 *                 brief is a sentence's or a key's as `console:voice`'s tell is, and main refuses it
 *                 from a hand, from the mouse, and into a session that is not at rest. (It follows
 *                 that a brief must never be sent by a CLICK on something: Enter, or a sentence.)
 *   the deps      trustedRoots: `trustedRoots` (settings.ts) · look: `realpathSync.native` then
 *                 `statSync(real).isDirectory()`, null on a throw · sessions: `listSessions` ·
 *                 phase: `agentStatus(id)?.phase ?? null` (agent-pty.ts) · orbState: the agents'
 *                 report, when it is there · nodes: every `listBoards()` board that loads, `findNode` ·
 *                 showTab: `showConsole()` and `console:focus` to the console window, false with no
 *                 console window · openInEditor: `openWithEditor('notepadpp', path)` (editors.ts) is
 *                 exported today; VS Code's `openInVSCode` (shell-opener.ts) is not · reveal:
 *                 `shell.showItemInFolder`, or `shell.openPath` for a folder (backslashes) ·
 *                 showNode: `showBoard()` (tray.ts); NOTHING centres the board on a node from main
 *                 today, so until the board window is sent one event for it, answer `centred: false` ·
 *                 startService: `startService` (service-runner.ts; `already` from `serviceFor`) ·
 *                 typeLine: `sendToAgent` (agent-pty.ts), never `writeAgent`.
 */

/** A brief is one plain line: the console's own limit for a one-line prompt (`typable`). It is pasted, not typed as keys (review 4). */
export const BRIEF_MAX = 600;

/** The longest path, node id or session id a deed may carry. Windows' own long-path limit; ids are far shorter. */
const PATH_MAX = 32_767;
const ID_MAX = 200;

/** What the disk says of a path now, with every link followed. */
export interface DeedLook {
  /** Where it really is. */
  real: string;
  dir: boolean;
}

export interface DeedNode {
  boardId: string;
  node: BoardNode;
}

/**
 * Everything `perform` can reach. Each is a thing SkynetOS already does; the integrators hand in the
 * real one, a test hands in a fake.
 */
export interface WorkbenchDeedsDeps {
  /** services/settings.ts `trustedRoots()`: the dev roots, the user profile, the data home; normalised. */
  trustedRoots(): readonly string[];
  /** The disk, NOW: `fs.realpathSync.native` then `statSync`. Null when nothing is there. */
  look(path: string): DeedLook | null;
  /** services/session-manager.ts `listSessions()`. */
  sessions(): readonly SessionInfo[];
  /** services/agent-pty.ts `agentStatus(id)?.phase ?? null`: an embedded session's phase NOW; null for one SkynetOS does not hold. */
  phase(sessionId: string): AgentPhase | null;
  /** The agents' report's word on a session (services/workbench-agents.ts), when that service is there: a second witness that it is waiting. */
  orbState?(sessionId: string): AgentState | null;
  /** services/board-store.ts: every board that loads NOW that has a node with this id (`listBoards`, `loadBoard`, `findNode`). */
  nodes(nodeId: string): readonly DeedNode[];
  /** services/console-window.ts: `showConsole()` and the `console:focus` event, as "switch to the … agent" does. False when this run has no console window. It types nothing. */
  showTab(boardId: string, nodeId: string): boolean;
  /** services/editors.ts `openWithEditor` (or shell-opener.ts's VS Code): opens a file in an editor. It never runs the file. */
  openInEditor(path: string): Promise<{ ok: boolean; error?: string }>;
  /** services/shell-opener.ts `revealInExplorer`: `shell.showItemInFolder`, or `shell.openPath` for a folder. */
  reveal(path: string, dir: boolean): void;
  /** services/tray.ts `showBoard()`, and the board window told which node to centre on. `centred` false when it could only be shown. */
  showNode(boardId: string, nodeId: string): { shown: boolean; centred: boolean };
  /** services/service-runner.ts `startService`. `already`: it was running. */
  startService(boardId: string, node: BoardNode): { ok: boolean; error?: string; already?: boolean };
  /** services/agent-pty.ts `sendToAgent`: a line FROM OUTSIDE the terminal: pasted into an embedded session at rest, then Enter, under the screen rule there. NOT `writeAgent` (raw keys). */
  typeLine(sessionId: string, text: string): { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>;
}

/** The names of everything `perform` can reach. A dependency added to the interface and not here is a type error; a test reads this list. */
export const WORKBENCH_DEEDS_DEPS = [
  'trustedRoots', 'look', 'sessions', 'phase', 'orbState', 'nodes', 'showTab', 'openInEditor', 'reveal', 'showNode', 'startService', 'typeLine'
] as const satisfies readonly (keyof WorkbenchDeedsDeps)[];
type EveryDepIsListed = Exclude<keyof WorkbenchDeedsDeps, (typeof WORKBENCH_DEEDS_DEPS)[number]> extends never ? true : never;
const everyDepIsListed: EveryDepIsListed = true;
void everyDepIsListed;

export interface WorkbenchDeeds {
  /** Carry out one deed, asked for by `by`. Both arrive from a window: both are read as untrusted. */
  perform(deed: unknown, by: unknown): Promise<DeedResult>;
}

const no = (error: string): DeedResult => ({ ok: false, error });
const yes = (said: string): DeedResult => ({ ok: true, said });

const BYS: readonly DeedBy[] = ['hand', 'mouse', 'key', 'voice'];
const isBy = (value: unknown): value is DeedBy => typeof value === 'string' && (BYS as readonly string[]).includes(value);
const isDeedName = (value: unknown): value is DeedName => typeof value === 'string' && Object.prototype.hasOwnProperty.call(DEED_RULES, value);

/** A name fit to say back: upper case, printable, short. Whatever arrived, the refusal is still a sentence. */
function sayable(value: unknown, max = 40): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
  const clean = text.replace(/[^\x20-\x7e]/g, '?').trim().toUpperCase();
  return clean.length > max ? `${clean.slice(0, max - 2)}..` : clean || 'NOTHING';
}

const WORDS: Record<DeedName, string> = {
  'lens': 'THE LENS', 'bring': 'BRING', 'station': 'A STATION', 'thread': 'THE THREAD', 'back': 'BACK', 'filter-session': 'THE FILTER', 'since': 'SINCE',
  'go-to-terminal': 'GO TO TERMINAL', 'open-in-editor': 'OPEN IN EDITOR', 'reveal': 'REVEAL', 'open-node': 'OPEN NODE', 'start-service': 'START SERVICE', 'brief': 'A BRIEF'
};

const WHO: Record<DeedBy, string> = { hand: 'A HAND', mouse: 'THE MOUSE', key: 'A KEY', voice: 'A SENTENCE' };

/** Why a brief did not go in, for each way a session can be not at rest (packages/shared/agent-rest.ts). */
const NOT_AT_REST: Record<NotAtRest, (agent: string) => string> = {
  'waiting': (agent) => `${agent} IS WAITING ON YOU — WORDS SENT NOW COULD LAND IN ITS PROMPT, AND A SENTENCE NEVER ANSWERS ONE. ANSWER IT IN THE CONSOLE FIRST. NOTHING SENT`,
  'unknown': (agent) => `I CANNOT TELL WHAT ${agent} IS DOING — NOTHING SENT`,
  'starting': (agent) => `${agent} IS STILL STARTING — NOTHING SENT. SAY IT AGAIN IN A MOMENT`,
  'ended': (agent) => `${agent} HAS CLOSED — NOTHING SENT`,
  'failed': (agent) => `${agent}'S LAST TURN FAILED — LOOK AT ITS TAB FIRST. NOTHING SENT`,
  'mid-turn': (agent) => `${agent} IS MID-TURN — A BRIEF GOES IN AT REST, SO THAT IT CAN NEVER LAND IN A PROMPT. SAY IT AGAIN WHEN IT IS DONE. NOTHING SENT`,
  // The three reasons packages/shared/agent-rest.ts gained in review 4 (its screen and its `Stop` hook as witnesses). A
  // deed asks `atRest` with neither witness today, so none of them is reached from here yet; each has its words all the same.
  'background': (agent) => `${agent} STILL HAS A SUBAGENT OR A BACKGROUND TASK RUNNING, AND ONE CAN ASK SOMETHING AT ANY MOMENT — A BRIEF GOES IN AT REST. SAY IT AGAIN WHEN THAT IS OVER. NOTHING SENT`,
  'draft': (agent) => `${agent}'S PROMPT BOX IS NOT EMPTY — SEND OR CLEAR WHAT IS THERE, IN ITS TERMINAL. NOTHING SENT`,
  'no-box': (agent) => `${agent}'S PROMPT BOX WAS NOT SEEN ON ITS SCREEN, SO I CANNOT TELL WHERE WORDS WOULD LAND — LOOK AT ITS TERMINAL. NOTHING SENT`
};

/** The last part of a path: what is said back. The whole path stays out of the words (docs/07 § Streaming safety). */
const baseName = (path: string): string => sayable(path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path, 60);

const labelOf = (node: BoardNode): string => sayable(node.name, 48);

export function createWorkbenchDeeds(deps: WorkbenchDeedsDeps): WorkbenchDeeds {
  const underRoot = (path: string): boolean => {
    const p = normalisePath(path);
    return deps.trustedRoots().some((root) => {
      const r = normalisePath(root);
      return r.length > 0 && (p === r || p.startsWith(`${r}/`));
    });
  };

  /**
   * Check 4. The path as it was given, what the disk says of it, or the refusal.
   *
   * THE ORDER IS PART OF THE RULE (2026-11-30, after a review): a refusal must not say whether a secret
   * EXISTS. The disk used to be asked before the secret test, so `reveal .ssh/id_ed25519` answered IS A
   * SECRET and `reveal .ssh/id_rsa` answered TARGET NOT FOUND: a window could list a credential store by
   * asking. Now the NAME is judged first, and a secret by its name gets the same words whether or not it
   * is there; then the disk; then where the path really is, judged again.
   *
   * A SHORT NAME (`ssh~1/id_ed2~1`) is a second spelling the name test cannot read, and only the disk
   * knows what it stands for. So for a path spelled with one, "it is not there" and "it is a secret" are
   * ONE answer: neither can be told from the other by asking. An ordinary file by its short name still opens.
   */
  const realPath = (raw: unknown, what: string): { ok: true; path: string; look: DeedLook } | { ok: false; error: string } => {
    if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: `${what} NEEDS A PATH — NONE WAS GIVEN` };
    if (raw.length > PATH_MAX || /[\x00-\x1f]/.test(raw)) return { ok: false, error: `${what} WAS GIVEN SOMETHING THAT IS NOT A PATH` };
    const name = baseName(raw);
    if (!/^[a-zA-Z]:[\\/]/.test(raw) && !raw.startsWith('\\\\') && !raw.startsWith('//')) return { ok: false, error: `${name} IS NOT A FULL PATH — ${what} NEEDS ONE` };
    if (raw.split(/[\\/]/).includes('..')) return { ok: false, error: `${name}: A PATH WITH ".." IN IT IS REFUSED` };
    // Outside the trusted folders the disk is not asked at all: the answer says nothing of what is there.
    if (!underRoot(raw)) return { ok: false, error: `${name} IS OUTSIDE YOUR TRUSTED FOLDERS — ${what} IS REFUSED THERE` };
    // A SECRET, by its name or by where it lies: not opened and not shown from here, whoever asks. Said BEFORE the
    // disk is asked, so it is said alike of one that is there and one that is not.
    const secret = { ok: false as const, error: `${name} IS A SECRET — IT IS NOT OPENED OR SHOWN FROM HERE, WHOEVER ASKS. OPEN IT YOURSELF` };
    if (isCredentialPath(raw)) return secret;
    const short = raw.split(/[\\/]/).some((segment) => /~\d/.test(segment));
    const shortRefusal = { ok: false as const, error: `${name} IS NOT ON THE DISK UNDER THAT SHORT NAME, OR IT IS A SECRET — EITHER WAY IT IS NOT OPENED OR SHOWN FROM HERE. USE ITS FULL NAME` };
    let look: DeedLook | null = null;
    try { look = deps.look(raw); } catch { look = null; }
    if (!look) return short ? shortRefusal : { ok: false, error: `TARGET NOT FOUND — ${name} IS NOT ON THE DISK NOW` };
    // A link or a junction inside a trusted folder can lead anywhere: where it LEADS is what is opened.
    if (!underRoot(look.real)) return { ok: false, error: `${name} IS A LINK THAT LEADS OUTSIDE YOUR TRUSTED FOLDERS — ${what} IS REFUSED` };
    // And the secret test again, on the path as the disk really has it (a link to a key, a short name of one).
    if (isCredentialPath(look.real)) return short ? shortRefusal : secret;
    return { ok: true, path: raw, look };
  };

  /** Check 5, for a session: one SkynetOS is running NOW, by its own id or by Claude Code's. */
  const liveSession = (raw: unknown, what: string): { ok: true; session: SessionInfo } | { ok: false; error: string } => {
    if (typeof raw !== 'string' || !raw || raw.length > ID_MAX) return { ok: false, error: `${what} NEEDS A SESSION — NONE WAS NAMED` };
    let list: readonly SessionInfo[] = [];
    try { list = deps.sessions(); } catch { list = []; }
    const known = list.filter((s) => s.id === raw || (s.claudeSessionId !== null && s.claudeSessionId === raw));
    const live = known.find((s) => s.state === 'running' || s.state === 'starting');
    if (live) return { ok: true, session: live };
    if (known.length > 0) return { ok: false, error: `${sayable(known[0]!.nodeName, 48)} IS NOT RUNNING NOW — ITS SESSION HAS ENDED` };
    return { ok: false, error: 'THAT SESSION IS NOT ONE SKYNETOS IS RUNNING NOW' };
  };

  /** Check 5, for a node: on a board that loads NOW. `board/node` names one exactly; a bare id must be the only one. */
  const boardNode = (raw: unknown, what: string): { ok: true; at: DeedNode } | { ok: false; error: string } => {
    if (typeof raw !== 'string' || !raw || raw.length > ID_MAX) return { ok: false, error: `${what} NEEDS A BOARD NODE — NONE WAS NAMED` };
    const slash = raw.indexOf('/');
    const boardId = slash > 0 ? raw.slice(0, slash) : null;
    const nodeId = slash > 0 ? raw.slice(slash + 1) : raw;
    let found: readonly DeedNode[] = [];
    try { found = deps.nodes(nodeId); } catch { found = []; }
    const mine = boardId === null ? found : found.filter((f) => f.boardId === boardId);
    if (mine.length === 0) return { ok: false, error: `NO NODE ${sayable(raw)} IS ON THE BOARD NOW` };
    if (mine.length > 1) return { ok: false, error: `${mine.length} BOARDS HAVE A NODE ${sayable(nodeId)} (${mine.map((f) => sayable(f.boardId, 16)).join(', ')}) — OPEN IT FROM THE BOARD` };
    return { ok: true, at: mine[0]! };
  };

  const perform = async (rawDeed: unknown, rawBy: unknown): Promise<DeedResult> => {
    // 1. It is a deed, and somebody asked.
    if (!rawDeed || typeof rawDeed !== 'object' || Array.isArray(rawDeed)) return no('THAT IS NOT A DEED');
    const deed = rawDeed as Record<string, unknown>;
    const name = deed['deed'];
    if (!isDeedName(name)) return no(`${sayable(name)} IS NOT A DEED — NOTHING DONE`);
    if (!isBy(rawBy)) return no(`${WORDS[name]}: NOBODY I KNOW ASKED (${sayable(rawBy, 16)}) — NOTHING DONE`);
    const by = rawBy;

    // 2. May this one ask for it at all?
    if (!deedAllowed(name, by)) {
      return no(name === 'brief'
        ? `${WHO[by]} NEVER HANDS AN AGENT WORDS — SAY IT, OR TYPE IT`
        : `${WORDS[name]} IS NOT ${WHO[by]}'S TO ASK FOR`);
    }

    // 3. A view deed changes only what the window shows: there is nothing here to do, and it is said.
    if (DEED_RULES[name].class === 'view') return no(`${WORDS[name]} CHANGES ONLY WHAT THE JARVIS WINDOW SHOWS — MAIN HAS NOTHING TO DO FOR IT`);

    switch (name) {
      case 'open-in-editor': {
        const at = realPath(deed['path'], WORDS[name]);
        if (!at.ok) return no(at.error);
        const file = baseName(at.path);
        if (at.look.dir) return no(`${file} IS A FOLDER — AN EDITOR NEEDS A FILE`);
        try {
          const result = await deps.openInEditor(at.path);
          return result.ok ? yes(`${file} IS OPEN IN THE EDITOR`) : no(result.error ?? `${file} DID NOT OPEN IN THE EDITOR`);
        } catch (err) {
          return no(`${file} DID NOT OPEN — ${sayable((err as Error)?.message, 80)}`);
        }
      }

      case 'reveal': {
        const at = realPath(deed['path'], WORDS[name]);
        if (!at.ok) return no(at.error);
        try { deps.reveal(at.path, at.look.dir); } catch (err) { return no(`${baseName(at.path)} WAS NOT SHOWN — ${sayable((err as Error)?.message, 80)}`); }
        return yes(`${baseName(at.path)} IS SHOWN IN EXPLORER`);
      }

      case 'go-to-terminal': {
        const found = liveSession(deed['session'], WORDS[name]);
        if (!found.ok) return no(found.error);
        const s = found.session;
        const agent = sayable(s.nodeName, 48);
        // Its tab is its node's: a node that has left the board has no tab to show.
        let onBoard = false;
        try { onBoard = deps.nodes(s.nodeId).some((f) => f.boardId === s.boardId); } catch { onBoard = false; }
        if (!onBoard) return no(`${agent} IS NO LONGER ON THE BOARD — IT HAS NO TAB`);
        let shown = false;
        try { shown = deps.showTab(s.boardId, s.nodeId); } catch { shown = false; }
        if (!shown) return no(`THE CONSOLE IS NOT OPEN IN THIS RUN — ${agent}'S TAB CANNOT BE SHOWN`);
        return yes(s.mode === 'embedded' ? `${agent}'S TAB IS IN FRONT` : `${agent}'S TAB IS IN FRONT — IT RUNS IN ITS OWN WINDOW, SO ITS TERMINAL IS NOT IN THE CONSOLE`);
      }

      case 'open-node': {
        const found = boardNode(deed['node'], WORDS[name]);
        if (!found.ok) return no(found.error);
        const label = labelOf(found.at.node);
        let shown = { shown: false, centred: false };
        try { shown = deps.showNode(found.at.boardId, found.at.node.id); } catch { shown = { shown: false, centred: false }; }
        if (!shown.shown) return no(`THE BOARD COULD NOT BE SHOWN — ${label} IS STILL THERE`);
        return yes(shown.centred ? `THE BOARD — ${label}` : `THE BOARD IS IN FRONT — IT COULD NOT BE CENTRED ON ${label}`);
      }

      case 'start-service': {
        const found = boardNode(deed['node'], WORDS[name]);
        if (!found.ok) return no(found.error);
        const { boardId, node } = found.at;
        const label = labelOf(node);
        if (node.kind !== 'service.process') return no(`${label} IS NOT A SERVICE (${sayable(node.kind, 24)}) — NOTHING STARTED`);
        try {
          const result = deps.startService(boardId, node);
          if (!result.ok) return no(`${label} DID NOT START — ${result.error ?? 'NO REASON GIVEN'}`);
          return yes(result.already ? `${label} WAS ALREADY RUNNING` : `${label} STARTED`);
        } catch (err) {
          return no(`${label} DID NOT START — ${sayable((err as Error)?.message, 80)}`);
        }
      }

      case 'brief': {
        // 5. The session, NOW.
        const found = liveSession(deed['session'], WORDS[name]);
        if (!found.ok) return no(found.error);
        const s = found.session;
        const agent = sayable(s.nodeName, 48);
        if (s.mode !== 'embedded') return no(`${agent} RUNS IN ITS OWN WINDOW — THERE IS NO WAY IN FROM HERE. NOTHING SENT`);
        // 6a. Waiting: its words could land in a prompt. Two witnesses; either one is enough.
        let phase: AgentPhase | null = null;
        let orb: AgentState | null = null;
        try { phase = deps.phase(s.id); } catch { phase = null; }
        try { orb = deps.orbState ? (deps.orbState(s.id) ?? (s.claudeSessionId ? deps.orbState(s.claudeSessionId) : null)) : null; } catch { orb = null; }
        // THE at-rest check (packages/shared/agent-rest.ts): the one the spoken "tell <agent>" asks too.
        const verdict = atRest(phase, orb);
        if (!verdict.rest) return no(NOT_AT_REST[verdict.why](agent));
        // 6b. The words: his, one plain line.
        const text = deed['text'];
        if (typeof text !== 'string' || !text.trim()) return no(`TELL ${agent} WHAT? THERE WERE NO WORDS — NOTHING SENT`);
        if (text.length > BRIEF_MAX) return no(`A BRIEF IS ONE LINE OF AT MOST ${BRIEF_MAX} CHARACTERS — THIS ONE IS ${text.length}. SAY LESS, OR TYPE IT IN THE CONSOLE. NOTHING SENT`);
        if (!typable(text)) return no('A BRIEF IS ONE LINE — THIS ONE HAS A LINE BREAK OR A CONTROL CHARACTER IN IT. NOTHING SENT');
        if (/^\s*[/!#]/.test(text)) return no('A BRIEF IS A SENTENCE — ONE THAT BEGINS WITH / ! OR # IS A COMMAND TO CLAUDE CODE ITSELF. NOTHING SENT');
        try {
          // It looks at the session's own screen before the words and again before the Enter (agent-pty.ts), and answers after.
          const sent = await deps.typeLine(s.id, text);
          return sent.ok ? yes(`SENT TO ${agent}`) : no(`NOT SENT TO ${agent} — ${sent.error ?? 'NO REASON GIVEN'}`);
        } catch (err) {
          return no(`NOT SENT TO ${agent} — ${sayable((err as Error)?.message, 80)}`);
        }
      }

      default:
        // A deed added to the contract and not built here: said, not swallowed.
        return no(`${WORDS[name]} IS NOT BUILT IN MAIN YET — NOTHING DONE`);
    }
  };

  return { perform };
}
