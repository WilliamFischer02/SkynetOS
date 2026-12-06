import { randomUUID } from 'node:crypto';
import {
  LINK_VERSION,
  type JobReport,
  type LinkBeat,
  type LinkDown,
  type LinkHello,
  type LinkJob,
  type LinkJobView,
  type LinkPeerState,
  type LinkUp,
  type MachineFacts
} from '@shared/link.js';

/**
 * The PRIMARY's half of the link (docs/15-LINK.md): what this PC knows about its satellite, and the
 * work it has handed it. No Electron and no sockets here: remote-server.ts hands in the frames a
 * satellite's link connection sent, and `send` writes one back, so the whole of it runs in a test.
 *
 * One satellite at a time is THE satellite: the device whose link connection opened last. A PC with
 * two laptops paired would hand work to whichever linked most recently; the other stays a device.
 *
 * A job is handed over and then WAITED FOR: `runJob` resolves with the satellite's last word on it
 * (`done`, `failed`, `refused`), or with `failed` and the reason when the satellite never accepted,
 * went away, or ran out of time. It never resolves twice and never rejects.
 */

/** A satellite that has not said anything for this long is not linked, whatever its socket says. */
export const LINK_SILENCE_MS = 20_000;
/** How long a satellite has to say it has taken a job. */
export const ACCEPT_MS = 15_000;

export interface LinkHostOptions {
  /** This PC, read fresh (the commit moves). */
  self: () => LinkHello;
  send: (deviceId: string, message: LinkDown) => boolean;
  /** Something a panel or the globe shows has changed. */
  onChange?: () => void;
  now?: () => number;
  log?: (message: string) => void;
  /** Timers, for the tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Pending {
  id: string;
  job: LinkJob;
  deviceId: string;
  accepted: boolean;
  timer: unknown;
  finish: (report: JobReport) => void;
  view: LinkJobView;
}

export interface SatelliteView {
  deviceId: string;
  name: string;
  connected: boolean;
  hello: LinkHello | null;
  beat: LinkBeat | null;
  lastSeenAt: number | null;
}

const KEPT_JOBS = 20;

export function describeJob(job: LinkJob): string {
  return job.kind === 'task'
    ? `task ${job.key}`
    : `tests, shard${job.shards.length === 1 ? '' : 's'} ${job.shards.join(', ')} of ${job.of}`;
}

export class LinkHost {
  private satellite: SatelliteView | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly history: LinkJobView[] = [];
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly opts: LinkHostOptions) {
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** A paired satellite that has never linked this run: it is drawn, offline, from the device list. */
  know(device: { id: string; name: string }): void {
    if (this.satellite) return;
    this.satellite = { deviceId: device.id, name: device.name, connected: false, hello: null, beat: null, lastSeenAt: null };
  }

  /** The device was revoked, or the list no longer holds it. */
  forget(deviceId: string): void {
    if (this.satellite?.deviceId !== deviceId) return;
    this.failAll(deviceId, 'THE LAPTOP WAS UNPAIRED');
    this.satellite = null;
    this.opts.onChange?.();
  }

  onOpen(device: { id: string; name: string }): void {
    if (this.satellite && this.satellite.deviceId !== device.id) this.failAll(this.satellite.deviceId, 'ANOTHER MACHINE LINKED IN ITS PLACE');
    const same = this.satellite?.deviceId === device.id ? this.satellite : null;
    this.satellite = { deviceId: device.id, name: device.name, connected: true, hello: same?.hello ?? null, beat: null, lastSeenAt: this.now() };
    this.opts.send(device.id, { k: 'welcome', hello: this.opts.self() });
    this.opts.log?.(`[link] "${device.name}" linked`);
    this.opts.onChange?.();
  }

  onUp(device: { id: string }, message: LinkUp): void {
    const sat = this.satellite;
    if (!sat || sat.deviceId !== device.id || !sat.connected) return;
    sat.lastSeenAt = this.now();
    if (message.k === 'hello') {
      sat.hello = message.hello;
      sat.name = message.hello.name;
      this.opts.onChange?.();
      return;
    }
    if (message.k === 'beat') {
      sat.beat = message.beat;
      this.opts.onChange?.();
      return;
    }
    const p = this.pending.get(message.report.id);
    if (!p || p.deviceId !== device.id) return;
    if (message.report.state === 'accepted') {
      if (p.accepted) return;
      p.accepted = true;
      this.clearTimer(p.timer);
      p.timer = this.setTimer(() => this.settle(p.id, { id: p.id, state: 'failed', message: 'THE LAPTOP TOOK THE JOB AND NEVER REPORTED BACK' }), jobTimeoutMs(p.job));
      return;
    }
    this.settle(p.id, message.report);
  }

