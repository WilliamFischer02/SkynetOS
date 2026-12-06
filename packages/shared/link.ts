/**
 * The link: two machines, one SkynetOS. docs/15-LINK.md.
 *
 * William, 2026-12-05: "runs SkynetOS remotely on my PC and the version running on my laptop simply
 * remotely controls the PC SkynetOS and runs its tasks on that device ... Both devices' processing
 * power can also be utilized, I want skynet to automatically load certain tasks onto the laptop and
 * others onto the PC ... My laptop SkynetOS should be aware that it is the moon."
 *
 * The PC is the PRIMARY (the globe). The laptop is the SATELLITE (the moon). The satellite pairs
 * with the primary exactly as a phone does (docs/08: a one-time code, a device token, over
 * `tailscale serve`), and then keeps ONE more connection than a phone: its main process's own, on
 * the same socket path, carrying the frames below beside the phone's calls. Nothing new listens
 * anywhere: the satellite dials out, the primary still answers only on 127.0.0.1.
 *
 * Everything here is pure: the roles, the frames and their parsers, where a piece of work goes
 * (`placeWork`), whose clock fires a scheduled task (`scheduleGate`), how a test run is cut between
 * two machines (`splitShards`), and what the JARVIS window is told to draw (`LinkView`).
 *
 * WHAT CROSSES THE LINK IS NEVER A COMMAND LINE. A job names a KIND from a closed list and the
 * few fields that kind takes (a task's key, shard numbers, a commit id). The machine that receives
 * it runs its OWN copy of that work, from its own checkout and its own board, under its own rules.
 */

import type { BoardNode } from './types.js';

export const LINK_VERSION = 1;

/* ────────────────────────── roles ────────────────────────── */

/**
 * `solo`: one machine, as SkynetOS always was. `primary`: the globe; a satellite is paired with it.
 * `satellite`: the moon; it remote-controls the primary and takes the work the primary hands it.
 */
export type LinkRole = 'solo' | 'primary' | 'satellite';

/** What settings.json holds, per machine. The primary needs no setting: it is primary because a satellite paired. */
export interface LinkSettings {
  /** `satellite` on the laptop. Anything else is `solo`. */
  role: 'solo' | 'satellite';
  /** The primary's address as `tailscale serve` publishes it: `https://<pc>.<tailnet>.ts.net`. */
  primaryUrl: string;
  /** Keep this machine's WSL self-hosted runner awake while SkynetOS is open, so CI is shared. */
  wslRunner: boolean;
}

export const LINK_DEFAULTS: LinkSettings = { role: 'solo', primaryUrl: '', wslRunner: false };

export function normaliseLinkSettings(raw: unknown): LinkSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const url = typeof r['primaryUrl'] === 'string' ? (linkAddress(r['primaryUrl'])?.origin ?? '') : '';
  return {
    // A satellite with nowhere to dial is not one: it would open on a blank window.
    role: r['role'] === 'satellite' && url ? 'satellite' : 'solo',
    primaryUrl: url,
    wslRunner: r['wslRunner'] === true
  };
}

/** The page the laptop's PC window shows while the PC cannot be reached: a local note, built by main, carrying nothing from the network. */
export const LINK_AWAY_PREFIX = 'data:text/html;charset=utf-8,';

/**
 * May the laptop's window onto the PC ask for this URL? The PC's own address and nothing else: the
 * same host, over the secure scheme the address was given in (and its socket), with no credentials
 * in it. Every other request that window's session makes is cancelled (services/satellite-window.ts).
 */
export function linkPageMayLoad(url: string, primaryUrl: string): boolean {
  if (typeof url !== 'string') return false;
  if (url.startsWith(LINK_AWAY_PREFIX)) return true;
  const a = linkAddress(primaryUrl);
  if (!a) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  const secure = a.origin.startsWith('https://');
  const scheme = u.protocol === (secure ? 'https:' : 'http:') || u.protocol === (secure ? 'wss:' : 'ws:');
  return scheme && u.host.toLowerCase() === a.host;
}

/** This machine's role in effect: the setting, or `primary` once a satellite has paired with it. */
export function effectiveRole(settings: Pick<LinkSettings, 'role'>, satellitePaired: boolean): LinkRole {
  if (settings.role === 'satellite') return 'satellite';
  return satellitePaired ? 'primary' : 'solo';
}

