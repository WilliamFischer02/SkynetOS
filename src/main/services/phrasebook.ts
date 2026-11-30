import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import {
  CHOICE_ACT,
  MAX_CHOICES,
  PHRASEBOOK_CAP,
  PHRASE_ACT,
  PHRASE_PLAN_ACT,
  answerChoice,
  askLine,
  choiceOpen,
  decide,
  forgetLastIn,
  isForgetThat,
  learnIn,
  matchPhrase,
  pageOrNode,
  parsePhrasebook,
  phraseEntry,
  serialisePhrase,
  type Choice,
  type PendingChoice,
  type PhraseEntry,
  type PhraseKind,
  type PhraseMatch
} from '@shared/phrasebook.js';
import { scoreNode, stripPreamble } from '@shared/intent.js';
import {
  browserFor,
  catalogueEntryFor,
  catalogueKey,
  catalogueLabel,
  catalogueStep,
  matchApp,
  matchCatalogue,
  parseOpenRequest,
  replyFor,
  severalClauses,
  spokenName,
  type AppEntry,
  type CatalogueEntry,
  type CatalogueHit,
  type DesktopPlan
} from '@shared/desktop.js';
import { memoryKey } from '@shared/action-memory.js';
import type { PlanRunResult } from './planner.js';
import { catalogue, ensureBookmarks, refreshBookmarks } from './bookmarks.js';
import { boardContext } from './board-context.js';
import { getSettings } from './settings.js';
import { desktopMonitors, listApps, pushDesktopState, runPlan } from './desktop.js';
import { say, whenSpeechIdle } from './speech.js';
import { currentTurnId, dispatchFor as turnDispatchFor, failTurn, finishTurn, sentence as turnSentence } from './turn.js';
import { forgetPlan, recallPlan } from './action-memory.js';
import { findSavedAction, runSavedAction } from './action-recorder.js';
import { markTurn } from './turn-timing.js';

/**
 * Ask when unsure, then remember (docs/11 § Desktop control → The ask, and the phrasebook; docs/12
 * Part C; rules docs/07 § JARVIS Voice, the bookmarks row).
 *
 * A sentence the board's grammar did not act on reaches main through the user-only `desktop:plan`
 * (the board's voice path, the hologram's text box, Voice only). Before the planner's gates and
 * before any model is asked, `beforePlanner` tries, in order:
 *
 *   1. "forget that": the last learned pair is removed (and, for a plan, its action memory);
 *   2. the answer to the question JARVIS asked in the turn before ("the bookmark", "the first one",
 *      "yes", "no"): applied, and the pair (the sentence that was asked about → what it meant) is
 *      appended to `userData/phrasebook.jsonl`;
 *   3. the phrasebook, an exact normalised match: applied without asking;
 *   4. the catalogue rule: "open <bookmark title> [in <browser>]" against the named sites and the
 *      bookmarks (services/bookmarks.ts), weighed against the nodes on the board when no browser
 *      was named (`board:context`): a clear match opens, a tie or a loose match is ASKED about
 *      ("Which one: the Stream Manager bookmark, or the Streamerbot node?"), at most three options;
 *   5. the phrasebook by similarity (`matchPhrase`): applied at PHRASE_ACT and above, asked about
 *      between PHRASE_ASK and PHRASE_ACT; a learned PLAN is reused only at PHRASE_PLAN_ACT, never
 *      when it types text, by handing its action-memory key back to `planAndRun`.
 *
 * The question waits through the turn engine's own path: once it has been SAID, the turn is
 * WAITING (`ask`), so the follow-up microphone opens; only the very next turn may answer it, within
 * PENDING_CHOICE_MS. Each planned sentence that runs is learned too (`learnPlanned`, from
 * planAndRun), so JARVIS learns William's phrasings without asking.
 *
 * A node is opened by handing the turn engine the sentence "open the <name> node" as a typed line
 * (`sentence` in services/turn.ts, what `voice:typed` does), so the board's own grammar opens it
 * exactly as if he had said that, under every rule a spoken open already has.
 *
 * The phrasebook holds TEXT ONLY: the normalised sentence, the kind and id of what it meant, and the
 * ISO date. At most PHRASEBOOK_CAP lines, the oldest dropped. No audio, never uploaded.
 */

/* ────────────────────────── the file ────────────────────────── */

