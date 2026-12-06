import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, freemem, hostname, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { app, powerMonitor, safeStorage } from 'electron';
import {
  JOB_KINDS,
  LINK_VERSION,
  addTallies,
  effectiveRole,
  linkAddress,
  manualGate,
  placeWork,
  scheduleGate,
  splitShards,
  taskMachine,
  type Gate,
  type JobReport,
  type LinkBeat,
  type LinkHello,
  type LinkJob,
  type LinkJobView,
  type LinkRole,
  type LinkStatusView,
  type LinkView,
  type MachineFacts,
  type PeerReach,
  type RunMode,
  type RunnerState
} from '@shared/link.js';
import type { BoardNode } from '@shared/types.js';
import { LinkClient } from './link-client.js';
import { LinkHost } from './link-host.js';
import { readGitState, runTestShards, type GitState } from './link-jobs.js';
import { runnerStatus, startRunnerKeepalive, stopRunnerKeepalive } from './link-runner.js';
import { consoleWindow } from './console-window.js';
import { sendToHologram, setHologramLinkView } from './hologram-window.js';
import { boardWindow } from './main-window.js';
import { pairedSatellites, remoteSendLink, setRemoteLink } from './remote.js';
import { getSettings, setLinkSettings } from './settings.js';
import { skynetRoot } from './target-resolver.js';
import { which } from './which.js';

/**
 * The link, wired into the running app (docs/15-LINK.md). The rules are packages/shared/link.ts;
 * the PC's half is link-host.ts and the laptop's is link-client.ts, both plain Node. This file is
 * what only Electron can supply: which machine this is, how loaded it is, where the laptop keeps
 * its token (sealed with the OS's own key), and who is told when something changes.
 *
 * Every machine builds the HOST: it costs nothing until a satellite pairs, and that pairing is what
 * makes a PC the primary. Only a machine whose settings say `satellite` also builds the CLIENT.
 */

export interface LinkDeps {
  /** Agent sessions running on this machine now. */
  sessions: () => number;
  /** Run one of THIS machine's scheduled tasks for the other machine (services/scheduler.ts). */
  runTask: (key: string, mode: RunMode, slot: string | null) => Promise<{ ok: boolean; message: string }>;
}

let deps: LinkDeps | null = null;
let host: LinkHost | null = null;
let client: LinkClient | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let emitTimer: ReturnType<typeof setTimeout> | null = null;
let git: GitState = { commit: '', dirty: false };
let gitReadAt = 0;
let runner: { state: RunnerState; detail: string } = { state: 'unknown', detail: '' };
let cpu: number | null = null;
let cpuSample: { idle: number; total: number } | null = null;
let token: string | null | undefined;
let testsRunning = false;
const localJobs: LinkJobView[] = [];
const listeners = new Set<() => void>();

const log = (message: string): void => console.log(message);

/* ────────────────────────── this machine ────────────────────────── */

function sampleCpu(): void {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
  }
  if (cpuSample && total > cpuSample.total) {
    cpu = Math.min(1, Math.max(0, 1 - (idle - cpuSample.idle) / (total - cpuSample.total)));
  }
  cpuSample = { idle, total };
}

async function refreshGit(force = false): Promise<GitState> {
  if (!force && Date.now() - gitReadAt < 30_000) return git;
  gitReadAt = Date.now();
  try {
    // An installed copy has no checkout: it takes tasks, never a test run.
    git = app.isPackaged ? { commit: '', dirty: false } : await readGitState(skynetRoot(), which('git') ?? 'git');
  } catch { git = { commit: '', dirty: false }; }
  return git;
}

function selfHello(): LinkHello {
  return {
    v: LINK_VERSION,
    name: hostname(),
    cores: Math.max(1, cpus().length),
    memGb: Math.round((totalmem() / 2 ** 30) * 10) / 10,
    commit: git.commit,
    dirty: git.dirty,
    version: app.getVersion(),
    // Tests need a checkout and a node to run them with.
    caps: JOB_KINDS.filter((k) => k !== 'tests' || (git.commit !== '' && which('node') !== null))
  };
}

function busyNow(): number {
  return (deps?.sessions() ?? 0) + (client?.busy() ?? 0) + (testsRunning ? 1 : 0);
}

