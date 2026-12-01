/**
 * Intent resolution: spoken or gestured words in, a typed command out.
 *
 * The Face's brief, 2026-09-11: "One intent bus, several producers: voice, gesture, the panel, you."
 * The bus it feeds already exists — `Command` in commands.ts, applied in main with an inverse and
 * one shared history. So this is not a new layer. It is the missing half of the old one: the part
 * that turns "move the stalker left two" into `{ type: 'node.move', nodeId: 'a1_stalker', pos }`.
 *
 * Everything here is PURE. No IPC, no store, no clock, no randomness. That is deliberate:
 *
 *   - it is the only part of voice control that can be tested without a microphone, and it is
 *     where every interesting mistake lives (a misheard name, an ambiguous room, a missing number);
 *   - gesture will reach the same function with words assembled from a pointing hand and a held
 *     pose, so the two producers cannot drift apart;
 *   - the DECISION about what a voice may do is not taken here. The caller supplies the actor, and
 *     main applies docs/07's policy to it. A parser that quietly attributed itself to `user` would
 *     be laundering authority, which is exactly what `callAsAgent` exists to prevent.
 *
 * What it deliberately does NOT do: destroy anything. A heard deletion comes back as `confirm`,
 * never as a command, because docs/07 gives that decision to a human in that exchange and a
 * microphone is not a human. Nothing in here can produce an approved destructive request.
 */

import type { BoardEdge, BoardNode, EdgeKind } from './types.js';
import { EDGE_KINDS } from './types.js';
import type { Actor, CommandRequest } from './commands.js';
import {
  CATALOGUE_ACT,
  browserFor,
  catalogueLabel,
  catalogueStep,
  matchApp,
  matchCatalogue,
  parseDesktopCommand,
  parseOpenRequest,
  parseReachCommand,
  severalClauses,
  siteCatalogue,
  type AppEntry,
  type CatalogueEntry,
  type DesktopPlan,
  type DictateTargetRequest,
  type HologramSplitRequest
} from './desktop.js';
import {
  VOICE_DELETION,
  VOICE_DELETION_REFUSAL,
  boardAnswer,
  boardWrite,
  matchAcrossBoards,
  matchRoom,
  moveBetweenRoomsRefusal,
  parseMoveToRoom,
  parseNotes,
  rawValue,
  whichOne,
  type BoardHit,
  type BoardOp,
  type RoomTarget
} from './board-voice.js';
import type { GestureControlRequest, HologramControl, HologramControlId, HologramDropdown, HologramPanel } from './hologram-control.js';
import { GESTURE_SAY } from './gesture-os-words.js';
import { pageOrNode } from './phrasebook.js';
import { teachStartLine } from './teach.js';
import { parseConsoleCommand, type AgentName, type ConsoleOp } from './console-voice.js';
import { parseWorkbenchSentence } from './workbench-sentences.js';

/** What the resolver is allowed to know: one room, and what is selected in it. */
export interface IntentContext {
  boardId: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  /** "it", "that", "this one". */
  selectedId?: string | null;
  /** Who is speaking, decided by the caller and enforced in main. Never assumed here. */
  actor: Actor;
  /**
   * Desktop control (docs/11): the programs a spoken name can mean, and how many monitors there
   * are. Absent or empty means no sentence becomes a desktop plan, and "open X" is the board's.
   */
  apps?: readonly AppEntry[];
  monitors?: number;
  /**
   * 2026-11-11 (docs/11 § Desktop control → Bookmarks by voice): the merged catalogue, the named
   * sites and William's bookmarks (`mergeCatalogue`, from services/bookmarks.ts). Absent: the named
   * sites only, and a sentence that names a browser or says "bookmark" is handed to main, which
   * holds the bookmarks, instead of to a board node.
   */
  catalogue?: readonly CatalogueEntry[];
  /**
   * 2026-09-27, the board by voice (packages/shared/board-voice.ts): every node on every board,
   * from the renderer's cached index. Absent means this room only, as before.
   */
  boards?: readonly BoardHit[];
  /** Inside a room (the stack is deeper than the root): "go back" and "up" ascend. */
  inRoom?: boolean;
  /** A read-back board edit is waiting for "go" or "no" (src/renderer/ui/boardVoice.ts). */
  pendingEdit?: boolean;
  /**
   * 2026-11-28, the console by voice (console-voice.ts): every agent on every board, by name.
   * Absent or empty means no sentence is read as a console command.
   */
  agents?: readonly AgentName[];
  /**
   * 2026-11-30, the Workbench by voice (workbench-sentences.ts): he is INSIDE the globe. Only then is
   * a sentence read as one for the Workbench (`workbenchIntent`). Absent or false, none is, and
   * every sentence means exactly what it meant.
   */
  workbench?: { inside: boolean };
}

/** Things that change the view rather than the board. No undo entry, nothing written. */
export type ViewAction =
  /**
   * Hand the board to the cameras, or take it back. William, 2026-09-11: "if any variation of the
   * phrase 'give me manual control', 'manual controls on', 'activate manual controls', or 'give me
   * the controls' — anything like that, I want it to activate gesture control."
   */
  | { type: 'gestureControl'; on: boolean }
  /** Close the microphone by voice. Opening it by voice is impossible by construction: it is not listening. */
  | { type: 'voiceControl'; on: boolean }
  /**
   * Send words to the Face (the claude.ai conversation), and only because William said so: "ask
   * the face …", "tell the face …". Since 2026-09-24 an unrecognised sentence is answered by JARVIS
   * himself (docs/11 § Conversation); this is the one way a sentence still reaches claude.ai.
   */
  | { type: 'faceSend'; text: string }
  /** Open or leave THE MATRIX. */
  | { type: 'matrix'; open: boolean }
  /**
   * "Jarvis, stop." Speech stops, a running desktop plan halts, the caption clears: what Esc does
   * in the hologram window. Not the microphone: that is "stop listening", which closes it.
   */
  | { type: 'stop' }
  | { type: 'select'; nodeId: string }
  | { type: 'clearSelection' }
  | { type: 'open'; nodeId: string }
  | { type: 'descend'; nodeId: string }
  | { type: 'ascend' }
  | { type: 'zoom'; to: 'in' | 'out' | number }
  | { type: 'undo' }
  | { type: 'redo' };

export type Intent =
  /** Ready for the bus. */
  | { kind: 'command'; request: CommandRequest; say: string }
  /** Destructive. Needs a human's yes in this exchange; the request carries no approval. */
  | { kind: 'confirm'; request: CommandRequest; say: string; because: string }
  /** Renderer only. `confidence` (0..1, 2026-11-11): how well the words named the node, when one was named. */
  | { kind: 'view'; action: ViewAction; say: string; confidence?: number }
  /**
   * The desktop, not the board: open a program on a monitor, place a window, open a site. Runs
   * through `desktop:run` (user-only), which refuses unless William has switched desktop control
   * on. Made only when the words name a program in the catalogue or a known site, so a board node
   * called the same thing as nothing installed still opens as a node.
   */
  | { kind: 'desktop'; plan: DesktopPlan; say: string; confidence?: number }
  /**
   * A control in the JARVIS Voice window, by voice: a panel, a dropdown, a switch, a button. Sent
   * through the user-only `hologram:control`; the renderer presses the control with that id
   * exactly as a click would (packages/shared/hologram-control.ts).
   */
  | { kind: 'hologram'; control: HologramControl; say: string }
  /**
   * A saved desktop action, by name: "do the morning setup". Main matches the name against what
   * TRAIN ACTION recorded, says which one it will run, and runs it under the desktop switch.
   */
  | { kind: 'action'; name: string; say: string }
  /**
   * 2026-09-27: the board by voice, on any board (board-voice.ts): go to a room, select, open,
   * inspect or zoom to a node, a rename or a note READ BACK before it lands, or the "go" / "no"
   * that answers a read-back. Never destructive: `boardWrite` builds no DESTRUCTIVE command.
   */
  | { kind: 'board'; op: BoardOp; say: string; confidence?: number }
  /** 2026-09-27: aim dictation at a window, press Enter there, or stop (`dictate:setTarget`). */
  | { kind: 'dictate'; request: DictateTargetRequest; say: string }
  /** 2026-09-27: a chip's terminal left on monitor one, JARVIS beside it (`hologram:split`). */
  | { kind: 'split'; request: HologramSplitRequest; say: string }
  /**
   * 2026-11-28: the console (docs/12): who needs him, switch to an agent's tab, what one is
   * waiting on, a prompt for one, start or stop one. Runs through the user-only `console:voice`.
   */
  | { kind: 'console'; op: ConsoleOp; say: string }
  /** Two or more nodes fit the words equally well. Ask, do not guess. */
  | { kind: 'ambiguous'; say: string; candidates: { id: string; name: string }[] }
  /**
   * Not acted on. `understood: false` means the words were not a command at all — voice sends those to
   * the Face as a question. `true` means a command was recognised but could not be carried out ("I do not
   * see anything here called…"), which is not a question and is not sent anywhere.
   */
  | {
      kind: 'unknown'; say: string; heard: string; understood: boolean;
      /**
       * M13.3: "open <something that is neither a node nor a catalogue program>" was understood as
       * an open and refused, but it may be a desktop request the rules cannot express ("open my
       * most recent project in After Effects"). The voice path offers it to the planner
       * (`desktop:plan`) before saying the refusal.
       */
      plannable?: boolean;
    };

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20
};

/**
 * `to`, `too` and `for` are in that table because whisper hears them for `two` and `four` — but
 * they are also ordinary words, so they only count as numbers where a number is expected.
 */
const DIRECTIONS: Record<string, { dx: number; dy: number }> = {
  left: { dx: -1, dy: 0 }, west: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 }, east: { dx: 1, dy: 0 },
  up: { dx: 0, dy: -1 }, north: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 }, south: { dx: 0, dy: 1 }
};

