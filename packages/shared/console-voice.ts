/**
 * The console by voice (docs/12-CONSOLE.md § JARVIS): which agent a spoken name means, which
 * sentences are about agents, and how their state is said aloud.
 *
 * William, 2026-11-28: "have the Jarvis voice integrated into it so it can navigate and interact
 * with the individual agents like my secretary."
 *
 * Pure, like the rest of the grammar (packages/shared/intent.ts): no model, no Electron. A
 * sentence becomes a `ConsoleOp` only when it names an agent that exists, or says the word
 * "agent"; anything else falls through to the older rules and to conversation, so "tell me how
 * to bake bread" is still a question and not an order to an agent called "me how".
 */

import { PHASE_WORD, type AgentPhase } from './agent-state.js';

/** What the grammar may know about an agent: its names, never its contents. */
export interface AgentName {
  boardId: string;
  nodeId: string;
  name: string;
  designator: string | null;
  cwd: string | null;
  boardName: string;
}

export type ConsoleOp =
  /** "who needs me", "status report": every running agent in one or two sentences. */
  | { type: 'report' }
  /** "switch to the stalker agent": bring the console forward on that tab. */
  | { type: 'show'; boardId: string; nodeId: string }
  /** "what is truth quest waiting on": that agent's state, said. */
  | { type: 'status'; boardId: string; nodeId: string }
  /** "tell the stalker agent to run the tests": a prompt, into its session or as its opening task. */
  | { type: 'tell'; boardId: string; nodeId: string; text: string }
  | { type: 'start'; boardId: string; nodeId: string }
  | { type: 'stop'; boardId: string; nodeId: string }
  /** "open the console". */
  | { type: 'open' };

/** The word that made a sentence the console's: "the stalker AGENT", "the stalker TERMINAL". */
export type ConsoleWord = 'agent' | 'terminal' | 'session' | 'tab';

export type ConsoleParse =
  | { op: ConsoleOp; say: string }
  /**
   * A sentence about an agent that cannot be carried out, in words. `said` is there only when the
   * name matched NO agent, and is the word the sentence was taken for a console sentence by. "Agent"
   * is the console's own word. "Terminal", "session" and "tab" are other rules' words too (a panel of
   * the JARVIS window is a tab, Windows Terminal is a program), so `resolveIntent` lets the rest of
   * the grammar have such a sentence first and refuses only if nothing else understands it.
   */
  | { refuse: string; said?: ConsoleWord }
  | null;

const STOP_WORDS = new Set(['the', 'a', 'an', 'my', 'our', 'agent', 'agents', 'terminal', 'session', 'tab', 'repo', 'project', 'claude', 'code']);

