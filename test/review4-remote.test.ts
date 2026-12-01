/**
 * Review 4, F13 (2026-11-30): "another machine" meant anything that was not this PC's own address.
 *
 * The remote door refuses a call that comes from THIS PC while hands can press (review 3, F8:
 * src/main/services/remote-armed.ts). The reviewer's script (p2.ts) showed what "from this PC" left
 * out: with `X-Forwarded-For: 172.28.80.5`, the range of a WSL2 or Hyper-V guest of this very PC
 * whose window a pinch can press, `console:write` went through while armed; and `0::1`, `::0001`
 * and `::ffff:7f00:1`, three spellings of loopback, were read as another machine.
 *
 * THE ROUTES, from the code and docs/08 (and each is named in a test below):
 *   - the server listens on 127.0.0.1 and nowhere else, so the socket's peer is always this machine;
 *   - STRAIGHT TO THE PORT: a browser or a program on this PC. No forwarded address;
 *   - THROUGH THE TUNNEL: `tailscale serve` on this PC, forwarding for a device of the tailnet, which
 *     it names in one `X-Forwarded-For`. That is the only way a phone arrives.
 *   - there is no third: no tailnet or LAN address is listened on, so no call arrives with no proxy.
 *
 * THE RULE NOW: a call is another machine's only when what main can see says so, positively: exactly
 * one forwarded address, which parses as an address, lies in Tailscale's own ranges, and is not one
 * of this PC's (whose own tailnet address main must be able to see, or it cannot say that).
 * Everything else is this PC. Addresses are parsed and compared as numbers.
 *
 * Every address here is made up. Nothing leaves 127.0.0.1; nothing is paired on the real server.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REMOTE_METHODS } from '@shared/ipc.js';
import { ARMED_ASKS, ARMED_EXEMPT } from '../src/renderer/ui/armedConfirm.js';
import * as armed from '../src/main/services/remote-armed.js';
import { LOCAL_ARMED_REFUSED, callIsLocal, guardedDispatch } from '../src/main/services/remote-armed.js';
import { DeviceStore, PairingCodes } from '../src/main/services/remote-devices.js';
import { startRemoteServer, type RemoteServer } from '../src/main/services/remote-server.js';

/** This PC, for the test: a LAN address, both its tailnet addresses, a virtual adapter's (the host side of a guest's NAT), loopback. */
const OWN = ['192.168.1.20', '100.64.0.7', 'fd7a:115c:a1e0::7', 'fe80::1c2d:3e4f:5a6b:7c8d', '172.28.80.1', '127.0.0.1', '::1'];
const PHONE = '100.101.102.103';
const PHONE6 = 'fd7a:115c:a1e0::1234:5678';
/** A guest of THIS PC behind its NAT (WSL2, Hyper-V): the reviewer's address. Its window is on this desktop. */
const GUEST = '172.28.80.5';

const local = (forwardedFor: string | readonly string[] | undefined, own: readonly string[] = OWN, peer: string | undefined = '127.0.0.1'): boolean => callIsLocal(peer, forwardedFor, own);

describe('F13, REPRODUCED AS FOUND (p2.out section 1): what was read as another machine', () => {
  it('a guest of this PC behind NAT, a private LAN address, a public address: none of them says "a device of the tailnet"', () => {
    for (const address of [GUEST, '192.168.50.77', '10.0.0.9', '172.16.4.4', '169.254.3.3', '203.0.113.9', '198.51.100.4', '2001:db8::5', 'fe80::9', 'fc00::1', 'fd00:1234::1']) {
      expect(local(address), address).toBe(true);
    }
  });

  it('loopback, however it is spelled, is this PC', () => {
    for (const address of ['0::1', '::0001', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '::ffff:7f00:1', '::ffff:127.0.0.1', '::FFFF:7F09:909', '127.1.2.3', '127.255.255.254', '::', '0.0.0.0']) {
      expect(local(address), address).toBe(true);
    }
  });

  it('CONTROL: the phone on the documented route is still another machine, by either of its tailnet addresses', () => {
    expect(local(PHONE)).toBe(false);
    expect(local(PHONE6)).toBe(false);
  });
});

