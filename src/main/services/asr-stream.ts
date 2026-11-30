import { ASR_END_PAD_MS, ASR_FINAL_WAIT_MS, ASR_SAMPLE_RATE, joinFinals, parseAsrEvent } from '@shared/asr.js';

/**
 * One sentence, streamed to VoiceStudio as it is heard (packages/shared/asr.ts; docs/11 § Speech).
 *
 * Opened by services/voice.ts the moment a capture is asked for, so the connection and the model's
 * warm check are paid while William is still speaking; fed the capture window's 16 kHz PCM16 chunks
 * as they arrive; asked for the text once the sentence is over. Everything it touches is on
 * 127.0.0.1 (`asrStreamUrl` refuses any other host before this is reached).
 *
 * The text is VoiceStudio's utterance finals, never its end-of-session summary: the summary waits on
 * VoiceStudio's own transcript refinement (4,054 ms measured on this PC). When the local endpointer
 * ends the sentence before the server has committed one, 600 ms of digital silence is sent so the
 * server's own silence gate passes on its next tick, and the answer is awaited for at most
 * ASR_FINAL_WAIT_MS. Anything else (refused, closed, an error, the wait run out) is a failure, and
 * voice.ts gives the same sentence to whisper.
 *
 * No Electron here: Node's own WebSocket (Node 24 in Electron 44) and a seam for tests.
 */

export interface SocketLike {
  binaryType: string;
  send(data: ArrayBufferView | ArrayBuffer | string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
}

export type Connect = (url: string) => SocketLike;

const nodeConnect: Connect = (url) => new WebSocket(url) as unknown as SocketLike;

export interface AsrStreamHandlers {
  /** The recogniser's guess so far, as it changes. */
  onPartial?(text: string): void;
  /** An utterance was committed; the text is every final of this sentence so far, joined. */
  onFinal?(text: string): void;
  /** It will not answer: said once. */
  onFail?(reason: string): void;
}

export type AsrResult = { ok: true; text: string; waitedMs: number } | { ok: false; reason: string };

export interface AsrStream {
  /** One chunk of the sentence, 16 kHz PCM16. Held until the socket opens; dropped after a failure. */
  send(pcm: Uint8Array): void;
  /** The finals so far, joined; '' before the first. */
  text(): string;
  /** The text, now if a final has come, else after padding the stream and waiting at most `waitMs`. */
  finish(waitMs?: number, padMs?: number): Promise<AsrResult>;
  /** Close the socket. The server's summary (and its refinement) is never asked for. */
  close(): void;
  failure(): string | null;
}

export function openAsrStream(url: string, handlers: AsrStreamHandlers = {}, connect: Connect = nodeConnect): AsrStream {
  let socket: SocketLike | null = null;
  let open = false;
  let closed = false;
  let failed: string | null = null;
  const queue: Uint8Array[] = [];
  const finals: string[] = [];
  const waiters = new Set<() => void>();
  const notify = (): void => {
    for (const waiter of [...waiters]) waiter();
  };

  const shut = (): void => {
    closed = true;
    open = false;
    queue.length = 0;
    const s = socket;
    socket = null;
    if (!s) return;
    s.onopen = s.onmessage = s.onerror = null;
    s.onclose = null;
    try { s.close(); } catch { /* already closed */ }
  };

  const fail = (reason: string): void => {
    if (failed || closed) return;
    failed = reason;
    try { handlers.onFail?.(reason); } catch { /* a listener's fault is not the stream's */ }
    shut();
    notify();
  };

  try {
    socket = connect(url);
    socket.binaryType = 'arraybuffer';
  } catch (err) {
    socket = null;
    failed = `could not connect — ${(err as Error)?.message ?? String(err)}`;
    closed = true;
  }

  if (socket) {
    socket.onopen = () => {
      open = true;
      for (const chunk of queue.splice(0)) socket?.send(chunk);
    };
    socket.onmessage = (event) => {
      const message = parseAsrEvent(event.data);
      if (message.type === 'partial') {
        if (message.text) handlers.onPartial?.(message.text);
      } else if (message.type === 'final') {
        // A summary only arrives if the input was ended, which this client never does; taken as one
        // more final all the same, so an older server that only sends summaries still works.
        if (!message.text) return;
        finals.push(message.text);
        try { handlers.onFinal?.(joinFinals(finals)); } catch { /* listener's fault */ }
        notify();
      } else if (message.type === 'error') {
        fail(`${message.code}: ${message.message}`);
      }
    };
    socket.onerror = () => fail('the connection failed (is VoiceStudio running on 127.0.0.1?)');
    socket.onclose = (event) => {
      if (finals.length) {
        closed = true;
        open = false;
        notify();
        return;
      }
      fail(`VoiceStudio closed the stream before a final (code ${event?.code ?? '?'}${event?.reason ? `, ${event.reason}` : ''})`);
    };
  }

  const send = (pcm: Uint8Array): void => {
    if (closed || failed || !pcm?.byteLength) return;
    if (open && socket) socket.send(pcm);
    else queue.push(pcm);
  };

  return {
    send,
    text: () => joinFinals(finals),
    finish(waitMs = ASR_FINAL_WAIT_MS, padMs = ASR_END_PAD_MS) {
      const started = Date.now();
      if (finals.length) return Promise.resolve({ ok: true, text: joinFinals(finals), waitedMs: 0 });
      if (failed) return Promise.resolve({ ok: false, reason: failed });
      if (closed) return Promise.resolve({ ok: false, reason: 'the stream was closed' });
      if (padMs > 0) send(new Uint8Array(Math.round((padMs * ASR_SAMPLE_RATE) / 1000) * 2));
      return new Promise<AsrResult>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const settle = (result: AsrResult): void => {
          waiters.delete(check);
          if (timer) clearTimeout(timer);
          resolve(result);
        };
        const check = (): void => {
          if (finals.length) settle({ ok: true, text: joinFinals(finals), waitedMs: Date.now() - started });
          else if (failed) settle({ ok: false, reason: failed });
          else if (closed) settle({ ok: false, reason: 'the stream closed with nothing' });
        };
        waiters.add(check);
        timer = setTimeout(() => settle({ ok: false, reason: `no final within ${waitMs} ms` }), Math.max(0, waitMs));
      });
    },
    close() {
      shut();
      notify();
    },
    failure: () => failed
  };
}