  onClose(device: { id: string }): void {
    const sat = this.satellite;
    if (!sat || sat.deviceId !== device.id) return;
    sat.connected = false;
    sat.beat = null;
    this.failAll(device.id, 'THE LINK TO THE LAPTOP DROPPED');
    this.opts.log?.(`[link] "${sat.name}" unlinked`);
    this.opts.onChange?.();
  }

  /** Is the satellite linked NOW: its connection is open, it has said who it is, and it is not silent. */
  linked(): boolean {
    const sat = this.satellite;
    return !!sat && sat.connected && sat.hello !== null && sat.hello.v === LINK_VERSION && this.now() - (sat.lastSeenAt ?? 0) < LINK_SILENCE_MS;
  }

  peerState(): LinkPeerState | null {
    const sat = this.satellite;
    if (!sat) return null;
    if (this.linked()) return 'linked';
    return sat.connected ? 'linking' : 'offline';
  }

  view(): SatelliteView | null {
    return this.satellite ? { ...this.satellite } : null;
  }

  /**
   * The satellite as placement sees it. `able`: it takes this kind of job, and, for a test run, it
   * is at `commit` with a clean tree (a cut test run must be one tree's).
   */
  facts(kind: LinkJob['kind'], commit?: string): MachineFacts {
    const sat = this.satellite;
    const up = this.linked();
    const hello = sat?.hello ?? null;
    const beat = sat?.beat ?? null;
    let able = up && !!hello && hello.caps.includes(kind);
    if (able && kind === 'tests') able = !!commit && hello!.commit === commit && !hello!.dirty;
    return {
      up, able,
      cores: hello?.cores ?? 1,
      cpu: beat?.cpu ?? null,
      memFree: beat?.memFree ?? null,
      busy: (beat?.busy ?? 0) + this.running(),
      onBattery: beat?.onBattery ?? null
    };
  }

  /** Jobs handed over and not yet answered. */
  running(): number {
    return this.pending.size;
  }

  jobs(): LinkJobView[] {
    return [...this.history];
  }

  /** Hand one job to the satellite and wait for its last word. Never rejects. */
  runJob(job: LinkJob): Promise<JobReport> {
    const sat = this.satellite;
    const id = randomUUID();
    if (!sat || !this.linked()) return Promise.resolve({ id, state: 'failed', message: 'THE LAPTOP IS NOT LINKED' });
    return new Promise<JobReport>((resolve) => {
      const view: LinkJobView = { id, kind: job.kind, what: describeJob(job), on: 'satellite', state: 'running', message: '', at: this.now() };
      const p: Pending = {
        id, job, deviceId: sat.deviceId, accepted: false, finish: resolve, view,
        timer: this.setTimer(() => this.settle(id, { id, state: 'failed', message: 'THE LAPTOP DID NOT TAKE THE JOB' }), ACCEPT_MS)
      };
      this.pending.set(id, p);
      this.history.unshift(view);
      this.history.length = Math.min(this.history.length, KEPT_JOBS);
      if (!this.opts.send(sat.deviceId, { k: 'job', id, job })) {
        this.settle(id, { id, state: 'failed', message: 'THE LAPTOP IS NOT LINKED' });
        return;
      }
      this.opts.log?.(`[link] handed to the laptop: ${view.what}`);
      this.opts.onChange?.();
    });
  }

  /** A beat for the satellite, so the laptop can draw the PC's load. */
  beat(beat: LinkBeat): void {
    const sat = this.satellite;
    if (sat?.connected) this.opts.send(sat.deviceId, { k: 'beat', beat });
  }

  private settle(id: string, report: JobReport): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    this.clearTimer(p.timer);
    p.view.state = report.state;
    p.view.message = report.message;
    this.opts.log?.(`[link] ${p.view.what}: ${report.state}${report.message ? ` — ${report.message}` : ''}`);
    p.finish(report);
    this.opts.onChange?.();
  }

  private failAll(deviceId: string, why: string): void {
    for (const p of [...this.pending.values()]) {
      if (p.deviceId === deviceId) this.settle(p.id, { id: p.id, state: 'failed', message: why });
    }
  }
}

/** How long an accepted job has. A task's run is a session STARTED, which is quick; a test run is minutes. */
export function jobTimeoutMs(job: LinkJob): number {
  return job.kind === 'tests' ? 20 * 60_000 : 3 * 60_000;
}
