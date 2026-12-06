import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LINK_VERSION, type JobReport, type LinkBeat, type LinkHello, type LinkJob } from '../packages/shared/link.js';
import { LinkClient } from '../src/main/services/link-client.js';
import { LinkHost } from '../src/main/services/link-host.js';
import { DeviceStore, PairingCodes } from '../src/main/services/remote-devices.js';
import { startRemoteServer, type RemoteServer } from '../src/main/services/remote-server.js';

/**
 * The link for real (docs/15-LINK.md): the production remote server on a 127.0.0.1 port, the
 * primary's host behind it, and the satellite's client dialling it with Node's own WebSocket and
 * fetch. Only the two machines' facts and the job runner are stand-ins.
 */

const hello = (name: string, over: Partial<LinkHello> = {}): LinkHello => ({
  v: LINK_VERSION, name, cores: 8, memGb: 16, commit: 'abc1234', dirty: false, version: '1.0.0', caps: ['task', 'tests'], ...over
});
const beat = (over: Partial<LinkBeat> = {}): LinkBeat => ({ cpu: 0.1, memFree: 0.6, busy: 0, onBattery: false, runner: 'none', ...over });

let dir: string;
let server: RemoteServer;
let devices: DeviceStore;
let pairing: PairingCodes;
let host: LinkHost;
let base: string;
const clients: LinkClient[] = [];
const dispatched: string[] = [];

async function start(withLink = true): Promise<void> {
  devices = new DeviceStore(null);
  pairing = new PairingCodes();
  host = new LinkHost({ self: () => hello('PC', { cores: 16 }), send: (id, m) => server.sendLink(id, m) });
  server = await startRemoteServer({
    port: 0, rendererDir: dir, devices, pairing, auditFile: null,
    dispatch: async (channel) => { dispatched.push(channel); return null; },
    ...(withLink ? { link: host } : {})
  });
  base = `http://127.0.0.1:${server.port}`;
}

function satellite(run: (id: string, job: LinkJob) => Promise<Omit<JobReport, 'id'>> = async () => ({ state: 'done', message: 'ran' })) {
  let token: string | null = null;
  const changes: string[] = [];
  const client = new LinkClient({
    primaryUrl: () => base,
    token: { read: () => token, write: (t) => { token = t; } },
    self: () => hello('LAPTOP'),
    beat: () => beat(),
    runJob: run,
    onChange: () => changes.push(client.state),
    beatMs: 50
  });
  clients.push(client);
  return { client, token: () => token, setToken: (t: string | null) => { token = t; }, changes };
}

async function until(test: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'skynet-link-'));
  writeFileSync(join(dir, 'index.html'), '<html><head><meta\n http-equiv="Content-Security-Policy"\n content="x"\n />\n<meta name="viewport" content="w" /></head><body>SKYNET</body></html>');
  dispatched.length = 0;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.stop();
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('pairing as a satellite', () => {
  it('a code traded with kind satellite makes a satellite device, and the link comes up', async () => {
    await start();
    const sat = satellite();
    const paired = await sat.client.pair(pairing.create().code, 'LAPTOP');
    expect(paired).toEqual({ ok: true });
    expect(sat.token()).toBeTruthy();
    expect(devices.satellites().map((d) => d.name)).toEqual(['LAPTOP']);

    sat.client.start();
    await until(() => sat.client.state === 'linked' && host.linked() && sat.client.peerHello !== null);
    expect(sat.client.reach()).toBe('linked');
    expect(sat.client.peerHello?.name).toBe('PC');
    expect(host.view()?.hello?.name).toBe('LAPTOP');
    expect(host.peerState()).toBe('linked');
    await until(() => host.view()?.beat !== null);
    expect(host.facts('task').up).toBe(true);
  });

  it('a wrong code pairs nothing', async () => {
    await start();
    const sat = satellite();
    pairing.create();
    const paired = await sat.client.pair('AAAAAAAA', 'LAPTOP');
    expect(paired.ok).toBe(false);
    expect(sat.token()).toBeNull();
    expect(devices.list()).toHaveLength(0);
  });

  it('an address that is not the tailnet or loopback is never dialled', async () => {
    await start();
    let asked = 0;
    const client = new LinkClient({
      primaryUrl: () => 'https://example.com', token: { read: () => 'x'.repeat(32), write: () => undefined },
      self: () => hello('LAPTOP'), beat: () => beat(), runJob: async () => ({ state: 'done', message: '' }),
      socket: () => { asked++; throw new Error('dialled'); },
      fetch: (async () => { asked++; throw new Error('fetched'); }) as unknown as typeof fetch
    });
    clients.push(client);
    client.start();
    expect((await client.pair('ABCDEFGH', 'x')).ok).toBe(false);
    expect(client.state).toBe('unpaired');
    expect(asked).toBe(0);
  });
});