function selfBeat(): LinkBeat {
  let onBattery: boolean | null = null;
  try { onBattery = powerMonitor.isOnBatteryPower(); } catch { onBattery = null; }
  return { cpu, memFree: Math.min(1, Math.max(0, freemem() / totalmem())), busy: busyNow(), onBattery, runner: runner.state };
}

function selfFacts(able = true): MachineFacts {
  const beat = selfBeat();
  return { up: true, able, cores: Math.max(1, cpus().length), cpu: beat.cpu, memFree: beat.memFree, busy: beat.busy, onBattery: beat.onBattery };
}

/* ────────────────────────── the laptop's token ────────────────────────── */

function tokenFile(): string {
  return join(app.getPath('userData'), 'link-token.json');
}

/** The device token the PC issued this laptop: sealed with the OS's own key (DPAPI on Windows), never in settings, never logged. */
function readToken(): string | null {
  if (token !== undefined) return token;
  token = null;
  try {
    const stored = JSON.parse(readFileSync(tokenFile(), 'utf8')) as { sealed?: unknown };
    if (typeof stored.sealed === 'string' && safeStorage.isEncryptionAvailable()) {
      const plain = safeStorage.decryptString(Buffer.from(stored.sealed, 'base64'));
      if (plain.length >= 16 && plain.length <= 200) token = plain;
    }
  } catch { token = null; }
  return token;
}

function writeToken(next: string | null): void {
  token = next;
  try {
    if (next === null) { rmSync(tokenFile(), { force: true }); return; }
    // A machine that cannot seal it keeps it for this run only: a token is never written in the clear.
    if (!safeStorage.isEncryptionAvailable()) { log('[link] this machine cannot seal a secret: the pairing lasts until SkynetOS closes'); return; }
    mkdirSync(dirname(tokenFile()), { recursive: true });
    writeFileSync(tokenFile(), JSON.stringify({ v: 1, sealed: safeStorage.encryptString(next).toString('base64') }) + '\n', 'utf8');
  } catch (err) {
    log(`[link] could not keep the pairing: ${(err as Error).message}`);
  }
}

/** The token, for the laptop's window onto the PC (services/satellite-window.ts): the same device, its page's connection. */
export function linkToken(): string | null {
  return linkRole() === 'satellite' ? readToken() : null;
}

/* ────────────────────────── roles and reach ────────────────────────── */

export function linkRole(): LinkRole {
  let paired = false;
  try { paired = pairedSatellites().length > 0; } catch { paired = false; }
  return effectiveRole(getSettings().link, paired);
}

export function linkReach(): PeerReach {
  const role = linkRole();
  if (role === 'solo') return 'none';
  if (role === 'primary') return host?.linked() ? 'linked' : 'away';
  return client?.reach() ?? 'reachable';
}

/** Whose task a due slot is (packages/shared/link.ts `scheduleGate`), from what this machine knows now. */
export function taskGate(node: BoardNode): Gate {
  return scheduleGate(linkRole(), linkReach(), taskMachine(node), () =>
    placeWork('auto', selfFacts(), host?.facts('task') ?? { up: false, able: false, cores: 1, cpu: null, memFree: null, busy: 0, onBattery: null }));
}

/** RUN NOW on this machine: here, handed to the laptop, or refused with the reason (`manualGate`). */
export function manualTaskGate(node: BoardNode): Gate {
  return manualGate(linkRole(), linkReach(), taskMachine(node));
}

/** The primary: hand a scheduled task to the laptop and wait for its word. */
export async function runTaskOnPeer(key: string, mode: RunMode, slot: string | null): Promise<{ ok: boolean; message: string }> {
  if (!host) return { ok: false, message: 'THE LINK IS NOT STARTED' };
  const report = await host.runJob({ kind: 'task', key, mode, slot });
  return { ok: report.state === 'done', message: `on the laptop — ${report.message || report.state}` };
}

/* ────────────────────────── what is shown ────────────────────────── */

const round = (v: number | null): number | null => (v === null ? null : Math.round(v * 100) / 100);