/**
 * Where a satellite dials. Only what docs/08 already serves: `https://*.ts.net` (the tailnet, with
 * Tailscale's own certificate), or plain http on loopback (the tests, and a second copy on this PC).
 * Anything else is null: the link never carries a device token to an address outside those two.
 */
export function linkAddress(input: string): { origin: string; host: string; ws: string; pair: string } | null {
  let url: URL;
  try { url = new URL(String(input).trim()); } catch { return null; }
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  const loopback = host === '127.0.0.1' || host === 'localhost';
  const tailnet = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(host);
  if (url.protocol === 'https:' && tailnet && (url.port === '' || url.port === '443')) {
    return { origin: `https://${host}`, host, ws: `wss://${host}/ws`, pair: `https://${host}/pair` };
  }
  if (url.protocol === 'http:' && loopback && url.port !== '') {
    const at = `${host}:${url.port}`;
    return { origin: `http://${at}`, host: at, ws: `ws://${at}/ws`, pair: `http://${at}/pair` };
  }
  return null;
}

/* ────────────────────────── what one machine says about itself ────────────────────────── */

export const JOB_KINDS = ['task', 'tests'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** Sent once, when the link comes up. Facts a machine reads off itself; nothing it is asked to believe. */
export interface LinkHello {
  v: number;
  /** The machine's own name (`os.hostname()`), for the label on the globe and the panel. */
  name: string;
  /** Logical processors. */
  cores: number;
  memGb: number;
  /** The checkout's HEAD, or '' when this copy runs with no checkout (an installed copy). */
  commit: string;
  /** The checkout has uncommitted changes: a test run cut across two machines would test two trees. */
  dirty: boolean;
  /** package.json's version. */
  version: string;
  /** The job kinds this machine will take. */
  caps: JobKind[];
}

/** A self-hosted runner as its own machine sees it. `none`: there is no runner here. */
export type RunnerState = 'none' | 'asleep' | 'idle' | 'busy' | 'unknown';

/** Sent every few seconds while linked. */
export interface LinkBeat {
  /** 0..1 over the last interval, or null when it could not be read. */
  cpu: number | null;
  /** Free memory as a fraction of all of it. */
  memFree: number | null;
  /** Work this machine is doing now: agent sessions running plus link jobs. */
  busy: number;
  /** On battery, when the machine can tell. A laptop on battery is not handed heavy work. */
  onBattery: boolean | null;
  runner: RunnerState;
}

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max ? v : null;
}

function unit(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
}

function count(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}

export function parseHello(raw: unknown): LinkHello | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = str(r['name'], 64);
  const commit = str(r['commit'], 64);
  const version = str(r['version'], 32);
  const cores = count(r['cores'], 1024);
  if (r['v'] !== LINK_VERSION || name === null || commit === null || version === null || cores === null || cores < 1) return null;
  if (commit !== '' && !/^[0-9a-f]{7,64}$/.test(commit)) return null;
  const memGb = typeof r['memGb'] === 'number' && Number.isFinite(r['memGb']) && r['memGb'] >= 0 ? Math.min(r['memGb'], 65536) : 0;
  const caps = Array.isArray(r['caps']) ? JOB_KINDS.filter((k) => (r['caps'] as unknown[]).includes(k)) : [];
  // The name is drawn on the globe and written in a panel: letters, digits and a few marks, nothing else.
  const tidy = name.replace(/[^\w .'-]/g, '').trim().slice(0, 40) || 'machine';
  return { v: LINK_VERSION, name: tidy, cores, memGb, commit, dirty: r['dirty'] === true, version, caps };
}

const RUNNER_STATES: readonly RunnerState[] = ['none', 'asleep', 'idle', 'busy', 'unknown'];

export function parseBeat(raw: unknown): LinkBeat | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const busy = count(r['busy'], 10_000);
  if (busy === null) return null;
  const runner = RUNNER_STATES.includes(r['runner'] as RunnerState) ? (r['runner'] as RunnerState) : 'unknown';
  return {
    cpu: unit(r['cpu']), memFree: unit(r['memFree']), busy,
    onBattery: typeof r['onBattery'] === 'boolean' ? r['onBattery'] : null, runner
  };
}

/* ────────────────────────── jobs ────────────────────────── */

