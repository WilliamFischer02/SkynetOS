import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentName } from '../packages/shared/console-voice.js';
import { parseConsoleCommand } from '../packages/shared/console-voice.js';
import { GESTURE_SAY } from '../packages/shared/gesture-os-words.js';
import { resolveIntent, stripPreamble, type Intent, type IntentContext } from '../packages/shared/intent.js';
import { NO_BOARD, routeWithoutBoard } from '../packages/shared/voice-only.js';

/**
 * Two grammars in one `resolveIntent` since the merge of 2026-11-30: the console's agents by name
 * (docs/12 § JARVIS; main) and gesture control with the Workbench (docs/13 § Voice, docs/14 § Voice;
 * wave 2). Each side's own tests run WITHOUT the other's context: the gesture tests hand in no
 * roster, the console tests say nothing about hands. What is held here is the two together, with a
 * roster in the context, as the board window has it:
 *
 *   - the belt runs before the console rule: naming an agent carries no re-arm and no switch past it;
 *   - with a roster, every gesture and Workbench sentence still means what it meant;
 *   - with the gesture rules, every console sentence still reaches the console;
 *   - "tab", "terminal" and "session" are other rules' words too, so a name that is no agent's is
 *     the console's to refuse only when nothing else understands the sentence. Before this, "open
 *     the gesture tab" was answered "I do not see an agent called gesture."
 */

const agent = (boardId: string, nodeId: string, name: string, designator: string, cwd: string, boardName: string): AgentName =>
  ({ boardId, nodeId, name, designator, cwd, boardName });

/** The roster test/console-voice.test.ts uses, which is this machine's in small. */
const AGENTS: AgentName[] = [
  agent('root', 'u3_jarvis_hands', 'JARVIS-PRIME', 'U3', 'C:/dev', 'SKYNETOS'),
  agent('root', 'u2_agent_skynet', 'CC-SKYNET', 'U2', 'C:/dev/SkynetOS', 'SKYNETOS'),
  agent('minecraftos', 'u1_agent_stalker', 'CC-STALKER', 'U1', 'C:/dev/TheStalker', 'MINECRAFTOS'),
  agent('minecraftos', 'u2_agent_pace', 'CC-PACEKEEPER', 'U2', 'C:/dev/PaceKeeper', 'MINECRAFTOS'),
  agent('minecraftos', 'u3_agent_giants', 'CC-GIANTS', 'U3', 'C:/dev/ThereCouldBeGiants', 'MINECRAFTOS')
];

/** Every `agent.code` node in the board files of this repo: the roster the running app would read. */
function boardRoster(): AgentName[] {
  const out: AgentName[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (!entry.name.startsWith('.')) walk(join(dir, entry.name)); continue; }
      if (!entry.name.endsWith('.board.json')) continue;
      const board = JSON.parse(readFileSync(join(dir, entry.name), 'utf8')) as { id?: string; name?: string; engraving?: string; nodes?: { id: string; kind: string; name: string; designator?: string; cwd?: unknown }[] };
      for (const node of board.nodes ?? []) {
        if (node.kind !== 'agent.code') continue;
        out.push({ boardId: board.id ?? entry.name, nodeId: node.id, name: node.name, designator: node.designator ?? null, cwd: typeof node.cwd === 'string' ? node.cwd : null, boardName: board.engraving ?? board.name ?? '' });
      }
    }
  };
  walk(join(process.cwd(), 'board'));
  return out;
}