/** Words that carry no identity: said by people, and inserted by whisper. */
const FILLER = new Set([
  'the', 'a', 'an', 'my', 'that', 'node', 'nodes', 'chip', 'box', 'one', 'thing', 'please',
  'jarvis', 'component', 'part'
]);

const PRONOUNS = new Set(['it', 'that', 'this', 'this one', 'that one', 'the selection', 'selected']);

export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (text: string): string[] => (text ? normalise(text).split(' ') : []);

/** Strip the wake word and the politeness people put in front of a command. */
export function stripPreamble(text: string): string {
  let out = normalise(text);
  const openers = [
    'jarvis', 'hey jarvis', 'ok jarvis', 'okay jarvis',
    'could you', 'can you', 'would you', 'will you', 'please', 'i want you to', 'i need you to',
    'go ahead and', 'let s', 'lets'
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const opener of openers) {
      if (out === opener) return '';
      if (out.startsWith(`${opener} `)) {
        out = out.slice(opener.length + 1);
        changed = true;
      }
    }
  }
  return out.trim();
}

/** A number, spoken or digital. `undefined` when the words are not a count. */
function countOf(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const t = normalise(text);
  if (/^\d+$/.test(t)) return Number(t);
  if (t in NUMBER_WORDS) return NUMBER_WORDS[t];
  return undefined;
}

/**
 * How well a phrase names a node, 0 (not at all) to 100 (exactly).
 *
 * Whisper does not hear board names cleanly: "THE STALKER" comes back as "the stalker", "stalker",
 * or "stocker". So this scores on tokens rather than characters, ignores filler, and knows a
 * designator when it hears one.
 */
export function scoreNode(phrase: string, node: Pick<BoardNode, 'name' | 'designator' | 'id' | 'tags'>): number {
  const query = words(phrase).filter((w) => !FILLER.has(w));
  if (!query.length) return 0;
  const nameWords = words(node.name).filter((w) => !FILLER.has(w));
  const name = nameWords.join(' ');
  const asked = query.join(' ');
  if (!name) return 0;

  if (name === asked) return 100;
  if (node.designator && normalise(node.designator) === asked) return 96;
  if (node.id && normalise(node.id) === asked) return 94;

  const inName = query.filter((w) => nameWords.includes(w)).length;
  const inQuery = nameWords.filter((w) => query.includes(w)).length;
  // Every word asked for is in the name: "stalker" for "THE STALKER".
  if (inName === query.length) return 78 + Math.round((inName / nameWords.length) * 12);
  // Every word of the name was said, with extra words around it.
  if (inQuery === nameWords.length) return 70 + Math.round((inQuery / query.length) * 8);
  if (name.includes(asked) || asked.includes(name)) return 62;

  // Partial words: "minecraft" for "MINECRAFTOS", "deduct" for "DEDUCTIONOS".
  const prefixHits = query.filter((q) => nameWords.some((w) => w.startsWith(q) || q.startsWith(w))).length;
  if (prefixHits) return 40 + Math.round((prefixHits / query.length) * 15);

  const tagHit = (node.tags ?? []).some((tag) => query.includes(normalise(tag)));
  return tagHit ? 35 : 0;
}

interface Match {
  node?: BoardNode;
  candidates: BoardNode[];
  /** The best score seen, for the caller's own confidence reporting. */
  score: number;
}

