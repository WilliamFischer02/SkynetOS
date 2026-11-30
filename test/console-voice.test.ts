/**
 * The console by voice (packages/shared/console-voice.ts; docs/12-CONSOLE.md § JARVIS).
 *
 * William, 2026-11-28: "have the Jarvis voice integrated into it so it can navigate and interact
 * with the individual agents like my secretary."
 *
 * The roster below is the real one's shape: names, designators and folders as the boards have
 * them on 2026-11-28.
 */

import { describe, expect, it } from 'vitest';
import {
  agentScore,
  agentStatusLine,
  consoleReport,
  matchAgent,
  nameTokens,
  parseConsoleCommand,
  spokenName,
  type AgentName
} from '@shared/console-voice.js';
import { resolveIntent, stripPreamble, type IntentContext } from '@shared/intent.js';

const agent = (boardId: string, nodeId: string, name: string, designator: string, cwd: string, boardName: string): AgentName =>
  ({ boardId, nodeId, name, designator, cwd, boardName });

const AGENTS: AgentName[] = [
  agent('root', 'u3_jarvis_hands', 'JARVIS-PRIME', 'U3', 'C:/dev', 'SKYNETOS'),
  agent('root', 'u2_agent_skynet', 'CC-SKYNET', 'U2', 'C:/dev/SkynetOS', 'SKYNETOS'),
  agent('root', 'u_jarvis_tqr', 'JARVIS-TQR', 'U7', 'C:/dev/TruthQuestRetro', 'SKYNETOS'),
  agent('gameos', 'u2_forge', 'CC-FORGE', 'U2', 'C:/dev/TruthQuestRetro/tools/forge', 'GAMEOS'),
  agent('minecraftos', 'u1_agent_stalker', 'CC-STALKER', 'U1', 'C:/dev/TheStalker', 'MINECRAFTOS'),
  agent('minecraftos', 'u2_agent_pace', 'CC-PACEKEEPER', 'U2', 'C:/dev/PaceKeeper', 'MINECRAFTOS'),
  agent('minecraftos', 'u9_agent_locibook', 'CC-LOCIBOOK', 'U9', 'C:/dev/LociBook', 'MINECRAFTOS'),
  agent('minecraftos', 'u3_agent_giants', 'CC-GIANTS', 'U3', 'C:/dev/ThereCouldBeGiants', 'MINECRAFTOS'),
  agent('scheduleos', 'u_cc_secretary', 'CC-SECRETARY', 'U1', 'C:/dev/SkynetOS', 'SCHEDULEOS')
];

const parse = (sentence: string) => parseConsoleCommand(stripPreamble(sentence), sentence, AGENTS);
const opOf = (sentence: string) => {
  const result = parse(sentence);
  return result && 'op' in result ? result.op : null;
};

describe('which agent a spoken name means', () => {
  it('splits names the way they are said', () => {
    expect(nameTokens('TruthQuestRetro')).toEqual(['truth', 'quest', 'retro']);
    expect(nameTokens('CC-TQR-ENGINE')).toEqual(['cc', 'tqr', 'engine']);
  });

  const one = (spoken: string): string | null => {
    const match = matchAgent(spoken, AGENTS);
    return match.kind === 'one' ? match.agent.name : null;
  };

  it('finds a chip by its name without the CC, by whisper\'s two-word spelling, and by its folder', () => {
    expect(one('stalker')).toBe('CC-STALKER');
    expect(one('the stalker agent')).toBe('CC-STALKER');
    expect(one('pace keeper')).toBe('CC-PACEKEEPER');
    expect(one('loci book')).toBe('CC-LOCIBOOK');
    expect(one('there could be giants')).toBe('CC-GIANTS');
    expect(one('truth quest')).toBe('JARVIS-TQR');
    expect(one('jarvis prime')).toBe('JARVIS-PRIME');
    expect(one('secretary')).toBe('CC-SECRETARY');
  });

  it('"cc" alone names nobody, and a word that belongs to nobody matches nothing', () => {
    expect(matchAgent('cc', AGENTS).kind).toBe('none');
    expect(matchAgent('me how', AGENTS).kind).toBe('none');
    expect(agentScore('stalker bread', AGENTS[4]!)).toBe(0);
  });

  it('asks when two fit equally', () => {
    const match = matchAgent('jarvis', AGENTS);
    expect(match.kind).toBe('many');
    const refused = parse('Jarvis, switch to the jarvis agent');
    expect(refused && 'refuse' in refused ? refused.refuse : '').toMatch(/^Which one: JARVIS-PRIME in SKYNETOS, or JARVIS-TQR in SKYNETOS\?$/);
  });
});