/** "TruthQuestRetro", "CC-TQR-ENGINE", "truth quest" → lower-case words. */
export function nameTokens(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function lastFolder(path: string | null): string {
  if (!path) return '';
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** How well the spoken words name this agent. 0 means not at all. */
export function agentScore(spoken: string, agent: AgentName): number {
  const words = nameTokens(spoken).filter((w) => !STOP_WORDS.has(w));
  if (!words.length) return 0;
  // "cc" is the prefix every chip wears; nobody says it, and it must not make every chip match.
  const own = nameTokens(agent.name).filter((w) => w !== 'cc');
  const folder = nameTokens(lastFolder(agent.cwd));
  const room = nameTokens(agent.boardName);
  const designator = agent.designator ? agent.designator.toLowerCase() : '';

  const squashed = words.join('');
  if (squashed === own.join('')) return 100;
  if (folder.length && squashed === folder.join('')) return 90;
  if (designator && words.length === 1 && words[0] === designator) return 85;

  let score = 0;
  for (const word of words) {
    // A spoken word may be a whole name word, or the start of one, three letters or more. (Whisper's
    // "pace keeper" for PaceKeeper is caught above, where the words are compared run together.)
    const fits = (t: string): boolean => t === word || (word.length >= 3 && t.startsWith(word));
    const inOwn = own.some(fits);
    const inFolder = folder.some(fits);
    const inRoom = room.some((t) => t === word);
    if (inOwn) score += 10;
    else if (inFolder) score += 8;
    else if (inRoom) score += 2;
    else return 0; // every spoken word has to belong to it
  }
  return score;
}

export type AgentMatch =
  | { kind: 'one'; agent: AgentName }
  | { kind: 'many'; agents: AgentName[] }
  | { kind: 'none' };

export function matchAgent(spoken: string, agents: readonly AgentName[]): AgentMatch {
  const scored = agents
    .map((agent) => ({ agent, score: agentScore(spoken, agent) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best) return { kind: 'none' };
  const tied = scored.filter((s) => s.score === best.score);
  if (tied.length > 1) return { kind: 'many', agents: tied.map((s) => s.agent) };
  return { kind: 'one', agent: best.agent };
}

function which(agents: readonly AgentName[]): string {
  const names = agents.slice(0, 3).map((a) => `${a.name} in ${a.boardName}`);
  return `Which one: ${names.join(', or ')}?`;
}

const REPORT = [
  /^(?:who|what|which agents?|which one) (?:needs|need|is waiting (?:for|on)|are waiting (?:for|on)) me$/,
  /^(?:is )?(?:anything|anyone|anybody|something) (?:waiting (?:for|on)|stuck on) me$/,
  /^(?:give me (?:a |the )?)?(?:agent |agents |console )?status(?: report)?$/,
  /^(?:what are|how are|what s up with|whats up with) (?:my|the|all the|all my) agents(?: doing| up to)?$/,
  /^(?:check|check on|report on) (?:my|the|all the|all my) agents$/,
  /^(?:what s|whats|what is) (?:everyone|everybody) (?:doing|working on|up to)$/
];

/**
 * Read a sentence as a console command.
 *
 * `text` is the sentence after `stripPreamble` (lower case, punctuation gone); `heard` is as
 * whisper wrote it, used for the words of a prompt so "run the Gradle build" keeps its capitals.
 */
export function parseConsoleCommand(text: string, heard: string, agents: readonly AgentName[]): ConsoleParse {
  if (/^(?:open|show me|show|bring up|go to|switch to) (?:the )?(?:agent )?console$/.test(text)) {
    return { op: { type: 'open' }, say: 'The console.' };
  }
  if (REPORT.some((pattern) => pattern.test(text))) return { op: { type: 'report' }, say: 'One moment.' };

  /*
   * Resolve a spoken name. `named` is true when the sentence said "agent", "terminal", "session"
   * or "tab": then a name that matches nothing is refused in words. Otherwise it is not a console
   * sentence at all and the caller moves on.
   */
  const find = (spoken: string, word: string | undefined): AgentName | { refuse: string; said?: ConsoleWord } | null => {
    const match = matchAgent(spoken, agents);
    if (match.kind === 'one') return match.agent;
    if (match.kind === 'many') return { refuse: which(match.agents) };
    const said = word?.trim() as ConsoleWord | undefined;
    return said ? { refuse: `I do not see an agent called ${spoken.trim()}.`, said } : null;
  };
  const finish = (
    found: AgentName | { refuse: string; said?: ConsoleWord } | null,
    build: (agent: AgentName) => { op: ConsoleOp; say: string }
  ): ConsoleParse => {
    if (!found) return null;
    if ('refuse' in found) return found;
    return build(found);
  };

  // "tell the stalker agent to run the tests", "ask pacekeeper to fix the build"
  const tell = /^(?:tell|ask|instruct|message|have|get) (?:the )?(.+?)( agent| terminal| session)? to (.+)$/.exec(text);
  if (tell) {
    const found = find(tell[1]!, tell[2]);
    if (found && !('refuse' in found)) {
      // The words after "to", as he said them.
      const original = /\bto\s+(.+)$/i.exec(heard.slice(Math.max(0, heard.toLowerCase().indexOf(tell[1]!.split(' ')[0]!))));
      const words = (original?.[1] ?? tell[3]!).trim().replace(/[.!]+$/, '');
      return { op: { type: 'tell', boardId: found.boardId, nodeId: found.nodeId, text: words }, say: `Telling ${found.name}.` };
    }
    if (found) return found;
  }

  // "switch to the stalker agent", "show me the truth quest terminal"
  const show = /^(?:switch|go|change|jump|flip|take me|bring me) (?:over )?to (?:the )?(.+?) (agent|terminal|session|tab)$/.exec(text)
    ?? /^(?:show me|show|open|bring up|pull up|focus on|focus) (?:the )?(.+?) (agent|terminal|session|tab)$/.exec(text);
  if (show) {
    return finish(find(show[1]!, show[2]), (agent) => ({ op: { type: 'show', boardId: agent.boardId, nodeId: agent.nodeId }, say: `${agent.name}.` }));
  }

  // "what is truth quest waiting on", "how is the stalker agent doing", "check on pacekeeper"
  const status = /^(?:what is|what s|whats) (?:the )?(.+?)( agent)? (?:waiting on|waiting for|doing|working on|up to|stuck on|asking|asking for)$/.exec(text)
    ?? /^how is (?:the )?(.+?)( agent)? (?:doing|going|getting on)$/.exec(text)
    ?? /^(?:status of|check on|check|report on) (?:the )?(.+?)( agent)?$/.exec(text)
    ?? /^(?:is|has) (?:the )?(.+?)( agent)? (?:done|finished|still working|still going|stuck|waiting)(?: yet)?$/.exec(text);
  if (status) {
    return finish(find(status[1]!, status[2]), (agent) => ({ op: { type: 'status', boardId: agent.boardId, nodeId: agent.nodeId }, say: 'One moment.' }));
  }

  // "start the stalker agent", "stop the pacekeeper agent". The word "agent" is required: "start"
  // and "stop" already mean other things to this grammar.
  const power = /^(start|launch|wake|wake up|spin up|stop|close|shut down|kill|end) (?:the )?(.+?) (agent|terminal|session)$/.exec(text);
  if (power) {
    const starting = /^(start|launch|wake|wake up|spin up)$/.test(power[1]!);
    return finish(find(power[2]!, power[3]), (agent) => starting
      ? { op: { type: 'start', boardId: agent.boardId, nodeId: agent.nodeId }, say: `Starting ${agent.name}.` }
      : { op: { type: 'stop', boardId: agent.boardId, nodeId: agent.nodeId }, say: `Stopping ${agent.name}.` });
  }

  return null;
}

/* ───────────────────────────── saying it ───────────────────────────── */

/** One agent's state as the report sees it. `phase` null means it is not running. */
export interface AgentLine {
  name: string;
  phase: AgentPhase | 'external' | null;
  detail: string | null;
  lastMessage: string | null;
}

function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A chip's name as it is said: "CC-STALKER" is "Stalker". */
export function spokenName(name: string): string {
  const words = name.replace(/^CC[-_ ]/i, '').split(/[-_ ]+/).filter(Boolean);
  return words.map((w) => (w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())).join(' ');
}

function reason(detail: string | null): string {
  if (!detail) return '';
  const d = detail.toLowerCase();
  if (d.startsWith('wants permission')) return d.replace('wants permission — ', 'wants permission for ');
  if (d.startsWith('asked you')) return 'has a question';
  if (d.startsWith('a plan')) return 'has a plan to approve';
  return d;
}

/** "who needs me": what is waiting first, then what is moving, then what finished. */
export function consoleReport(lines: readonly AgentLine[]): string {
  const running = lines.filter((l) => l.phase !== null && l.phase !== 'ended');
  if (!running.length) return 'No agents are running.';
  const waiting = running.filter((l) => l.phase === 'needs-input');
  const broken = running.filter((l) => l.phase === 'error' || l.phase === 'stuck');
  const working = running.filter((l) => l.phase === 'working' || l.phase === 'starting');
  const done = running.filter((l) => l.phase === 'done');
  const idle = running.filter((l) => l.phase === 'idle' || l.phase === 'external');

  const parts: string[] = [];
  for (const line of waiting.slice(0, 3)) {
    const why = reason(line.detail);
    parts.push(`${spokenName(line.name)} ${why || 'is waiting for you'}.`);
  }
  if (waiting.length > 3) parts.push(`${waiting.length - 3} more are waiting.`);
  for (const line of broken.slice(0, 2)) {
    parts.push(`${spokenName(line.name)} ${line.phase === 'stuck' ? 'looks stuck' : 'failed'}.`);
  }
  if (working.length) parts.push(`${list(working.map((l) => spokenName(l.name)))} ${working.length === 1 ? 'is' : 'are'} working.`);
  if (done.length) parts.push(`${list(done.map((l) => spokenName(l.name)))} ${done.length === 1 ? 'has' : 'have'} finished.`);
  if (!waiting.length && !broken.length) parts.unshift('Nothing needs you.');
  if (!parts.length || (parts.length === 1 && !working.length && !done.length && idle.length)) {
    parts.push(`${list(idle.map((l) => spokenName(l.name)))} ${idle.length === 1 ? 'is' : 'are'} open and idle.`);
  }
  return parts.join(' ');
}

/** "what is the stalker agent waiting on". */
export function agentStatusLine(line: AgentLine): string {
  const name = spokenName(line.name);
  switch (line.phase) {
    case null: return `${name} is not running.`;
    case 'external': return `${name} is running in its own window; I cannot see into it.`;
    case 'needs-input': return `${name} ${reason(line.detail) || 'is waiting for you'}.`;
    case 'working': return `${name} is working${line.detail ? `: ${line.detail.toLowerCase()}` : ''}.`;
    case 'starting': return `${name} is starting.`;
    case 'idle': return `${name} is open and waiting for a task.`;
    case 'stuck': return `${name} looks stuck: ${(line.detail ?? 'nothing for a while').toLowerCase()}.`;
    case 'error': return `${name} failed: ${(line.detail ?? 'the turn failed').toLowerCase()}.`;
    case 'ended': return `${name} has closed.`;
    case 'done': {
      const said = line.lastMessage ? ` It said: ${line.lastMessage.length > 180 ? `${line.lastMessage.slice(0, 180)}…` : line.lastMessage}` : '';
      return `${name} has finished.${said}`;
    }
  }
}

export { PHASE_WORD };
