#!/usr/bin/env node
/**
 * skynet-comms — how one console agent reaches another (docs/12-CONSOLE.md § Agent to agent).
 *
 * Claude Code spawns this as a stdio MCP server for every session the SkynetOS console starts.
 * Like tools/skynet-mcp.mjs it is a THIN PROXY over the named pipe the running SkynetOS
 * publishes, with no state and no rules of its own, and no SDK (see that file for why).
 *
 * It is deliberately NOT the board's tool set. Four tools: who else is there, send one of them a
 * message, read the group chats this agent is in, and ask William for access it lacks. Everything that decides anything (who the sender
 * is, the 3-an-hour limit, whether the recipient is running, the label that says a message is from
 * an agent and not from William) is in src/main/services/console-extras.ts, reached through
 * `callAsAgent` and AGENT_METHODS, where it is tested.
 *
 * Who is calling: the console puts SKYNET_SESSION_ID in the session's environment, this process
 * inherits it, and it is sent with each call. Since review 4 (2026-11-30) it is not the session's
 * row id but this launch's own key, minted by main and held only in this session's environment;
 * main maps it to the session's row, so the caller no longer names itself. (The variable kept its
 * name so this file needed no change.) An agent can print it: it is in every command it runs.
 */

import { createConnection } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, platform } from 'node:os';
import { createInterface } from 'node:readline';

const SESSION = process.env['SKYNET_SESSION_ID'] ?? '';

function controlFilePath() {
  if (process.env['SKYNET_CONTROL_FILE']) return process.env['SKYNET_CONTROL_FILE'];
  const name = 'SkynetOS';
  if (platform() === 'win32') return join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), name, 'control.json');
  if (platform() === 'darwin') return join(homedir(), 'Library', 'Application Support', name, 'control.json');
  return join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), name, 'control.json');
}

/** One call, one connection: these tools are used a few times an hour, not a few times a second. */
function call(method, params) {
  return new Promise((resolve, reject) => {
    let details;
    try {
      details = JSON.parse(readFileSync(controlFilePath(), 'utf8'));
    } catch {
      reject(new Error('SKYNETOS IS NOT RUNNING — the other agents can only be reached while it is open.'));
      return;
    }
    const socket = createConnection(details.pipePath);
    socket.setEncoding('utf8');
    let buffer = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('SKYNETOS DID NOT ANSWER IN 20 S')); }, 20_000);
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ id: 1, token: details.token, method, params })}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      clearTimeout(timer);
      socket.destroy();
      try {
        const message = JSON.parse(buffer.slice(0, newline));
        if (message.ok) resolve(message.result);
        else reject(new Error(message.error ?? 'REFUSED'));
      } catch {
        reject(new Error('SKYNETOS SENT SOMETHING UNREADABLE'));
      }
    });
    socket.on('error', (err) => { clearTimeout(timer); reject(new Error(`COULD NOT REACH SKYNETOS — ${err.message}`)); });
  });
}

const TOOLS = [
  {
    name: 'agent_roster',
    description:
      'List the other Claude Code agents William runs from the SkynetOS console: each one\'s name, its repository folder, ' +
      'and its state (working, done, idle, needs-input, not running). Use it to find the exact name before agent_send.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => JSON.stringify(await call('agent:roster', [SESSION]), null, 2)
  },
  {
    name: 'agent_send',
    description:
      'Send one message to another agent by name. It is delivered into that agent\'s session when it is idle (or when its ' +
      'current turn ends), labelled as coming from you, an agent, and NOT from William. Limit: 3 messages per recipient per ' +
      'hour and 4,000 characters, so make it complete: what you need, why, the exact file, branch or command, and what reply ' +
      'you want. Only reaches agents that are running in the console. It cannot approve anything on the recipient\'s behalf.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'The recipient\'s name as agent_roster lists it, for example CC-STALKER.' },
        message: { type: 'string', description: 'The whole message. Self-contained: the recipient has none of your context.' }
      },
      required: ['to', 'message'],
      additionalProperties: false
    },
    run: async (args) => {
      const result = await call('agent:send', [String(args.to ?? ''), String(args.message ?? ''), SESSION]);
      if (!result?.ok) throw new Error(result?.error ?? 'NOT SENT');
      return result.note ?? 'SENT';
    }
  },
  {
    name: 'request_access',
    description:
      'Tell William what you lack so he can grant it from the console: a folder you cannot read or write (kind "folder", ' +
      'what = the absolute path), a connector or MCP server that is missing or signed out, such as a calendar or mail ' +
      '(kind "connector", what = its name), a permission (kind "permission"), or anything else (kind "other"). It grants ' +
      'nothing by itself: it puts the request on your tab with the buttons that do. After calling it, END YOUR TURN and ' +
      'wait; you are told when he answers. Use this instead of reporting "I cannot access X" and stopping. Limit: 6 an hour.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['folder', 'connector', 'permission', 'other'] },
        what: { type: 'string', description: 'The exact folder path, connector name, or permission.' },
        why: { type: 'string', description: 'One sentence: what you were asked to do that needs it.' }
      },
      required: ['kind', 'what', 'why'],
      additionalProperties: false
    },
    run: async (args) => {
      const result = await call('agent:request', [String(args.kind ?? ''), String(args.what ?? ''), String(args.why ?? ''), SESSION]);
      if (!result?.ok) throw new Error(result?.error ?? 'NOT ASKED');
      return result.note ?? 'ASKED';
    }
  },
  {
    name: 'group_read',
    description:
      'Read the recent posts of the group chats you are a member of: what William asked the group and what each member ' +
      'replied. Use it before starting group work, to see what the others have already taken.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const groups = await call('group:read', [SESSION]);
      return Array.isArray(groups) && groups.length ? JSON.stringify(groups, null, 2) : 'YOU ARE NOT IN ANY GROUP CHAT.';
    }
  }
];

const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(request) {
  switch (request.method) {
    case 'initialize':
      return { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'skynet-comms', version: '0.1.0' } };
    case 'tools/list':
      return { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === request.params?.name);
      if (!tool) return { ...text(`NO SUCH TOOL — "${request.params?.name}"`), isError: true };
      if (!SESSION) return { ...text('THIS SESSION WAS NOT STARTED FROM THE SKYNETOS CONSOLE — these tools only work there.'), isError: true };
      try {
        return text(await tool.run(request.params?.arguments ?? {}));
      } catch (err) {
        // As a tool RESULT, so the agent can read the reason and act on it.
        return { ...text(String(err instanceof Error ? err.message : err)), isError: true };
      }
    }
    case 'ping':
      return {};
    default:
      return null;
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (request.id === undefined || request.id === null) return;
  void handle(request).then(
    (result) => {
      if (result === null) send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
      else send({ jsonrpc: '2.0', id: request.id, result });
    },
    (err) => send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: String(err?.message ?? err) } })
  );
});