export type RunMode = 'on-time' | 'catch-up' | 'manual';

/**
 * Work one machine hands the other. The whole list:
 *
 *   - `task`: run the scheduled task with this key (`<boardId>.<nodeId>`) from YOUR OWN board, the
 *     way your own scheduler would. No prompt, brief or path crosses: the receiver reads its own.
 *   - `tests`: run these shards of the repo's test suite in YOUR OWN checkout, which must be at
 *     `commit` with nothing uncommitted, or the two halves would be halves of different trees.
 */
export type LinkJob =
  | { kind: 'task'; key: string; mode: RunMode; slot: string | null }
  | { kind: 'tests'; shards: number[]; of: number; commit: string };

export type JobState = 'accepted' | 'refused' | 'done' | 'failed';

export interface JobReport {
  id: string;
  state: JobState;
  /** One sentence, in the scheduler's voice: what happened, or why not. */
  message: string;
  /** `tests` only, when it ran. */
  tests?: TestTally;
}

export interface TestTally { files: number; passed: number; failed: number; skipped: number; ms: number }

const KEY = /^[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_.-]{1,96}$/;
const JOB_ID = /^[A-Za-z0-9-]{8,64}$/;

export function parseJob(raw: unknown): LinkJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['kind'] === 'task') {
    const key = str(r['key'], 200);
    const mode = r['mode'];
    const slot = r['slot'] === null ? null : str(r['slot'], 64);
    if (!key || !KEY.test(key)) return null;
    if (mode !== 'on-time' && mode !== 'catch-up' && mode !== 'manual') return null;
    if (r['slot'] !== null && slot === null) return null;
    return { kind: 'task', key, mode, slot };
  }
  if (r['kind'] === 'tests') {
    const of = count(r['of'], MAX_SHARDS);
    const commit = str(r['commit'], 64);
    if (!of || !commit || !/^[0-9a-f]{7,64}$/.test(commit) || !Array.isArray(r['shards'])) return null;
    const shards = r['shards'] as unknown[];
    if (shards.length < 1 || shards.length > of) return null;
    const seen = new Set<number>();
    for (const s of shards) {
      if (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > of || seen.has(s)) return null;
      seen.add(s);
    }
    return { kind: 'tests', shards: [...seen].sort((a, b) => a - b), of, commit };
  }
  return null;
}

function parseTally(raw: unknown): TestTally | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const n = (k: string): number => (typeof r[k] === 'number' && Number.isFinite(r[k]) && (r[k] as number) >= 0 ? Math.floor(r[k] as number) : 0);
  return { files: n('files'), passed: n('passed'), failed: n('failed'), skipped: n('skipped'), ms: n('ms') };
}

export function parseReport(raw: unknown): JobReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r['id'], 64);
  const state = r['state'];
  if (!id || !JOB_ID.test(id)) return null;
  if (state !== 'accepted' && state !== 'refused' && state !== 'done' && state !== 'failed') return null;
  const message = (str(r['message'], 4000) ?? '').slice(0, 600);
  const tests = parseTally(r['tests']);
  return { id, state, message, ...(tests ? { tests } : {}) };
}

/* ────────────────────────── the frames ────────────────────────── */

/** Satellite → primary, inside `{ t: 'link', m }` on the docs/08 socket. */
export type LinkUp =
  | { k: 'hello'; hello: LinkHello }
  | { k: 'beat'; beat: LinkBeat }
  | { k: 'report'; report: JobReport };

/** Primary → satellite. */
export type LinkDown =
  | { k: 'welcome'; hello: LinkHello }
  | { k: 'beat'; beat: LinkBeat }
  | { k: 'job'; id: string; job: LinkJob }
  | { k: 'cancel'; id: string };

export function parseLinkUp(raw: unknown): LinkUp | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['k'] === 'hello') { const hello = parseHello(r['hello']); return hello ? { k: 'hello', hello } : null; }
  if (r['k'] === 'beat') { const beat = parseBeat(r['beat']); return beat ? { k: 'beat', beat } : null; }
  if (r['k'] === 'report') { const report = parseReport(r['report']); return report ? { k: 'report', report } : null; }
  return null;
}