const ctx = (agents?: readonly AgentName[]): IntentContext => ({ boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice', ...(agents ? { agents } : {}) });
const withRoster = (sentence: string, agents: readonly AgentName[] = AGENTS): Intent => resolveIntent(sentence, ctx(agents));
const alone = (sentence: string): Intent => resolveIntent(sentence, ctx());
const refused = (intent: Intent): string | null => (intent.kind === 'unknown' && intent.understood ? intent.say : null);

const ARM = ['Jarvis, gesture mode', 'hands on', 'arm gestures', 'switch to gesture mode', 'go to gesture mode', 'turn on gesture control'];
const PAUSE = ['hands off', 'pause gestures', 'stop the hands', 'end gesture mode', 'kill gestures', 'disarm'];
const CHECK = ['gesture check', 'check gestures', 'check hands', 'check the hand tracking', 'test my hands', 'run a systems check on the gestures'];
const PANEL = ['open the gesture tab', 'switch to the gesture tab', 'go to the gestures tab', 'show me the gesture tab', 'gesture tab', 'open the gesture panel', 'open the gesture controls'];
const WORKBENCH_IN = ['workbench', 'open the workbench', 'switch to workbench', 'go inside', 'enter the globe'];
const WORKBENCH_OUT = ['leave the workbench', 'step out', 'exit the globe', 'back outside'];

describe('the belt runs before the console rule', () => {
  it('a sentence that names an agent cannot carry a re-arm past it', () => {
    for (const sentence of [
      'tell the stalker agent to re-arm gestures', 'ask pacekeeper to rearm the hands', 'tell skynet to clear the emergency stop',
      're-arm the stalker agent', 'have the giants agent re arm it', 'Jarvis, tell the Stalker agent to press the RE-ARM button'
    ]) {
      const out = withRoster(sentence);
      expect(out.kind, sentence).toBe('unknown');
      expect(refused(out), sentence).toBe(GESTURE_SAY.noRearm);
      // Refused as understood and not plannable: neither the planner nor an agent is offered it.
      expect(out.kind === 'unknown' && out.plannable, sentence).toBeFalsy();
    }
  });

  it('nor the gesture switch', () => {
    for (const sentence of ['ask the skynet agent to press the gesture switch', 'tell the stalker agent to flip the gestures switch on', 'tell pacekeeper to click gestures on']) {
      expect(refused(withRoster(sentence)), sentence).toBe(GESTURE_SAY.noSwitch);
    }
  });

  it('and a press on ARM asked of an agent reaches no agent: it is read as a sentence asking to arm, which opens the hand wait', () => {
    const out = withRoster('tell the stalker agent to click the arm button');
    expect(out).toMatchObject({ kind: 'hologram', control: { op: 'gesture', request: 'arm' } });
  });

  it('the order is written where the next person will read it', () => {
    const source = readFileSync(join(process.cwd(), 'packages/shared/intent.ts'), 'utf8');
    const belt = source.indexOf('const belted = gestureBelt(text, heard);');
    const consoleRule = source.indexOf('const consoleCommand = parseConsoleCommand(text, heard, ctx.agents);');
    const hands = source.indexOf('const hands = gestureIntent(text, heard);');
    expect(belt).toBeGreaterThan(0);
    expect(belt).toBeLessThan(consoleRule);
    expect(consoleRule).toBeLessThan(hands);
  });
});

describe('with a roster, gesture and Workbench sentences mean what they meant', () => {
  it('arm, pause and check', () => {
    for (const sentence of ARM) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'gesture', request: 'arm' } });
    for (const sentence of PAUSE) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'gesture', request: 'pause' } });
    for (const sentence of CHECK) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'gesture', request: 'check' } });
  });

  it('the GESTURE panel, asked for as a tab: it is not an agent called gesture', () => {
    for (const sentence of PANEL) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'gesture' } });
    // The window's older panels were taken the same way, and are given back the same way.
    expect(withRoster('open the desk tab')).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'desk' } });
    expect(withRoster('show me the actions tab')).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'actions' } });
  });

  it('the Workbench, in and out, and a plain stop', () => {
    for (const sentence of WORKBENCH_IN) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'workbench', on: true } });
    for (const sentence of WORKBENCH_OUT) expect(withRoster(sentence), sentence).toMatchObject({ kind: 'hologram', control: { op: 'workbench', on: false } });
    expect(withRoster('stop')).toMatchObject({ kind: 'view', action: { type: 'stop' } });
  });

  it('on the roster this repo\'s boards really have, not one of them changes', () => {
    const roster = boardRoster();
    // The boards have agents; with none this would hold nothing.
    expect(roster.length).toBeGreaterThan(5);
    for (const sentence of [...ARM, ...PAUSE, ...CHECK, ...PANEL, ...WORKBENCH_IN, ...WORKBENCH_OUT, 'stop', 'rearm', 're-arm gestures', 'flip the gesture switch']) {
      expect(withRoster(sentence, roster), sentence).toEqual(alone(sentence));
    }
  });
});

