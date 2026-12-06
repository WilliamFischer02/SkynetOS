import {
  JOB_KINDS,
  LINK_VERSION,
  linkAddress,
  parseLinkDown,
  type JobReport,
  type LinkBeat,
  type LinkHello,
  type LinkJob,
  type LinkJobView,
  type LinkPeerState,
  type LinkUp,
  type PeerReach
} from '@shared/link.js';
import { describeJob } from './link-host.js';

/**
 * The SATELLITE's half of the link (docs/15-LINK.md): the laptop's main process dialling the PC.
 *
 * It is a paired device like a phone (docs/08): a one-time code from the PC's REMOTE panel is
 * traded once, at `POST /pair`, for a device token, and after that this keeps one WebSocket open to
 * `wss://<pc>.<tailnet>.ts.net/ws`. Nothing listens on the laptop. What it does on that socket:
 *
 *   - says who it is (`hello`) and how loaded it is (`beat`, every few seconds);
 *   - takes the jobs the PC hands it, runs each through `runJob` (this machine's OWN copy of that
 *     work), and reports the outcome;
 *   - knows, for the scheduler, whether the PC is linked, merely up, or away (`reach`).
 *
 * No Electron here. The socket and `fetch` are handed in, so the tests run it against the real
 * server on loopback (test/link-wire.test.ts).
 *
 * A REFUSED TOKEN IS NEVER RETRIED. The PC counts bad tokens toward the lockout that turns its
 * remote off for every device (docs/07 "Wrong guesses turn it off"); a satellite that kept dialling
 * with a revoked token would lock William's phone out too. Refused, it forgets the token and waits
 * to be paired again.
 */

/** The little of a WebSocket this needs: the browser's shape, which Node's own has too. */
export interface LinkSocket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string, origin: string) => LinkSocket;

/**
 * Node's own WebSocket (Node 22 and later, so Electron's main process too). The server holds every
 * upgrade to "Origin matches Host" (docs/08), and a program, unlike a page, has to say its Origin
 * itself: the address it dials.
 */
export const nodeSocket: SocketFactory = (url, origin) => {
  const Ctor = (globalThis as unknown as { WebSocket: new (url: string, init: { headers: Record<string, string> }) => LinkSocket }).WebSocket;
  return new Ctor(url, { headers: { Origin: origin } });
};

export interface LinkClientOptions {
  /** The primary's address from settings (`https://<pc>.<tailnet>.ts.net`), read at each dial. */
  primaryUrl: () => string;
  /** This device's token. Kept by the caller (encrypted at rest); never logged. */
  token: { read(): string | null; write(token: string | null): void };
  self: () => LinkHello;
  beat: () => LinkBeat;
  /** Run one job HERE. Resolves with `done` or `failed`; a rejection is reported as `failed`. */
  runJob: (id: string, job: LinkJob) => Promise<Omit<JobReport, 'id'>>;
  onChange?: () => void;
  log?: (message: string) => void;
  socket?: SocketFactory;
  fetch?: typeof fetch;
  now?: () => number;
  /** Milliseconds between beats. */
  beatMs?: number;
}

const SILENCE_MS = 20_000;
const PROBE_MS = 60_000;
const MAX_RETRY_MS = 30_000;
const KEPT_JOBS = 20;

export class LinkClient {
  state: LinkPeerState = 'unpaired';
  /** Why it is not linked, in words, when it is not. */
  note = '';
  peerHello: LinkHello | null = null;
  peerBeat: LinkBeat | null = null;
  lastHeardAt: number | null = null;