/** `userData/phrasebook.jsonl`, one pair a line, read once and held in memory. */
export class Phrasebook {
  private list: PhraseEntry[] | null = null;

  constructor(readonly file: string, private readonly cap = PHRASEBOOK_CAP) {}

  entries(): PhraseEntry[] {
    if (!this.list) {
      try {
        this.list = existsSync(this.file) ? parsePhrasebook(readFileSync(this.file, 'utf8'), this.cap) : [];
      } catch (err) {
        console.warn('[phrasebook] could not read the phrasebook, starting empty:', (err as Error).message);
        this.list = [];
      }
    }
    return this.list;
  }

  /** Learn one pair: appended, unless it replaces an older pair for the same sentence or passes the cap (then rewritten). */
  learn(sentence: string, kind: PhraseKind, id: string, at: Date = new Date()): PhraseEntry | null {
    const entry = phraseEntry(sentence, kind, id, at);
    if (!entry) return null;
    const before = this.entries();
    const replaces = before.some((e) => e.s === entry.s);
    const next = learnIn(before, entry, this.cap);
    if (!replaces && next.length === before.length + 1) this.append(entry, next);
    else this.rewrite(next);
    return entry;
  }

  /** "forget that": the last pair learned, removed. */
  forgetLast(): PhraseEntry | null {
    const { entries, forgotten } = forgetLastIn(this.entries());
    if (forgotten) this.rewrite(entries);
    return forgotten;
  }

  match(sentence: string): PhraseMatch | null {
    return matchPhrase(sentence, this.entries());
  }

  private append(entry: PhraseEntry, next: PhraseEntry[]): void {
    this.list = next;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, serialisePhrase(entry) + '\n', 'utf8');
    } catch (err) {
      console.warn('[phrasebook] could not append:', (err as Error).message);
    }
  }

  private rewrite(next: PhraseEntry[]): void {
    this.list = next;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, next.map(serialisePhrase).join('\n') + (next.length ? '\n' : ''), 'utf8');
      renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[phrasebook] could not write:', (err as Error).message);
    }
  }
}

let book: Phrasebook | null = null;
function phrasebook(): Phrasebook {
  if (!book) book = new Phrasebook(join(app.getPath('userData'), 'phrasebook.jsonl'));
  return book;
}

/**
 * A planned sentence that ran: learned under its action-memory key, so a near phrasing finds the
 * plan. A plan that only opened a catalogued page is learned as that page, so it is opened again
 * without the model or the action memory.
 */
export function learnPlanned(sentence: string, plan?: Pick<DesktopPlan, 'steps'>): void {
  try {
    const only = plan?.steps.length === 1 ? plan.steps[0] : undefined;
    if (only?.kind === 'url' && catalogueEntryFor(only.url, catalogue())) { phrasebook().learn(sentence, 'url', only.url); return; }
    const key = memoryKey(sentence);
    if (key) phrasebook().learn(sentence, 'plan', key);
  } catch (err) {
    console.warn('[phrasebook] could not learn the plan:', (err as Error).message);
  }
}

/* ────────────────────────── the choices ────────────────────────── */

/** A catalogue hit as an option: its label (with its folder when another option shares its name), the step that opens it. */
function urlChoice(hit: CatalogueHit, all: readonly CatalogueHit[], browser: AppEntry | null, monitor: number | undefined, apps: readonly AppEntry[]): Choice {
  const entry = hit.entry;
  const twin = all.some((o) => o !== hit && catalogueKey(o.entry.name) === catalogueKey(entry.name));
  return {
    kind: 'url',
    id: entry.url,
    label: catalogueLabel(entry, twin),
    score: hit.score,
    words: [entry.name, ...(entry.keys ?? []), entry.folder ?? '', entry.source === 'site' ? 'site' : 'bookmark', 'page', 'browser'].filter(Boolean),
    ...(entry.source === 'site' ? { site: true } : {}),
    step: catalogueStep(entry, browser ?? browserFor(entry, apps), monitor)
  };
}

/** The nodes in the room on screen that the words could mean, from the board window's last `board:context`. */
function nodeChoices(thing: string): Choice[] {
  const ctx = boardContext();
  if (!ctx) return [];
  return ctx.nodes
    .map((n) => ({ n, score: scoreNode(thing, { id: n.id, name: n.name, ...(n.designator ? { designator: n.designator } : {}) }) }))
    .filter((c) => c.score > 0)
    .map(({ n, score }) => ({
      kind: 'node' as const,
      id: `${ctx.boardId}/${n.id}`,
      label: `the ${spokenName(n.name)} node`,
      score,
      words: [n.name, n.designator ?? '', 'node', 'board', 'chip', ctx.roomName].filter(Boolean),
      name: n.name
    }));
}