export function linkView(): LinkView {
  const role = linkRole();
  const self = { name: hostname(), cpu: round(cpu), busy: busyNow() };
  if (role === 'primary' && host) {
    const sat = host.view();
    const state = host.peerState();
    if (sat && state) {
      return {
        role, self, flow: host.running() > 0 ? 'out' : 'idle',
        peer: { name: sat.name, cpu: round(sat.beat?.cpu ?? null), busy: sat.beat?.busy ?? 0, state, runner: sat.beat?.runner ?? 'unknown' }
      };
    }
  }
  if (role === 'satellite' && client) {
    const named = client.peerHello?.name ?? linkAddress(getSettings().link.primaryUrl)?.host.split('.')[0] ?? 'PC';
    return {
      role, self, flow: client.busy() > 0 ? 'in' : 'idle',
      peer: { name: named, cpu: round(client.peerBeat?.cpu ?? null), busy: client.peerBeat?.busy ?? 0, state: client.state, runner: client.peerBeat?.runner ?? 'unknown' }
    };
  }
  return { role: 'solo', self, peer: null, flow: 'idle' };
}

export async function linkStatus(): Promise<LinkStatusView> {
  await refreshGit();
  // Asked for by a panel that is open: read the runner now (cached 20 s there), whatever this machine's role.
  try { runner = await runnerStatus(); } catch { /* the last reading stands */ }
  const role = linkRole();
  const settings = getSettings().link;
  let peer: LinkStatusView['peer'] = null;
  let note = '';
  if (role === 'satellite' && client) {
    peer = { hello: client.peerHello, state: client.state, beat: client.peerBeat, lastSeenAt: client.lastHeardAt };
    note = client.note;
  } else if (role === 'primary' && host) {
    const sat = host.view();
    if (sat) {
      peer = { hello: sat.hello, state: host.peerState() ?? 'offline', beat: sat.beat, lastSeenAt: sat.lastSeenAt };
      if (!getSettings().remoteEnabled) note = 'REMOTE IS OFF ON THIS PC — the laptop cannot reach it until it is switched on';
      else if (!sat.connected) note = 'THE LAPTOP IS NOT LINKED — its SkynetOS is closed, or it cannot reach this PC';
    }
  }
  const jobs = [...localJobs, ...(host?.jobs() ?? []), ...(client?.jobs() ?? [])].sort((a, b) => b.at - a.at).slice(0, 20);
  return { settings, role, self: selfHello(), paired: role === 'satellite' ? readToken() !== null : pairedSatellites().length > 0, peer, runner, jobs, note };
}

/** Something that reads the link wants to know when it changes (the laptop's window onto the PC). */
export function onLinkChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = null;
    sendToHologram('hologram:link', linkView());
    for (const l of listeners) { try { l(); } catch { /* a listener's own trouble */ } }
    const board = boardWindow();
    const front = consoleWindow();
    if (!board && !front) return;
    void linkStatus().then((status) => {
      const b = boardWindow();
      if (b && !b.webContents.isLoading()) b.webContents.send('link:state', status);
      const c = consoleWindow();
      if (c && !c.webContents.isLoading()) c.webContents.send('link:state', status);
    }).catch(() => undefined);
  }, 200);
}

/* ────────────────────────── jobs run here ────────────────────────── */

/** The satellite: one job from the PC, run as this machine's own work. */
async function runJobHere(_id: string, job: LinkJob): Promise<Omit<JobReport, 'id'>> {
  if (job.kind === 'task') {
    if (!deps) return { state: 'failed', message: 'SKYNETOS IS STILL STARTING' };
    const result = await deps.runTask(job.key, job.mode, job.slot);
    return { state: result.ok ? 'done' : 'failed', message: result.message };
  }
  const here = await refreshGit(true);
  if (here.commit === '') return { state: 'failed', message: 'NO CHECKOUT ON THIS MACHINE' };
  if (here.commit !== job.commit) return { state: 'failed', message: `THIS MACHINE IS AT ${here.commit.slice(0, 7)}, NOT ${job.commit.slice(0, 7)} — git pull, then run it again` };
  if (here.dirty) return { state: 'failed', message: 'THIS CHECKOUT HAS UNCOMMITTED CHANGES — the two halves would test two trees' };
  const node = which('node');
  if (!node) return { state: 'failed', message: 'NODE IS NOT ON THIS MACHINE\'S PATH' };
  testsRunning = true;
  try {
    const run = await runTestShards({ root: skynetRoot(), node, shards: job.shards, of: job.of });
    return { state: run.ok ? 'done' : 'failed', message: run.message, tests: run.tally };
  } finally {
    testsRunning = false;
  }
}