describe('parseConsoleCommand', () => {
  it('who needs me, in its variants', () => {
    for (const sentence of ['Jarvis, who needs me?', 'what needs me', 'status report', 'Give me a status report.', 'how are my agents doing', 'what are the agents doing', 'is anything waiting on me', 'agent status']) {
      expect(opOf(sentence), sentence).toEqual({ type: 'report' });
    }
  });

  it('switch to an agent\'s tab', () => {
    expect(opOf('Jarvis, switch to the stalker agent.')).toEqual({ type: 'show', boardId: 'minecraftos', nodeId: 'u1_agent_stalker' });
    expect(opOf('show me the pace keeper terminal')).toEqual({ type: 'show', boardId: 'minecraftos', nodeId: 'u2_agent_pace' });
    expect(opOf('open the console')).toEqual({ type: 'open' });
  });

  it('what one is waiting on', () => {
    expect(opOf('What is Truth Quest waiting on?')).toEqual({ type: 'status', boardId: 'root', nodeId: 'u_jarvis_tqr' });
    expect(opOf('how is the stalker agent doing')).toEqual({ type: 'status', boardId: 'minecraftos', nodeId: 'u1_agent_stalker' });
    expect(opOf('is pacekeeper done yet')).toEqual({ type: 'status', boardId: 'minecraftos', nodeId: 'u2_agent_pace' });
  });

  it('a prompt for one, with the words as he said them', () => {
    expect(opOf('Jarvis, tell the Stalker agent to run the Gradle build and fix what fails.')).toEqual({
      type: 'tell', boardId: 'minecraftos', nodeId: 'u1_agent_stalker', text: 'run the Gradle build and fix what fails'
    });
    expect(opOf('ask pacekeeper to bump the version to 1.3')).toEqual({
      type: 'tell', boardId: 'minecraftos', nodeId: 'u2_agent_pace', text: 'bump the version to 1.3'
    });
  });

  it('start and stop need the word "agent"', () => {
    expect(opOf('start the giants agent')).toEqual({ type: 'start', boardId: 'minecraftos', nodeId: 'u3_agent_giants' });
    expect(opOf('stop the giants agent')).toEqual({ type: 'stop', boardId: 'minecraftos', nodeId: 'u3_agent_giants' });
    expect(parse('stop')).toBeNull();
    expect(parse('start the giants')).toBeNull();
  });

  it('a sentence that names no agent is not a console sentence', () => {
    for (const sentence of ['tell me how to bake bread', 'ask my mother to call', 'what is the weather doing', 'how is it going', 'check the oven', 'open firefox on two', 'go to the minecraft room']) {
      expect(parse(sentence), sentence).toBeNull();
    }
  });

  it('but one that says "agent" and names nobody is refused in words', () => {
    const refused = parse('switch to the banana agent');
    expect(refused && 'refuse' in refused ? refused.refuse : '').toBe('I do not see an agent called banana.');
  });

  it('never answers a permission prompt: there is no such op', () => {
    for (const sentence of ['approve it', 'yes allow that', 'tell stalker yes', 'approve the stalker agent', 'allow the stalker agent']) {
      const op = opOf(sentence);
      expect(op === null || op.type === 'status', sentence).toBe(true);
    }
  });
});

describe('resolveIntent — the console', () => {
  const ctx = (agents: AgentName[] | undefined): IntentContext =>
    ({ boardId: 'root', nodes: [], edges: [], actor: 'voice', ...(agents ? { agents } : {}) });

  it('makes a console intent when the roster is known', () => {
    const intent = resolveIntent('Jarvis, who needs me?', ctx(AGENTS));
    expect(intent.kind).toBe('console');
  });

  it('and does not when there is no roster (a copy without the console)', () => {
    expect(resolveIntent('Jarvis, who needs me?', ctx(undefined)).kind).not.toBe('console');
  });

  it('the Face still wins its own name, and "stop" is still stop', () => {
    expect(resolveIntent('tell the face to check the stalker agent', ctx(AGENTS)).kind).toBe('view');
    expect(resolveIntent('stop', ctx(AGENTS)).kind).not.toBe('console');
  });
});

describe('saying it', () => {
  it('names a chip the way a person would', () => {
    expect(spokenName('CC-STALKER')).toBe('Stalker');
    expect(spokenName('JARVIS-TQR')).toBe('Jarvis TQR');
    expect(spokenName('CC-PACEKEEPER')).toBe('Pacekeeper');
  });

  it('the report puts what needs him first', () => {
    expect(consoleReport([])).toBe('No agents are running.');
    expect(consoleReport([{ name: 'CC-STALKER', phase: null, detail: null, lastMessage: null }])).toBe('No agents are running.');
    expect(consoleReport([
      { name: 'CC-GIANTS', phase: 'working', detail: null, lastMessage: null },
      { name: 'CC-STALKER', phase: 'needs-input', detail: 'WANTS PERMISSION — BASH', lastMessage: null },
      { name: 'CC-PACEKEEPER', phase: 'done', detail: null, lastMessage: 'Built.' }
    ])).toBe('Stalker wants permission for bash. Giants is working. Pacekeeper has finished.');
    expect(consoleReport([
      { name: 'CC-GIANTS', phase: 'working', detail: null, lastMessage: null },
      { name: 'CC-STALKER', phase: 'working', detail: null, lastMessage: null }
    ])).toBe('Nothing needs you. Giants and Stalker are working.');
    expect(consoleReport([{ name: 'CC-GIANTS', phase: 'idle', detail: null, lastMessage: null }])).toBe('Nothing needs you. Giants is open and idle.');
  });

  it('one agent, in a sentence', () => {
    expect(agentStatusLine({ name: 'CC-STALKER', phase: null, detail: null, lastMessage: null })).toBe('Stalker is not running.');
    expect(agentStatusLine({ name: 'CC-STALKER', phase: 'needs-input', detail: 'ASKED YOU A QUESTION', lastMessage: null })).toBe('Stalker has a question.');
    expect(agentStatusLine({ name: 'CC-STALKER', phase: 'done', detail: null, lastMessage: 'All 41 tests pass.' })).toBe('Stalker has finished. It said: All 41 tests pass.');
    expect(agentStatusLine({ name: 'CC-STALKER', phase: 'stuck', detail: 'NOTHING FOR 12 MIN', lastMessage: null })).toBe('Stalker looks stuck: nothing for 12 min.');
    expect(agentStatusLine({ name: 'CC-STALKER', phase: 'external', detail: null, lastMessage: null })).toMatch(/its own window/);
  });
});