  private ws: LinkSocket | null = null;
  private running = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private beatTimer: ReturnType<typeof setInterval> | null = null;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  /** Null until the first look: nobody has asked the PC yet. */
  private primaryUp: boolean | null = null;
  private readonly active = new Set<string>();
  private readonly history: LinkJobView[] = [];
  private readonly now: () => number;
  private readonly socket: SocketFactory;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly opts: LinkClientOptions) {
    this.now = opts.now ?? Date.now;
    this.socket = opts.socket ?? nodeSocket;
    this.fetchFn = opts.fetch ?? ((...args) => fetch(...args));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.beatTimer = setInterval(() => this.onBeat(), this.opts.beatMs ?? 5000);
    this.probeTimer = setInterval(() => { if (this.state !== 'linked' && this.state !== 'old') void this.probe(); }, PROBE_MS);
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.beatTimer) clearInterval(this.beatTimer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.retryTimer = this.beatTimer = this.probeTimer = null;
    this.drop();
  }

  /** Jobs running here for the PC. */
  busy(): number {
    return this.active.size;
  }

  jobs(): LinkJobView[] {
    return [...this.history];
  }

  /**
   * The PC, for the scheduler (packages/shared/link.ts `scheduleGate`). Linked: the PC keeps the
   * clock. Up but not linked to this laptop (not paired, refused, or a PC older than the link):
   * `reachable`, the PC is running its own tasks. `away`: it cannot be reached. Before the first
   * look has come back the answer is `reachable`: a task is never fired on a guess that the PC is off.
   */
  reach(): PeerReach {
    if (this.state === 'linked') return 'linked';
    if (this.state === 'old') return 'reachable';
    return this.primaryUp === false ? 'away' : 'reachable';
  }

  /** Trade a one-time code from the PC's REMOTE panel for this laptop's token, as a satellite. */
  async pair(code: string, name: string): Promise<{ ok: boolean; error?: string }> {
    const address = linkAddress(this.opts.primaryUrl());
    if (!address) return { ok: false, error: 'SET THE PC\'S ADDRESS FIRST — https://<pc>.<tailnet>.ts.net' };
    try {
      const res = await this.fetchFn(address.pair, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: address.origin },
        body: JSON.stringify({ code, name, kind: 'satellite' }),
        signal: AbortSignal.timeout(10_000)
      });
      const body = await res.json() as { ok?: boolean; token?: string; error?: string; device?: { kind?: string } };
      if (!body.ok || typeof body.token !== 'string') return { ok: false, error: body.error ?? `PAIRING FAILED (${res.status})` };
      this.opts.token.write(body.token);
      this.primaryUp = true;
      this.retry = 0;
      if (this.running) { this.drop(); this.connect(); }
      // A PC from before the link pairs this laptop as a plain device: the link will come up `old`.
      return body.device?.kind === 'satellite'
        ? { ok: true }
        : { ok: true, error: 'PAIRED, BUT THE PC\'S SKYNETOS IS OLDER THAN THE LINK — update it, then pair again to share work' };
    } catch (err) {
      return { ok: false, error: `CANNOT REACH THE PC — ${(err as Error).message}` };
    }
  }

  /** Forget the pairing on this side. (The PC's REMOTE panel revokes it on that side.) */
  unpair(): void {
    this.opts.token.write(null);
    this.drop();
    this.set('unpaired', 'NOT PAIRED WITH THE PC');
  }

  /** This machine changed in a way the PC plans by (its commit, its uncommitted work): say so again. A no-op unless linked. */
  rehello(): void {
    if (this.state === 'linked') this.send({ k: 'hello', hello: this.opts.self() });
  }

  /** The address or the role changed: start again from what settings say now. */
  redial(): void {
    this.retry = 0;
    this.drop();
    if (this.running) this.connect();
  }

  private set(state: LinkPeerState, note = ''): void {
    const changed = state !== this.state || note !== this.note;
    this.state = state;
    this.note = note;
    if (state !== 'linked') { this.peerBeat = null; }
    if (changed) this.opts.onChange?.();
  }

  private drop(): void {
    const old = this.ws;
    this.ws = null;
    if (!old) return;
    old.onopen = null; old.onmessage = null; old.onclose = null; old.onerror = null;
    try { old.close(); } catch { /* already gone */ }
  }

  private connect(): void {
    if (!this.running) return;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    const address = linkAddress(this.opts.primaryUrl());
    if (!address) { this.set('unpaired', 'NO ADDRESS FOR THE PC IN SETTINGS'); return; }
    const token = this.opts.token.read();
    if (!token) { this.set('unpaired', 'NOT PAIRED WITH THE PC'); void this.probe(); return; }
    this.set('linking');
    let ws: LinkSocket;
    try { ws = this.socket(address.ws, address.origin); } catch (err) { this.lost(`CANNOT DIAL THE PC — ${(err as Error).message}`); return; }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token, link: LINK_VERSION }));
    ws.onmessage = (event) => { if (this.ws === ws) this.onMessage(String(event.data)); };
    ws.onclose = (event) => { if (this.ws === ws) this.onClose(event.code); };
    ws.onerror = () => { /* a close follows; that is where it is handled */ };
    // A socket that never opens (the PC asleep, Tailscale off) can hang for a minute.
    setTimeout(() => { if (this.ws === ws && this.state === 'linking') { this.drop(); this.lost('THE PC DID NOT ANSWER'); } }, 10_000);
  }

  private lost(note: string): void {
    this.ws = null;
    for (const id of this.active) this.opts.log?.(`[link] the link dropped while job ${id} was running; it finishes here unreported`);
    this.set('offline', note);
    void this.probe();
    if (!this.running) return;
    const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private onClose(code: number): void {
    this.ws = null;
    if (code === 4403 || this.state === 'refused') { this.refused(); return; }
    this.lost('THE LINK TO THE PC DROPPED');
  }

  private refused(): void {
    this.opts.token.write(null);
    this.drop();
    this.primaryUp = true;
    this.set('refused', 'THE PC REFUSED THIS LAPTOP — it was unpaired there. Pair again');
  }

  private send(message: LinkUp): void {
    try { this.ws?.send(JSON.stringify({ t: 'link', m: message })); } catch { /* the close handler takes it from here */ }
  }

  private onMessage(raw: string): void {
    let message: { t?: unknown; ok?: unknown; link?: unknown; m?: unknown; error?: unknown };
    try { message = JSON.parse(raw) as typeof message; } catch { return; }
    if (!message || typeof message !== 'object') return;
    this.lastHeardAt = this.now();
    this.primaryUp = true;
    if (message.t === 'auth') {
      if (message.ok !== true) { this.refused(); return; }
      this.retry = 0;
      if (message.link === LINK_VERSION) {
        this.set('linked');
        this.send({ k: 'hello', hello: this.opts.self() });
        this.send({ k: 'beat', beat: this.opts.beat() });
        this.opts.log?.('[link] linked to the PC');
      } else {
        this.peerHello = null;
        this.set('old', 'THE PC\'S SKYNETOS IS OLDER THAN THE LINK, OR THIS LAPTOP PAIRED BEFORE IT WAS UPDATED — remote control works; to share work, update the PC and pair again');
      }
      return;
    }
    if (message.t !== 'link' || this.state !== 'linked') return;
    const down = parseLinkDown(message.m);
    if (!down) return;
    if (down.k === 'welcome') { this.peerHello = down.hello; this.opts.onChange?.(); return; }
    if (down.k === 'beat') { this.peerBeat = down.beat; this.opts.onChange?.(); return; }
    if (down.k === 'job') { this.take(down.id, down.job); return; }
    // `cancel`: a job here runs to its end (a session started is started); nothing to undo.
  }

  private take(id: string, job: LinkJob): void {
    if (this.active.has(id)) return;
    if (!(JOB_KINDS as readonly string[]).includes(job.kind) || !this.opts.self().caps.includes(job.kind)) {
      this.send({ k: 'report', report: { id, state: 'refused', message: `THIS LAPTOP DOES NOT TAKE ${job.kind.toUpperCase()} JOBS` } });
      return;
    }
    const view: LinkJobView = { id, kind: job.kind, what: describeJob(job), on: 'satellite', state: 'running', message: '', at: this.now() };
    this.history.unshift(view);
    this.history.length = Math.min(this.history.length, KEPT_JOBS);
    this.active.add(id);
    this.send({ k: 'report', report: { id, state: 'accepted', message: '' } });
    this.opts.log?.(`[link] from the PC: ${view.what}`);
    this.opts.onChange?.();
    const settle = (report: Omit<JobReport, 'id'>): void => {
      this.active.delete(id);
      view.state = report.state;
      view.message = report.message;
      this.opts.log?.(`[link] ${view.what}: ${report.state}${report.message ? ` — ${report.message}` : ''}`);
      this.send({ k: 'report', report: { ...report, id } });
      this.opts.onChange?.();
    };
    new Promise<Omit<JobReport, 'id'>>((resolve) => { resolve(this.opts.runJob(id, job)); })
      .then(settle, (err: unknown) => settle({ state: 'failed', message: (err as Error)?.message ?? String(err) }));
  }

  private onBeat(): void {
    if (this.state !== 'linked' && this.state !== 'old') return;
    const heard = this.lastHeardAt ?? 0;
    if (this.now() - heard > SILENCE_MS) { this.drop(); this.lost('THE PC WENT SILENT'); return; }
    if (this.state === 'linked') this.send({ k: 'beat', beat: this.opts.beat() });
    // A plain ping as well: the PC answers `pong`, which is how silence is told from quiet (an old PC sends nothing else).
    try { this.ws?.send(JSON.stringify({ t: 'ping' })); } catch { /* the close handler takes it from here */ }
  }

  /** Is the PC's SkynetOS answering at all? Asked only while not linked. */
  private async probe(): Promise<void> {
    const address = linkAddress(this.opts.primaryUrl());
    if (!address) { this.primaryUp = false; return; }
    let up = false;
    try {
      const res = await this.fetchFn(`${address.origin}/`, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
      up = res.status === 200;
    } catch { up = false; }
    if (up !== this.primaryUp) { this.primaryUp = up; this.opts.onChange?.(); }
  }
}