describe('F13: addresses are parsed and compared as numbers, never as strings', () => {
  it('this PC\'s own tailnet address in any spelling is this PC', () => {
    for (const address of ['100.64.0.7', ' 100.64.0.7 ', '::ffff:100.64.0.7', '::ffff:6440:7', '0:0:0:0:0:ffff:6440:0007', 'fd7a:115c:a1e0::7', 'FD7A:115C:A1E0:0:0:0:0:7', 'fd7a:115c:a1e0:0000::0007', 'fd7a:115c:a1e0::0.0.0.7']) {
      expect(local(address), address).toBe(true);
    }
    // CONTROL: one bit away from each, in the same ranges, it is somebody else.
    expect(local('100.64.0.6')).toBe(false);
    expect(local('fd7a:115c:a1e0::6')).toBe(false);
    expect(local('::ffff:6440:6')).toBe(false);
  });

  it('this PC\'s addresses are read as numbers too: however the interface list spells them', () => {
    for (const [listed, forwarded] of [['::ffff:100.64.0.7', '100.64.0.7'], ['::ffff:6440:7', '100.64.0.7'], ['FD7A:115C:A1E0:0:0:0:0:7', 'fd7a:115c:a1e0::7'], ['fd7a:115c:a1e0::7%14', 'fd7a:115c:a1e0::7'], ['[fd7a:115c:a1e0::7]', 'fd7a:115c:a1e0:0::7']] as const) {
      expect(local(forwarded, [listed]), `${listed} / ${forwarded}`).toBe(true);
      // CONTROL: the phone is still the phone against that same list.
      expect(local(PHONE, [listed]), listed).toBe(false);
    }
  });

  it('Tailscale\'s ranges, to the bit: 100.64.0.0/10 and fd7a:115c:a1e0::/48, and nothing beside them', () => {
    for (const inside of ['100.64.0.1', '100.100.100.99', '100.127.255.254', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ffff:ffff:ffff:ffff:fffe', 'fd7a:115c:a1e0:ab12::2']) expect(local(inside), inside).toBe(false);
    for (const outside of ['100.63.255.255', '100.128.0.0', '100.200.1.1', '101.64.0.1', '99.64.0.1', 'fd7a:115c:a1e1::1', 'fd7a:115c:a1df:ffff::1', 'fd7b:115c:a1e0::1', 'fe7a:115c:a1e0::1']) expect(local(outside), outside).toBe(true);
  });

  it('what does not parse as ONE address is not evidence of anything', () => {
    for (const odd of [
      'unknown', 'phone.tailnet.ts.net', '', ' ', ',', '999.1.1.1', '100.101.102', '100.101.102.103.104', '100.101.102.256', '100.0x65.102.103', '0100.101.102.103', '100.101.102.103/32',
      '1684366951', '100.101.102.103 100.101.102.104', 'fd7a:115c:a1e0::1234::5', 'fd7a:115c:a1e0:1:2:3:4:5:6', 'fd7a:115c:a1e0::12345', 'fd7a:115c:a1e0::g', 'fd7a:115c:a1e0::1%eth0', 'for=100.101.102.103', '"100.101.102.103"'
    ]) {
      expect(local(odd), JSON.stringify(odd)).toBe(true);
    }
  });

  it('more than one forwarded address is not the tunnel\'s doing: this PC, whoever is named', () => {
    for (const several of [`${PHONE}, 100.99.1.2`, `${PHONE},${PHONE}`, `${PHONE}, 127.0.0.1`, `127.0.0.1, ${PHONE}`, `${PHONE}, ${GUEST}`, `${PHONE},`, `,${PHONE}`]) expect(local(several), several).toBe(true);
    // Two header lines (an array), and an array that is not one string.
    expect(local([PHONE, '100.99.1.2'])).toBe(true);
    expect(local([PHONE, PHONE])).toBe(true);
    expect(local([])).toBe(true);
    expect(local([`${PHONE}, 100.99.1.2`])).toBe(true);
    // CONTROL: one header line with one address in it.
    expect(local([PHONE])).toBe(false);
  });

  it('if main cannot see this PC\'s own tailnet address, it cannot say a tailnet address is somebody else\'s', () => {
    // The interface list could not be read, or holds no tailnet address (Tailscale stopped, or run with no adapter).
    for (const own of [[], ['127.0.0.1', '::1'], ['192.168.1.20', 'fe80::1'], ['garbage', '']]) {
      expect(local(PHONE, own), JSON.stringify(own)).toBe(true);
      expect(local(PHONE6, own), JSON.stringify(own)).toBe(true);
    }
    // CONTROL: with either of its tailnet addresses in sight, the phone is the phone.
    expect(local(PHONE, ['100.64.0.7'])).toBe(false);
    expect(local(PHONE, ['fd7a:115c:a1e0::7'])).toBe(false);
    expect(local(PHONE6, ['100.64.0.7'])).toBe(false);
  });
});

describe('F13: which route is which', () => {
  const route = (peer: string | undefined, forwardedFor: string | readonly string[] | undefined, own: readonly string[] = OWN): unknown =>
    (armed as unknown as { callRoute: (p: string | undefined, f: string | readonly string[] | undefined, o: readonly string[]) => unknown }).callRoute(peer, forwardedFor, own);

  it('STRAIGHT TO THE PORT (no forwarded address): a browser or a program on this PC', () => {
    for (const peer of ['127.0.0.1', '::ffff:127.0.0.1', '::1', '127.0.0.9', '::ffff:7f00:1']) expect(route(peer, undefined), peer).toEqual({ local: true, route: 'straight to the port, on this PC' });
  });

  it('THROUGH THE TUNNEL, from a device of the tailnet: the one way a call is another machine\'s', () => {
    expect(route('127.0.0.1', PHONE)).toEqual({ local: false, route: 'through the tunnel, from another machine of the tailnet' });
    expect(route('::ffff:127.0.0.1', PHONE6)).toEqual({ local: false, route: 'through the tunnel, from another machine of the tailnet' });
  });

  it('THROUGH THE TUNNEL, from this PC by its own tunnel name', () => {
    expect(route('127.0.0.1', '100.64.0.7')).toEqual({ local: true, route: 'through the tunnel, from this PC' });
    expect(route('127.0.0.1', 'fd7a:115c:a1e0::7')).toEqual({ local: true, route: 'through the tunnel, from this PC' });
  });

  it('a forwarded address that is not a tailnet device\'s, or that cannot be read: taken to be this PC, and said to be that', () => {
    for (const header of [GUEST, '192.168.1.20', '127.0.0.1', '::1', '203.0.113.9', 'unknown', `${PHONE}, ${PHONE}`]) {
      expect(route('127.0.0.1', header), header).toEqual({ local: true, route: 'forwarded, with nothing that says another machine: taken to be this PC' });
    }
    expect(route('127.0.0.1', PHONE, ['192.168.1.20'])).toEqual({ local: true, route: 'forwarded, with nothing that says another machine: taken to be this PC' });
  });

  it('NO OTHER ROUTE: the server listens on 127.0.0.1 only, so a peer that is not loopback is not a call it takes, and is never a phone', () => {
    for (const peer of ['192.168.1.77', PHONE, PHONE6, '100.64.0.7', '0.0.0.0', 'not-an-address', '', undefined]) {
      expect(route(peer, PHONE), String(peer)).toEqual({ local: true, route: 'not from loopback: not a call this server takes' });
      expect(callIsLocal(peer, PHONE, OWN), String(peer)).toBe(true);
    }
    // Held in the source: one `listen`, on 127.0.0.1, and the address is not an option anybody can pass.
    const server = readFileSync(resolve(__dirname, '../src/main/services/remote-server.ts'), 'utf8');
    expect(server.split('.listen(').length - 1).toBe(1);
    expect(server).toContain("server.listen(opts.port, '127.0.0.1', () => {");
    expect(server).not.toMatch(/0\.0\.0\.0|host\??:/);
  });

  it('`callIsLocal` is that reading and nothing else', () => {
    for (const [peer, header] of [['127.0.0.1', undefined], ['127.0.0.1', PHONE], ['127.0.0.1', GUEST], ['127.0.0.1', '100.64.0.7'], ['10.1.1.1', PHONE]] as const) {
      expect(callIsLocal(peer, header, OWN)).toBe((route(peer, header) as { local: boolean }).local);
    }
  });
});

/* ───────────────────────────── over the real remote server ───────────────────────────── */

describe('F13 over the real server (p2.out section 2): hands armed, `console:write` with Enter, from each caller', () => {
  let server: RemoteServer;
  let dir = '';
  const pairing = new PairingCodes();
  const devices = new DeviceStore(null);
  const reached: string[] = [];
  const hands = { armed: true, broken: false };
  const ENTER = ['00000000-0000-4000-8000-000000000000', '\r'];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'skynet-review4-remote-'));
    writeFileSync(join(dir, 'index.html'), '<html><head></head><body>SKYNET</body></html>');
    server = await startRemoteServer({
      port: 0,
      rendererDir: dir,
      devices,
      pairing,
      auditFile: null,
      ownAddresses: () => OWN,
      dispatch: guardedDispatch(async (channel) => { reached.push(channel); return { done: channel }; }, () => {
        if (hands.broken) throw new Error('the gesture service did not answer');
        return hands.armed;
      })
    });
  });

  afterAll(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function device(forwardedFor?: string): Promise<{ call(channel: string, args?: unknown[]): Promise<Record<string, unknown>>; close(): void }> {
    const base = `http://127.0.0.1:${server.port}`;
    const { code } = pairing.create();
    const paired = await (await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'made-up device' }) })).json() as { token: string };
    const headers: Record<string, string> = { Origin: base, ...(forwardedFor !== undefined ? { 'X-Forwarded-For': forwardedFor } : {}) };
    const ws = await new Promise<WebSocket>((done, fail) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers } as unknown as string[]);
      socket.addEventListener('open', () => done(socket));
      socket.addEventListener('error', () => fail(new Error('ws error')));
    });
    const next = (): Promise<Record<string, unknown>> => new Promise((done) => ws.addEventListener('message', (e) => done(JSON.parse(String(e.data)) as Record<string, unknown>), { once: true }));
    ws.send(JSON.stringify({ t: 'auth', token: paired.token }));
    expect(await next()).toMatchObject({ t: 'auth', ok: true });
    let id = 0;
    return {
      call: async (channel, args = []) => { ws.send(JSON.stringify({ t: 'call', id: ++id, ch: channel, args })); return next(); },
      close: () => ws.close()
    };
  }

  /** Every way a BROWSER ON THIS PC (or in a guest of it, whose window is on this desktop) can come to stand before the server. */
  const THIS_PC: readonly (readonly [string, string | undefined])[] = [
    ['straight to the port', undefined],
    ['by the tunnel name: the tunnel names this PC\'s tailnet address', '100.64.0.7'],
    ['from a guest of this PC behind NAT (WSL2, Hyper-V): the reviewer\'s case', GUEST],
    ['by the tunnel name, over IPv6', 'fd7a:115c:a1e0::7'],
    ['by the tunnel name, the address spelled another way', '::ffff:6440:7'],
    ['through something that names this PC\'s LAN address', '192.168.1.20'],
    ['through something that names the virtual adapter', '172.28.80.1'],
    ['through something that names loopback', '127.0.0.1'],
    ['loopback spelled ::ffff:7f00:1 (the reviewer\'s case)', '::ffff:7f00:1'],
    ['loopback spelled 0::1', '0::1'],
    ['through a public tunnel that names a public address', '203.0.113.9'],
    ['a chain: a phone, then this PC', `${PHONE}, 100.64.0.7`],
    ['a chain of two phones', `${PHONE}, 100.99.1.2`],
    ['a header that is not an address', 'unknown']
  ];

  it('REPRODUCED AS FOUND, then held: a browser on this PC is refused on every route, in words; nothing reaches an agent', async () => {
    hands.armed = true;
    reached.length = 0;
    for (const [how, header] of THIS_PC) {
      const browser = await device(header);
      const answer = await browser.call('console:write', ENTER);
      expect(answer['ok'], how).toBe(false);
      expect(String(answer['error']), how).toMatch(/^HANDS ARE ARMED AT THIS PC — /);
      // And it is the whole refused list, not that one channel.
      expect((await browser.call('console:answerRequest', ['r', true]))['ok'], how).toBe(false);
      expect((await browser.call('session:stop', ['s']))['ok'], how).toBe(false);
      // Looking is not refused on any of them.
      expect(await browser.call('console:buffer', ['s']), how).toMatchObject({ ok: true });
      browser.close();
    }
    expect(reached.filter((channel) => channel !== 'console:buffer')).toEqual([]);
  });

  it('CONTROL: the phone on the documented route still works while armed, by either address', async () => {
    hands.armed = true;
    for (const address of [PHONE, PHONE6]) {
      reached.length = 0;
      const phone = await device(address);
      for (const channel of ['console:write', 'console:send', 'console:answerRequest', 'session:stop', 'console:restart']) {
        expect(await phone.call(channel, ['a', 'b']), `${address} ${channel}`).toMatchObject({ ok: true, value: { done: channel } });
      }
      expect(reached).toHaveLength(5);
      phone.close();
    }
  });

  it('CONTROL: not armed, a browser on this PC does everything it always did, on every route', async () => {
    hands.armed = false;
    for (const [how, header] of THIS_PC.slice(0, 5)) {
      const browser = await device(header);
      expect(await browser.call('console:write', ENTER), how).toMatchObject({ ok: true });
      browser.close();
    }
    hands.armed = true;
  });

  it('STILL HELD (p2.out section 3): a page opened before arming is refused at its next call', async () => {
    hands.armed = false;
    const page = await device();
    expect(await page.call('console:write', ENTER)).toMatchObject({ ok: true });
    hands.armed = true;
    expect(String((await page.call('console:write', ENTER))['error'])).toMatch(/^HANDS ARE ARMED AT THIS PC/);
    page.close();
  });

  it('STILL HELD: a gesture status that cannot be read refuses; and it is not even asked for a phone', async () => {
    hands.armed = false;
    hands.broken = true;
    const page = await device();
    expect(String((await page.call('console:write', ENTER))['error'])).toMatch(/^HANDS ARE ARMED AT THIS PC/);
    const phone = await device(PHONE);
    expect(await phone.call('console:write', ENTER)).toMatchObject({ ok: true });
    hands.broken = false;
    hands.armed = true;
    page.close();
    phone.close();
  });

  it('a START is "alone" only with NO task: anything else under `prompt` is refused from this PC while armed (p2.out: "task as an array" went through)', async () => {
    hands.armed = true;
    const page = await device();
    for (const prompt of [['do it'], { text: 'do it' }, 7, true]) {
      const answer = await page.call('console:start', ['root', 'u1', { prompt }]);
      expect(String(answer['error']), JSON.stringify(prompt)).toMatch(/^HANDS ARE ARMED AT THIS PC/);
    }
    // CONTROL: a plain START, with no task, a blank one or none at all, is still a start, as a click on a chip is.
    for (const args of [['root', 'u1'], ['root', 'u1', {}], ['root', 'u1', { fresh: true }], ['root', 'u1', { prompt: '  ' }], ['root', 'u1', { prompt: null }]]) {
      expect(await page.call('console:start', args), JSON.stringify(args)).toMatchObject({ ok: true });
    }
    page.close();
  });

  it('STILL HELD: the refused list covers every channel the board asks about first while armed, where a device can call it', () => {
    const remote = new Set<string>(REMOTE_METHODS);
    const asks = Object.keys(ARMED_ASKS).filter((channel) => remote.has(channel));
    expect(asks.sort()).toEqual(['away:sleepNow', 'mailbox:archive', 'mailbox:send', 'phantom:approve', 'phantom:dismiss', 'service:stop', 'session:stop']);
    for (const channel of asks) expect(LOCAL_ARMED_REFUSED, channel).toHaveProperty(channel);
    const wouldAsk = Object.entries(ARMED_EXEMPT).filter(([, why]) => /would ask/.test(why)).map(([channel]) => channel).filter((channel) => remote.has(channel));
    expect(wouldAsk.sort()).toEqual(['console:answerRequest', 'console:groupRemove', 'console:restart', 'console:setFolders', 'console:write']);
    for (const channel of wouldAsk) expect(LOCAL_ARMED_REFUSED, channel).toHaveProperty(channel);
  });
});