/** A learned pair as an option again, if what it meant is still there (the bookmark kept, the node in the room). */
function learnedChoice(e: PhraseEntry, heard: string): Choice | null {
  if (e.k === 'url') {
    const entry = catalogueEntryFor(e.id, catalogue());
    if (!entry) return null;
    const apps = listApps();
    const req = parseOpenRequest(stripPreamble(heard), { apps });
    return urlChoice({ entry, score: 100 }, [], req?.browser ?? null, req?.monitor, apps);
  }
  if (e.k === 'node') {
    const ctx = boardContext();
    const [boardId, nodeId] = e.id.split('/');
    const node = ctx && ctx.boardId === boardId ? ctx.nodes.find((n) => n.id === nodeId) : undefined;
    if (!ctx || !node) return null;
    return { kind: 'node', id: e.id, label: `the ${spokenName(node.name)} node`, score: 100, words: [node.name, 'node'], name: node.name };
  }
  if (e.k === 'action') {
    const action = findSavedAction(e.id);
    if (!action || action.id !== e.id) return null;
    return actionChoice({ id: action.id, name: action.name });
  }
  return null;
}

/** A saved action (TRAIN ACTION, or taught by voice) as an option: "the Morning Setup action". */
function actionChoice(action: { id: string; name: string }): Choice {
  return { kind: 'action', id: action.id, label: `the ${action.name} action`, score: 100, words: [action.name, 'action', 'it', 'that'], name: action.name };
}

/** Teach by voice (services/teach.ts): the name and the sentence that started a lesson both find the action. */
export function learnAction(sentence: string, actionId: string): void {
  phrasebook().learn(sentence, 'action', actionId);
}

/**
 * Teach by voice: hold "Shall I do it back?" for the very next turn. The caller says the question
 * as the end of its own line (it is the last thing in the read-back), so nothing is spoken here and
 * the turn ends as the caller ends it; `beforePlanner` then reads "yes" or "no" in the next turn.
 */
export function askToReplay(turnId: number, sentence: string, action: { id: string; name: string }, question: string): void {
  pending = { turnId, sentence, choices: [actionChoice(action)], at: Date.now() };
  pushDesktopState({ busy: false, message: question });
}

/* ────────────────────────── speaking and the turn ────────────────────────── */

function speak(text: string): Promise<{ ok: boolean }> {
  return say({ text, interrupt: false }).catch((err: unknown) => {
    console.warn('[phrasebook] could not speak:', (err as Error).message);
    return { ok: false };
  });
}

/** Say a line and end the turn DONE once it has been said. */
function sayAndFinish(turnId: number, line: string): PlanRunResult {
  void (async () => {
    await speak(line);
    await finishTurn(turnId, line);
  })();
  return { handled: true, ok: true, reply: line };
}

/** The question waiting for its answer: the next turn only. */
let pending: PendingChoice | null = null;

/** Ask, and wait for the answer in the next turn (the turn is WAITING once the question has been said). */
function ask(turnId: number, sentence: string, choices: readonly Choice[]): PlanRunResult {
  const options = choices.slice(0, MAX_CHOICES);
  const question = askLine(options);
  pending = { turnId, sentence, choices: options, at: Date.now() };
  pushDesktopState({ busy: false, message: question });
  markTurn('intent', { path: 'ask' });
  void (async () => {
    const spoken = await speak(question);
    if (spoken.ok) await whenSpeechIdle(Math.max(10_000, question.length * 150));
    turnDispatchFor(turnId, { type: 'ask', question });
  })();
  return { handled: true, ok: true, reply: question, ask: question };
}

/**
 * Carry out a choice for `sentence`: a page opens through `runPlan` (the switch, the cap, the halt,
 * and `runStep`'s own catalogue check); a node is handed to the board as "open the <name> node".
 * `learn` writes the pair once it has worked.
 */
