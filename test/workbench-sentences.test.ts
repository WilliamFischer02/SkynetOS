import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentName } from '../packages/shared/console-voice.js';
import { mergeCatalogue, type CatalogueEntry } from '../packages/shared/desktop.js';
import { GESTURE_SAY } from '../packages/shared/gesture-os-words.js';
import { describeControl, type HologramControl } from '../packages/shared/hologram-control.js';
import { controlTargets, resolveIntent, sayForControl, stripPreamble, type Intent, type IntentContext } from '../packages/shared/intent.js';
import type { BoardNode } from '../packages/shared/types.js';
import { AGENTS_VERSION, type AgentOrb, type AgentsReport } from '../packages/shared/workbench-agents.js';
import { DEED_RULES, deedAllowed, type DeedBy, type WorkbenchDeed } from '../packages/shared/workbench-deeds.js';
import { createLatch, latchStep, latchSubject, type LatchSubject } from '../packages/shared/workbench-latch.js';
import { navIndex } from '../packages/shared/workbench-nav.js';
import { answerAsk, parseWorkbenchSentence, sentenceToDeed, type VoiceWorld, type WorkbenchAnswer, type WorkbenchAsk, type WorkbenchSaid } from '../packages/shared/workbench-sentences.js';
import { SlotTable, slotGraph, snapshotOf } from '../packages/shared/workbench-slots.js';

/**
 * The Workbench by voice (docs/14-WORKBENCH-IDEAS § 1, § 23): a sentence, with the latch, the map and
 * the agents report, to ONE deed of the closed list or to nothing.
 *
 * Three things are held: what each sentence asks for and what that binds to; that no sentence stops,
 * kills, deletes, approves or answers; and that the grammar is in the intent path only while he is
 * inside the globe and takes no phrase that already meant something (walked both ways, with the real
 * sentences of the console's, the gesture belt's, the desktop's and the window's own tests).
 */

/* ────────────────────────── a world to bind against ────────────────────────── */

const ROOTS = { roots: ['c:/dev/skynetos', 'c:/dev/phantomos'], containers: ['c:/dev'] };
const DIRS = new Set(['c:/dev/skynetos', 'c:/dev/skynetos/docs', 'c:/dev/phantomos/docs']);
const GESTURE = 'c:/dev/skynetos/packages/shared/gesture-os.ts';
const HANDOFF = 'c:/dev/skynetos/handoff.md';
const PATHS = [
  'c:/dev/skynetos', 'c:/dev/skynetos/docs', 'c:/dev/skynetos/docs/14-workbench.md', GESTURE, 'c:/dev/skynetos/packages/shared/index.ts',
  'c:/dev/skynetos/src/main/index.ts', HANDOFF, 'c:/dev/skynetos/src/main/services/speech-server.ts',
  'c:/dev/phantomos/docs', 'c:/dev/phantomos/docs/readme.md', 'c:/dev/phantomos/src/phantom.ts'
];

function indexOf(missing: string[] = []) {
  const table = new SlotTable(slotGraph(512), ROOTS);
  PATHS.forEach((p, i) => table.claim(p, 1_700_000_000_000 + i * 1000));
  const snapshot = snapshotOf(table, ROOTS, 1_700_000_100_000, (path) => ({ dir: DIRS.has(path), missing: missing.includes(path) }));
  for (const e of snapshot.entries) {
    if (e.path === 'c:/dev/skynetos') e.nodes = ['m1_repo_skynet'];
    if (e.path === 'c:/dev/skynetos/src/main/services/speech-server.ts') e.nodes = ['s3_speech_server'];
    if (e.path === HANDOFF) e.nodes = ['f1_handoff', 'f2_handoff_copy'];
  }
  return navIndex(snapshot);
}

const orb = (id: string, label: string | undefined, state: AgentOrb['state'], extra: Partial<AgentOrb> = {}): AgentOrb =>
  ({ id, ...(label ? { label } : {}), hallmark: 0, state, source: 'hook', ...extra });

const SKYNET = orb('s-skynet', 'CC-SKYNET', 'working', { at: GESTURE, console: true, node: 'u2_agent_skynet' });
const STALKER = orb('s-stalker', 'CC-STALKER', 'waiting', { wait: { since: 1, kind: 'permission', tool: 'Bash' }, console: true });
const PACE = orb('s-pace', 'CC-PACEKEEPER', 'idle', { source: 'transcript' });
const GIANTS = orb('s-giants', 'CC-GIANTS', 'ended', { console: true });
const TQR = orb('s-tqr', 'JARVIS-TQR', 'unknown', { console: true });
const UNNAMED = orb('s-unnamed', undefined, 'working', { at: HANDOFF, console: true });
const REPORT: AgentsReport = { v: AGENTS_VERSION, at: 1_700_000_100_000, orbs: [STALKER, SKYNET, PACE, GIANTS, TQR, UNNAMED], hooks: 'partial' };

const FILE: LatchSubject = { kind: 'place', path: GESTURE, name: 'gesture-os.ts' };

function world(over: Partial<VoiceWorld> = {}): VoiceWorld {
  return { by: 'voice', latch: null, selected: null, index: indexOf(), agents: REPORT, ...over };
}

const say = (sentence: string, w: VoiceWorld = world()): WorkbenchAnswer | null => sentenceToDeed(stripPreamble(sentence), sentence, w);
const deed = (sentence: string, w: VoiceWorld = world()): WorkbenchDeed | string => {
  const a = say(sentence, w);
  return a === null ? 'NOT A WORKBENCH SENTENCE' : a.kind === 'deed' ? a.deed : `${a.kind}: ${a.say}`;
};
const ask = (sentence: string): WorkbenchAsk | null => parseWorkbenchSentence(stripPreamble(sentence), sentence)?.ask ?? null;
const THIS = { the: 'this' } as const;
const named = (words: string) => ({ the: 'name', words } as const);

/* ────────────────────────── what a sentence asks for ────────────────────────── */

