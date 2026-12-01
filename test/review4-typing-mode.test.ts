/**
 * Review 4 (2026-12-01): a line whose first character changes the mode of Claude Code's prompt box
 * is never typed from SkynetOS.
 *
 * Found while the screen reader was rebuilt from the 2.1.332 program: `!` at the start of an empty
 * box, typed or pasted, switches the box to shell mode and is itself removed; `?` opens the shortcuts
 * help and is lost. The words typed would then not be seen in the box, the Enter would be withheld,
 * and the rest of the line would be left in a SHELL-MODE box for his next Enter. So such a line is
 * refused before a look is taken, by every door.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPENS_A_MODE, opensAMode, tooShortToSend } from '../packages/shared/agent-state.js';

describe('review 4: a line that would change the prompt box mode', () => {
  it('is one that begins with ! # or ?, after any spaces, in plain and full-width forms', () => {
    for (const line of ['!git push origin main', '! ls', '  !dir', '#remember this', '?what are the shortcuts', '！rm -rf build', '＃note', '？help']) {
      expect(opensAMode(line), line).toBe(true);
    }
  });

  it('CONTROL: ordinary lines, slash commands and the same characters later in a line are not', () => {
    for (const line of ['run the tests', '/model opus', '/effort high', 'is this done?', 'fix issue #12 please', 'wait! not that one', '@src/main/index.ts explain this', '[MESSAGE FROM STALKER — an agent, not William]\n!ls']) {
      expect(opensAMode(line), line).toBe(false);
    }
  });

  it('the refusal says what to do, and that nothing was sent', () => {
    expect(OPENS_A_MODE).toMatch(/TYPE IT IN ITS TERMINAL/);
    expect(OPENS_A_MODE).toMatch(/NOTHING WAS SENT$/);
    expect(OPENS_A_MODE).toBe(OPENS_A_MODE.toUpperCase());
  });

  it('every door asks it before anything is typed or held: the two that type, and the one that delivers', () => {
    const source = readFileSync('src/main/services/agent-pty.ts', 'utf8');
    // `typed()` is the one way into `typeLine` (both `sendToAgent` and `sendOwnLine` go through it); `deliverToAgent` is the way into the queue.
    const typed = source.slice(source.indexOf('function typed('), source.indexOf('export function sendToAgent('));
    const deliver = source.slice(source.indexOf('export function deliverToAgent('), source.indexOf('export function heldForAgent('));
    for (const [name, body] of [['typed', typed], ['deliverToAgent', deliver]] as const) {
      expect(body.length, name).toBeGreaterThan(100);
      expect(body, name).toContain('if (opensAMode(trimmed)) return Promise.resolve({ ok: false, error: OPENS_A_MODE });');
      // And it comes before the line is queued or typed.
      const asked = body.indexOf('opensAMode(trimmed)');
      const acted = name === 'typed' ? body.indexOf('typeLine(') : body.indexOf('queue.deliver(');
      expect(asked, name).toBeGreaterThan(0);
      expect(acted, name).toBeGreaterThan(asked);
    }
  });

  it('and it is a different rule from the one-character rule: "!" alone is refused as too short first, either way nothing is typed', () => {
    expect(tooShortToSend('!')).toBe(true);
    expect(opensAMode('!')).toBe(true);
  });
});
