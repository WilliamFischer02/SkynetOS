/**
 * The one-shot `claude -p` (src/main/services/headless-claude.ts `oneShotClaude`): the call made
 * whenever the warm process cannot take it. docs/06 item 26: a quit mid-reply used to leave the
 * child to end on its own; it is now tracked and killed with the warm ones (`killOneShotClaude`).
 * These spawn a REAL process, node itself standing in for claude: a real claude spends William's
 * usage.
 */

import { describe, expect, it } from 'vitest';
import { killOneShotClaude, oneShotClaude, oneShotClaudeCount } from '../src/main/services/headless-claude.js';

const node = process.execPath;
// Echoes stdin to stdout and exits 0 when stdin closes, which `oneShotClaude` does after the prompt.
const echo = ['-e', 'process.stdin.on("data", (d) => process.stdout.write(d)); process.stdin.on("end", () => process.exit(0));'];
// Never exits on its own: what a claude still answering at quit looks like.
const stuck = ['-e', 'setInterval(() => {}, 1000);'];

describe('the one-shot claude', () => {
  it('answers with the whole stdout on exit 0, and is forgotten once it has closed', async () => {
    expect(oneShotClaudeCount()).toBe(0);
    const answer = await oneShotClaude(node, 'hello', echo, 15_000, 'test');
    expect(answer).toMatchObject({ text: 'hello', reason: null });
    expect(oneShotClaudeCount()).toBe(0);
  });

  it('is tracked while it runs, and killed at quit: the call resolves error, nothing is left', async () => {
    const pending = oneShotClaude(node, '', stuck, 30_000, 'test');
    expect(oneShotClaudeCount()).toBe(1);
    expect(killOneShotClaude()).toBe(1);
    const answer = await pending;
    expect(answer).toMatchObject({ text: null, reason: 'error' });
    expect(oneShotClaudeCount()).toBe(0);
    expect(killOneShotClaude()).toBe(0);
  });

  it('a timeout kills it, reports timeout, and forgets it', async () => {
    const answer = await oneShotClaude(node, '', stuck, 300, 'test');
    expect(answer).toMatchObject({ text: null, reason: 'timeout' });
    // The kill is asynchronous; the close that forgets the child follows it.
    const deadline = Date.now() + 5000;
    while (oneShotClaudeCount() > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    expect(oneShotClaudeCount()).toBe(0);
  });
});