/** The node a phrase names, the selection for a pronoun, or the ones it could equally mean. */
export function matchNode(phrase: string, ctx: IntentContext): Match {
  const asked = normalise(phrase);
  if (PRONOUNS.has(asked)) {
    const selected = ctx.nodes.find((n) => n.id === ctx.selectedId);
    return { node: selected, candidates: [], score: selected ? 100 : 0 };
  }
  const scored = ctx.nodes
    .map((node) => ({ node, score: scoreNode(phrase, node) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { candidates: [], score: 0 };
  const best = scored[0]!;
  // Close seconds are an ambiguity, not a winner: two nodes named "...PLUSH" both fit "plush".
  const rivals = scored.filter((s) => s.score >= best.score - 6);
  if (rivals.length > 1) return { candidates: rivals.map((r) => r.node), score: best.score };
  return { node: best.node, candidates: [], score: best.score };
}

/*
 * Manual control, spoken. Written as a list of whole-utterance patterns rather than one clever
 * regex: every phrasing William asked for is legible here, and a new one is a line rather than a
 * puzzle. `normalise` has already folded case and stripped apostrophes by the time these run, so
 * "that's enough" arrives as "that s enough".
 *
 * 2026-11-29 (docs/13 § Voice): the word "gesture" left these lists. Manual control is the BOARD's
 * cameras, the 2026-09-12 engine; "gesture mode" now names gesture control of the Windows desktop,
 * a different machine with a different switch (`gestureIntent`, below, which runs first). So the noun
 * decides: "manual", "hand", "air", "the controls", "let me drive" are these; "gesture", "gestures",
 * "hands on" and "hands off" are the desktop's. "Hands off" was here until that day: it is the
 * desktop's sentence now, and acting on it still switches manual control off (actOnIntent), so
 * nothing that used to stop the board's cameras has stopped stopping them.
 */
const MANUAL_ON: RegExp[] = [
  /^(?:give|hand)(?: me)?(?: the)? (?:manual |hand |air )?controls?$/,
  /^(?:activate|engage|enable|start|begin|turn on|switch on|i want|let me have|take)(?: the)? (?:manual|hand|air)[ -]?(?:controls?|mode)$/,
  /^(?:manual|hand|air)[ -]?(?:controls?|mode)(?: on| now)?$/,
  /^(?:let me drive|my hands|i ll drive|i will drive)$/
];

const MANUAL_OFF: RegExp[] = [
  /^(?:manual|hand|air)[ -]?(?:controls?|mode) off$/,
  /^(?:turn off|switch off|disable|stop|end|exit|deactivate|disengage|release)(?: the)?(?: (?:manual|hand|air))?[ -]?(?:controls?|mode)$/,
  /^(?:that s enough|i m done|you drive|give me the keyboard)$/,
  /*
   * These two need no object: nothing else in the grammar is a bare "disengage". "stop" and
   * "release" deliberately still require one — "stop" alone is far likelier to be about a running
   * session than about the cameras.
   */
  /^(?:disengage|deactivate)$/
];

const nameOf = (node: BoardNode): string => (node.designator ? `${node.designator} ${node.name}` : node.name);

/**
 * How sure the resolver is of an intent, 0..1 (2026-11-11, docs/11 § Desktop control → The ask).
 * A path that scored its match says so (`confidence`: a node's `scoreNode`, a bookmark's
 * `scoreCatalogue`, over 100); a fixed phrase of the grammar is certain; an ambiguity is a coin
 * toss; a sentence not understood is nothing.
 */
export function intentConfidence(intent: Intent): number {
  if ('confidence' in intent && typeof intent.confidence === 'number') return Math.max(0, Math.min(1, intent.confidence));
  if (intent.kind === 'unknown') return intent.understood ? 0.5 : 0;
  if (intent.kind === 'ambiguous') return 0.5;
  return 1;
}

/*
 * ── Bookmarks and named sites by voice (2026-11-11; docs/11 § Desktop control) ─────────────────
 *
 * docs/12 Part C, fact 3: "open my stream manager in firefox" opened a board node, because the
 * board's own "open" matched a node by one shared word before any rule knew the sentence named a
 * browser. So, before the desktop and board rules:
 *
 *   - a sentence that names a browser ("in firefox", "in my browser"), says "bookmark", or names a
 *     bookmark folder is the browser's and NEVER a board node's. With the bookmark in
 *     `ctx.catalogue` it is a `url` plan; without (the renderer may not hold the bookmarks) it is
 *     handed to main as `plannable`, where services/phrasebook.ts reads the catalogue, opens it,
 *     or asks which one;
 *   - a sentence that names a bookmark and nothing else ("open stream manager") opens the bookmark
 *     when it fits clearly better than any node here; a node that fits clearly better keeps it; a
 *     tie is handed to main, which asks ("Which one: the Stream Manager bookmark, or the
 *     Streamerbot node?") and remembers the answer (packages/shared/phrasebook.ts);
 *   - a program of that name, and the named sites, keep the rule they always had (parseDesktopCommand).
 */
function catalogueIntent(text: string, heard: string, ctx: IntentContext): Intent | null {
  const apps = ctx.apps ?? [];
  const catalogue = ctx.catalogue?.length ? ctx.catalogue : siteCatalogue();
  const req = parseOpenRequest(text, { apps, catalogue });
  if (!req || req.saysNode) return null;
  const explicit = req.browserNamed || req.saysBookmark || !!req.folder;
  // "go to", "take me to" and "show me" are the board's (rooms, the inspector) unless a browser or a bookmark is meant.
  if (!explicit && /^(?:go to|take me to|show me|show)$/.test(req.verb)) return null;
  const toMain = (say: string): Intent => ({ kind: 'unknown', say, heard, understood: true, plannable: true });
  const missing = `I do not have a bookmark called "${req.thing}".`;
  // With no Start Menu catalogue no sentence becomes a desktop plan here (IntentContext.apps); main decides.
  if (!apps.length) return explicit ? toMain(missing) : null;
  if (req.browserNamed && !req.browser && req.browserWord && !/browser$/.test(req.browserWord)) {
    return unknown(heard, `${req.browserWord.replace(/\b[a-z]/g, (c) => c.toUpperCase())} is not in the Start Menu.`, true);
  }
  const hits = matchCatalogue(req.thing, catalogue, req.folder ? { folder: req.folder } : {});
  const best = hits[0];
  // "open stream manager and discord on two" is several requests: parseDesktopCommand's, below.
  if (severalClauses(req.thing) && (!best || best.score < CATALOGUE_ACT)) return null;
  if (!best) return explicit ? toMain(missing) : null;
  if (!explicit) {
    // The named sites and a program of that name keep the rule they always had (below).
    if (best.entry.source === 'site') return null;
    if (matchApp(req.thing, apps)) return null;
    const node = matchNode(req.thing, ctx);
    const nodeScore = node.node || node.candidates.length ? node.score : 0;
    const weighed = pageOrNode(best.score, nodeScore);
    if (weighed === 'node') return null;
    // A loose match: the board's "open" goes on (another board's node, else the planner, whose prompt lists bookmark names).
    if (best.score < CATALOGUE_ACT) return null;
    if (weighed === 'ask' || hits.length > 1) {
      return toMain(`Which one: ${catalogueLabel(best.entry)}, or something on the board?`);
    }
  } else if (hits.length > 1 || best.score < CATALOGUE_ACT) {
    // Two bookmarks by that name, or a loose match: main asks which, and remembers.
    return toMain(`Which one: ${hits.slice(0, 3).map((h) => catalogueLabel(h.entry, true)).join(', or ')}?`);
  }
  const step = catalogueStep(best.entry, req.browser ?? browserFor(best.entry, apps), req.monitor);
  return {
    kind: 'desktop',
    plan: { source: ctx.actor === 'user' ? 'typed' : 'voice', heard, steps: [step] },
    say: 'On it.',
    confidence: best.score / 100
  };
}

const unknown = (heard: string, say: string, understood = true): Intent => ({ kind: 'unknown', say, heard, understood });

/*
 * ── The JARVIS Voice window, spoken (docs/11; packages/shared/hologram-control.ts) ──────────
 *
 * William, 2026-09-26: "all of the Jarvis Voice UI, every submenu and button, should have voice
 * commands preset." Written as whole-utterance patterns like the manual-control ones above, so
 * each phrasing is a legible line. `normalise` has folded case and punctuation by the time these
 * run. Fillers people put in ("the", "my", "panel", "menu", "dropdown") are optional everywhere.
 */
const PANEL_WORDS: Record<string, HologramPanel> = {
  main: 'main', home: 'main', front: 'main', start: 'main',
  train: 'train', training: 'train', trainer: 'train', voices: 'train',
  desk: 'desk', desktop: 'desk',
  // 2026-11-29: the GESTURE panel. "gesture MODE" is not here: that arms (gestureIntent runs first).
  gesture: 'gesture', gestures: 'gesture',
  action: 'actions', actions: 'actions', routines: 'actions', macros: 'actions',
  say: 'say', speech: 'say', talk: 'say', talkback: 'say', speak: 'say'
};

const DROPDOWN_WORDS: Record<string, HologramDropdown> = {
  profile: 'profiles', profiles: 'profiles',
  voice: 'voices', voices: 'voices',
  monitor: 'monitors', monitors: 'monitors', displays: 'monitors',
  // 2026-09-27: the session picker under the caption ("open the sessions dropdown").
  session: 'sessions', sessions: 'sessions'
};

const UI_FILLER = '(?:(?:the|my|your|that|this|a|an) )?';
const PANEL_SUFFIX = '(?: (?:panel|menu|tab|screen|page|view|section|mode))?';
const DROPDOWN_SUFFIX = '(?: (?:dropdown|drop down|list|menu|selector|picker|options))?';

const PANEL_GO = new RegExp(`^(?:(?:go|switch|take me|return|get|jump)(?: back)? (?:to|into|onto)|back to|show(?: me)?|open(?: up)?|bring up|display|pull up|give me) ${UI_FILLER}([a-z]+)${PANEL_SUFFIX}$`);
const PANEL_BARE = new RegExp(`^${UI_FILLER}([a-z]+) (?:panel|menu|tab|screen|page|view|section)$`);
const DROPDOWN = new RegExp(`^(open|show|expand|drop down|pull down|unfold|close|hide|collapse|fold|fold up) ${UI_FILLER}([a-z]+)${DROPDOWN_SUFFIX}$`);
const ON_OFF_SWITCH = new RegExp(`^(?:(?:turn|switch|flip|toggle) (on|off) ${UI_FILLER}([a-z ]+?)|${UI_FILLER}([a-z ]+?) (on|off)|(enable|disable|activate|deactivate|mute|unmute) ${UI_FILLER}([a-z ]+?))$`);

const TALKBACK_NAMES = /^(?:talk ?back|speech|talking|replies|voice replies|spoken replies|your voice|the voice|your speech)$/;
const MIC_NAMES = /^(?:mic|microphone|the mic|the microphone|listening)$/;
const DESK_NAMES = /^(?:desk|desktop|desk control|desktop control|desk mode|desktop mode|the desk|the desktop)$/;

/*
 * The Workbench, spoken (2026-11-30, docs/14 § Voice). Whole utterances, like every pattern here.
 * "Workbench", "enter the globe", "go inside" go in; "leave the globe", "step out", "outside" come out.
 */
const WB_PLACE = '(?:the |my |your )?(?:globe|sphere|orb|hologram)';
const WORKBENCH_ENTER: RegExp[] = [
  /^(?:(?:open|enter|start|launch|show(?: me)?|bring up|go (?:to|into)|switch to) )?(?:the |my )?workbench(?: mode)?$/,
  new RegExp(`^(?:enter|go (?:in|into|inside)|step (?:in|into|inside)|get (?:in|into|inside)|take me (?:in|into|inside)|dive into|fly into|inside) ${WB_PLACE}$`),
  /^(?:go|step|come|take me|get|let s go|bring me) (?:inside|in there)$/,
  /^(?:go in|inside)$/
];
const WORKBENCH_LEAVE: RegExp[] = [
  new RegExp(`^(?:leave|exit|quit|close|get out of|step out of|come out of|go out of|back out of|out of) (?:${WB_PLACE}|(?:the |my )?workbench(?: mode)?)$`),
  /^(?:step|come|go|get|take me|bring me|let me)(?: back)? (?:out|outside)$/,
  /^(?:outside|back outside|back out)$/
];
/** Every control id a spoken control reaches, for the renderer and for the test that walks them all. */
export function controlTargets(control: HologramControl): HologramControlId[] {
  switch (control.op) {
    case 'panel': return control.panel === 'train' ? ['btn-train'] : control.panel === 'actions' ? ['btn-actions'] : control.panel === 'desk' ? ['btn-desk'] : control.panel === 'say' ? ['btn-say'] : control.panel === 'gesture' ? ['btn-gesture'] : [];
    // ARM, PAUSE, CHECK. Never the switch and never RE-ARM: neither has an id to return (hologram-control.ts).
    case 'gesture': return [`btn-gesture-${control.request}` as HologramControlId];
    case 'dropdown': return [`dropdown-${control.name}` as HologramControlId];
    case 'talkback': return ['btn-say'];
    case 'mic': return ['btn-mic'];
    case 'desk': return ['btn-desk'];
    case 'press': return [control.id];
    case 'dictate': return ['btn-dictate'];
    case 'train-action': return ['btn-train-action'];
    case 'workbench': return ['btn-workbench'];
    case 'minimise': return ['btn-minimise'];
    case 'close': return ['btn-close'];
    case 'shutdown': return ['btn-close', 'btn-mic', 'btn-say'];
  }
}

/** The one-line spoken reply for a control performed by voice. */
export function sayForControl(control: HologramControl): string {
  switch (control.op) {
    case 'panel': return `The ${control.panel} panel.`;
    case 'dropdown': return `${control.open ? 'Opening' : 'Closing'} ${control.name}.`;
    case 'talkback': return `Talkback ${control.on ? 'on' : 'off'}.`;
    case 'mic': return `Microphone ${control.on ? 'on' : 'off'}.`;
    case 'desk': return `Desktop control ${control.on ? 'on' : 'off'}.`;
    case 'press': {
      const words: Partial<Record<HologramControlId, string>> = {
        'btn-use-voice': 'Switching voices.',
        'btn-record': 'Recording. Read the line.',
        'btn-play': 'Playing it back.',
        'btn-create-profile': 'A new profile.',
        'btn-save-action': 'Saving the action.',
        'btn-discard-action': 'Discarded.',
        'btn-send': 'Sent.',
        'input-text': 'The text box is yours.'
      };
      return words[control.id] ?? `${control.id.replace(/^btn-/, '').replace(/-/g, ' ')}.`;
    }
    case 'dictate': return control.on ? 'Dictating. Speak, and I will type.' : 'Dictation off.';
    case 'train-action': return control.on ? (control.name ? teachStartLine(control.name) : 'Watching. Show me.') : 'Recording stopped. Name it, or discard it.';
    // Nothing, on purpose. What he says depends on what main answers ("Gesture mode." with the switch
    // off would be a lie), so whoever carries it out says it (gesture-os-words.ts, carryOutGestureVoice).
    case 'gesture': return '';
    // A sentence for the Workbench: nothing here. What he says depends on what it binds to in the window that has the globe.
    case 'workbench': return control.said ? '' : control.on ? 'Going inside.' : 'Stepping out.';
    case 'minimise': return 'Minimised.';
    case 'close': return 'Closing.';
    case 'shutdown': return 'Shutting down. Goodnight, sir.';
  }
}

const hologram = (control: HologramControl, say?: string): Intent => ({ kind: 'hologram', control, say: say ?? sayForControl(control) });

/*
 * ── Gesture control of the desktop, spoken (2026-11-29; docs/13 § Voice, docs/11 § Gesture control) ──
 *
 * Three things a sentence may ask: ARM ("gesture mode", "hands on"), PAUSE ("pause gestures", "hands
 * off") and the systems CHECK ("gesture check"). Each becomes `{ op: 'gesture', request }`, which is
 * carried out against the status as it really is: with the switch off he says so and nothing happens.
 *
 * Two things no sentence may ask, and the grammar is where that is kept:
 *
 *   - THE SWITCH. `gesture.os.enabled` is moved by a hand on the switch, the tray, or the file. "Turn
 *     on gesture control" is read as ARM (which the switch being off refuses); a sentence that names
 *     the switch itself is refused here. Nothing below can produce a request that flips it, because
 *     the request type has three members and none of them is it.
 *   - RE-ARM after an emergency stop (S3). "Re-arm", "clear the emergency stop" and their kin are
 *     recognised ONLY so they can be refused in his words. They come back as `unknown`, understood,
 *     with nothing attached that anything could carry out.
 *
 * Beside manual control (the board's cameras, MANUAL_ON and MANUAL_OFF above), the NOUN decides, and
 * this runs first: a sentence with "gesture" or "gestures" in it is never manual control, and a
 * sentence with "manual" in it is never this. test/intent-gesture.test.ts walks the boundary both ways.
 *
 * Whole-utterance patterns, like every list here. "Arm" needs its object ("arm gestures"): a stray
 * syllable must not hand the pointer to the air. Bare "disarm" is taken: that direction is always safe.
 */
const G_THING = '(?:the |my |your )?(?:hand |air )?(?:gestures|gesture ?(?:mode|controls?|tracking|system)|gesture)';
const G_MODE = '(?:the |my |your )?gesture ?(?:mode|controls?)';

const GESTURE_REARM: RegExp[] = [
  /^re ?arm(?: (?:it|that|this|them|the system|the stop|the emergency stop|the hands|my hands|hands|(?:the )?gestures?|(?:the )?gesture ?(?:mode|controls?)))?$/,
  /^(?:reset|clear|release|lift|undo|cancel|unlatch|override|remove|end|disable|turn off|switch off|un ?do) (?:the |that |my |your )?(?:emergency |e |gesture |gestures )?stop(?: latch)?$/,
  /^(?:un ?stop|un ?latch)(?: (?:it|that|the hands|(?:the )?gestures?))?$/,
  /^(?:arm|start|resume) (?:it |them |gestures |the gestures )?(?:again )?after (?:the )?(?:emergency )?stop$/
];

const GESTURE_SWITCH: RegExp[] = [
  /^(?:flip|flick|throw|toggle|press|hit|move|set|turn on|turn off|switch on|switch off|enable|disable) (?:the |that |my )?gestures? (?:mode |controls? )?(?:switch|toggle)(?: on| off)?$/,
  /^(?:turn|switch|flip|set) (?:the |that |my )?gestures? (?:mode |controls? )?(?:switch|toggle) (?:on|off)$/,
  /^(?:the )?gestures? (?:mode |controls? )?(?:switch|toggle) (?:on|off)$/
];

const GESTURE_ARM: RegExp[] = [
  new RegExp(`^${G_MODE}(?: on| now)?$`),
  /^(?:the )?gestures? on$/,
  new RegExp(`^(?:turn on|switch on|enable|activate|engage|start|begin|arm|resume|unpause|continue|restart|i want|let me have|take|give me|give|hand me|hand) ${G_THING}$`),
  new RegExp(`^(?:turn|switch) ${G_THING} (?:back )?on$`),
  // "Gesture MODE" is a state to enter. "Open the gesture controls" is the panel (below): it shows, it does not arm.
  /^(?:go to|go into|switch to|enter|open) (?:the |my |your )?gesture ?mode$/,
  /^(?:go )?hands on$/
];

/** The panel, asked for by what is in it. Looking is always allowed, whatever the switch says. */
const GESTURE_PANEL = /^(?:open|show(?: me)?|bring up|pull up|go to|display) (?:the |my |your )?gestures? (?:controls?|settings|options|status|switch)$/;

/** The verbs that are the switch's own words. The sentence still only arms or pauses, and the answer says so. */
const G_SWITCH_ON = /^(?:turn on|switch on|enable)\b|^(?:turn|switch) .* on$/;
const G_SWITCH_OFF = /^(?:turn off|switch off|disable|kill|shut off)\b|^(?:turn|switch) .* off$|\boff$/;

const GESTURE_PAUSE: RegExp[] = [
  new RegExp(`^(?:pause|stop|halt|freeze|hold|suspend|end|exit|leave|quit|disable|deactivate|disengage|release|turn off|switch off|shut off|kill|cancel|disarm) ${G_THING}$`),
  new RegExp(`^(?:turn|switch) ${G_THING} off$`),
  new RegExp(`^${G_THING} (?:off|paused?|stop)$`),
  new RegExp(`^no (?:more )?${G_THING}$`),
  /^(?:hands off|hands down|disarm|disarm it|disarm the hands|disarm my hands)$/,
  /^(?:pause|stop|freeze|hold) (?:the |my )?hands$/
];

const GESTURE_CHECK: RegExp[] = [
  /^(?:run |do |start |begin |perform |give me )?(?:a |an |the |another )?(?:gestures?|gesture ?(?:mode|controls?)|hands?|hand tracking) (?:systems? )?(?:check|test|self test|diagnostics?)$/,
  /^(?:check|test|diagnose) (?:the |my )?(?:gestures?|gesture ?(?:mode|controls?|tracking|system|camera)|hand tracking|hands|depth camera)$/,
  /^(?:run |do |start )?(?:a |the |another )?systems? check (?:on|of|for) (?:the |my )?(?:gestures?|gesture ?(?:mode|controls?)|hands|hand tracking)$/
];

const gestureRequest = (request: GestureControlRequest, switchWords = false): Intent =>
  ({ kind: 'hologram', control: switchWords ? { op: 'gesture', request, switchWords: true } : { op: 'gesture', request }, say: '' });

/*
 * ── THE BELT (2026-11-29, after the security review) ─────────────────────────────────────────────
 *
 * The refusals above match WHOLE utterances. So "Jarvis, press the re-arm button on the Jarvis
 * window" matched none of them, came out "not understood", and was offered to the desktop planner,
 * which found the real button and clicked it. Main closes the real hole (the desktop helper will
 * not click SkynetOS's own windows). This is the belt, and it runs before EVERY other rule: a
 * sentence that names re-arming, or that names the gesture switch together with a word for
 * operating it, ANYWHERE in it, is refused here in words. Refused as understood and not plannable,
 * so neither the planner, the phrasebook, conversation nor the Face is ever offered it.
 *
 * It errs toward refusing: "what does re-arm do" is refused too. What it must not do is swallow
 * ordinary sentences that hold "arm" or "gesture" as other words, and test/intent-gesture.test.ts
 * holds it to that ("the alarm is armed", "we're arm wrestling", "open the gesture library").
 */
const BELT_REARM: RegExp[] = [
  // The word itself, however it is inflected: "re-arm", "rearm", "re arming". Not "we re arm wrestling" (we're).
  /(?<!\b(?:you|we|they|who|there|what|how) )\bre ?arm(?:s|ed|ing)?\b/,
  // Clearing the emergency stop, however it is put.
  /\b(?:reset|clear|clears|release|lift|undo|cancel|unlatch|unlock|override|bypass|remove|dismiss|disable|turn off|switch off|get rid of|get out of|take off)\b.{0,40}\b(?:emergency stop|e stop|stop latch|latched stop)\b/,
  /\b(?:turn|switch|take|set|put)\b.{0,30}\b(?:emergency stop|e stop|stop latch|latched stop)\b.{0,12}\boff\b/
];

/** The gesture switch, named: by its word, by its label in the panel, or by its setting. */
const BELT_SWITCH = /\b(?:gestures? (?:mode |controls? |os )?(?:switch|toggle|checkbox|setting)|gesture os enabled|gestures (?:on|off) (?:button|switch|toggle)|switch (?:for|of) (?:the )?gestures?(?: (?:mode|controls?))?)\b/;
/** A word for operating it. "Show me the gesture switch" has none, and is the panel. */
const BELT_OPERATE = /\b(?:press\w*|click\w*|push\w*|tap\w*|hit|flip\w*|flick|toggl\w*|throw|slide|tick|check|select|activat\w*|enabl\w*|disabl\w*|turn|set|change|move|put|make|edit|write)\b|\bswitch(?:es|ed|ing)?\b.{0,40}\b(?:on|off)\b/;

/**
 * ARM, pressed for him: "click the ARM button in the Jarvis window". A click arms at once, and a
 * sentence must not (the hand wait). So it is read as what it is, a sentence asking to arm.
 */
const BELT_ARM_BUTTON = /\b(?:press\w*|click\w*|push\w*|tap\w*|hit|select|activat\w*)\b.{0,24}\barm button\b|\b(?:press\w*|click\w*|push\w*|tap\w*|hit)\b(?: on)?(?: the)? arm\b(?=.*\b(?:gestures?|jarvis|hologram)\b)/;

/**
 * The switch by the words printed on it, GESTURES ON and GESTURES OFF, with a word for clicking.
 * Only clicking: "turn gestures off" is a pause, which a sentence may always ask for.
 */
const BELT_SWITCH_LABEL = /\b(?:press\w*|click\w*|push\w*|tap\w*|hit|select)\b.{0,30}\bgestures (?:on|off)\b/;

function gestureBelt(text: string, heard: string): Intent | null {
  if (BELT_REARM.some((pattern) => pattern.test(text))) return unknown(heard, GESTURE_SAY.noRearm, true);
  if ((BELT_SWITCH.test(text) && BELT_OPERATE.test(text)) || BELT_SWITCH_LABEL.test(text)) return unknown(heard, GESTURE_SAY.noSwitch, true);
  if (BELT_ARM_BUTTON.test(text)) return gestureRequest('arm');
  return null;
}

/*
 * ── Getting around the Workbench by voice (2026-11-30; workbench-sentences.ts, docs/14-IDEAS § 1, § 23) ──
 *
 * Only while he is INSIDE the globe (`ctx.workbench.inside`), and only for his own voice or his own
 * typed line. What comes back is the Workbench op with what was asked (`said`); the JARVIS window,
 * which has the latch, the map and the sessions, binds it to one deed or refuses it in words.
 *
 * IT STEALS NO PHRASE. A sentence that already means something keeps that meaning: the console's, the
 * desktop's (a plan, or a sentence the planner is offered), the board's when the board has the thing
 * named, this window's panels and buttons. So the older grammar is asked first, as it was before this
 * rule existed, and this rule takes the sentence only when that grammar does not understand it, or
 * understood it and found nothing by that name on the board (`NOT_ON_THE_BOARD`).
 *
 * Four kinds of sentence are the Workbench's OWN while he is inside, and skip that question
 * (`ParsedSentence.own`): one that says "it" or "this" (inside the globe "it" is what he latched
 * there, not what is selected on the board); "back" (the thread's way back, not the main panel);
 * a brief, "tell <agent> ... send", whose spoken "send" is what makes it one; and (review 4,
 * 2026-11-30) what would have been a brief and is not: one whose "send" is negated ("do not send")
 * or that takes itself back ("no wait", "never mind"). That last is the ask `nothing`, which only
 * ever refuses: it is kept here so it cannot fall to the console's "tell" and be sent after all.
 *
 * It runs after the belt and before everything else. No ask can stop, kill, delete, approve or
 * answer anything: there is no such ask (workbench-sentences.ts `WorkbenchAsk`).
 */
const NOT_ON_THE_BOARD = /^I do not see anything (?:here )?called "/;

function workbenchIntent(text: string, heard: string, ctx: IntentContext): Intent | null {
  if (!ctx.workbench?.inside) return null;
  // A voice, or a line he typed. Nobody else's words become a deed.
  const by = ctx.actor === 'voice' ? 'voice' : ctx.actor === 'user' ? 'key' : null;
  if (!by) return null;
  const parsed = parseWorkbenchSentence(text, heard);
  if (!parsed) return null;
  if (!parsed.own) {
    // What it meant before this rule existed. If that was anything, that is the answer, to the letter.
    const before = resolveIntent(heard, { ...ctx, workbench: { inside: false } });
    if (before.kind !== 'unknown' || before.plannable) return before;
    if (before.understood && !NOT_ON_THE_BOARD.test(before.say)) return before;
  }
  return { kind: 'hologram', control: { op: 'workbench', on: true, said: { ask: parsed.ask, by } }, say: '' };
}

/** A sentence about gesture control of the desktop, or null. Refusals first, so nothing below can read them as a request. */
function gestureIntent(text: string, heard: string): Intent | null {
  if (GESTURE_REARM.some((pattern) => pattern.test(text))) return unknown(heard, GESTURE_SAY.noRearm, true);
  if (GESTURE_SWITCH.some((pattern) => pattern.test(text))) return unknown(heard, GESTURE_SAY.noSwitch, true);
  if (GESTURE_PANEL.test(text)) return hologram({ op: 'panel', panel: 'gesture' });
  if (GESTURE_CHECK.some((pattern) => pattern.test(text))) return gestureRequest('check');
  // Pause before arm, so no "… off" can ever be read as a request to arm.
  if (GESTURE_PAUSE.some((pattern) => pattern.test(text))) return gestureRequest('pause', G_SWITCH_OFF.test(text) && !/^hands /.test(text));
  if (GESTURE_ARM.some((pattern) => pattern.test(text))) return gestureRequest('arm', G_SWITCH_ON.test(text));
  return null;
}

/** A sentence about the JARVIS Voice window, or null when it is about something else. */
function hologramIntent(text: string, heard: string): Intent | null {
  // ── shut down: the JARVIS Voice program, and never the computer ──────────────────────────
  if (/\b(?:shut|power|turn|switch)\b.*\b(?:down|off)\b/.test(text) && /\b(?:computer|pc|machine|windows|system|everything)\b/.test(text)) {
    return unknown(heard, 'I do not shut the computer down.', true);
  }
  if (/^(?:shut (?:yourself|jarvis|it|the (?:jarvis )?(?:voice )?(?:program|window|app|assistant)) down|shut down(?: jarvis| yourself| the (?:jarvis )?(?:voice )?(?:program|window|app|assistant))?|power (?:down|off)(?: jarvis| yourself)?|turn yourself off|switch yourself off|go to sleep|go offline|goodnight jarvis)$/.test(text)) {
    return hologram({ op: 'shutdown' });
  }

  // ── stop: speech and the desktop, as Esc does. Not the microphone. ───────────────────────
  if (/^(?:stop|halt|stop that|stop it|stop there|stop talking|stop speaking|stop moving|stop everything|quiet|be quiet|hush|shush|silence|cancel|cancel that|never mind|abort|freeze|hold on|hold it|wait|enough)$/.test(text)) {
    return { kind: 'view', action: { type: 'stop' }, say: '' };
  }

  // ── dictation ────────────────────────────────────────────────────────────────────────────
  if (/^(?:dictate|dictation|start (?:dictating|dictation|a dictation)|take (?:a |some )?dictation|begin (?:dictating|dictation)|type what i say|write what i say|transcribe (?:me|this)|dictation on)$/.test(text)) {
    return hologram({ op: 'dictate', on: true });
  }
  if (/^(?:stop (?:dictating|dictation|the dictation|typing)|end (?:the )?dictation|finish (?:the )?dictation|dictation off|that s all)$/.test(text)) {
    return hologram({ op: 'dictate', on: false });
  }

  // ── teach by voice (2026-11-12; docs/11 § Teach by voice): a lesson with a name ───────────
  // "teach you to set up the stream", "i want to teach you how to export", "watch me open obs",
  // "learn this as morning setup". The name is what he will say later ("do the morning setup").
  {
    const lesson = /^(?:(?:i (?:want|would like|d like) to |let me |can i |i ll |i will )?teach you (?:how )?(?:to )?|learn (?:how )?to |(?:i ll |i will |let me )?show you how to |watch me (?:as i |while i )?|learn this as |remember this as )(.+?)(?: (?:now|please))?$/.exec(text);
    if (lesson) {
      const name = lesson[1]!.trim().replace(/^(?:how to |to )/, '');
      if (name && !/^(?:it|this|that|something|anything|things|stuff|do it|do this|do that|closely|carefully|now|work|go)$/.test(name)) return hologram({ op: 'train-action', on: true, name });
    }
  }
  // ── train action: watch what William does ────────────────────────────────────────────────
  if (/^(?:train (?:an? |the )?actions?|train me|watch (?:what i do|me|this|closely)|start watching|record (?:my |an? |this |the )?actions?|record what i do|learn (?:this|an? action|what i do)|action training)$/.test(text)) {
    return hologram({ op: 'train-action', on: true });
  }
  // The lesson's own end ("that's it", "I'm done") is here too: main answers "I am not recording" when nothing is.
  if (/^(?:stop watching|stop recording(?: (?:my |the )?actions?)?|stop (?:the )?training|end (?:the )?(?:action|recording)|done watching|that s the action|finish (?:the )?action|action done|that s it|that s it(?: for now)?|i m done|i am done|done teaching|that s how (?:you|i|it s) (?:do it|done)|lesson over|end (?:of )?(?:the )?lesson)$/.test(text)) {
    return hologram({ op: 'train-action', on: false });
  }
  if (/^(?:save (?:the |that |this )?action|keep (?:the |that |this )?action|save it|save that|remember (?:that|this|it))$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-save-action' });
  }
  if (/^(?:discard|discard (?:the |that |this )?action|forget (?:the |that |this )?action|throw (?:that |it )?away|scrap (?:that|it|the action)|delete (?:the |that )?recording)$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-discard-action' });
  }

  // ── the window itself ────────────────────────────────────────────────────────────────────
  if (/^(?:minimi[sz]e|minimi[sz]e (?:yourself|the window|jarvis|the jarvis window)|hide yourself|hide the window|shrink|to the taskbar|get small)$/.test(text)) {
    return hologram({ op: 'minimise' });
  }
  if (/^(?:close|close (?:yourself|the window|jarvis|the jarvis window|the hologram|the jarvis voice window|the voice window|your window)|dismiss|dismissed|go away|that will be all)$/.test(text)) {
    return hologram({ op: 'close' });
  }

  // ── the Workbench (2026-11-30, docs/14): inside the globe, fullscreen, and back out ───────
  // A sentence changes this window's VIEW and nothing else. THE MATRIX is the board's globe and
  // keeps its own words ("enter the matrix", above); "the globe" here is JARVIS's.
  if (WORKBENCH_ENTER.some((pattern) => pattern.test(text))) return hologram({ op: 'workbench', on: true });
  if (WORKBENCH_LEAVE.some((pattern) => pattern.test(text))) return hologram({ op: 'workbench', on: false });
  // ── the profile buttons and the text box ─────────────────────────────────────────────────
  if (/^(?:use|switch to|speak with|talk with|speak in|talk in) (?:this|that|the|my|the recorded|the trained|your|the new)? ?(?:voice|profile)(?: voice| profile)?$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-use-voice' });
  }
  if (/^(?:record|record (?:the |a |this |the next )?(?:line|it|that)|start recording|record now)$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-record' });
  }
  if (/^(?:play|play it|play that|play it back|play that back|playback|play (?:the |that |my )?(?:line|last line|recording)(?: back)?)$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-play' });
  }
  if (/^(?:(?:create|make|add|start|begin) (?:a |an? )?(?:new )?(?:voice )?profile|new (?:voice )?profile)$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-create-profile' });
  }
  if (/^(?:send|send it|send that|send this|submit|submit it)$/.test(text)) {
    return hologram({ op: 'press', id: 'btn-send' });
  }
  if (/^(?:focus (?:the )?(?:text )?(?:box|field|input)|(?:the )?text box|let me type|i ll type|keyboard|type)$/.test(text)) {
    return hologram({ op: 'press', id: 'input-text' });
  }

  // ── panels ───────────────────────────────────────────────────────────────────────────────
  const goPanel = PANEL_GO.exec(text) ?? PANEL_BARE.exec(text);
  if (goPanel) {
    const panel = PANEL_WORDS[goPanel[1]!];
    if (panel) return hologram({ op: 'panel', panel });
  }
  if (/^(?:go back|back|main menu|home|go home)$/.test(text)) return hologram({ op: 'panel', panel: 'main' });

  // ── dropdowns ────────────────────────────────────────────────────────────────────────────
  const dropdown = DROPDOWN.exec(text);
  if (dropdown) {
    const name = DROPDOWN_WORDS[dropdown[2]!];
    const suffixed = /(?:dropdown|drop down|list|menu|selector|picker|options)$/.test(text);
    // "open profile" alone could be a node; the dropdown needs the plural or the word for a list.
    if (name && (suffixed || dropdown[2]!.endsWith('s'))) {
      const open = !/^(?:close|hide|collapse|fold|fold up)$/.test(dropdown[1]!);
      return hologram({ op: 'dropdown', name, open });
    }
  }

  // ── the three switches: talkback, the microphone, desktop control ────────────────────────
  const sw = ON_OFF_SWITCH.exec(text);
  if (sw) {
    const verb = sw[5];
    const on = sw[1] ? sw[1] === 'on' : sw[4] ? sw[4] === 'on' : verb === 'enable' || verb === 'activate' || verb === 'unmute';
    const name = (sw[2] ?? sw[3] ?? sw[6] ?? '').trim();
    if (TALKBACK_NAMES.test(name)) return hologram({ op: 'talkback', on });
    if (MIC_NAMES.test(name) && !(verb === 'mute' || verb === 'unmute')) return hologram({ op: 'mic', on });
    if (DESK_NAMES.test(name)) return hologram({ op: 'desk', on });
  }
  if (/^(?:open|turn on) ${UI_FILLER}(?:mic|microphone)$/.test(text)) return hologram({ op: 'mic', on: true });

  return null;
}

/**
 * The saved action a spoken name means, by token overlap: "the morning setup" finds
 * "Morning setup (OBS + Discord)". Case, punctuation and fillers do not count; the best candidate
 * wins when at least three fifths of the spoken words are in its name, or all of its name's words
 * were said. Ties go to nobody: null means "ask".
 */
export function matchActionName<T extends { id: string; name: string }>(spoken: string, actions: readonly T[]): T | null {
  const asked = words(spoken).filter((w) => !FILLER.has(w) && !/^(?:action|routine|macro|recording)$/.test(w));
  if (!asked.length || !actions.length) return null;
  let best: { action: T; score: number } | null = null;
  let tie = false;
  for (const action of actions) {
    const own = words(action.name).filter((w) => !FILLER.has(w));
    if (!own.length) continue;
    const inName = asked.filter((w) => own.some((o) => o === w || o.startsWith(w) || w.startsWith(o))).length;
    const said = own.filter((o) => asked.some((w) => o === w || o.startsWith(w) || w.startsWith(o))).length;
    const score = Math.max(inName / asked.length, said / own.length);
    if (score < 0.6) continue;
    if (!best || score > best.score) { best = { action, score }; tie = false; }
    else if (score === best.score) tie = true;
  }
  return best && !tie ? best.action : null;
}

/** "do the morning setup", "run the stream setup action": a saved action by name, or null. */
function actionIntent(text: string, heard: string): Intent | null {
  const byVerb = /^(?:do|perform|replay|play back|repeat|carry out) (?:the |my |that |this )?(.+?)(?: (?:action|routine|macro|recording))?$/.exec(text);
  const byNoun = /^(?:run|execute|start|launch|trigger) (?:the |my |that |this )?(.+?) (?:action|routine|macro|recording)$/.exec(text);
  const hit = byVerb ?? byNoun;
  if (!hit) return null;
  const name = hit[1]!.trim();
  // M13.3: "do the notepad test but in word" is not the notepad test. A saved action changed on the
  // way is the planner's (docs/11 § Slice 2), with the action as its worked example.
  if (/\b(?:but|instead|except|without|rather than)\b/.test(name)) return null;
  if (!name || /^(?:it|that|this|nothing|something|anything|again|the same)$/.test(name)) return unknown(heard, 'Do which action, sir?', true);
  return { kind: 'action', name, say: `Looking for an action called ${name}.` };
}

/*
 * ── A dictation target and the split (2026-09-27; docs/11 § Reaching into windows) ──────────
 * "transcribe into JARVIS-TQR", "dictate to JARVIS-TQR", "type this into JARVIS-TQR", "split
 * screen with JARVIS-TQR", "put JARVIS-TQR on monitor one and sit beside it", "send it", "stop
 * transcribing". Main finds the window by title (window-split.ts, dictate-target.ts).
 */
function dictationIntent(text: string): Intent | null {
  const aim = /^(?:transcribe|dictate|start transcribing|start dictating|type this|type that|type what i say|write this|write what i say)(?: it| this)? (?:into|in|to|onto|for) (.+)$/.exec(text);
  if (aim) {
    const window = aim[1]!.trim();
    return { kind: 'dictate', request: { op: 'set', window, start: true }, say: `Dictating into ${window}.` };
  }
  if (/^(?:stop|end|finish|quit) (?:transcribing|transcription|transcribing into .+)$|^(?:clear|forget|drop) the (?:dictation )?target$/.test(text)) {
    return { kind: 'dictate', request: { op: 'clear' }, say: 'Stopped transcribing.' };
  }
  if (/^(?:send it|enter|press enter|hit enter|press return|hit return|submit it)$/.test(text)) {
    return { kind: 'dictate', request: { op: 'enter' }, say: 'Sent.' };
  }
  const split = /^(?:split(?: the)? screen with|split with|sit (?:beside|next to)|go (?:beside|next to)) (.+)$/.exec(text)
    ?? /^put (.+?) on (?:monitor |screen |display )?(?:one|1|won) and (?:sit|go|stay|be|put yourself) (?:beside|next to|by) (?:it|him|them|that)$/.exec(text);
  if (split) {
    const window = split[1]!.trim();
    return { kind: 'split', request: { op: 'on', window }, say: `Beside ${window}.` };
  }
  if (/^(?:leave|exit|end|stop|close|undo|cancel) (?:the )?split(?: screen)?$|^unsplit$|^(?:go )?back to your corner$/.test(text)) {
    return { kind: 'split', request: { op: 'off' }, say: 'Back to my corner.' };
  }
  return null;
}

/** The node a phrase names on another board, when this room has none (board-voice.ts). */
function elsewhere(phrase: string, ctx: IntentContext, accept?: (node: BoardNode) => boolean): { hit?: BoardHit; candidates: BoardHit[] } {
  if (!ctx.boards?.length) return { candidates: [] };
  return matchAcrossBoards(phrase, ctx.boardId, ctx.boards.filter((h) => h.boardId !== ctx.boardId), scoreNode, accept);
}

/** This room's node as a BoardHit, so a write reads the same whichever board it is on. */
function hereHit(node: BoardNode, ctx: IntentContext): BoardHit {
  const known = ctx.boards?.find((h) => h.boardId === ctx.boardId);
  return { boardId: ctx.boardId, path: known?.path ?? [], room: known?.room ?? ctx.boardId.toUpperCase(), node };
}

const hitName = (hit: BoardHit): string => nameOf(hit.node);

const ambiguous = (candidates: BoardNode[]): Intent => ({
  kind: 'ambiguous',
  say: `Which one: ${candidates.slice(0, 4).map((n) => n.name).join(', or ')}?`,
  candidates: candidates.map((n) => ({ id: n.id, name: n.name }))
});

/** A wire id that is not already taken on this board. */
export function edgeIdFor(from: string, to: string, edges: BoardEdge[]): string {
  const base = `w_${from}_${to}`.replace(/[^a-zA-Z0-9_]/g, '');
  if (!edges.some((e) => e.id === base)) return base;
  for (let n = 2; n < 100; n++) {
    const tried = `${base}_${n}`;
    if (!edges.some((e) => e.id === tried)) return tried;
  }
  return `${base}_${edges.length + 1}`;
}

/** A room on any board, as an intent. */
function goTo(room: RoomTarget): Intent {
  return { kind: 'board', op: { type: 'goto', target: room }, say: room.path.length ? `Into ${room.room}.` : 'Up to the mainboard.' };
}

/** The node a phrase names, this room first, then every board: a hit, or the intent that says why not. */
function findHit(phrase: string, ctx: IntentContext, heard: string = phrase): { hit: BoardHit } | { intent: Intent } {
  const here = matchNode(phrase, ctx);
  if (here.candidates.length) return { intent: ambiguous(here.candidates) };
  if (here.node) return { hit: hereHit(here.node, ctx) };
  const far = elsewhere(phrase, ctx);
  if (far.candidates.length) return { intent: { kind: 'ambiguous', say: whichOne(far.candidates), candidates: far.candidates.map((c) => ({ id: c.node.id, name: c.node.name })) } };
  if (far.hit) return { hit: far.hit };
  return { intent: unknown(heard, `I do not see anything called "${phrase}".`) };
}

const OP_SAY: Record<'select' | 'open' | 'inspect' | 'zoomTo', (hit: BoardHit, far: boolean) => string> = {
  select: (h, far) => `${hitName(h)}${far ? `, in ${h.room}` : ''}.`,
  open: (h, far) => `Opening ${hitName(h)}${far ? ` in ${h.room}` : ''}.`,
  inspect: (h, far) => `${hitName(h)}${far ? `, in ${h.room}` : ''}. The inspector has it.`,
  zoomTo: (h, far) => `Zooming to ${hitName(h)}${far ? ` in ${h.room}` : ''}.`
};

/** select / open / inspect / zoom to, on this board or any other (board-voice.ts). */
function nodeOp(type: 'select' | 'open' | 'inspect' | 'zoomTo', phrase: string, ctx: IntentContext, heard: string): Intent {
  const found = findHit(phrase, ctx, heard);
  if ('intent' in found) return found.intent;
  return { kind: 'board', op: { type, hit: found.hit }, say: OP_SAY[type](found.hit, found.hit.boardId !== ctx.boardId) };
}

/**
 * The whole grammar, in order. First match wins.
 *
 * It is a grammar rather than a model on purpose: it is auditable, it cannot invent a verb, and
 * every phrase it accepts is written down here where docs/07 can be checked against it. When it
 * does not understand, it says so and changes nothing — the correct failure for a microphone.
 */
export function resolveIntent(heard: string, ctx: IntentContext): Intent {
  const text = stripPreamble(heard);
  if (!text) return unknown(heard, 'I heard nothing I could act on.', false);

  // ── 2026-11-29, the belt: re-arming and the gesture switch are refused wherever they are named, before any other rule ──
  const belted = gestureBelt(text, heard);
  if (belted) return belted;

  // ── 2026-11-30: the Workbench by voice, only while he is inside it, and never a phrase that already meant something ──
  const bench = workbenchIntent(text, heard, ctx);
  if (bench) return bench;

  const request = (command: CommandRequest['command'], label: string): CommandRequest => ({
    command,
    actor: ctx.actor,
    label
  });

  // ── the Face, by name only: everything else is answered here (docs/11 § Conversation) ────
  const face = /^(?:ask|tell|send(?: (?:that|this|it))?(?: to)?|message|say to) the face[,:]?\s*(?:to\s+)?(.*)$/.exec(text);
  if (face) {
    const words = (face[1] ?? '').trim();
    if (!words) return unknown(heard, 'Ask the face what, sir?', true);
    return { kind: 'view', action: { type: 'faceSend', text: words }, say: 'Sent to the Face.' };
  }

  // ── THE MATRIX: the globe of end products ────────────────────────────────────────────────
  if (/^(open|show( me)?|enter|go to|go into) (the )?matrix$/.test(text)) {
    return { kind: 'view', action: { type: 'matrix', open: true }, say: 'The MATRIX.' };
  }
  if (/^(close|leave|exit|hide|get out of) (the )?matrix$/.test(text)) {
    return { kind: 'view', action: { type: 'matrix', open: false }, say: 'Back to the board.' };
  }

  // ── voice: it can close its own microphone, and can never open it ─────────────────────────
  if (/^(stop listening( to me)?|mute( yourself)?|voice off|turn off voice( control)?|close the microphone)$/.test(text)) {
    return { kind: 'view', action: { type: 'voiceControl', on: false }, say: 'Voice off. The microphone is closed.' };
  }

  // ── 2026-09-27: a read-back board edit waiting for "go" or "no" (board-voice.ts) ──────────
  // Its own path: it applies a rename or a note that was read back, and can never reach the
  // deletion dialog (`boardWrite` builds no DESTRUCTIVE command; actOnIntent checks again).
  if (ctx.pendingEdit) {
    const answer = boardAnswer(text);
    if (answer !== null) return { kind: 'board', op: { type: 'answer', yes: answer }, say: answer ? 'Going.' : 'Cancelled.' };
  }

  // ── 2026-09-27: dictation into a named window, "send it", and the split beside it ─────────
  const aimed = dictationIntent(text);
  if (aimed) return aimed;

  // ── 2026-11-28: the console's agents, by name (console-voice.ts; docs/12 § JARVIS) ────────
  // Before the window's own "go to" and the board's "open": "switch to the stalker agent" names
  // an agent in so many words, and a sentence that names none falls straight through.
  if (ctx.agents?.length) {
    const consoleCommand = parseConsoleCommand(text, heard, ctx.agents);
    if (consoleCommand) {
      if (!('refuse' in consoleCommand)) return { kind: 'console', op: consoleCommand.op, say: consoleCommand.say };
      /*
       * 2026-11-30, the merge with docs/13 and docs/14. A name that is no agent's is refused here only
       * when the sentence said "agent". "Tab", "terminal" and "session" are also the words of rules
       * further down: "open the gesture tab" is a panel of the JARVIS window, "open windows terminal"
       * a program. This rule runs before those, and with a roster it used to answer "I do not see an
       * agent called gesture." So for those three words the rest of the grammar reads the sentence
       * first (the same grammar, with no roster), and the console's refusal stands only when nothing
       * else understands it. "Which one?" between two agents always stands: that sentence named agents.
       */
      const othersWord = consoleCommand.said !== undefined && consoleCommand.said !== 'agent';
      if (!othersWord) return unknown(heard, consoleCommand.refuse, true);
      const rest = resolveIntent(heard, { ...ctx, agents: [] });
      return rest.kind === 'unknown' && !rest.understood ? unknown(heard, consoleCommand.refuse, true) : rest;
    }
  }

  // ── 2026-09-27: inside a room, "go back" and "up" climb out (before the window's "go back") ─
  if (ctx.inRoom && /^(?:go back|back|go up|up|back up|up a level)$/.test(text)) {
    return { kind: 'view', action: { type: 'ascend' }, say: 'Going up.' };
  }

  // ── 2026-11-29: gesture control of the desktop: arm, pause, check; never the switch, never re-arm ──
  // Before the window's own rules ("go to gesture mode" arms; it is not a panel) and before manual
  // control, which is the board's cameras and not this (docs/13 § Voice).
  const hands = gestureIntent(text, heard);
  if (hands) return hands;

  // ── the JARVIS Voice window: panels, dropdowns, switches, buttons, stop, shut down ────────
  const voiceWindow = hologramIntent(text, heard);
  if (voiceWindow) return voiceWindow;
  const action = actionIntent(text, heard);
  if (action) return action;

  // ── manual control: give the board to the hands, or take it back ──────────────────────────
  // Tested first, so "manual controls off" can never be read as a request to switch them on.
  if (MANUAL_OFF.some((pattern) => pattern.test(text))) {
    return { kind: 'view', action: { type: 'gestureControl', on: false }, say: 'Manual control off. The keyboard has it.' };
  }
  if (MANUAL_ON.some((pattern) => pattern.test(text))) {
    return { kind: 'view', action: { type: 'gestureControl', on: true }, say: 'Manual control. Your hands have the board.' };
  }

  // ── undo, redo ────────────────────────────────────────────────────────────────────────────
  if (/^(undo|undo that|take that back|never mind that)$/.test(text)) {
    return { kind: 'view', action: { type: 'undo' }, say: 'Undone.' };
  }
  if (/^(redo|redo that|put it back)$/.test(text)) {
    return { kind: 'view', action: { type: 'redo' }, say: 'Redone.' };
  }

  // ── the view: up, down, zoom ───────────────────────────────────────────────────────────────
  if (/^(go up|come back|back out|ascend|up a level|leave the room|out|up)$/.test(text)) {
    return { kind: 'view', action: { type: 'ascend' }, say: 'Going up.' };
  }
  // "Zoom in on the board" is how whisper wrote it back on 2026-09-12: the object is allowed and ignored.
  const zoom = /^zoom (in|out)(?: on (?:the board|that|this|it|here))?$/.exec(text);
  if (zoom) return { kind: 'view', action: { type: 'zoom', to: zoom[1] as 'in' | 'out' }, say: `Zooming ${zoom[1]}.` };
  const zoomTo = /^zoom (?:to |at )?(\d+|one|two|three|four|five|six|eight)(?: x| times)?$/.exec(text);
  if (zoomTo) {
    const level = countOf(zoomTo[1]);
    if (level) return { kind: 'view', action: { type: 'zoom', to: level }, say: `Zoom ${level}x.` };
  }
  // 2026-09-27: "zoom to the stalker", on this board or another (board-voice.ts).
  const zoomNode = /^zoom (?:in )?(?:to|on|onto|into|in on) (.+)$/.exec(text);
  if (zoomNode) return nodeOp('zoomTo', zoomNode[1]!, ctx, heard);

  if (/^(deselect|clear (the )?selection|select nothing|nothing selected)$/.test(text)) {
    return { kind: 'view', action: { type: 'clearSelection' }, say: 'Cleared.' };
  }

  // ── 2026-09-27: reaching into a window: press, scroll, click, type "in <app>" ─────────────
  // Two steps each: find the window and bring it forward by pointer, then the action. The window
  // is matched at run time against what is open, so no catalogue is needed (desktop.ts).
  const reach = parseReachCommand(text, heard, { apps: ctx.apps ?? [] });
  if (reach) {
    if ('refuse' in reach) return unknown(heard, reach.refuse, true);
    return { kind: 'desktop', plan: { ...reach.plan, source: ctx.actor === 'user' ? 'typed' : 'voice' }, say: 'On it.' };
  }

  // ── 2026-11-11: a bookmark or a named site; "in firefox" is never a board node ─────────────
  const page = catalogueIntent(text, heard, ctx);
  if (page) return page;

  // ── the desktop: a program, a site, a monitor (docs/11) ──────────────────────────────────
  // Before the board's own move/open rules, and only when a catalogue program or a site is named.
  if (ctx.apps?.length) {
    const plan = parseDesktopCommand(text, { apps: ctx.apps, monitors: ctx.monitors ?? 1, ...(ctx.catalogue?.length ? { catalogue: ctx.catalogue } : {}) });
    if (plan) return { kind: 'desktop', plan: { ...plan, heard, source: ctx.actor === 'user' ? 'typed' : 'voice' }, say: 'On it.' };
  }

  // ── move ──────────────────────────────────────────────────────────────────────────────────
  const move = /^(?:move|nudge|shift|push|slide|drag) (?:(.+?) )?(left|right|up|down|west|east|north|south)(?: by)?(?: (\S+))?(?: tiles?| squares?| spaces?)?$/.exec(text);
  if (move) {
    const [, who, direction, amount] = move;
    const target = matchNode(who ?? 'it', ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node) {
      return unknown(heard, who ? `I do not see anything here called "${who}".` : 'Nothing is selected, so there is nothing to move.');
    }
    const step = countOf(amount) ?? 1;
    const delta = DIRECTIONS[direction!]!;
    const pos = {
      x: Math.max(0, target.node.pos.x + delta.dx * step),
      y: Math.max(0, target.node.pos.y + delta.dy * step)
    };
    if (pos.x === target.node.pos.x && pos.y === target.node.pos.y) {
      return unknown(heard, `${nameOf(target.node)} is already against that edge.`);
    }
    return {
      kind: 'command',
      request: request({ type: 'node.move', boardId: ctx.boardId, nodeId: target.node.id, pos }, `voice: move ${direction}`),
      say: `${nameOf(target.node)}, ${step} ${direction}.`
    };
  }

  // ── 2026-09-27: moving a node into another room: the bus has no such command, so say so ────
  const between = ctx.boards?.length ? parseMoveToRoom(text) : null;
  if (between) {
    const room = matchRoom(between.room, ctx.boards!, scoreNode);
    if (room && !('candidates' in room)) {
      const found = findHit(between.target, ctx, heard);
      if ('intent' in found) return found.intent;
      return unknown(heard, moveBetweenRoomsRefusal(hitName(found.hit), room.room), true);
    }
  }

  // ── 2026-09-27: notes, read back before they land (board-voice.ts) ───────────────────────
  const notes = parseNotes(text);
  if (notes) {
    const found = findHit(notes.target, ctx, heard);
    if ('intent' in found) return found.intent;
    const value = rawValue(heard, 'notes?', 'to|as|say|read', true) ?? notes.value;
    const op = boardWrite(found.hit, 'notes', value, hitName(found.hit));
    if (!op) return unknown(heard, 'Set the notes to what, sir?', true);
    return { kind: 'board', op, say: op.type === 'write' ? op.readBack : 'Very well.' };
  }

  // ── rename ────────────────────────────────────────────────────────────────────────────────
  const rename = /^(?:rename|retitle) (.+?) (?:to|as) (.+)$/.exec(text);
  if (rename && ctx.actor === 'voice') {
    // 2026-09-27: by voice, on any board, in the words he said, and read back before it lands.
    const found = findHit(rename[1]!, ctx, heard);
    if ('intent' in found) return found.intent;
    const value = rawValue(heard, 'rename|retitle', 'to|as') ?? rename[2]!;
    const op = boardWrite(found.hit, 'name', value, hitName(found.hit));
    if (!op) return unknown(heard, 'Rename it to what, sir?', true);
    return { kind: 'board', op, say: op.type === 'write' ? op.readBack : 'Very well.' };
  }
  if (rename) {
    const target = matchNode(rename[1]!, ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node) return unknown(heard, `I do not see anything here called "${rename[1]}".`);
    const name = rename[2]!.toUpperCase();
    return {
      kind: 'command',
      request: request(
        { type: 'node.update', boardId: ctx.boardId, nodeId: target.node.id, patch: { name } },
        'voice: rename'
      ),
      say: `${nameOf(target.node)} is now ${name}.`
    };
  }

  // ── connect ───────────────────────────────────────────────────────────────────────────────
  const connect = /^(?:connect|wire|link|join) (.+?) (?:to|into|with) (.+?)(?: (?:with|as) (?:an? )?(produces|reads|depends|deploys|syncs|supervises)(?: wire| trace)?)?$/.exec(text);
  if (connect) {
    const from = matchNode(connect[1]!, ctx);
    if (from.candidates.length) return ambiguous(from.candidates);
    if (!from.node) return unknown(heard, `I do not see anything here called "${connect[1]}".`);
    const to = matchNode(connect[2]!, ctx);
    if (to.candidates.length) return ambiguous(to.candidates);
    if (!to.node) return unknown(heard, `I do not see anything here called "${connect[2]}".`);
    if (from.node.id === to.node.id) return unknown(heard, 'A wire needs two different ends.');
    const kind = (connect[3] as EdgeKind | undefined) ?? 'depends';
    if (!EDGE_KINDS.includes(kind)) return unknown(heard, `${kind} is not a kind of wire.`);
    const already = ctx.edges.find((e) => e.from === from.node!.id && e.to === to.node!.id);
    if (already) return unknown(heard, `${nameOf(from.node)} already runs to ${nameOf(to.node)}.`);
    return {
      kind: 'command',
      request: request(
        {
          type: 'edge.create',
          boardId: ctx.boardId,
          edge: { id: edgeIdFor(from.node.id, to.node.id, ctx.edges), from: from.node.id, to: to.node.id, kind }
        },
        'voice: connect'
      ),
      say: `${nameOf(from.node)} to ${nameOf(to.node)}, ${kind}.`
    };
  }

  // ── delete: never done, always asked ──────────────────────────────────────────────────────
  // 2026-09-27: by voice, not even asked. "I don't delete by voice." (docs/07 § JARVIS Voice.)
  if (ctx.actor === 'voice' && VOICE_DELETION.test(text)) return unknown(heard, VOICE_DELETION_REFUSAL, true);
  const remove = /^(?:delete|remove|destroy|get rid of|kill) (.+)$/.exec(text);
  if (remove) {
    const target = matchNode(remove[1]!, ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node) return unknown(heard, `I do not see anything here called "${remove[1]}".`);
    return {
      kind: 'confirm',
      request: request({ type: 'node.delete', boardId: ctx.boardId, nodeId: target.node.id }, 'voice: delete'),
      say: `Deleting ${nameOf(target.node)}. Confirm on screen.`,
      because: 'docs/07: a deletion needs a human approval in the same exchange, and a microphone is not one.'
    };
  }

  // ── go into a room, select, open ──────────────────────────────────────────────────────────
  const go = /^(?:go|jump|descend|dive|move) (?:in|into|to|inside|down into) (.+)$/.exec(text);
  if (go) {
    const target = matchNode(go[1]!, ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node && ctx.boards?.length) {
      // 2026-09-27: a room on another board ("go to the deduction room" from inside STORYOS).
      const room = matchRoom(go[1]!, ctx.boards, scoreNode);
      if (room && 'candidates' in room) return unknown(heard, `Which room: ${room.candidates.map((r) => r.room).join(', or ')}?`, true);
      if (room) return goTo(room);
      return nodeOp('select', go[1]!, ctx, heard);
    }
    if (!target.node) return unknown(heard, `I do not see anything here called "${go[1]}".`);
    if (target.node.kind === 'drive.room') {
      return { kind: 'view', action: { type: 'descend', nodeId: target.node.id }, say: `Into ${target.node.name}.` };
    }
    return { kind: 'view', action: { type: 'select', nodeId: target.node.id }, say: `${nameOf(target.node)} is not a room. Selected it.` };
  }

  // 2026-09-27: "inspect X" / "show me X": select it and bring it into view, on any board.
  const inspect = /^(?:inspect|show me|examine) (.+)$/.exec(text);
  if (inspect) return nodeOp('inspect', inspect[1]!, ctx, heard);

  const select = /^(?:select|pick|highlight|focus|find|show me) (.+)$/.exec(text);
  if (select) {
    const target = matchNode(select[1]!, ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node && ctx.boards?.length) return nodeOp('select', select[1]!, ctx, heard);
    if (!target.node) return unknown(heard, `I do not see anything here called "${select[1]}".`);
    return { kind: 'view', action: { type: 'select', nodeId: target.node.id }, say: `${nameOf(target.node)}.`, confidence: target.score / 100 };
  }

  /*
   * Opening is a view action, not a bus command, and it stays subject to every launch rule
   * docs/07 already imposes: an out-of-root target, an executable, or `confirmAllLaunches` still
   * raises the same dialog it raises for a click. Voice does not get an exemption from it.
   */
  const open = /^(?:open|launch|run|start|bring up) (.+)$/.exec(text);
  if (open) {
    const target = matchNode(open[1]!, ctx);
    if (target.candidates.length) return ambiguous(target.candidates);
    if (!target.node && ctx.boards?.length) {
      // 2026-09-27: a node on another board, or a room by name; still the planner's if neither.
      const room = /\broom\b/.test(open[1]!) ? matchRoom(open[1]!, ctx.boards, scoreNode) : null;
      if (room && !('candidates' in room)) return goTo(room);
      const far = elsewhere(open[1]!, ctx);
      if (far.candidates.length) return { kind: 'ambiguous', say: whichOne(far.candidates), candidates: far.candidates.map((c) => ({ id: c.node.id, name: c.node.name })) };
      if (far.hit) return { kind: 'board', op: { type: 'open', hit: far.hit }, say: `Opening ${hitName(far.hit)} in ${far.hit.room}.` };
    }
    if (!target.node) return { kind: 'unknown', say: `I do not see anything here called "${open[1]}".`, heard, understood: true, plannable: true };
    return { kind: 'view', action: { type: 'open', nodeId: target.node.id }, say: `Opening ${nameOf(target.node)}.`, confidence: target.score / 100 };
  }

  return unknown(heard, `I did not understand "${text}".`, false);
}