async function apply(choice: Choice, sentence: string, turnId: number, learn: boolean): Promise<PlanRunResult> {
  if (choice.kind === 'node') {
    const name = choice.name ?? '';
    if (!name) return sayAndFinish(turnId, 'I no longer see that on the board.');
    if (learn) phrasebook().learn(sentence, 'node', choice.id);
    markTurn('intent', { path: 'phrasebook' });
    // This turn ends here; the board opens it in the next, from the words it already understands.
    turnDispatchFor(turnId, { type: 'done', summary: choice.label });
    turnSentence(`open the ${name} node`, { confidence: 1, ms: 0, origin: 'typed' });
    return { handled: true, ok: true, reply: `Opening ${choice.label}.` };
  }
  if (choice.kind === 'action') {
    // A saved action, under everything a spoken "do the <name>" has: the desktop switch, the halt,
    // the step and time caps, the sign-in pause (services/action-recorder.ts `runSavedAction`).
    if (learn) phrasebook().learn(sentence, 'action', choice.id);
    markTurn('intent', { path: 'phrasebook' });
    void speak(`Doing ${choice.name ?? 'it'}.`);
    const ran = await runSavedAction(choice.id);
    if (ran.ok) return sayAndFinish(turnId, `${choice.name ?? 'That'} done.`);
    const why = ran.error ?? 'THAT ACTION DID NOT RUN';
    failTurn(turnId, why);
    void speak(why);
    return { handled: true, ok: false, reply: why, error: why };
  }
  if (choice.kind !== 'url' || !choice.step) return sayAndFinish(turnId, 'I cannot do that one from here.');
  const plan: DesktopPlan = { source: 'voice', heard: sentence, steps: [choice.step] };
  markTurn('intent', { path: 'bookmark' });
  const result = await runPlan(plan);
  if (result.ok) {
    if (learn) phrasebook().learn(sentence, 'url', choice.step.url);
    const line = replyFor(plan, result);
    void (async () => {
      await speak(line);
      await finishTurn(turnId, line);
    })();
    return { handled: true, ok: true, reply: line };
  }
  // runPlan has made the turn FAILED; the reason is said here.
  const line = result.steps.length ? replyFor(plan, result) : getSettings().desktop.enabled ? result.message : 'Desktop control is off, so I cannot open that.';
  void speak(line);
  return { handled: true, ok: false, reply: line, error: result.message };
}

/* ────────────────────────── before the planner ────────────────────────── */

export type BeforePlanner = { handled: PlanRunResult } | { recall: string } | null;

/** "open <page> [in <browser>]" against the catalogue (and the board, when no browser was named): act, ask, or not ours. */
async function openFromCatalogue(heard: string, turnId: number): Promise<BeforePlanner> {
  const text = stripPreamble(heard);
  const apps = listApps();
  await ensureBookmarks();
  let cat = catalogue();
  let req = parseOpenRequest(text, { apps, catalogue: cat });
  if (!req || req.saysNode) return null;
  const explicit = req.browserNamed || req.saysBookmark || !!req.folder;
  if (!explicit && /^(?:go to|take me to|show me|show)$/.test(req.verb)) return null;
  // A program of that name is the rule grammar's or the planner's, as it always was.
  if (!explicit && matchApp(req.thing, apps)) return null;
  let hits = matchCatalogue(req.thing, cat, req.folder ? { folder: req.folder } : {});
  if (!hits.length && explicit) {
    // On demand: he asked for a bookmark that is not there; it may be new since the last read.
    await refreshBookmarks();
    cat = catalogue();
    req = parseOpenRequest(text, { apps, catalogue: cat }) ?? req;
    hits = matchCatalogue(req.thing, cat, req.folder ? { folder: req.folder } : {});
  }
  // A loose match on a sentence that named no browser is the planner's to judge (its prompt lists
  // the bookmark names that share a word): "open my most recent project in after effects" is not a
  // question about a bookmark called After Effects.
  if (!explicit) hits = hits.filter((h) => h.score >= CHOICE_ACT);
  if (!hits.length) return null;
  // Several requests in one sentence, none of them a clear page: the planner's.
  if (severalClauses(req.thing) && hits[0]!.score < CHOICE_ACT) return null;
  const monitor = req.monitor && req.monitor <= Math.max(1, desktopMonitors().length) ? req.monitor : undefined;
  const pages = hits.map((h) => urlChoice(h, hits, req!.browser, monitor, apps));
  const nodes = explicit ? [] : nodeChoices(req.thing).sort((a, b) => b.score - a.score);
  const deskOn = getSettings().desktop.enabled === true;
  let choices: Choice[] = pages;
  if (nodes.length) {
    // The same rule as the board's grammar (intent.ts): a node that names the same words is asked about.
    const weighed = pageOrNode(pages[0]!.score, nodes[0]!.score);
    if (weighed === 'node' || !deskOn) choices = nodes;
    else if (weighed === 'ask') {
      const asked = [...pages.slice(0, MAX_CHOICES - 1), nodes[0]!];
      return { handled: ask(turnId, heard, asked) };
    }
  } else if (!deskOn) {
    // Only a page could be meant, and a page cannot open with desktop control off.
    const line = 'Desktop control is off, so I cannot open that.';
    failTurn(turnId, 'DESKTOP CONTROL IS OFF');
    void speak(line);
    return { handled: { handled: true, ok: false, reply: line, error: 'DESKTOP CONTROL IS OFF' } };
  }
  const decision = decide(choices);
  if (!decision) return null;
  if ('act' in decision) return { handled: await apply(decision.act, heard, turnId, false) };
  return { handled: ask(turnId, heard, decision.ask) };
}