describe('jobs', () => {
  it('a job handed over is run by the satellite and its report comes back', async () => {
    await start();
    const ran: LinkJob[] = [];
    const sat = satellite(async (_id, job) => { ran.push(job); return { state: 'done', message: 'started a fresh session on JARVIS' }; });
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => host.linked());

    const report = await host.runJob({ kind: 'task', key: 'root.t_morning', mode: 'on-time', slot: '2026-12-05T08:00' });
    expect(report.state).toBe('done');
    expect(report.message).toBe('started a fresh session on JARVIS');
    expect(ran).toEqual([{ kind: 'task', key: 'root.t_morning', mode: 'on-time', slot: '2026-12-05T08:00' }]);
    expect(host.running()).toBe(0);
    expect(host.jobs()[0]?.state).toBe('done');
    expect(sat.client.jobs()[0]?.state).toBe('done');
  });

  it('a job that throws on the satellite comes back failed, with the reason', async () => {
    await start();
    const sat = satellite(async () => { throw new Error('THAT TASK IS NOT ON THIS BOARD'); });
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => host.linked());
    const report = await host.runJob({ kind: 'task', key: 'root.nope', mode: 'manual', slot: null });
    expect(report).toMatchObject({ state: 'failed', message: 'THAT TASK IS NOT ON THIS BOARD' });
  });

  it('a kind the satellite does not take is refused, not run', async () => {
    await start();
    let ran = 0;
    let token: string | null = null;
    const client = new LinkClient({
      primaryUrl: () => base, token: { read: () => token, write: (t) => { token = t; } },
      self: () => hello('LAPTOP', { caps: ['task'] }), beat: () => beat(),
      runJob: async () => { ran++; return { state: 'done', message: '' }; }, beatMs: 50
    });
    clients.push(client);
    await client.pair(pairing.create().code, 'LAPTOP');
    client.start();
    await until(() => host.linked());
    // The host would not offer it (`facts` says not able); sent anyway, the satellite itself refuses.
    expect(host.facts('tests', 'abc1234').able).toBe(false);
    const report = await host.runJob({ kind: 'tests', shards: [2], of: 2, commit: 'abc1234' });
    expect(report.state).toBe('refused');
    expect(ran).toBe(0);
  });

  it('the link dropping fails what was handed over, and nothing is handed to a satellite that is not linked', async () => {
    await start();
    let release: () => void = () => undefined;
    const sat = satellite(() => new Promise((resolve) => { release = () => resolve({ state: 'done', message: 'late' }); }));
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => host.linked());

    const pending = host.runJob({ kind: 'task', key: 'root.t', mode: 'manual', slot: null });
    await until(() => sat.client.busy() === 1);
    sat.client.stop();
    const report = await pending;
    expect(report).toMatchObject({ state: 'failed', message: 'THE LINK TO THE LAPTOP DROPPED' });
    release();

    expect(host.linked()).toBe(false);
    expect(host.peerState()).toBe('offline');
    expect((await host.runJob({ kind: 'task', key: 'root.t', mode: 'manual', slot: null })).message).toBe('THE LAPTOP IS NOT LINKED');
  });

  it('a tests job is offered only to a satellite at the same clean commit', async () => {
    await start();
    const sat = satellite();
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => host.linked());
    expect(host.facts('tests', 'abc1234').able).toBe(true);
    expect(host.facts('tests', 'fff9999').able).toBe(false);
    expect(host.facts('tests').able).toBe(false);
  });
});