/**
 * The repo's test suite, cut between the two machines by what each has free (`splitShards`), with
 * the timing lane after it on this one. With no laptop linked, or the two not at one clean commit,
 * it is the whole suite here, and the message says why. What the laptop could not run (the link
 * dropped, it refused) is run here instead: the answer is always for the whole suite.
 */
export async function runSplitTests(): Promise<{ ok: boolean; message: string }> {
  if (testsRunning) return { ok: false, message: 'A TEST RUN IS ALREADY GOING' };
  if (linkRole() === 'satellite') return { ok: false, message: 'START IT AT THE PC — the PC cuts the run and hands this laptop its share' };
  const node = which('node');
  if (!node) return { ok: false, message: 'NODE IS NOT ON THIS MACHINE\'S PATH' };
  const here = await refreshGit(true);
  if (here.commit === '') return { ok: false, message: 'NO CHECKOUT ON THIS MACHINE' };
  const root = skynetRoot();
  const theirs = host?.facts('tests', here.commit) ?? { up: false, able: false, cores: 1, cpu: null, memFree: null, busy: 0, onBattery: null };
  // Uncommitted work here is on no other machine: the whole run stays here.
  const cut = splitShards(selfFacts(), here.dirty ? { ...theirs, able: false } : theirs);
  const why = here.dirty && theirs.up ? 'this PC has uncommitted changes, so the laptop cannot have the same tree' : cut.reason;
  const view: LinkJobView = { id: `tests-${Date.now()}`, kind: 'tests', what: `tests, cut in ${cut.of}`, on: 'primary', state: 'running', message: why, at: Date.now() };
  localJobs.unshift(view);
  localJobs.length = Math.min(localJobs.length, 10);
  testsRunning = true;
  emit();
  try {
    const mine = runTestShards({ root, node, shards: cut.primary, of: cut.of });
    const handed = cut.satellite.length && host ? host.runJob({ kind: 'tests', shards: cut.satellite, of: cut.of, commit: here.commit }) : null;
    let [local, remote] = await Promise.all([mine, handed]);
    let ok = local.ok;
    let tally = local.tally;
    const notes: string[] = [];
    if (remote) {
      if (remote.tests) {
        ok = ok && remote.state === 'done';
        tally = addTallies(tally, remote.tests);
      } else {
        // The laptop never ran its share: run it here, so the answer is still the whole suite's.
        notes.push(`the laptop's share ran here instead (${remote.message})`);
        const again = await runTestShards({ root, node, shards: cut.satellite, of: cut.of });
        ok = ok && again.ok;
        tally = { ...addTallies(tally, again.tally), ms: tally.ms + again.tally.ms };
        remote = null;
      }
    }
    if (ok) {
      // `npm test`'s second half: the files with timing floors, one at a time, on one machine.
      const timing = await runTestShards({ root, node, shards: [1], of: 1, lane: 'test:timing' });
      ok = timing.ok;
      tally = { ...addTallies(tally, timing.tally), ms: tally.ms + timing.tally.ms };
    } else {
      notes.push('the timing lane was not run');
    }
    const message = `${why}. ${tally.passed} passed, ${tally.failed} failed, ${tally.skipped} skipped in ${tally.files} files, ${Math.round(tally.ms / 1000)} s${notes.length ? `; ${notes.join('; ')}` : ''}`;
    view.state = ok ? 'done' : 'failed';
    view.message = message;
    return { ok, message };
  } catch (err) {
    view.state = 'failed';
    view.message = (err as Error).message;
    return { ok: false, message: view.message };
  } finally {
    testsRunning = false;
    emit();
  }
}

/* ────────────────────────── the switch ────────────────────────── */