/**
 * The first recogniser to write something down. At the local end of a sentence VoiceStudio's final
 * and whisper on the same WAV are asked together, and whichever answers with words first answers:
 * measured here, parakeet's final came 200–1,080 ms after the 600 ms local end (its offline handler
 * commits on a 0.8 s tick), whisper in about 70 ms. Resolves the index of the winner; `index: -1`
 * with '' when every one answered with nothing; rejects only when every one failed.
 */
export function firstHeard(attempts: readonly Promise<string>[]): Promise<{ text: string; index: number }> {
  return new Promise((resolve, reject) => {
    let left = attempts.length;
    let heardNothing = false;
    let firstError: unknown = null;
    let done = false;
    if (!left) { resolve({ text: '', index: -1 }); return; }
    const settleOne = (): void => {
      if (done || --left > 0) return;
      done = true;
      if (heardNothing) resolve({ text: '', index: -1 });
      else reject(firstError instanceof Error ? firstError : new Error(String(firstError ?? 'no recogniser answered')));
    };
    attempts.forEach((attempt, index) => {
      attempt.then(
        (text) => {
          if (done) return;
          if (text) {
            done = true;
            resolve({ text, index });
            return;
          }
          heardNothing = true;
          settleOne();
        },
        (err: unknown) => {
          if (firstError === null) firstError = err;
          settleOne();
        }
      );
    });
  });
}

/**
 * Ask VoiceStudio to load the model before the first sentence needs it: connect, wait for its
 * `ready` (or the refusal), close. No audio is sent. A cold parakeet load measured 2.1 s here.
 */
export function warmAsrStream(url: string, timeoutMs = 30_000, connect: Connect = nodeConnect): Promise<{ ok: true; ms: number } | { ok: false; ms: number; error: string }> {
  const started = Date.now();
  return new Promise((resolve) => {
    let socket: SocketLike | null = null;
    let settled = false;
    const settle = (result: { ok: true } | { ok: false; error: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = null;
        socket.onclose = null;
        try { socket.close(); } catch { /* already closed */ }
      }
      resolve({ ...result, ms: Date.now() - started } as { ok: true; ms: number } | { ok: false; ms: number; error: string });
    };
    const timer = setTimeout(() => settle({ ok: false, error: `no answer within ${timeoutMs} ms` }), timeoutMs);
    try {
      socket = connect(url);
    } catch (err) {
      settle({ ok: false, error: `could not connect — ${(err as Error)?.message ?? String(err)}` });
      return;
    }
    socket.onmessage = (event) => {
      const message = parseAsrEvent(event.data);
      if (message.type === 'status' && message.stage === 'ready') settle({ ok: true });
      else if (message.type === 'error') settle({ ok: false, error: `${message.code}: ${message.message}` });
    };
    socket.onerror = () => settle({ ok: false, error: 'the connection failed (is VoiceStudio running on 127.0.0.1?)' });
    socket.onclose = (event) => settle({ ok: false, error: `closed before ready (code ${event?.code ?? '?'})` });
  });
}
