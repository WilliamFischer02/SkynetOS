import { restRefusal, type NotAtRest, type RestVerdict } from '@shared/agent-rest.js';

/**
 * What is HELD for a session until it is next at rest (docs/12 § Group chats, § Agent to agent;
 * docs/07 § The console; review 3, 2026-11-30).
 *
 * A line sent from OUTSIDE a session's terminal (a group post, a task from the console, one agent's
 * message to another, the answer to an access request) is typed only into a session at rest. One
 * that finds it mid-turn is kept here and typed when it comes to rest. Before, a group post and a
 * task were typed straight into a turn in flight, where a permission prompt can open under the
 * Enter; and what the console did hold was typed 800 ms after a `Stop` with no look at the session.
 *
 * THE RULES.
 *   AT THE MOMENT IT FIRES   every attempt asks `rest` again (packages/shared/agent-rest.ts, with
 *                            the screen). Not at rest: nothing is typed and it stays held.
 *   IN ORDER                 one line at a time for a session, oldest first; a later one never
 *                            overtakes, and the next waits for the turn the first one starts.
 *   BOUNDED                  at most `QUEUE_MAX` a session. One more is refused, and the sender is told.
 *   NOT FOR EVER             held longer than `QUEUE_MAX_AGE_MS`, it is dropped: a message that goes
 *                            in an hour later, with nobody watching, is not the one that was sent.
 *   SAID                     whatever is dropped is said: to the sender (`onDropped`), in the
 *                            session's own conversation (`note`), and in the log.
 *   TYPED IS TYPED           when `send` says the words were typed and Enter withheld (something
 *                            began asking in between, or the words were not seen in the box), they
 *                            are in its terminal: the line is dropped and said, never typed a
 *                            second time.
 *   A BOX THAT HOLDS SOMETHING  (review 4, 2026-11-30) is a reason to HOLD (`draft`): his half-typed
 *                            line, shell mode, words typed earlier and not sent. The line waits for
 *                            the box to be empty; nothing here ever clears a box.
 *
 * No Electron import: the clock, the timers, the rule and the typing are handed in, so the tests
 * run it with a fake clock.
 */

export type SendResult = { ok: true } | { ok: false; error: string; typed?: boolean };

/** Lines held for one session, at most. */
export const QUEUE_MAX = 8;
/** The longest a line is held, ms. */
export const QUEUE_MAX_AGE_MS = 30 * 60_000;
/** After a session comes to rest: a moment for its prompt to be drawn before anything is typed, ms. */
export const QUEUE_SETTLE_MS = 800;
/** While something is held, how often it is looked at again without being asked to, ms. */
export const QUEUE_RETRY_MS = 5_000;
/** Refusals of one line by `send`, with the session at rest and nothing typed, before it is given up. */
export const QUEUE_TRIES = 3;

/** The rule's answer, with the words for it when whoever looked can say more than the reason alone. Asked for only if the line is REFUSED. */
export type QueueVerdict = RestVerdict | { rest: false; why: NotAtRest; say?: () => string };

export interface QueueDeps {
  now(): number;
  /** THE rule for this session, NOW: its phase and its screen. `first`: a line is being handed in (not a look at one already held). */
  rest(sessionId: string, first?: boolean): QueueVerdict;
  /** Types the line and presses Enter (services/agent-pty.ts `sendToAgent`), with its own two checks. */
  send(sessionId: string, text: string): Promise<SendResult>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** A line in the session's own conversation. */
  note(sessionId: string, line: string): void;
  log(line: string): void;
}

export interface Delivery {
  /** What it is, for the notes: "A GROUP MESSAGE", "A MESSAGE FROM STALKER". */
  what?: string;
  /** The reasons it is HELD for; any other is refused at once. Default: every one but `ended`. */
  hold?: readonly NotAtRest[];
  /** Enter was pressed on it, just now. */
  onSent?(): void;
  /** It was held and will not be delivered: why, as a line. */
  onDropped?(why: string): void;
}

export type DeliverResult =
  | { ok: true; state: 'sent' }
  | { ok: true; state: 'held'; why: NotAtRest }
  | { ok: false; error: string; typed?: boolean };

export interface AgentQueue {
  /** Type it now if the session is at rest and nothing is ahead of it; otherwise hold it, or refuse. */
  deliver(sessionId: string, text: string, how?: Delivery): Promise<DeliverResult>;
  /** Something changed for this session (a turn ended, it came to rest): look at what is held, soon. */
  poke(sessionId: string): void;
  /** The session has gone: everything held for it is dropped, and said. */
  forget(sessionId: string): void;
  /** How many lines are held for it. */
  held(sessionId: string): number;
}

const HOLD_ALL: readonly NotAtRest[] = ['waiting', 'unknown', 'starting', 'failed', 'mid-turn', 'background', 'draft', 'no-box'];

interface Held { text: string; at: number; how: Delivery; tries: number }