describe('what a link connection is not', () => {
  it('it is sent no pushed events and carries no calls', async () => {
    await start();
    const frames: Record<string, unknown>[] = [];
    const paired = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code: pairing.create().code, name: 'LAPTOP', kind: 'satellite' }) });
    const { token } = await paired.json() as { token: string };
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: { Origin: base } } as unknown as string[]);
    ws.addEventListener('message', (e) => frames.push(JSON.parse(String(e.data)) as Record<string, unknown>));
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.send(JSON.stringify({ t: 'auth', token, link: LINK_VERSION }));
    await until(() => frames.some((f) => f['t'] === 'auth'));
    expect(frames.find((f) => f['t'] === 'auth')).toMatchObject({ ok: true, link: LINK_VERSION });

    server.broadcast('sessions:changed', []);
    ws.send(JSON.stringify({ t: 'call', id: 1, ch: 'board:list', args: [] }));
    await until(() => frames.some((f) => f['t'] === 'result'));
    expect(frames.find((f) => f['t'] === 'result')).toMatchObject({ ok: false, error: 'A LINK CONNECTION CARRIES NO CALLS' });
    expect(frames.some((f) => f['t'] === 'event')).toBe(false);
    expect(dispatched).toEqual([]);
    ws.close();
  });

  it('a device that paired as a phone cannot open one: it is answered as a phone, and its frames are dropped', async () => {
    await start();
    const sat = satellite();
    const paired = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code: pairing.create().code, name: 'iPhone' }) });
    sat.setToken((await paired.json() as { token: string }).token);
    sat.client.start();
    await until(() => sat.client.state === 'old');
    expect(sat.client.reach()).toBe('reachable');
    expect(host.view()).toBeNull();
    expect(devices.satellites()).toHaveLength(0);
  });

  it('a PC with no link host answers a satellite as it answered before the link existed', async () => {
    await start(false);
    const sat = satellite();
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => sat.client.state === 'old');
    expect(sat.client.note).toContain('OLDER THAN THE LINK');
    // Still alive a few beats later: pings are answered, and no link frame was sent to close it.
    await new Promise((r) => setTimeout(r, 200));
    expect(sat.client.state).toBe('old');
  });
});

describe('refusal', () => {
  it('a revoked satellite forgets its token and does not dial again', async () => {
    await start();
    const sat = satellite();
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => host.linked());

    const id = devices.satellites()[0]!.id;
    devices.revoke(id);
    server.disconnect(id);
    host.forget(id);
    await until(() => sat.client.state === 'refused');
    expect(sat.token()).toBeNull();
    expect(host.view()).toBeNull();
    await new Promise((r) => setTimeout(r, 300));
    expect(sat.client.state).toBe('refused');
    expect(server.clientCount()).toBe(0);
  });

  it('a token the PC does not know is tried once, never again', async () => {
    await start();
    const sat = satellite();
    sat.setToken('x'.repeat(43));
    sat.client.start();
    await until(() => sat.client.state === 'refused');
    expect(sat.token()).toBeNull();
    await new Promise((r) => setTimeout(r, 300));
    expect(sat.client.state).toBe('refused');
  });

  it('with the PC gone the satellite is offline, and says the PC is away once it has looked', async () => {
    await start();
    const sat = satellite();
    await sat.client.pair(pairing.create().code, 'LAPTOP');
    sat.client.start();
    await until(() => sat.client.state === 'linked');
    await server.close();
    await until(() => sat.client.state === 'offline');
    await until(() => sat.client.reach() === 'away');
    // Start one again so afterEach has something to close.
    await start();
  });
});
