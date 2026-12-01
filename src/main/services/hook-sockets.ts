import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * The connections of a hook listener, kept boring (review 3, 2026-11-30; docs/07 § The console).
 *
 * Both hook listeners (services/claude-hooks.ts and services/console-hooks.ts) sit on 127.0.0.1,
 * where every process of William's can open a socket. What was found: a socket that was answered
 * and never closed, so one client could send a million requests down it and each was kept; and 128
 * sockets left half open filled every place the listener had, so a real hook was turned away.
 *
 * So, for every connection, whoever it is from:
 *
 *   ONE REQUEST    a socket carries one exchange. `first` says yes once; a second request on the
 *                  same socket is not answered, the socket is closed.
 *   ALWAYS CLOSED  once its reply is written a socket is over. One whose request was read whole is
 *                  retired: destroyed when the other end closes, or `lingerMs` later if it does not
 *                  (`retire`). One whose body nobody will read is closed without another byte being
 *                  taken from it (`close`). Nothing is waited for.
 *   NEVER IDLE     a socket that has gone `idleMs` with nothing moving is closed. (One that sends a
 *                  request too slowly is the server's own header and request timeouts' to end, and a
 *                  body that does not come is `bodyClock`'s.)
 *   BOUNDED        at most `max` at once. One more, and one that is there goes: the oldest already
 *                  answered; with none, the oldest that has sent nothing yet; with none of those,
 *                  the oldest in the middle of a request. NEVER THE NEWCOMER, which may be a real hook.
 *   AND NOT ALL    of those places may be in the middle of a request: at most `reading` (half of
 *   MID-REQUEST    them, unless said). One more, and the oldest of THOSE goes.
 *
 * WHY THE LAST TWO ARE AS THEY ARE (review 4, 2026-11-30). The rule had been "the oldest that is not
 * in the middle of a request", and its last resort was never reached. A socket that has sent whole
 * headers and no body IS in the middle of a request; 128 of them, and the only socket that was not
 * was the newcomer, the real hook, so IT was the one destroyed (10 real hooks sent, 0 answered; the
 * same on the console's listener by anybody holding the hook URL). Now the newcomer is never picked.
 * And because a real hook is a newcomer for a moment before its request has been read, the places
 * can no longer all be held mid-request: with half of them always free of that, a real hook that
 * has just connected is never the oldest thing there is to close for whoever connects next.
 *
 * Nothing is kept per request: a socket's entry is one small record, dropped when it closes.
 */

export interface SocketLimits {
  /** Connections open at once. */
  max: number;
  /** Of those, how many may be in the middle of a request at once. Left out: half of `max`, and never fewer than one. */
  reading?: number;
  /** A connection with no reply yet and nothing moving for this long is ended, ms. */
  idleMs: number;
  /** How long a connection is given to close after its reply, ms. */
  lingerMs: number;
}

export interface SocketKeeper {
  /** True the first time it is asked about a socket: this is its one request. False for any later one. */
  first(socket: Duplex): boolean;
  /** Its request was read whole and its reply has been written (and its end sent): close it when the other side does, or soon. */
  retire(socket: Duplex): void;
  /**
   * Its reply has been written (and its end sent), and NOT ONE MORE BYTE IS ASKED OF IT.
   *   'now'   it is destroyed as soon as the reply has left this process: nothing is owed to it.
   *   'soon'  it is left `lingerMs` first, unread: for a client that may still be sending a body
   *           nobody will read (a real hook larger than the cap), so that it has taken its reply
   *           before the connection is reset under what it is still sending.
   */
  close(socket: Duplex, when: 'now' | 'soon'): void;
  /** Connections open now. */
  open(): number;
  /** Connections closed to make room, since it began. */
  evicted(): number;
  /** Close every connection now. */
  closeAll(): void;
}

type State = 'new' | 'reading' | 'done';

export function keepSockets(server: Server, limits: SocketLimits): SocketKeeper {
  // Insertion order is age: the first key is the oldest connection.
  const sockets = new Map<Duplex, State>();
  const maxReading = Math.max(1, Math.floor(limits.reading ?? limits.max / 2));
  let evictions = 0;

  const kill = (socket: Duplex): void => { if (!socket.destroyed) socket.destroy(); };

  const oldest = (state: State, but: Duplex): Duplex | undefined => {
    for (const [socket, its] of sockets) { if (its === state && socket !== but) return socket; }
    return undefined;
  };

  const evict = (victim: Duplex): void => {
    sockets.delete(victim);
    evictions++;
    kill(victim);
  };

  /** One more than there are places: somebody goes, and never `newcomer`. */
  const makeRoom = (newcomer: Duplex): void => {
    while (sockets.size > limits.max) {
      const victim = oldest('done', newcomer) ?? oldest('new', newcomer) ?? oldest('reading', newcomer);
      if (!victim) return;
      evict(victim);
    }
  };

  /** The reply is on its way and the socket is over: it is `done`, and it goes at `lingerMs` whatever else happens. */
  const finish = (socket: Duplex): void => {
    if (sockets.has(socket)) sockets.set(socket, 'done');
    const timer = setTimeout(() => kill(socket), limits.lingerMs);
    timer.unref?.();
    socket.once('close', () => clearTimeout(timer));
  };

  server.on('connection', (socket: Socket) => {
    sockets.set(socket, 'new');
    socket.once('close', () => { sockets.delete(socket); });
    // A fault on a connection is that connection's: never an uncaught error in main.
    socket.on('error', () => { /* it is closed by what follows */ });
    socket.setTimeout(limits.idleMs, () => kill(socket));
    makeRoom(socket);
  });

  return {
    first(socket) {
      const state = sockets.get(socket);
      if (state !== 'new') return false;
      sockets.set(socket, 'reading');
      let reading = 0;
      for (const its of sockets.values()) { if (its === 'reading') reading++; }
      for (; reading > maxReading; reading--) {
        const victim = oldest('reading', socket);
        if (!victim) break;
        evict(victim);
      }
      return true;
    },
    retire(socket) {
      if (sockets.get(socket) === 'done') return;
      finish(socket);
      // Not before the reply has left: then as soon as the other end has finished too.
      const flushed = (): void => {
        if (socket.readableEnded || socket.destroyed) kill(socket);
        else socket.once('end', () => kill(socket));
      };
      if (socket.writableFinished) flushed(); else socket.once('finish', flushed);
      // Keep reading, so the other end's close is seen (and anything it still sends is let go).
      try { socket.resume(); } catch { /* already gone */ }
    },
    close(socket, when) {
      if (sockets.get(socket) === 'done') return;
      finish(socket);
      // Nothing more is asked of it. (Node's own parser may already hold one buffer of what was sent; no more is fetched.)
      try { socket.pause(); } catch { /* already gone */ }
      if (when !== 'now') return;
      if (socket.writableFinished) kill(socket); else socket.once('finish', () => kill(socket));
    },
    open: () => sockets.size,
    evicted: () => evictions,
    closeAll() {
      for (const socket of [...sockets.keys()]) kill(socket);
      sockets.clear();
    }
  };
}

/* ────────────────────────── a clock on a body ────────────────────────── */

export interface BodyLimits {
  /** With not one byte of the body arriving for this long, it is not coming, ms. */
  idleMs: number;
  /** And however it trickles, the whole of it is given no longer than this, ms. */
  wholeMs: number;
}

export interface BodyClock {
  /** A piece of the body arrived. */
  moved(): void;
  /** It is over (the body came, or the connection went): the clock never calls `late` after this. */
  stop(): void;
}

/**
 * HOW LONG A REQUEST THAT WAS LET IN MAY TAKE TO SEND ITS BODY (review 4, 2026-11-30).
 *
 * It had the server's whole request timeout: five seconds (ten on the console's listener) in which
 * a socket that had sent its headers and nothing else held a place. A hook's body comes from this
 * machine, written by the same call that wrote its headers, so the time between the two is the time
 * it takes to cross loopback. `late` is called, once, when no piece of the body has arrived for
 * `idleMs`, or when `wholeMs` has passed since the headers.
 *
 * MAIN'S OWN LATENESS IS NOT THE SENDER'S. A timer that has run out is looked at before the sockets
 * are read, so a body that sat in the kernel while main was busy would be called late by a clock
 * that only main held up. So when the time runs out the verdict waits one turn of the event loop
 * (`setImmediate` runs after the sockets have been read), and only then is "nothing moved" believed.
 */
export function bodyClock(limits: BodyLimits, late: () => void): BodyClock {
  const began = performance.now();
  let moves = 0;
  let seen = 0;
  let over = false;
  let timer: NodeJS.Timeout | null = null;
  let turn: NodeJS.Immediate | null = null;

  const look = (): void => {
    timer = null;
    turn = setImmediate(() => {
      turn = null;
      if (over) return;
      if (moves !== seen && performance.now() - began < limits.wholeMs) { seen = moves; arm(); return; }
      over = true;
      late();
    });
  };
  const arm = (): void => {
    const left = limits.wholeMs - (performance.now() - began);
    timer = setTimeout(look, Math.max(1, Math.min(limits.idleMs, left)));
    timer.unref?.();
  };
  arm();

  return {
    moved() { moves++; },
    stop() {
      over = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (turn) { clearImmediate(turn); turn = null; }
    }
  };
}