export function createAgentQueue(deps: QueueDeps): AgentQueue {
  const held = new Map<string, Held[]>();
  const sending = new Set<string>();
  const timers = new Map<string, { due: number; handle: unknown }>();

  const safely = (fn: (() => void) | undefined): void => {
    if (!fn) return;
    try { fn(); } catch (err) { deps.log(`a queue listener failed: ${(err as Error).message}`); }
  };

  const drop = (sessionId: string, item: Held, why: string): void => {
    const what = item.how.what ?? 'A MESSAGE';
    deps.log(`${sessionId.slice(0, 8)}: ${what} held for it was dropped (${why})`);
    try { deps.note(sessionId, `NOT DELIVERED — ${what}: ${why}`); } catch { /* the session has gone */ }
    safely(() => item.how.onDropped?.(why));
  };

  const dropAll = (sessionId: string, why: string): void => {
    const list = held.get(sessionId) ?? [];
    held.delete(sessionId);
    const timer = timers.get(sessionId);
    if (timer) { deps.clearTimer(timer.handle); timers.delete(sessionId); }
    for (const item of list) drop(sessionId, item, why);
  };

  const arm = (sessionId: string, ms: number): void => {
    const due = deps.now() + ms;
    const current = timers.get(sessionId);
    if (current && current.due <= due) return;
    if (current) deps.clearTimer(current.handle);
    timers.set(sessionId, { due, handle: deps.setTimer(() => { void attempt(sessionId); }, ms) });
  };

  const type = async (sessionId: string, text: string): Promise<SendResult> => {
    sending.add(sessionId);
    try {
      return await deps.send(sessionId, text);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      sending.delete(sessionId);
    }
  };

  /** A timer fired: look again, NOW, and type the oldest line only if the session is at rest. */
  const attempt = async (sessionId: string): Promise<void> => {
    timers.delete(sessionId);
    let list = held.get(sessionId);
    if (!list?.length) { held.delete(sessionId); return; }

    const now = deps.now();
    const fresh = list.filter((item) => now - item.at <= QUEUE_MAX_AGE_MS);
    if (fresh.length !== list.length) {
      const stale = list.filter((item) => now - item.at > QUEUE_MAX_AGE_MS);
      list = fresh;
      if (fresh.length) held.set(sessionId, fresh); else held.delete(sessionId);
      for (const item of stale) drop(sessionId, item, `HELD ${Math.round(QUEUE_MAX_AGE_MS / 60_000)} MINUTES AND IT NEVER CAME TO REST`);
      if (!fresh.length) return;
    }

    if (sending.has(sessionId)) { arm(sessionId, QUEUE_RETRY_MS); return; }
    const verdict = deps.rest(sessionId);
    if (!verdict.rest) {
      if (verdict.why === 'ended') { dropAll(sessionId, 'THE SESSION CLOSED'); return; }
      // Not at rest at the moment it fired: nothing is typed, and it stays where it was.
      arm(sessionId, QUEUE_RETRY_MS);
      return;
    }

    const item = list.shift()!;
    if (!list.length) held.delete(sessionId);
    const sent = await type(sessionId, item.text);
    if (sent.ok) safely(item.how.onSent);
    else if (sent.typed) drop(sessionId, item, sent.error);
    else if (++item.tries >= QUEUE_TRIES) drop(sessionId, item, sent.error);
    else held.set(sessionId, [item, ...(held.get(sessionId) ?? [])]);
    if (held.get(sessionId)?.length) arm(sessionId, QUEUE_RETRY_MS);
  };

  return {
    async deliver(sessionId, text, how = {}) {
      const waiting = held.get(sessionId)?.length ?? 0;
      let verdict = deps.rest(sessionId, true);
      if (verdict.rest && waiting === 0 && !sending.has(sessionId)) {
        const sent = await type(sessionId, text);
        if (sent.ok) { safely(how.onSent); return { ok: true, state: 'sent' }; }
        // Typed and not sent: the caller is told exactly that. Never typed again from here.
        if (sent.typed) return sent;
        verdict = deps.rest(sessionId, true);
        // It was at rest and `send` still refused, with nothing typed: its own reason is the answer.
        if (verdict.rest) return sent;
      }
      // At rest, with others ahead of it: it waits its turn like them.
      const why: NotAtRest = verdict.rest ? 'mid-turn' : verdict.why;
      if (why === 'ended') return { ok: false, error: restRefusal('ended') };
      // Refused: in the words of whoever looked, when they say more than the reason (which witness, where the screen was saved).
      if (!(how.hold ?? HOLD_ALL).includes(why)) return { ok: false, error: (!verdict.rest && 'say' in verdict && verdict.say?.()) || restRefusal(why) };
      const list = held.get(sessionId) ?? [];
      if (list.length >= QUEUE_MAX) {
        return { ok: false, error: `IT ALREADY HAS ${QUEUE_MAX} MESSAGES WAITING FOR IT — THIS ONE WAS NOT KEPT. NOTHING WAS SENT` };
      }
      list.push({ text, at: deps.now(), how, tries: 0 });
      held.set(sessionId, list);
      arm(sessionId, QUEUE_RETRY_MS);
      return { ok: true, state: 'held', why };
    },
    poke(sessionId) {
      if (held.get(sessionId)?.length) arm(sessionId, QUEUE_SETTLE_MS);
    },
    forget(sessionId) {
      dropAll(sessionId, 'THE SESSION CLOSED');
    },
    held: (sessionId) => held.get(sessionId)?.length ?? 0
  };
}