/** A learned pair, applied (exact, or similar enough), asked about (similar), or handed to the planner (a plan). */
async function fromPhrasebook(match: PhraseMatch, heard: string, turnId: number): Promise<BeforePlanner> {
  const e = match.entry;
  if (e.k === 'plan') {
    if (match.exact) return { recall: e.id };
    if (match.score < PHRASE_PLAN_ACT) return null;
    // A remembered plan that types text is that text: a different sentence never reuses it.
    const plan = recallPlan(e.id);
    if (!plan || plan.steps.some((s) => s.kind === 'keys' && typeof s.text === 'string')) return null;
    return { recall: e.id };
  }
  const choice = learnedChoice(e, heard);
  if (!choice) return null;
  choice.score = Math.round(match.score * 100);
  if (match.exact || match.score >= PHRASE_ACT) return { handled: await apply(choice, heard, turnId, !match.exact) };
  return { handled: ask(turnId, heard, [choice]) };
}

/**
 * The hook in `planAndRun` (services/planner.ts), before its gates and before any model:
 * `{ handled }` when this answered the sentence (and owns the end of its turn), `{ recall }` with an
 * action-memory key for the planner to reuse, or null to let the planner go on as before.
 * Never throws.
 */
export async function beforePlanner(sentence: string): Promise<BeforePlanner> {
  const heard = (typeof sentence === 'string' ? sentence : '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!heard) return null;
  try {
    const turnId = currentTurnId();
    if (isForgetThat(heard)) {
      pending = null;
      const gone = phrasebook().forgetLast();
      if (gone?.k === 'plan') forgetPlan(gone.id);
      return { handled: sayAndFinish(turnId, gone ? `Forgotten: "${gone.s}".` : 'There is nothing I have learned to forget.') };
    }
    const asked = pending;
    pending = null;
    if (choiceOpen(asked, turnId, Date.now())) {
      const answer = answerChoice(heard, asked.choices);
      if (answer && 'pick' in answer) return { handled: await apply(asked.choices[answer.pick]!, asked.sentence, turnId, true) };
      if (answer && 'cancel' in answer) return { handled: sayAndFinish(turnId, 'Very well.') };
      if (answer && 'again' in answer) return { handled: ask(turnId, asked.sentence, asked.choices) };
      // Not an answer: a new request, and the question lapses.
    }
    const learned = phrasebook().match(heard);
    if (learned?.exact) {
      const done = await fromPhrasebook(learned, heard, turnId);
      if (done) return done;
    }
    const opened = await openFromCatalogue(heard, turnId);
    if (opened) return opened;
    if (learned && !learned.exact) return await fromPhrasebook(learned, heard, turnId);
    return null;
  } catch (err) {
    console.warn('[phrasebook] the pre-check failed; the planner goes on:', (err as Error).message);
    return null;
  }
}

/** For tests: the catalogue entries a sentence could mean, without acting (no turn, no speech). */
export function catalogueChoicesFor(sentence: string, cat: readonly CatalogueEntry[], apps: readonly AppEntry[] = []): Choice[] {
  const req = parseOpenRequest(stripPreamble(sentence), { apps, catalogue: cat });
  if (!req) return [];
  const hits = matchCatalogue(req.thing, cat, req.folder ? { folder: req.folder } : {});
  return hits.map((h) => urlChoice(h, hits, req.browser, req.monitor, apps));
}