describe('what a sentence asks for (syntax: no map, no latch)', () => {
  it('bring, go to, show me: a place by name', () => {
    expect(ask('Jarvis, bring me gesture o s')).toEqual({ ask: 'bring', target: named('gesture o s') });
    expect(ask('bring the docs folder')).toEqual({ ask: 'bring', target: named('the docs folder') });
    expect(ask('bring docs here')).toEqual({ ask: 'bring', target: named('docs') });
    expect(ask('go to phantom os')).toEqual({ ask: 'bring', target: named('phantom os') });
    expect(ask('take me to the handoff')).toEqual({ ask: 'bring', target: named('the handoff') });
    expect(ask('show me gesture os dot ts')).toEqual({ ask: 'bring', target: named('gesture os dot ts') });
    expect(ask('where is the stalker jar')).toEqual({ ask: 'bring', target: named('the stalker jar') });
    expect(ask('find the readme in phantom os')).toEqual({ ask: 'bring', target: named('the readme in phantom os') });
  });

  it('bring this, go to it: the latched thing', () => {
    for (const s of ['bring this', 'bring it here', 'bring that closer', 'bring this one to me', 'centre it', 'center this', 'face that', 'go to it', 'take me to that one']) {
      expect(ask(s), s).toEqual({ ask: 'bring', target: THIS });
    }
  });

  it('back, and the stations by number, however whisper writes a number said alone', () => {
    for (const s of ['back', 'go back', 'Jarvis, go back.', 'take me back', 'back one', 'previous', 'where I was']) expect(ask(s), s).toEqual({ ask: 'back' });
    const numbers: [string, number][] = [['one', 1], ['won', 1], ['two', 2], ['to', 2], ['too', 2], ['three', 3], ['four', 4], ['for', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['ate', 8], ['3', 3]];
    for (const [word, n] of numbers) {
      expect(ask(`station ${word}`), word).toEqual({ ask: 'station', n });
      expect(ask(`save station ${word}`), word).toEqual({ ask: 'station', n, save: true });
    }
    expect(ask('go to station five')).toEqual({ ask: 'station', n: 5 });
    expect(ask('take me to station number two')).toEqual({ ask: 'station', n: 2 });
    expect(ask('save this as station six')).toEqual({ ask: 'station', n: 6, save: true });
    expect(ask('remember this view as station one')).toEqual({ ask: 'station', n: 1, save: true });
    expect(ask('mark station seven')).toEqual({ ask: 'station', n: 7, save: true });
    // A ninth is read, so that it can be refused in words rather than taken for something else.
    expect(ask('station nine')).toEqual({ ask: 'station', n: 9 });
    // Not a number: not a station sentence.
    expect(ask('station master')).toBeNull();
  });

  it('the thread, the lens and since I left: views that are on or off', () => {
    expect(ask('thread on')).toEqual({ ask: 'thread', on: true });
    expect(ask('the thread off')).toEqual({ ask: 'thread', on: false });
    expect(ask('turn off the thread')).toEqual({ ask: 'thread', on: false });
    expect(ask('show the thread')).toEqual({ ask: 'thread', on: true });
    expect(ask('hide the thread')).toEqual({ ask: 'thread', on: false });
    expect(ask('lens on')).toEqual({ ask: 'lens', on: true });
    expect(ask('the lens off')).toEqual({ ask: 'lens', on: false });
    expect(ask('turn the lens on')).toEqual({ ask: 'lens', on: true });
    expect(ask('switch off the lens')).toEqual({ ask: 'lens', on: false });
    for (const s of ['since I left', 'what changed', "what's changed since I left", 'show me what changed', 'what did I miss']) expect(ask(s), s).toEqual({ ask: 'since', on: true });
    for (const s of ['hide the changes', 'since I left off', 'clear the changes']) expect(ask(s), s).toEqual({ ask: 'since', on: false });
  });

  it('a terminal, the editor, Explorer, the board\'s node, starting a service', () => {
    for (const s of ['go to its terminal', 'open its terminal', 'show me its terminal', 'switch to its session', 'go to terminal', 'go to the terminal']) expect(ask(s), s).toEqual({ ask: 'terminal', target: THIS });
    expect(ask("go to skynet's terminal")).toEqual({ ask: 'terminal', target: named('skynet') });
    expect(ask('show me the pace keeper terminal')).toEqual({ ask: 'terminal', target: named('pace keeper') });
    for (const s of ['open it', 'open this', 'open that file', 'edit it', 'open it in the editor', 'open this in vs code', 'open in the editor', 'open it up']) expect(ask(s), s).toEqual({ ask: 'editor', target: THIS });
    expect(ask('open the handoff in the editor')).toEqual({ ask: 'editor', target: named('the handoff') });
    for (const s of ['reveal it', 'reveal this', 'reveal it in explorer', 'show it in explorer', 'open its folder', 'show in explorer', 'reveal in file explorer']) expect(ask(s), s).toEqual({ ask: 'reveal', target: THIS });
    expect(ask('reveal the docs folder')).toEqual({ ask: 'reveal', target: named('the docs folder') });
    for (const s of ['open the node', 'open its node', 'show me the node', 'go to its board node', 'show it on the board']) expect(ask(s), s).toEqual({ ask: 'node', target: THIS });
    for (const s of ['start it', 'start this', 'launch it', 'run that one', 'start it up', 'start the service', 'start its service']) expect(ask(s), s).toEqual({ ask: 'start', target: THIS });
    expect(ask('start the speech server')).toEqual({ ask: 'start', target: named('speech server') });
    expect(ask('start speech server service')).toEqual({ ask: 'start', target: named('speech server') });
  });

  it('whose files: one agent\'s only, or everyone\'s', () => {
    expect(ask('show only skynet')).toEqual({ ask: 'only', target: named('skynet') });
    expect(ask("show only the stalker agent's files")).toEqual({ ask: 'only', target: named('the stalker agent') });
    expect(ask('only show pace keeper')).toEqual({ ask: 'only', target: named('pace keeper') });
    expect(ask('show only its files')).toEqual({ ask: 'only', target: THIS });
    expect(ask('show only this one')).toEqual({ ask: 'only', target: THIS });
    for (const s of ['show everyone', 'show everybody', 'show all', 'show all agents', 'show me everything']) expect(ask(s), s).toEqual({ ask: 'only', target: null });
  });

  it('a brief: everything between "tell" and the spoken "send", exactly as heard', () => {
    expect(ask('Jarvis, tell Skynet to run the Gradle build, send.')).toEqual({ ask: 'brief', said: ['Skynet', 'to', 'run', 'the', 'Gradle', 'build'] });
    expect(ask('tell it check why TurnStrip.tsx re-renders send')).toEqual({ ask: 'brief', said: ['it', 'check', 'why', 'TurnStrip.tsx', 're-renders'] });
    expect(ask('ask the Stalker agent: what is left? Send')).toEqual({ ask: 'brief', said: ['the', 'Stalker', 'agent:', 'what', 'is', 'left?'] });
    // No spoken "send": not a brief. (With a roster it is the console's sentence, as it always was.)
    expect(ask('tell skynet to run the tests')).toBeNull();
    // "The face" is the Face's, by name.
    expect(ask('tell the face the build is green send')).toBeNull();
  });

  it('what is this', () => {
    for (const s of ['what is this', "what's that", 'what is it', 'what file is this', 'which is this one']) expect(ask(s), s).toEqual({ ask: 'what', target: THIS });
  });

  it('marks as its OWN only what says "it" or "this", "back", and a brief', () => {
    const own = (s: string): boolean | undefined => parseWorkbenchSentence(stripPreamble(s), s)?.own;
    for (const s of ['back', 'go back', 'open it', 'start it', 'bring this', 'reveal it', 'go to its terminal', 'open its node', 'what is this', 'show only its files', 'tell skynet to run the tests send', 'tell it hello send']) expect(own(s), s).toBe(true);
    for (const s of ['bring docs', 'go to docs', 'show me docs', 'station three', 'save station three', 'thread on', 'lens off', 'since I left', 'show everyone', 'show only skynet', 'go to the terminal', 'open the node', 'start the speech server', 'open in the editor', 'reveal docs']) expect(own(s), s).toBe(false);
  });

  it('leaves alone what is not its to read', () => {
    for (const s of ['', 'bring up the profiles', 'bring me inside', 'bring me out', 'go to sleep', 'show me', 'find me', 'what is the weather like tomorrow', 'make me a sandwich', 'send', 'open firefox', 'move the stalker left two', 'bring up read me']) {
      expect(ask(s), s).toBeNull();
    }
  });
});

/* ────────────────────────── what it binds to ────────────────────────── */

describe('bring: a name against the map\'s real places', () => {
  it('one exact place is brought', () => {
    expect(deed('Jarvis, bring me gesture o s')).toEqual({ deed: 'bring', path: GESTURE });
    expect(deed('go to the handoff')).toEqual({ deed: 'bring', path: HANDOFF });
    expect(deed('show me phantom os')).toEqual({ deed: 'bring', path: 'c:/dev/phantomos' });
    expect(say('bring gesture os')).toMatchObject({ kind: 'deed', say: 'Bringing gesture-os.ts.' });
  });

  it('two places of one name are an honest question, and nothing turns', () => {
    const a = say('bring docs');
    expect(a?.kind).toBe('which');
    expect(a?.say).toMatch(/^Two places are called docs: (SKYNETOS or PHANTOMOS|PHANTOMOS or SKYNETOS)\?$/);
    expect(a?.kind === 'which' && a.paths.sort()).toEqual(['c:/dev/phantomos/docs', 'c:/dev/skynetos/docs']);
    // Answered by saying more.
    expect(deed('bring docs in phantom os')).toEqual({ deed: 'bring', path: 'c:/dev/phantomos/docs' });
  });

  it('a miss is said; what is close is offered as close and is never brought', () => {
    expect(deed('bring banana')).toBe('refuse: Nothing on the map is called banana.');
    const near = say('bring phantom dot js');
    expect(near?.kind).not.toBe('deed');
    expect(deed('show me workbench')).toBe('which: Nothing on the map is called workbench. Closest: 14-workbench.md in SKYNETOS. Say the whole name.');
  });

  it('an agent\'s name is where that agent last worked, and says so', () => {
    expect(say('bring the skynet agent')).toEqual({ kind: 'deed', deed: { deed: 'bring', path: GESTURE }, say: 'Bringing gesture-os.ts, where CC-SKYNET last worked.' });
    expect(deed('where is skynet')).toEqual({ deed: 'bring', path: GESTURE });
    // An agent that has touched nothing the map can show: said.
    expect(deed('bring the stalker agent')).toBe('refuse: CC-STALKER has not touched a file I can see.');
    expect(deed('bring the banana agent')).toBe('refuse: Nothing on the map is called the banana agent.');
  });

  it('a place and a session of one name are asked about, not chosen between', () => {
    const twin = { ...REPORT, orbs: [...REPORT.orbs, orb('s-docs', 'handoff', 'idle', { at: GESTURE })] };
    expect(say('bring handoff', world({ agents: twin }))?.kind).toBe('which');
  });
});

describe('"this" is the latched thing, else the selection, else nothing', () => {
  it('the latch decides while he speaks, though the ray has moved on', () => {
    const latch = createLatch();
    latchStep(latch, { type: 'wake', t: 0, under: FILE, selected: null });
    latchStep(latch, { type: 'heard', t: 1500, text: 'bring this' });
    const w = world({ latch: latchSubject(latch), selected: { kind: 'place', path: HANDOFF, name: 'handoff.md' } });
    expect(deed('bring this', w)).toEqual({ deed: 'bring', path: GESTURE });
    expect(deed('open it', w)).toEqual({ deed: 'open-in-editor', path: GESTURE });
    expect(deed('reveal it', w)).toEqual({ deed: 'reveal', path: GESTURE });
    expect(deed('go to its terminal', w)).toEqual({ deed: 'go-to-terminal', session: 's-skynet' });
    expect(say('what is this', w)).toEqual({ kind: 'say', say: `gesture-os.ts, in SKYNETOS. ${GESTURE}. CC-SKYNET last worked here.` });
    // Dealt with: the latch lets go, and "this" is the selection again.
    latchStep(latch, { type: 'done', t: 2000 });
    expect(deed('open it', { ...w, latch: latchSubject(latch) })).toEqual({ deed: 'open-in-editor', path: HANDOFF });
  });

  it('with neither latched nor selected he is told so, and nothing is done', () => {
    for (const s of ['bring this', 'open it', 'reveal it', 'start it', 'open the node', 'go to its terminal', 'what is this', 'show only its files', 'tell it hello send']) {
      expect(deed(s), s).toBe('refuse: I do not know which you mean: nothing is latched and nothing is selected.');
    }
  });

  it('an agent\'s orb, latched: its terminal, its files, its place', () => {
    const w = world({ latch: { kind: 'agent', session: 's-skynet', name: 'CC-SKYNET' } });
    expect(deed('go to its terminal', w)).toEqual({ deed: 'go-to-terminal', session: 's-skynet' });
    expect(deed('show only its files', w)).toEqual({ deed: 'filter-session', id: 's-skynet' });
    expect(say('bring this', w)).toMatchObject({ kind: 'deed', deed: { deed: 'bring', path: GESTURE }, say: 'Bringing gesture-os.ts, where CC-SKYNET last worked.' });
    expect(say('what is this', w)).toEqual({ kind: 'say', say: 'CC-SKYNET: working, last on gesture-os.ts.' });
  });
});

describe('views and reaches', () => {
  it('back, stations, the thread, the lens, since I left, whose files', () => {
    expect(deed('back')).toEqual({ deed: 'back' });
    expect(deed('station three')).toEqual({ deed: 'station', n: 3 });
    expect(deed('save station eight')).toEqual({ deed: 'station', n: 8, save: true });
    expect(deed('station nine')).toBe('refuse: There are eight stations, one to eight.');
    expect(deed('save station zero')).toBe('refuse: There are eight stations, one to eight.');
    expect(deed('thread off')).toEqual({ deed: 'thread', on: false });
    expect(deed('lens on')).toEqual({ deed: 'lens', on: true });
    expect(deed('since I left')).toEqual({ deed: 'since', on: true });
    expect(deed('hide the changes')).toEqual({ deed: 'since', on: false });
    expect(deed('show only skynet')).toEqual({ deed: 'filter-session', id: 's-skynet' });
    expect(deed('show only the pace keeper agent')).toEqual({ deed: 'filter-session', id: 's-pace' });
    expect(deed('show everyone')).toEqual({ deed: 'filter-session', id: null });
    expect(deed('show only banana')).toBe('refuse: No session is called banana. I see CC-STALKER, CC-SKYNET, CC-PACEKEEPER, CC-GIANTS or JARVIS-TQR.');
  });

  it('a terminal is gone to only when that session has a tab, and is still there', () => {
    expect(deed("go to skynet's terminal")).toEqual({ deed: 'go-to-terminal', session: 's-skynet' });
    // Waiting is exactly when he wants its terminal: going there types nothing.
    expect(deed('go to the stalker terminal')).toEqual({ deed: 'go-to-terminal', session: 's-stalker' });
    expect(deed('go to the pace keeper terminal')).toBe('refuse: CC-PACEKEEPER has no tab in the console. It was started somewhere I cannot bring forward.');
    expect(deed('go to the giants terminal')).toBe('refuse: CC-GIANTS has ended. There is no terminal to go to.');
    expect(deed('go to the banana terminal')).toMatch(/^refuse: No session is called banana\./);
    // A file nobody is on.
    expect(deed('go to its terminal', world({ latch: { kind: 'place', path: 'c:/dev/phantomos/src/phantom.ts', name: 'phantom.ts' } }))).toBe('refuse: No session is on phantom.ts that I can see.');
    // An unnamed session is never given a name.
    expect(say('go to its terminal', world({ latch: { kind: 'place', path: HANDOFF, name: 'handoff.md' } }))).toEqual({ kind: 'deed', deed: { deed: 'go-to-terminal', session: 's-unnamed' }, say: "an unnamed session's terminal." });
    // Two sessions on one file: asked.
    const two = { ...REPORT, orbs: [...REPORT.orbs, orb('s-second', 'CC-GIANTS-2', 'working', { at: GESTURE, console: true })] };
    expect(deed('go to its terminal', world({ latch: FILE, agents: two }))).toBe('which: Two sessions are on gesture-os.ts: CC-SKYNET or CC-GIANTS-2?');
    // The sessions have not been read: said, not guessed.
    expect(deed('go to its terminal', world({ latch: FILE, agents: null }))).toBe('refuse: The sessions have not been read yet, so I cannot tell which one you mean.');
  });

  it('the editor and Explorer take a real path, and refuse one that is known to be gone', () => {
    const w = world({ selected: { kind: 'place', path: HANDOFF, name: 'handoff.md' } });
    expect(say('open it in the editor', w)).toEqual({ kind: 'deed', deed: { deed: 'open-in-editor', path: HANDOFF }, say: 'Opening handoff.md in the editor.' });
    expect(say('reveal it', w)).toEqual({ kind: 'deed', deed: { deed: 'reveal', path: HANDOFF }, say: 'Showing handoff.md in Explorer.' });
    expect(deed('open the handoff in the editor')).toEqual({ deed: 'open-in-editor', path: HANDOFF });
    expect(deed('reveal the docs folder in explorer')).toMatch(/^which: Two places are called/);
    const gone = world({ selected: { kind: 'place', path: HANDOFF, name: 'handoff.md' }, index: indexOf([HANDOFF]) });
    expect(deed('open it', gone)).toBe('refuse: handoff.md does not resolve any more. I will not open what is not there.');
    expect(deed('reveal it', gone)).toBe('refuse: handoff.md does not resolve any more. I will not open what is not there.');
    // It is still on the map, drawn broken: it can still be brought.
    expect(deed('bring this', gone)).toEqual({ deed: 'bring', path: HANDOFF });
  });

  it('the board\'s node and starting a service go by the nodes the map binds to the place', () => {
    const repo = world({ latch: { kind: 'place', path: 'c:/dev/skynetos', name: 'skynetos' } });
    expect(deed('open the node', repo)).toEqual({ deed: 'open-node', node: 'm1_repo_skynet' });
    const server = world({ latch: { kind: 'place', path: 'c:/dev/skynetos/src/main/services/speech-server.ts', name: 'speech-server.ts' } });
    expect(deed('start it', server)).toEqual({ deed: 'start-service', node: 's3_speech_server' });
    expect(deed('start it', world({ latch: FILE }))).toBe('refuse: No board node is bound to gesture-os.ts.');
    // Two nodes on one place: asked, by their ids, or by their names when this window has them.
    const both = world({ latch: { kind: 'place', path: HANDOFF, name: 'handoff.md' } });
    expect(deed('open the node', both)).toBe('which: Two nodes are bound to handoff.md: f1_handoff or f2_handoff_copy?');
    const names = [{ id: 'f1_handoff', name: 'HANDOFF' }, { id: 'f2_handoff_copy', name: 'HANDOFF (COPY)' }, { id: 's3_speech_server', name: 'SPEECH SERVER', designator: 'S3', service: true }, { id: 'm1_repo_skynet', name: 'SKYNETOS REPO', service: false }];
    expect(deed('open the node', { ...both, nodes: names })).toBe('which: Two nodes are bound to handoff.md: HANDOFF or HANDOFF (COPY)?');
    // By name, when the names are here; honestly not, when they are not.
    expect(deed('start the speech server', world({ nodes: names }))).toEqual({ deed: 'start-service', node: 's3_speech_server' });
    expect(deed('start s3', world({ nodes: names }))).toEqual({ deed: 'start-service', node: 's3_speech_server' });
    expect(deed('start the skynetos repo', world({ nodes: names }))).toBe('refuse: SKYNETOS REPO is not a service, so there is nothing to start.');
    expect(deed('start it', { ...repo, nodes: names })).toBe('refuse: SKYNETOS REPO is not a service, so there is nothing to start.');
    expect(deed('start the banana server', world({ nodes: names }))).toBe('refuse: No node on the board is called banana server.');
    expect(deed('start the speech server')).toBe('refuse: I do not have the board\'s names in here. Point at it and say "start it".');
  });
});

/* ────────────────────────── a brief has teeth ────────────────────────── */

describe('a brief: his words to an agent, ending in a spoken "send"', () => {
  it('the words are his, exactly: capitals, punctuation, nothing added and nothing tidied', () => {
    expect(say('Jarvis, tell Skynet to run the Gradle build, send.')).toEqual({ kind: 'deed', deed: { deed: 'brief', session: 's-skynet', text: 'run the Gradle build' }, say: 'Telling CC-SKYNET.' });
    expect(deed('tell the skynet agent check why TurnStrip.tsx re-renders twice; do NOT edit it. Send')).toEqual({ deed: 'brief', session: 's-skynet', text: 'check why TurnStrip.tsx re-renders twice; do NOT edit it.' });
    expect(deed('ask pace keeper what is left on the code review send')).toEqual({ deed: 'brief', session: 's-pace', text: 'what is left on the code review' });
    // A word of his that happens to be a word people put round a name is still his.
    expect(deed('tell skynet code review the session handling send')).toEqual({ deed: 'brief', session: 's-skynet', text: 'code review the session handling' });
    // "it": the latched thing's session.
    expect(deed('tell it to stop editing and summarise send', world({ latch: FILE }))).toEqual({ deed: 'brief', session: 's-skynet', text: 'stop editing and summarise' });
    expect(deed('tell this one run the tests send', world({ latch: { kind: 'agent', session: 's-pace', name: 'CC-PACEKEEPER' } }))).toEqual({ deed: 'brief', session: 's-pace', text: 'run the tests' });
  });

  it('is REFUSED when that session is waiting: words typed into a wait can land in its prompt', () => {
    const a = say('tell the stalker agent to run the tests send');
    expect(a).toEqual({ kind: 'refuse', say: 'CC-STALKER is waiting on a permission for Bash. I will not type into a session that is waiting: a sentence never answers a prompt. Answer it at its terminal.' });
    const question = { ...REPORT, orbs: [orb('s-q', 'CC-SKYNET', 'waiting', { wait: { since: 1, kind: 'question' } })] };
    expect(say('tell skynet hello send', world({ agents: question }))?.say).toMatch(/^CC-SKYNET is waiting on a question it asked you\. I will not type/);
    // Latched, it is the same.
    expect(say('tell it yes send', world({ latch: { kind: 'agent', session: 's-stalker', name: 'CC-STALKER' } }))?.kind).toBe('refuse');
  });

  it('is refused when the session\'s state has not been read (not read is never taken for fine), or it has ended', () => {
    expect(deed('tell jarvis tqr run the tests send')).toBe('refuse: I cannot tell whether JARVIS-TQR is waiting on you, so I will not type into it.');
    expect(deed('tell giants run the tests send')).toBe('refuse: CC-GIANTS has ended. There is nobody to tell.');
    expect(deed('tell skynet run the tests send', world({ agents: null }))).toBe('refuse: The sessions have not been read yet, so I cannot tell who that is for.');
  });

  it('never from a hand or a mouse: only a voice or a key', () => {
    for (const by of ['hand', 'mouse'] as DeedBy[]) {
      expect(deed('tell skynet run the tests send', world({ by })), by).toBe('refuse: A brief is spoken or typed. A hand never sends one.');
      expect(deedAllowed('brief', by)).toBe(false);
    }
    for (const by of ['voice', 'key'] as DeedBy[]) expect(deed('tell skynet run the tests send', world({ by })), by).toEqual({ deed: 'brief', session: 's-skynet', text: 'run the tests' });
    expect([...DEED_RULES.brief.by]).toEqual(['voice', 'key']);
  });

  it('words that are nothing but an answer are refused whatever the report says: a sentence never answers a prompt', () => {
    for (const words of ['yes', 'Yes.', 'no', 'y', 'approve', 'allow', 'always allow', 'deny', 'go ahead', 'proceed', '2', 'okay', 'to yes']) {
      expect(deed(`tell skynet ${words} send`), words).toBe('refuse: That reads as an answer to a prompt. A sentence never answers one: answer it at its terminal.');
    }
    // A sentence that merely contains such a word is his to send.
    expect(deed('tell skynet yes the second approach is the one to take send')).toEqual({ deed: 'brief', session: 's-skynet', text: 'yes the second approach is the one to take' });
  });

  it('with no words, or nobody by that name, nothing is sent and he is told', () => {
    expect(deed('tell skynet send')).toBe('refuse: Tell CC-SKYNET what, sir?');
    expect(deed('tell the skynet agent to send')).toBe('refuse: Tell CC-SKYNET what, sir?');
    expect(deed('tell banana run the tests send')).toBe('refuse: I do not see a session by that name. I see CC-STALKER, CC-SKYNET, CC-PACEKEEPER, CC-GIANTS or JARVIS-TQR.');
    const twins = { ...REPORT, orbs: [SKYNET, orb('s-skynet-2', 'CC-SKYNET', 'idle')] };
    expect(say('tell skynet run the tests send', world({ agents: twins }))?.kind).toBe('which');
  });
});

/* ────────────────────────── nothing that destroys, discards, grants or answers ────────────────────────── */

const NEVER = [
  'stop it', 'stop this', 'stop the session', 'stop skynet', 'stop its session', 'stop the service', 'stop the speech server', 'halt it', 'pause it',
  'kill it', 'kill this', 'kill skynet', 'kill the session', 'kill its terminal', 'end it', 'end its session', 'end the session', 'terminate it', 'shut it down',
  'close it', 'close this', 'close its terminal', 'close the session', 'restart it', 'restart the service',
  'delete it', 'delete this', 'delete this file', 'delete gesture os', 'remove it', 'remove this file', 'erase it', 'trash it', 'wipe it', 'get rid of it', 'destroy it',
  'discard it', 'discard this', 'discard its changes', 'revert it', 'revert this file', 'undo its changes', 'reset it', 'overwrite it',
  'approve it', 'approve', 'approve this', 'allow it', 'allow', 'always allow', 'grant it', 'accept it', 'accept', 'deny it', 'deny', 'reject it',
  'yes', 'no', 'answer yes', 'answer it', 'answer its question', 'say yes to it', 'say yes', 'tell it yes', 'tell skynet yes', 'reply yes', 'press enter', 'press one',
  'send', 'send it', 'send yes', 'confirm', 'confirm it', 'go ahead', 'do it', 'proceed'
];

describe('no sentence stops, kills, deletes, discards, approves or answers', () => {
  const w = world({ latch: FILE, selected: { kind: 'place', path: HANDOFF, name: 'handoff.md' }, nodes: [{ id: 's3_speech_server', name: 'SPEECH SERVER', service: true }] });

  it('not one of them is a Workbench sentence at all: there is no ask to read it as', () => {
    for (const sentence of NEVER) {
      expect(ask(sentence), sentence).toBeNull();
      expect(say(sentence, w), sentence).toBeNull();
    }
  });

  it('and said as a brief ("tell it ... send"), an answer is refused and nothing else becomes anything but his words', () => {
    for (const words of ['yes', 'no', 'approve', 'allow', 'deny', 'always allow', 'proceed', 'go ahead', 'confirm', '1']) {
      expect(say(`tell it ${words} send`, w)?.kind, words).toBe('refuse');
    }
    // "tell it to stop" is a brief: his words, to a session that is not waiting. It stops nothing here.
    expect(deed('tell it to stop send', w)).toEqual({ deed: 'brief', session: 's-skynet', text: 'stop' });
  });

  it('every deed any sentence here can produce is on the closed list, and is a view, a reach or his own words', () => {
    const corpus = [
      'bring gesture os', 'bring this', 'back', 'station two', 'save station two', 'thread on', 'thread off', 'lens on', 'lens off', 'since I left', 'hide the changes',
      'go to its terminal', "go to skynet's terminal", 'open it', 'open it in the editor', 'reveal it', 'open the node', 'start it', 'start the speech server', 'show only skynet',
      'show everyone', 'tell skynet run the tests send', 'what is this', ...NEVER
    ];
    const seen = new Set<string>();
    // The same sentences with a place latched that has a board node, so that every reach has something to reach.
    const onRepo = { ...w, latch: { kind: 'place', path: 'c:/dev/skynetos', name: 'skynetos' } as LatchSubject };
    for (const [sentence, where] of [...corpus.map((c) => [c, w] as const), ...corpus.map((c) => [c, onRepo] as const)]) {
      const a = say(sentence, where);
      if (a?.kind !== 'deed') continue;
      seen.add(a.deed.deed);
      expect(Object.keys(DEED_RULES), sentence).toContain(a.deed.deed);
      expect(['view', 'reach', 'speak']).toContain(DEED_RULES[a.deed.deed].class);
      expect(deedAllowed(a.deed.deed, 'voice'), sentence).toBe(true);
    }
    // Every deed on the list is reachable by a sentence, and there is no deed whose name is a destruction.
    expect([...seen].sort()).toEqual(Object.keys(DEED_RULES).sort());
    for (const name of Object.keys(DEED_RULES)) expect(name).not.toMatch(/stop|kill|delete|remove|discard|approve|grant|answer|close|end/);
  });

  it('the ask list has no member for any of them (the source is the proof)', () => {
    const src = readFileSync(join(__dirname, '../packages/shared/workbench-sentences.ts'), 'utf8');
    const union = src.slice(src.indexOf('export type WorkbenchAsk ='), src.indexOf('export interface ParsedSentence'));
    const asks = [...union.matchAll(/ask: '([a-z-]+)'/g)].map((m) => m[1]);
    /*
     * RESTATED (review 4, F11). The list had fourteen members and ended `'brief', 'what'`. It has a
     * fifteenth, `nothing`: a sentence that began as a brief and is NOT one (its "send" was negated, or
     * he took it back). It is no way to do any of the things above: it binds to no deed at all, only to
     * a refusal in words, which is held below and in test/review4-words.test.ts.
     */
    expect(asks).toEqual(['bring', 'back', 'station', 'thread', 'lens', 'since', 'terminal', 'editor', 'reveal', 'node', 'start', 'only', 'brief', 'nothing', 'what']);
    for (const sentence of ['tell skynet run the tests, do not send', "tell skynet run the tests but don't send", 'tell skynet run the tests, never mind, send', 'tell it delete the branch, no wait, send']) {
      expect(ask(sentence), sentence).toMatchObject({ ask: 'nothing' });
      expect(say(sentence, w)?.kind, sentence).toBe('refuse');
    }
  });
});

/* ────────────────────────── the intent path ────────────────────────── */

const agent = (boardId: string, nodeId: string, name: string, designator: string, cwd: string, boardName: string): AgentName => ({ boardId, nodeId, name, designator, cwd, boardName });
/** The roster of test/console-voice.test.ts and test/intent-console-gesture.test.ts. */
const AGENTS: AgentName[] = [
  agent('root', 'u3_jarvis_hands', 'JARVIS-PRIME', 'U3', 'C:/dev', 'SKYNETOS'),
  agent('root', 'u2_agent_skynet', 'CC-SKYNET', 'U2', 'C:/dev/SkynetOS', 'SKYNETOS'),
  agent('minecraftos', 'u1_agent_stalker', 'CC-STALKER', 'U1', 'C:/dev/TheStalker', 'MINECRAFTOS'),
  agent('minecraftos', 'u2_agent_pace', 'CC-PACEKEEPER', 'U2', 'C:/dev/PaceKeeper', 'MINECRAFTOS'),
  agent('minecraftos', 'u3_agent_giants', 'CC-GIANTS', 'U3', 'C:/dev/ThereCouldBeGiants', 'MINECRAFTOS')
];
/** The room of test/intent.test.ts. */
const NODES: BoardNode[] = [
  { id: 'a1_stalker', designator: 'U4', kind: 'agent.code', name: 'THE STALKER', pos: { x: 10, y: 6 } },
  { id: 'h_plush_hud', designator: 'U7', kind: 'agent.chat', name: 'DIRTY PLUSH (HUD)', pos: { x: 4, y: 12 } },
  { id: 'r_plush_repo', designator: 'M2', kind: 'store.repo', name: 'DIRTY PLUSH REPO', pos: { x: 8, y: 12 } },
  { id: 'd1_minecraftos', kind: 'drive.room', name: 'MINECRAFTOS', pos: { x: 2, y: 2 } },
  { id: 'n_edge', kind: 'file.document', name: 'READ ME', pos: { x: 0, y: 3 } }
];
const APPS = [
  { name: 'Adobe After Effects 2026', path: 'C:/sm/ae.lnk', source: 'startmenu' as const },
  { name: 'Firefox', path: 'C:/sm/ff.lnk', source: 'startmenu' as const }
];

/** The bookmarks of test/intent-bookmarks.test.ts, in small. */
const BOOKMARKS: CatalogueEntry[] = [
  { name: 'STREAM MANAGER', url: 'https://stream.example.com/manager', source: 'firefox', folder: 'vids & streams' },
  { name: 'CALENDAR', url: 'https://calendar.example.com/', source: 'firefox', folder: 'WORK' },
  { name: 'Discord', url: 'https://discord.com/app', source: 'firefox', folder: 'Bookmarks Toolbar' },
  { name: 'YOUTUBE', url: 'https://www.youtube.com/feed/subscriptions', source: 'firefox', folder: 'FILM' }
];

const CONTEXTS: Record<string, IntentContext> = {
  bare: { boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice' },
  roster: { boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice', agents: AGENTS },
  room: { boardId: 'root', nodes: NODES, edges: [], selectedId: null, actor: 'user' },
  desktop: { boardId: 'root', nodes: NODES, edges: [], selectedId: null, actor: 'voice', apps: APPS, monitors: 3, agents: AGENTS },
  bookmarks: { boardId: 'root', nodes: NODES, edges: [], selectedId: null, actor: 'voice', apps: APPS, monitors: 3, catalogue: mergeCatalogue(BOOKMARKS) }
};
const inside = (ctx: IntentContext): IntentContext => ({ ...ctx, workbench: { inside: true } });
const saidOf = (intent: Intent): WorkbenchSaid | null => (intent.kind === 'hologram' && intent.control.op === 'workbench' && intent.control.said ? intent.control.said : null);

/** Real sentences from the existing tests: each must mean inside the globe exactly what it means outside it. */
const EXISTING: Record<string, string[]> = {
  // test/console-voice.test.ts, test/intent-console-gesture.test.ts
  console: [
    'Jarvis, who needs me?', 'status report', 'switch to the stalker agent', 'show me the pace keeper terminal', 'how is the stalker agent doing', 'start the giants agent',
    'stop the giants agent', 'open the console', 'Jarvis, tell the Stalker agent to run the Gradle build', 'tell the stalker agent to pause gestures',
    'tell the stalker agent to go inside', 'tell the stalker agent to open the workbench', 'switch to the banana agent', 'stop the gesture agent',
    'how is the workbench agent doing', 'switch to the banana tab', 'stop the gesture session', 'open the gesture tab', 'open windows terminal',
    'start the gesture session', 'show me the banana terminal', 'what is truth quest waiting on', 'check on pacekeeper', 'ask pacekeeper to fix the build'
  ],
  // test/intent-gesture.test.ts, test/intent-console-gesture.test.ts: the belt, arm, pause, check, the panel
  gesture: [
    'tell the stalker agent to re-arm gestures', 'ask pacekeeper to rearm the hands', 'tell skynet to clear the emergency stop', 're-arm the stalker agent',
    'Jarvis, tell the Stalker agent to press the RE-ARM button', 'ask the skynet agent to press the gesture switch', 'tell pacekeeper to click gestures on',
    'tell the stalker agent to click the arm button', 'rearm', 're-arm gestures', 'flip the gesture switch', 'Jarvis, gesture mode', 'hands on', 'arm gestures',
    'switch to gesture mode', 'go to gesture mode', 'turn on gesture control', 'hands off', 'pause gestures', 'stop the hands', 'end gesture mode', 'kill gestures',
    'disarm', 'gesture check', 'check gestures', 'check hands', 'test my hands', 'switch to the gesture tab', 'go to the gestures tab', 'show me the gesture tab',
    'gesture tab', 'open the gesture panel', 'open the gesture controls', 'the alarm is armed', 'open the gesture library'
  ],
  // test/intent.test.ts § the desktop, test/intent-bookmarks.test.ts
  desktop: [
    'jarvis, open after effects on one and firefox on two', 'open firefox', 'open my hotmail in firefox', 'move firefox to two', 'Jarvis, open my stream manager in firefox',
    'go to stream manager in firefox', 'open stream manager', 'open stream manager in chrome on two', 'open stream manager in firefox and discord on two', 'open youtube',
    'open discord', 'open calendar in work', 'open the stream manager bookmark', 'open the stream manager node', 'open my most recent project in after effects', 'open the stalker'
  ],
  // test/intent.test.ts: the window's own controls, the Workbench's way in and out, stop
  window: [
    'workbench', 'open the workbench', 'switch to workbench', 'go inside', 'enter the globe', 'leave the workbench', 'step out', 'exit the globe', 'back outside', 'stop',
    'go to the train panel', 'jarvis, show me the desk panel', 'back to the main panel', 'open the actions tab', 'training menu', 'open the profiles dropdown',
    'close the profiles dropdown', 'show the voices list', 'open the monitors', 'show the session picker', 'turn off talkback', 'mute the speech', 'mic off',
    'turn on the microphone', 'desk on', 'use this voice', 'record', 'play it back', 'create a profile', 'send', 'let me type', 'minimise', 'close the window',
    'close yourself', 'dictate', 'stop dictating', 'train action', 'watch what i do', 'stop watching', 'save the action', 'discard the action',
    'jarvis, i want to teach you how to set up the stream', 'watch me open obs', "that's it", 'shut yourself down', 'shut down the computer', 'jarvis stop',
    'cancel that', 'hold on', 'stop listening', "that's enough", 'do the morning setup', 'run the stream setup action', 'do it', 'send it', 'save it'
  ],
  // test/intent.test.ts, test/board-voice.test.ts: the board
  board: [
    'move the stalker left two', 'Nudge THE STALKER, right, 3 tiles.', 'move it down', 'rename the stalker to the hunter', 'connect the stalker to read me',
    'delete the stalker', 'go into minecraftos', 'go into the stalker', 'select u4', 'deselect', 'come back', 'zoom in', 'zoom to four', 'undo that', 'open read me',
    'run the stalker', 'select the stalker', 'select the forge editor', 'make me a sandwich', 'what is the weather like tomorrow', 'give me manual control',
    'manual controls off', 'hey jarvis ask the face what year the stalker started', 'tell the face to draft the release notes', 'open the matrix', 'zoom to the stalker',
    'show me the stalker', 'go to minecraftos', 'find read me', 'start the stalker', 'bring up read me'
  ]
};

describe('in the intent path: only while he is inside the globe', () => {
  const OURS = [
    'bring gesture os', 'bring this', 'go to docs', 'show me docs', 'back', 'go back', 'station three', 'save station three', 'thread on', 'thread off', 'lens on',
    'since I left', 'go to its terminal', 'open it', 'open it in the editor', 'reveal it', 'open its node', 'start it', 'show only skynet', 'show everyone',
    'tell skynet to run the tests send', 'what is this', 'where is the handoff', 'reveal docs'
  ];

  it('outside, or with no word about the Workbench, every one of its sentences means exactly what it meant', () => {
    for (const [name, ctx] of Object.entries(CONTEXTS)) {
      for (const sentence of OURS) {
        const before = resolveIntent(sentence, ctx);
        expect(resolveIntent(sentence, { ...ctx, workbench: { inside: false } }), `${name}: ${sentence}`).toEqual(before);
        expect(saidOf(before), `${name}: ${sentence}`).toBeNull();
      }
    }
  });

  it('inside, they are the Workbench\'s: what was asked, and by whom, on the op the window already carries', () => {
    for (const sentence of OURS) {
      const out = resolveIntent(sentence, inside(CONTEXTS['bare']!));
      expect(out, sentence).toMatchObject({ kind: 'hologram', control: { op: 'workbench', on: true }, say: '' });
      expect(saidOf(out), sentence).toEqual({ ask: ask(sentence), by: 'voice' });
    }
    // A typed line is a key's, not a voice's.
    expect(saidOf(resolveIntent('bring gesture os', inside({ ...CONTEXTS['bare']!, actor: 'user' })))?.by).toBe('key');
  });

  it('nobody else\'s words become a deed: an agent, JARVIS, a phone or a hand is not asked', () => {
    for (const actor of ['agent', 'jarvis', 'remote', 'gesture'] as const) {
      for (const sentence of ['bring gesture os', 'open it', 'back', 'tell skynet to run the tests send']) {
        const ctx: IntentContext = { ...CONTEXTS['bare']!, actor };
        expect(resolveIntent(sentence, inside(ctx)), `${actor}: ${sentence}`).toEqual(resolveIntent(sentence, ctx));
      }
    }
  });

  /** The older grammar's "there is nothing by that name on the board": the one understood answer a place may take over. */
  const nothingThere = (intent: Intent): boolean => intent.kind === 'unknown' && !intent.plannable && (!intent.understood || /^I do not see anything (?:here )?called "/.test(intent.say));

  it("STEALS NO PHRASE: a real sentence of the console's, the gesture belt's, the desktop's, the window's and the board's tests means inside what it means outside", () => {
    let walked = 0, same = 0;
    const taken: string[] = [];
    for (const [family, sentences] of Object.entries(EXISTING)) {
      for (const [name, ctx] of Object.entries(CONTEXTS)) {
        for (const sentence of sentences) {
          const before = resolveIntent(sentence, ctx);
          const after = resolveIntent(sentence, inside(ctx));
          walked++;
          if (JSON.stringify(after) === JSON.stringify(before)) { same++; continue; }
          // It changed: then the older grammar had NOTHING for it (it did not understand it, or found nothing by that
          // name on the board), and what it became is a sentence for the Workbench. Anything else would be a theft.
          expect(nothingThere(before), `${family} / ${name}: "${sentence}" meant ${JSON.stringify(before)}`).toBe(true);
          expect(saidOf(after), `${family} / ${name}: ${sentence}`).not.toBeNull();
          taken.push(`${name}: ${sentence}`);
        }
      }
    }
    expect(walked).toBeGreaterThan(600);
    // All but a few are untouched. The few are names the older grammar could not find, which may be places or sessions on the globe.
    expect(same).toBeGreaterThan(walked - 40);
    // Exactly these, each in a context where the older grammar had nothing by that name: no node, no agent.
    expect([...new Set(taken.map((t) => t.split(': ')[1]))].sort()).toEqual([
      'find read me', 'go to minecraftos', 'show me the banana terminal', 'show me the pace keeper terminal', 'show me the stalker', 'switch to the banana tab'
    ]);
  });

  it('each family, in the context it was written for, is untouched to the letter', () => {
    const untouched = (family: string, context: string, except: string[] = []): void => {
      for (const sentence of EXISTING[family]!) {
        if (except.includes(sentence)) continue;
        expect(resolveIntent(sentence, inside(CONTEXTS[context]!)), `${family} / ${context}: ${sentence}`).toEqual(resolveIntent(sentence, CONTEXTS[context]!));
      }
    };
    // "Show me the banana terminal" named no agent and nothing on the board: outside that is the board's miss; inside it may be a session.
    untouched('console', 'roster', ['show me the banana terminal']);
    for (const context of Object.keys(CONTEXTS)) untouched('gesture', context);
    untouched('desktop', 'desktop');
    untouched('desktop', 'bookmarks');
    for (const context of Object.keys(CONTEXTS)) untouched('window', context, ['go back']);
    untouched('board', 'room');
  });

  it('and those families are really what they claim to be here: a console op, a refusal of the belt, a desktop plan, a panel, a board command', () => {
    const at = (sentence: string, ctx: string): Intent => resolveIntent(sentence, inside(CONTEXTS[ctx]!));
    expect(at('switch to the stalker agent', 'roster')).toMatchObject({ kind: 'console', op: { type: 'show', nodeId: 'u1_agent_stalker' } });
    expect(at('Jarvis, tell the Stalker agent to run the Gradle build', 'roster')).toMatchObject({ kind: 'console', op: { type: 'tell', text: 'run the Gradle build' } });
    expect(at('show me the pace keeper terminal', 'roster')).toMatchObject({ kind: 'console', op: { type: 'show', nodeId: 'u2_agent_pace' } });
    expect(at('stop the giants agent', 'roster')).toMatchObject({ kind: 'console', op: { type: 'stop' } });
    expect(at('switch to the banana tab', 'roster')).toMatchObject({ kind: 'unknown', understood: true, say: 'I do not see an agent called banana.' });
    expect(at('open windows terminal', 'roster')).toMatchObject({ kind: 'unknown', understood: true, plannable: true });
    expect(at('tell the stalker agent to re-arm gestures', 'roster')).toMatchObject({ kind: 'unknown', understood: true, say: GESTURE_SAY.noRearm });
    expect(at('flip the gesture switch', 'bare')).toMatchObject({ kind: 'unknown', say: GESTURE_SAY.noSwitch });
    expect(at('hands off', 'bare')).toMatchObject({ kind: 'hologram', control: { op: 'gesture', request: 'pause' } });
    expect(at('jarvis, open after effects on one and firefox on two', 'desktop').kind).toBe('desktop');
    expect(at('open firefox', 'desktop').kind).toBe('desktop');
    expect(at('step out', 'bare')).toEqual({ kind: 'hologram', control: { op: 'workbench', on: false }, say: 'Stepping out.' });
    expect(at('go to the train panel', 'bare')).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'train' } });
    expect(at('show me the stalker', 'room')).toMatchObject({ kind: 'board', op: { type: 'inspect' } });
    expect(at('go to minecraftos', 'room')).toMatchObject({ kind: 'view', action: { type: 'descend' } });
    expect(at('start the stalker', 'room')).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'a1_stalker' } });
    expect(at('delete the stalker', 'room').kind).toBe('confirm');
    expect(at('delete the stalker', 'bare')).toMatchObject({ kind: 'unknown', understood: true });
  });

  it('the belt still runs first: a brief cannot carry a re-arm or the switch past it', () => {
    for (const ctx of [CONTEXTS['bare']!, CONTEXTS['roster']!]) {
      expect(resolveIntent('tell skynet to re-arm gestures send', inside(ctx))).toMatchObject({ kind: 'unknown', understood: true, say: GESTURE_SAY.noRearm });
      expect(resolveIntent('tell it to clear the emergency stop send', inside(ctx))).toMatchObject({ kind: 'unknown', say: GESTURE_SAY.noRearm });
      expect(resolveIntent('tell it to flip the gesture switch on send', inside(ctx))).toMatchObject({ kind: 'unknown', say: GESTURE_SAY.noSwitch });
      expect(resolveIntent('re-arm it', inside(ctx))).toMatchObject({ kind: 'unknown', say: GESTURE_SAY.noRearm });
    }
    const source = readFileSync(join(__dirname, '../packages/shared/intent.ts'), 'utf8');
    const belt = source.indexOf('const belted = gestureBelt(text, heard);');
    const bench = source.indexOf('const bench = workbenchIntent(text, heard, ctx);');
    const consoleRule = source.indexOf('const consoleCommand = parseConsoleCommand(text, heard, ctx.agents);');
    expect(belt).toBeGreaterThan(0);
    expect(bench).toBeGreaterThan(belt);
    expect(consoleRule).toBeGreaterThan(bench);
  });

  it('the three kinds of sentence that ARE the Workbench\'s own inside, whatever they meant outside, and only those', () => {
    // "it" is what he latched in the globe, not what is selected on the board.
    const selected: IntentContext = { ...CONTEXTS['room']!, selectedId: 'a1_stalker' };
    expect(resolveIntent('open it', selected)).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'a1_stalker' } });
    expect(saidOf(resolveIntent('open it', inside(selected)))).toEqual({ ask: { ask: 'editor', target: THIS }, by: 'key' });
    expect(saidOf(resolveIntent('start it', inside(selected)))?.ask).toEqual({ ask: 'start', target: THIS });
    // "back" is the thread's way back, not the main panel, and not the board's way up.
    expect(resolveIntent('go back', CONTEXTS['bare']!)).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'main' } });
    expect(saidOf(resolveIntent('go back', inside(CONTEXTS['bare']!)))?.ask).toEqual({ ask: 'back' });
    expect(saidOf(resolveIntent('back', inside({ ...CONTEXTS['room']!, inRoom: true })))?.ask).toEqual({ ask: 'back' });
    // A sentence that ends in a spoken "send" is a brief, even when it names an agent of the roster with "to".
    const brief = resolveIntent('Jarvis, tell the Stalker agent to run the Gradle build, send.', inside(CONTEXTS['roster']!));
    expect(saidOf(brief)?.ask).toEqual({ ask: 'brief', said: ['the', 'Stalker', 'agent', 'to', 'run', 'the', 'Gradle', 'build'] });
    // ... and without it, it is the console's, as above.
  });

  it('a name the board has is the board\'s; a name it does not have is a place', () => {
    const room = inside(CONTEXTS['room']!);
    // The board's own miss is the one refusal this rule takes over: the name may be a place on the globe.
    expect(resolveIntent('show me docs', CONTEXTS['room']!)).toMatchObject({ kind: 'unknown', understood: true, say: 'I do not see anything called "docs".' });
    expect(saidOf(resolveIntent('show me docs', room))?.ask).toEqual({ ask: 'bring', target: named('docs') });
    expect(saidOf(resolveIntent('go to docs', room))?.ask).toEqual({ ask: 'bring', target: named('docs') });
    expect(saidOf(resolveIntent('find gesture os', room))?.ask).toEqual({ ask: 'bring', target: named('gesture os') });
    // "Bring" is a verb the older grammar never had: it is always a place's.
    expect(saidOf(resolveIntent('bring the stalker', room))?.ask).toEqual({ ask: 'bring', target: named('the stalker') });
    // A sentence the planner is offered stays the planner's: a named start, an open in a named program.
    for (const sentence of ['start the speech server', 'open the handoff in the editor', 'open the node']) {
      expect(resolveIntent(sentence, room), sentence).toEqual(resolveIntent(sentence, CONTEXTS['room']!));
      expect(resolveIntent(sentence, room), sentence).toMatchObject({ kind: 'unknown', plannable: true });
    }
  });

  it('says nothing by itself and captions what was ASKED: what happened is the window\'s to say once it has bound it', () => {
    const control: HologramControl = { op: 'workbench', on: true, said: { ask: { ask: 'bring', target: named('docs') }, by: 'voice' } };
    expect(sayForControl(control)).toBe('');
    expect(describeControl(control)).toBe('BRING ASKED');
    expect(describeControl({ op: 'workbench', on: true, said: { ask: { ask: 'brief', said: ['it', 'hello'] }, by: 'key' } })).toBe('BRIEF ASKED');
    expect(controlTargets(control)).toEqual(['btn-workbench']);
    // The op without a sentence is what it was.
    expect(sayForControl({ op: 'workbench', on: true })).toBe('Going inside.');
    expect(describeControl({ op: 'workbench', on: false })).toBe('COMING BACK OUT');
  });

  it('end to end: heard in one window, bound in the other', () => {
    const latch = createLatch();
    latchStep(latch, { type: 'wake', t: 0, under: FILE, selected: null });
    const heard = 'Jarvis, tell it to run the Gradle build, send.';
    latchStep(latch, { type: 'heard', t: 2000, text: heard });
    // The board window reads the sentence; it knows only that he is inside.
    const said = saidOf(resolveIntent(heard, inside(CONTEXTS['roster']!)));
    expect(said).not.toBeNull();
    // What crosses to the JARVIS window is plain data.
    const arrived = JSON.parse(JSON.stringify(said)) as WorkbenchSaid;
    // The JARVIS window has the latch, the map and the sessions.
    expect(answerAsk(arrived.ask, world({ by: arrived.by, latch: latchSubject(latch) }))).toEqual({ kind: 'deed', deed: { deed: 'brief', session: 's-skynet', text: 'run the Gradle build' }, say: 'Telling CC-SKYNET.' });
    const bring = saidOf(resolveIntent('Jarvis, bring me gesture o s', inside(CONTEXTS['roster']!)))!;
    expect(answerAsk(bring.ask, world({ by: bring.by }))).toMatchObject({ kind: 'deed', deed: { deed: 'bring', path: GESTURE } });
  });
});