export function parseLinkDown(raw: unknown): LinkDown | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['k'] === 'welcome') { const hello = parseHello(r['hello']); return hello ? { k: 'welcome', hello } : null; }
  if (r['k'] === 'beat') { const beat = parseBeat(r['beat']); return beat ? { k: 'beat', beat } : null; }
  if (r['k'] === 'job') {
    const id = str(r['id'], 64);
    const job = parseJob(r['job']);
    return id && JOB_ID.test(id) && job ? { k: 'job', id, job } : null;
  }
  if (r['k'] === 'cancel') { const id = str(r['id'], 64); return id && JOB_ID.test(id) ? { k: 'cancel', id } : null; }
  return null;
}

/* ────────────────────────── where work goes ────────────────────────── */

/** A scheduled task's `machine` field. Absent is `primary`: a task belongs to the PC until someone says otherwise. */
export type TaskMachine = 'primary' | 'satellite' | 'auto';

export const TASK_MACHINES: readonly TaskMachine[] = ['primary', 'satellite', 'auto'];

export function taskMachine(node: Pick<BoardNode, 'machine'> | { machine?: unknown }): TaskMachine {
  const m = (node as { machine?: unknown }).machine;
  return m === 'satellite' || m === 'auto' ? m : 'primary';
}

/** One machine as placement sees it. `up` false: not linked, so nothing can be handed to it. */
export interface MachineFacts {
  up: boolean;
  cores: number;
  cpu: number | null;
  memFree: number | null;
  busy: number;
  onBattery: boolean | null;
  /** This machine can do the work at all: the task's target resolves there, the commit matches. */
  able: boolean;
}

export type Where = 'primary' | 'satellite';

export interface Placement {
  /** Null: it runs nowhere now, and `reason` says why. Never moved silently off a pin. */
  on: Where | null;
  reason: string;
}

/** Above this the machine is "busy": new work prefers the other one. */
export const BUSY_CPU = 0.8;
/** Below this much free memory a machine is not handed anything new. */
export const LOW_MEM = 0.1;

/**
 * How much room a machine has for one more piece of work, 0 and up: its processors, less the share
 * in use, less one for each thing it is already doing. An unread CPU counts as half used.
 */
export function headroom(m: Pick<MachineFacts, 'cores' | 'cpu' | 'busy'>): number {
  const free = m.cores * (1 - (m.cpu ?? 0.5));
  return Math.max(0, free - m.busy);
}

/**
 * Where one piece of work goes. First rule that applies wins:
 *
 *   1. A PIN is kept. Pinned to a machine that is not there, or cannot do it: it waits, and says so.
 *   2. Only one machine CAN do it (the other is not linked, or lacks what the work needs): that one.
 *      Neither: it waits.
 *   3. `auto`, both able: the satellite takes it only when it is on mains power, has memory to
 *      spare, and has clearly more room than the primary (the primary keeps ties: William's
 *      console, his vault and his agents are there). Otherwise the primary.
 */
export function placeWork(machine: TaskMachine, primary: MachineFacts, satellite: MachineFacts): Placement {
  const can = (m: MachineFacts): boolean => m.up && m.able;
  if (machine === 'primary') {
    return can(primary) ? { on: 'primary', reason: 'pinned to the PC' } : { on: null, reason: 'PINNED TO THE PC, WHICH CANNOT RUN IT NOW' };
  }
  if (machine === 'satellite') {
    if (!satellite.up) return { on: null, reason: 'PINNED TO THE LAPTOP, WHICH IS NOT LINKED' };
    return satellite.able ? { on: 'satellite', reason: 'pinned to the laptop' } : { on: null, reason: 'PINNED TO THE LAPTOP, WHICH CANNOT RUN IT NOW' };
  }
  const p = can(primary);
  const s = can(satellite);
  if (!p && !s) return { on: null, reason: 'NEITHER MACHINE CAN RUN IT NOW' };
  if (!s) return { on: 'primary', reason: satellite.up ? 'the laptop cannot run it' : 'the laptop is not linked' };
  if (!p) return { on: 'satellite', reason: 'the PC cannot run it' };
  if (satellite.onBattery === true) return { on: 'primary', reason: 'the laptop is on battery' };
  if ((satellite.memFree ?? 1) < LOW_MEM) return { on: 'primary', reason: 'the laptop is short of memory' };
  const pr = headroom(primary);
  const sr = headroom(satellite);
  const primaryBusy = (primary.cpu ?? 0) >= BUSY_CPU || (primary.memFree ?? 1) < LOW_MEM;
  // Clearly more room: a quarter more, and at least one processor's worth. Or the PC is saturated and the laptop is not.
  if (sr >= 1 && (sr > pr * 1.25 + 1 || (primaryBusy && (satellite.cpu ?? 0.5) < BUSY_CPU))) {
    return { on: 'satellite', reason: primaryBusy ? 'the PC is busy and the laptop has room' : 'the laptop has more room' };
  }
  return { on: 'primary', reason: 'the PC has room' };
}