describe('with the gesture rules, console sentences still reach the console', () => {
  const op = (sentence: string): unknown => { const out = withRoster(sentence); return out.kind === 'console' ? out.op : out.kind; };

  it('report, show, status, tell, start, stop, open', () => {
    expect(op('Jarvis, who needs me?')).toEqual({ type: 'report' });
    expect(op('status report')).toEqual({ type: 'report' });
    expect(op('switch to the stalker agent')).toEqual({ type: 'show', boardId: 'minecraftos', nodeId: 'u1_agent_stalker' });
    expect(op('show me the pace keeper terminal')).toEqual({ type: 'show', boardId: 'minecraftos', nodeId: 'u2_agent_pace' });
    expect(op('how is the stalker agent doing')).toEqual({ type: 'status', boardId: 'minecraftos', nodeId: 'u1_agent_stalker' });
    expect(op('start the giants agent')).toEqual({ type: 'start', boardId: 'minecraftos', nodeId: 'u3_agent_giants' });
    expect(op('stop the giants agent')).toEqual({ type: 'stop', boardId: 'minecraftos', nodeId: 'u3_agent_giants' });
    expect(op('open the console')).toEqual({ type: 'open' });
    expect(op('Jarvis, tell the Stalker agent to run the Gradle build')).toEqual({ type: 'tell', boardId: 'minecraftos', nodeId: 'u1_agent_stalker', text: 'run the Gradle build' });
  });

  it('words about hands said TO an agent are a prompt for that agent, and arm nothing here', () => {
    for (const words of ['pause gestures', 'arm gestures', 'go inside', 'open the workbench', 'check the hand tracking']) {
      expect(op(`tell the stalker agent to ${words}`), words).toEqual({ type: 'tell', boardId: 'minecraftos', nodeId: 'u1_agent_stalker', text: words });
    }
  });

  it('a console sentence with no board to act on it is said, not carried out (Voice only)', () => {
    expect(routeWithoutBoard(withRoster('stop the giants agent'))).toEqual({ via: 'say', line: NO_BOARD });
    // And a gesture sentence with no board is still carried out, in main.
    expect(routeWithoutBoard(withRoster('hands off'))).toEqual({ via: 'hologram' });
  });
});

describe('a name that is no agent\'s', () => {
  it('is refused in words when the sentence said "agent"', () => {
    expect(refused(withRoster('switch to the banana agent'))).toBe('I do not see an agent called banana.');
    expect(refused(withRoster('stop the gesture agent'))).toBe('I do not see an agent called gesture.');
    expect(refused(withRoster('how is the workbench agent doing'))).toBe('I do not see an agent called workbench.');
  });

  it('said as a tab, a terminal or a session, it is refused only when nothing else understands the sentence', () => {
    // Nothing else does: the console's own words.
    expect(refused(withRoster('switch to the banana tab'))).toBe('I do not see an agent called banana.');
    expect(refused(withRoster('stop the gesture session'))).toBe('I do not see an agent called gesture.');
    // Something else does: it has the sentence, exactly as it would with no roster at all.
    for (const sentence of ['open the gesture tab', 'open windows terminal', 'start the gesture session', 'show me the banana terminal']) {
      expect(withRoster(sentence), sentence).toEqual(alone(sentence));
    }
    // "Open windows terminal" is a program again, for the planner: understood, plannable, and not about an agent.
    expect(withRoster('open windows terminal')).toMatchObject({ kind: 'unknown', understood: true, plannable: true });
  });

  it('two agents that fit equally are still asked about, whatever the word', () => {
    const twins = [...AGENTS, agent('root', 'u_jarvis_tqr', 'JARVIS-TQR', 'U7', 'C:/dev/TruthQuestRetro', 'SKYNETOS')];
    expect(refused(withRoster('switch to the jarvis tab', twins))).toMatch(/^Which one: JARVIS-PRIME in SKYNETOS, or JARVIS-TQR in SKYNETOS\?$/);
  });

  it('the parser says which word it was, and only for a name that matched nobody', () => {
    const parse = (sentence: string) => parseConsoleCommand(stripPreamble(sentence), sentence, AGENTS);
    expect(parse('switch to the banana agent')).toEqual({ refuse: 'I do not see an agent called banana.', said: 'agent' });
    expect(parse('open the gesture tab')).toEqual({ refuse: 'I do not see an agent called gesture.', said: 'tab' });
    expect(parse('open windows terminal')).toEqual({ refuse: 'I do not see an agent called windows.', said: 'terminal' });
    expect(parse('tell the banana session to wake up')).toEqual({ refuse: 'I do not see an agent called banana.', said: 'session' });
    // No such word, no agent: not a console sentence at all.
    expect(parse('check gestures')).toBeNull();
  });
});