function startClient(): void {
  if (client) return;
  client = new LinkClient({
    primaryUrl: () => getSettings().link.primaryUrl,
    token: { read: readToken, write: writeToken },
    self: selfHello,
    beat: selfBeat,
    runJob: runJobHere,
    onChange: emit,
    log
  });
  client.start();
}

function stopClient(): void {
  client?.stop();
  client = null;
}

function applyRole(): void {
  const settings = getSettings().link;
  if (settings.role === 'satellite') startClient();
  else stopClient();
  if (settings.wslRunner) startRunnerKeepalive(log);
  else stopRunnerKeepalive();
}

let lastRole: LinkRole = 'solo';

function tick(): void {
  sampleCpu();
  const role = linkRole();
  const changed = role !== lastRole;
  lastRole = role;
  /*
   * A machine on its own pays nothing more for the link than this sample: no git, no WSL, no events.
   * One last word when it BECOMES solo (its laptop was revoked), so the globe lets the moon go.
   */
  if (role === 'solo' && !getSettings().link.wslRunner) { if (changed) emit(); return; }
  const was = git;
  void refreshGit().then((now) => {
    // The PC plans a test run by the laptop's commit: a pull or an edit here is said again, not left stale.
    if (now.commit !== was.commit || now.dirty !== was.dirty) client?.rehello();
  });
  void runnerStatus().then((r) => { runner = r; }).catch(() => undefined);
  if (host && role === 'primary') {
    // A satellite paired since the last look is drawn at once, linked or not.
    if (!host.view()) { const first = pairedSatellites()[0]; if (first) host.know(first); }
    host.beat(selfBeat());
  }
  emit();
}

/**
 * Before the remote server starts: the host exists, so the server can be given it. Nothing here
 * dials or listens.
 */
export function prepareLink(): void {
  if (host) return;
  host = new LinkHost({ self: selfHello, send: remoteSendLink, onChange: emit, log });
  setRemoteLink(host);
  setHologramLinkView(() => (linkRole() === 'solo' ? null : linkView()));
}

/** After the windows exist: read this machine, start the client if this is a satellite, and keep time. */
export function startLink(d: LinkDeps): void {
  deps = d;
  prepareLink();
  sampleCpu();
  void refreshGit(true).then(() => {
    const first = pairedSatellites()[0];
    if (first && linkRole() === 'primary') host?.know(first);
    applyRole();
    emit();
  });
  timer ??= setInterval(tick, 5000);
  const role = linkRole();
  lastRole = role;
  if (role !== 'solo') log(`[link] this machine is the ${role === 'primary' ? 'primary (the globe)' : 'satellite (the moon)'}`);
}

export function stopLink(): void {
  if (timer) clearInterval(timer);
  timer = null;
  stopClient();
  stopRunnerKeepalive();
}

/** The LINK panel's three settings, then whatever they change. User-only (src/main/ipc.ts). */
export async function applyLinkSettings(patch: { role?: unknown; primaryUrl?: unknown; wslRunner?: unknown }): Promise<LinkStatusView & { ok: boolean; error?: string }> {
  const before = getSettings().link;
  const saved = setLinkSettings(patch);
  if (saved.ok) {
    const after = getSettings().link;
    // A new address is a new machine: the old token is not offered to it.
    if (after.primaryUrl !== before.primaryUrl) { writeToken(null); stopClient(); }
    applyRole();
    client?.redial();
    emit();
  }
  return { ...(await linkStatus()), ok: saved.ok, ...(saved.error ? { error: saved.error } : {}) };
}

/** The laptop: trade the PC's one-time code for this machine's token. */
export async function pairWithPrimary(code: string): Promise<{ ok: boolean; error?: string }> {
  if (getSettings().link.role !== 'satellite') return { ok: false, error: 'MAKE THIS MACHINE THE SATELLITE FIRST' };
  startClient();
  const result = await client!.pair(String(code), hostname());
  emit();
  return result;
}

export function unpairFromPrimary(): { ok: boolean } {
  client?.unpair();
  writeToken(null);
  emit();
  return { ok: true };
}

/** Does a checkout exist here to run tests in? For the panel's button. */
export function hasCheckout(): boolean {
  return !app.isPackaged && existsSync(join(skynetRoot(), '.git'));
}