/* ────────────────────────── whose clock fires a task ────────────────────────── */

/**
 * What a machine knows about the other one when its scheduler ticks.
 *   - `none`: no other machine has ever paired (a solo machine).
 *   - `linked`: the link is up.
 *   - `reachable` (a satellite only): the primary's SkynetOS answers, but this laptop is not linked
 *     to it (not paired yet, or refused). The PC is running its own tasks.
 *   - `away`: the other machine cannot be reached at all.
 */
export type PeerReach = 'none' | 'linked' | 'reachable' | 'away';

export type Gate =
  | { fire: 'here'; reason: string }
  /** The primary only: hand it to the satellite as a `task` job. */
  | { fire: 'peer'; reason: string }
  | { fire: 'no'; reason: string; quiet: boolean };

/**
 * Whether THIS machine's scheduler runs a due task, hands it over, or leaves it. The rule that stops
 * a task firing twice when SkynetOS is open on both machines (the 2026-10-29 landmine): while linked
 * there is ONE clock, the primary's, and the satellite's scheduler fires nothing by itself.
 *
 * `place` is asked only for an `auto` task on a linked primary.
 */
export function scheduleGate(role: LinkRole, reach: PeerReach, machine: TaskMachine, place: () => Placement): Gate {
  if (role === 'solo') {
    return machine === 'satellite'
      ? { fire: 'no', reason: 'PINNED TO THE LAPTOP, AND NO LAPTOP IS PAIRED WITH THIS MACHINE', quiet: false }
      : { fire: 'here', reason: 'the only machine' };
  }
  if (role === 'primary') {
    if (machine === 'primary') return { fire: 'here', reason: 'the PC\'s task' };
    if (reach !== 'linked') {
      return machine === 'satellite'
        ? { fire: 'no', reason: 'PINNED TO THE LAPTOP, WHICH IS NOT LINKED', quiet: false }
        : { fire: 'here', reason: 'the laptop is not linked' };
    }
    if (machine === 'satellite') return { fire: 'peer', reason: 'pinned to the laptop' };
    const placed = place();
    if (placed.on === null) return { fire: 'no', reason: placed.reason, quiet: false };
    return { fire: placed.on === 'satellite' ? 'peer' : 'here', reason: placed.reason };
  }
  // The satellite.
  if (reach === 'linked') return { fire: 'no', reason: 'the PC keeps the clock while linked', quiet: true };
  if (machine === 'primary') return { fire: 'no', reason: 'the PC\'s task', quiet: true };
  if (reach === 'reachable') {
    // The PC is up and running its own and every `auto` task; it never runs one pinned here.
    return machine === 'satellite'
      ? { fire: 'here', reason: 'pinned to this laptop, and it is not linked to the PC' }
      : { fire: 'no', reason: 'the PC is up and runs it', quiet: true };
  }
  return { fire: 'here', reason: machine === 'satellite' ? 'pinned to this laptop' : 'the PC cannot be reached' };
}

/**
 * RUN NOW, pressed by William on one machine. The pin decides, not the clock: a task pinned to the
 * other machine is handed over (the PC) or refused with where to press instead (the laptop); an
 * `auto` task runs where he pressed.
 */
export function manualGate(role: LinkRole, reach: PeerReach, machine: TaskMachine): Gate {
  if (role === 'solo') {
    return machine === 'satellite'
      ? { fire: 'no', reason: 'PINNED TO THE LAPTOP, AND NO LAPTOP IS PAIRED WITH THIS MACHINE', quiet: false }
      : { fire: 'here', reason: 'the only machine' };
  }
  if (role === 'primary') {
    if (machine !== 'satellite') return { fire: 'here', reason: 'run where it was asked for' };
    return reach === 'linked'
      ? { fire: 'peer', reason: 'pinned to the laptop' }
      : { fire: 'no', reason: 'PINNED TO THE LAPTOP, WHICH IS NOT LINKED', quiet: false };
  }
  return machine === 'primary'
    ? { fire: 'no', reason: "THE PC'S TASK — run it from the PC's console", quiet: false }
    : { fire: 'here', reason: 'run where it was asked for' };
}

/**
 * A `task` job has arrived on the satellite: may THIS machine run that task for the PC? Only one its
 * own board gives to the laptop (`satellite`) or to either (`auto`), and only while it is switched
 * on here. The PC's own tasks are on the laptop's board too (the board is one file in git), and no
 * job makes the laptop run one. Null: it may; otherwise the refusal.
 */
export function peerTaskRefusal(key: string, node: { enabled?: boolean; machine?: unknown } | null | undefined): string | null {
  if (!node) return `${key} IS NOT A SCHEDULED TASK ON THIS MACHINE'S BOARD`;
  if (node.enabled === false) return `${key} IS SWITCHED OFF ON THIS MACHINE`;
  if (taskMachine(node) === 'primary') return `${key} IS THE PC'S TASK ON THIS MACHINE'S BOARD — the laptop does not run it`;
  return null;
}

/* ────────────────────────── a test run cut in two ────────────────────────── */

export const MAX_SHARDS = 8;

/**
 * Cut a test run between two machines by what each can do: `of` equal shards (vitest's `--shard`),
 * the larger share to the machine with more processors free. A machine that is not up, or is not
 * at the same clean commit, gets none, and the other runs the whole suite as one shard.
 */
export function splitShards(primary: MachineFacts, satellite: MachineFacts): { of: number; primary: number[]; satellite: number[]; reason: string } {
  const whole = (who: Where, reason: string) => ({ of: 1, primary: who === 'primary' ? [1] : [], satellite: who === 'satellite' ? [1] : [], reason });
  const p = primary.up && primary.able;
  const s = satellite.up && satellite.able;
  if (!s || satellite.onBattery === true || (satellite.memFree ?? 1) < LOW_MEM) {
    const why = !satellite.up ? 'the laptop is not linked' : !satellite.able ? 'the laptop is not at this commit, clean' : satellite.onBattery === true ? 'the laptop is on battery' : 'the laptop is short of memory';
    return whole('primary', why);
  }
  if (!p) return whole('satellite', 'the PC cannot run it');
  const pw = Math.max(1, primary.cores * (1 - (primary.cpu ?? 0.5)));
  const sw = Math.max(1, satellite.cores * (1 - (satellite.cpu ?? 0.5)));
  // The smallest cut, up to MAX_SHARDS, whose shares are within a tenth of the machines' own ratio.
  const want = sw / (pw + sw);
  let best = { of: 2, sat: 1, err: Math.abs(1 / 2 - want) };
  for (let of = 2; of <= MAX_SHARDS; of++) {
    const sat = Math.min(of - 1, Math.max(1, Math.round(want * of)));
    const err = Math.abs(sat / of - want);
    if (err < best.err - 0.1 / of) best = { of, sat, err };
  }
  const all = Array.from({ length: best.of }, (_, i) => i + 1);
  return {
    of: best.of,
    primary: all.slice(0, best.of - best.sat),
    satellite: all.slice(best.of - best.sat),
    reason: `${best.of - best.sat} of ${best.of} on the PC, ${best.sat} on the laptop, by free processors`
  };
}

export function addTallies(a: TestTally, b: TestTally): TestTally {
  // Wall clock: the two ran side by side, so the run took as long as the slower.
  return { files: a.files + b.files, passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped, ms: Math.max(a.ms, b.ms) };
}

/* ────────────────────────── what is shown ────────────────────────── */

/**
 * The other machine, as this one sees it now.
 *   - `linked`: the link is up and both ends speak it.
 *   - `old`: a satellite reached a primary whose SkynetOS predates the link. Remote control works
 *     (it is docs/08); nothing is shared until the PC is updated.
 *   - `linking`: dialling. `offline`: paired, and cannot be reached. `refused`: the token was
 *     refused (revoked at the PC). `unpaired`: a satellite with no pairing yet.
 */
export type LinkPeerState = 'linked' | 'old' | 'linking' | 'offline' | 'refused' | 'unpaired';

/** Which way work is moving this moment, from THIS machine's side. */
export type LinkFlow = 'idle' | 'out' | 'in' | 'both';

export interface LinkBody {
  name: string;
  cpu: number | null;
  busy: number;
}

/**
 * What the JARVIS window draws (`hologram:link`). `peer` null is a solo machine: nothing is drawn
 * that was not drawn before. On a `primary` the centre is the globe and the peer is the largest
 * moon; on a `satellite` THIS machine is the moon, at the centre, and the peer is the globe.
 */
export interface LinkView {
  role: LinkRole;
  self: LinkBody;
  peer: (LinkBody & { state: LinkPeerState; runner: RunnerState }) | null;
  flow: LinkFlow;
}

export const SOLO_VIEW: LinkView = { role: 'solo', self: { name: '', cpu: null, busy: 0 }, peer: null, flow: 'idle' };

/** A `LinkView` from anywhere (an event payload), or the solo view when it does not read. */
export function parseLinkView(raw: unknown): LinkView {
  if (!raw || typeof raw !== 'object') return SOLO_VIEW;
  const r = raw as Record<string, unknown>;
  const role = r['role'] === 'primary' || r['role'] === 'satellite' ? r['role'] : 'solo';
  const body = (v: unknown): LinkBody | null => {
    if (!v || typeof v !== 'object') return null;
    const b = v as Record<string, unknown>;
    return { name: (str(b['name'], 64) ?? '').replace(/[^\w .'-]/g, '').slice(0, 40), cpu: unit(b['cpu']), busy: count(b['busy'], 10_000) ?? 0 };
  };
  const self = body(r['self']) ?? SOLO_VIEW.self;
  const peerBody = role === 'solo' ? null : body(r['peer']);
  if (!peerBody) return { role: 'solo', self, peer: null, flow: 'idle' };
  const p = r['peer'] as Record<string, unknown>;
  const states: readonly LinkPeerState[] = ['linked', 'old', 'linking', 'offline', 'refused', 'unpaired'];
  const state = states.includes(p['state'] as LinkPeerState) ? (p['state'] as LinkPeerState) : 'offline';
  const runner = RUNNER_STATES.includes(p['runner'] as RunnerState) ? (p['runner'] as RunnerState) : 'unknown';
  const flow = r['flow'] === 'out' || r['flow'] === 'in' || r['flow'] === 'both' ? r['flow'] : 'idle';
  return { role, self, peer: { ...peerBody, state, runner }, flow: state === 'linked' ? flow : 'idle' };
}

/** The words under the other machine on the globe, and in the panel. Upper case, like every state line. */
export function peerLine(view: LinkView): string {
  const peer = view.peer;
  if (!peer) return '';
  const what = view.role === 'satellite' ? 'PC' : 'LAPTOP';
  const name = peer.name ? peer.name.toUpperCase() : what;
  switch (peer.state) {
    case 'linked': {
      const load = peer.cpu === null ? '' : ` · CPU ${Math.round(peer.cpu * 100)}%`;
      const work = peer.busy > 0 ? ` · ${peer.busy} RUNNING` : '';
      return `${name} · LINKED${load}${work}`;
    }
    case 'old': return `${name} · LINKED, BUT ITS SKYNETOS IS OLDER THAN THE LINK`;
    case 'linking': return `${name} · LINKING`;
    case 'refused': return `${name} · REFUSED — PAIR AGAIN`;
    case 'unpaired': return `${name} · NOT PAIRED`;
    default: return `${name} · OFFLINE`;
  }
}

/** One recent job, for the panel. */
export interface LinkJobView {
  id: string;
  kind: JobKind;
  what: string;
  on: Where;
  state: 'running' | JobState;
  message: string;
  at: number;
}

/** The LINK panel, in one read (`link:status`). */
export interface LinkStatusView {
  settings: LinkSettings;
  role: LinkRole;
  /** This machine. */
  self: LinkHello;
  /** A satellite: it holds a token for the primary. */
  paired: boolean;
  peer: { hello: LinkHello | null; state: LinkPeerState; beat: LinkBeat | null; lastSeenAt: number | null } | null;
  /** This machine's own runner. */
  runner: { state: RunnerState; detail: string };
  jobs: LinkJobView[];
  /** Why the link is not up, in words, when it is not. */
  note: string;
}
