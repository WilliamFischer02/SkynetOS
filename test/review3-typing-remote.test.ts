/**
 * Review 3, F8 (2026-11-30): the remote page opened in a browser ON THIS PC.
 *
 * While hands are armed a pinch is a real click. Main keeps a pinch off SkynetOS's own windows that
 * show an agent's terminal; a browser on the same PC showing the same console page is not one of
 * them, and a pinch on its ACCEPT strip answered a prompt through the remote door.
 *
 * Held here (src/main/services/remote-armed.ts, and the real remote server on loopback): a call that
 * comes from THIS machine while hands can press is refused, in words, for anything that types into
 * or answers an agent, stops something, or that the board itself asks about first. A phone on
 * another address is not affected. Devices, codes and addresses are made up; nothing is paired on
 * the real server and no window exists.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REMOTE_METHODS } from '@shared/ipc.js';
import { ARMED_ASKS, ARMED_EXEMPT } from '../src/renderer/ui/armedConfirm.js';
import { LOCAL_ARMED_ALLOWED, LOCAL_ARMED_REFUSED, callIsLocal, guardedDispatch, localArmedRefusal } from '../src/main/services/remote-armed.js';
import { DeviceStore, PairingCodes } from '../src/main/services/remote-devices.js';
import { startRemoteServer, type RemoteServer } from '../src/main/services/remote-server.js';

/** This PC's addresses, for the test: a LAN one and a tailnet one. */
const OWN = ['192.168.1.20', '100.64.0.7', 'fe80::1c2d:3e4f:5a6b:7c8d', '127.0.0.1', '::1'];
const PHONE = '100.101.102.103';

describe('where a remote call comes from', () => {
  it('a browser on this PC, straight to the port: no tunnel named anybody, so it is this machine', () => {
    expect(callIsLocal('127.0.0.1', undefined, OWN)).toBe(true);
    expect(callIsLocal('::ffff:127.0.0.1', undefined, OWN)).toBe(true);
    expect(callIsLocal('::1', '', OWN)).toBe(true);
    expect(callIsLocal('127.0.0.1', [], OWN)).toBe(true);
  });

  it('a phone through the tunnel: the tunnel names its address, which is not one of this PC\'s', () => {
    expect(callIsLocal('127.0.0.1', PHONE, OWN)).toBe(false);
    expect(callIsLocal('::ffff:127.0.0.1', ` ${PHONE} `, OWN)).toBe(false);
    expect(callIsLocal('127.0.0.1', 'fd7a:115c:a1e0::1234', OWN)).toBe(false);
    expect(callIsLocal('127.0.0.1', [PHONE], OWN)).toBe(false);
    expect(callIsLocal('127.0.0.1', `${PHONE}:51234`, OWN)).toBe(false);
  });

  it('a browser on this PC by way of its own tunnel name: the tunnel names THIS PC', () => {
    for (const own of ['100.64.0.7', '192.168.1.20', '127.0.0.1', '::1', '[::1]:5000', 'FE80::1C2D:3E4F:5A6B:7C8D%12', '::ffff:100.64.0.7']) {
      expect(callIsLocal('127.0.0.1', own, OWN), own).toBe(true);
    }
  });

  it('cannot tell is THIS machine: a header that is not an address, or one of this PC\'s among several', () => {
    for (const odd of ['unknown', 'phone.tailnet.ts.net', '999.1.1.1', `${PHONE}, 100.64.0.7`, `100.64.0.7, ${PHONE}`, `${PHONE}, garbage`, ',,', '0.0.0.0']) {
      expect(callIsLocal('127.0.0.1', odd, OWN), odd).toBe(true);
    }
    /*
     * RESTATED (review 4, F13). This line read `toBe(false)`: "two machines that are both elsewhere:
     * elsewhere". The tunnel names exactly ONE device. Two addresses are not what it writes, so they are
     * not evidence of another machine, whoever they name: this PC (test/review4-remote.test.ts).
     */
    expect(callIsLocal('127.0.0.1', `${PHONE}, 100.99.1.2`, OWN)).toBe(true);
    // A peer that is not loopback is not a connection this server takes: not treated as a phone.
    expect(callIsLocal('192.168.1.77', PHONE, OWN)).toBe(true);
    expect(callIsLocal(undefined, PHONE, OWN)).toBe(true);
    /*
     * RESTATED (review 4, F13). This line read `toBe(false)`: "with no list of this PC's addresses, a
     * named address elsewhere is still elsewhere". With no list, main cannot tell this PC's own tailnet
     * address (a browser here, by the tunnel's name) from a phone's, so it does not say "elsewhere".
     */
    expect(callIsLocal('127.0.0.1', PHONE, [])).toBe(true);
    // CONTROL for both: one address, and this PC's own tailnet address in sight: the phone is the phone.
    expect(callIsLocal('127.0.0.1', PHONE, ['100.64.0.7'])).toBe(false);
    expect(callIsLocal('127.0.0.1', '127.0.0.9', [])).toBe(true);
  });
});

describe('what is refused from this PC while hands can press', () => {
  it('EVERY remote channel is decided, on exactly one side: a channel added to the remote door fails here', () => {
    const refused = Object.keys(LOCAL_ARMED_REFUSED);
    const allowed = [...LOCAL_ARMED_ALLOWED] as string[];
    expect([...refused, ...allowed].sort()).toEqual([...REMOTE_METHODS].sort());
    expect(refused.filter((channel) => allowed.includes(channel))).toEqual([]);
  });

  it('everything that types into or answers an agent, and everything that stops something', () => {
    for (const channel of ['console:write', 'console:send', 'console:start', 'console:groupPost', 'console:choose', 'console:answerRequest', 'console:restart', 'session:stop', 'service:stop']) {
      expect(LOCAL_ARMED_REFUSED, channel).toHaveProperty(channel);
    }
  });

  it('everything the board itself asks about first while armed, and every console channel marked "would ask": the page cannot ask', () => {
    const remote = new Set<string>(REMOTE_METHODS);
    for (const channel of Object.keys(ARMED_ASKS).filter((c) => remote.has(c))) expect(LOCAL_ARMED_REFUSED, channel).toHaveProperty(channel);
    const wouldAsk = Object.entries(ARMED_EXEMPT).filter(([, why]) => /would ask/.test(why)).map(([channel]) => channel);
    expect(wouldAsk.length).toBeGreaterThanOrEqual(5);
    for (const channel of wouldAsk.filter((c) => remote.has(c))) expect(LOCAL_ARMED_REFUSED, channel).toHaveProperty(channel);
    // And what only reads is never refused.
    for (const [channel, why] of Object.entries(ARMED_EXEMPT)) {
      if (remote.has(channel) && /^read: /.test(why)) expect(LOCAL_ARMED_ALLOWED as readonly string[], channel).toContain(channel);
    }
  });

  it('in words, and only for a call from this PC with hands armed', () => {
    const refusal = localArmedRefusal('console:write', ['s', '\r'], true, true);
    expect(refusal).toMatch(/^HANDS ARE ARMED AT THIS PC — /);
    expect(refusal).toContain('"console:write"');
    expect(refusal).toMatch(/NOT DONE\. PAUSE GESTURES FIRST, OR USE THE CONSOLE WINDOW$/);
    for (const channel of Object.keys(LOCAL_ARMED_REFUSED)) {
      const args = channel === 'console:start' ? ['root', 'u1', { prompt: 'run the tests' }] : [];
      expect(localArmedRefusal(channel, args, true, true), channel).toMatch(/^HANDS ARE ARMED AT THIS PC/);
      // A phone elsewhere, armed or not; and this PC with hands not armed: nothing is refused.
      expect(localArmedRefusal(channel, args, false, true), channel).toBeNull();
      expect(localArmedRefusal(channel, args, true, false), channel).toBeNull();
      expect(localArmedRefusal(channel, args, false, false), channel).toBeNull();
    }
    for (const channel of LOCAL_ARMED_ALLOWED) expect(localArmedRefusal(channel, [], true, true), channel).toBeNull();
    expect(localArmedRefusal('no:such', [], true, true)).toBeNull();
  });

  it('START alone is a start, as a click on a chip is; START with a task types into a running agent', () => {
    for (const args of [['root', 'u1'], ['root', 'u1', {}], ['root', 'u1', { fresh: true }], ['root', 'u1', { prompt: '   ' }], ['root', 'u1', null], ['root', 'u1', 'x']]) {
      expect(localArmedRefusal('console:start', args, true, true), JSON.stringify(args)).toBeNull();
    }
    expect(localArmedRefusal('console:start', ['root', 'u1', { prompt: 'run the tests' }], true, true)).toMatch(/^HANDS ARE ARMED AT THIS PC/);
  });
});

/* ───────────────────────────── over the real remote server ───────────────────────────── */

describe('the remote server tells main where each call comes from, and the gate refuses on it', () => {
  let server: RemoteServer;
  let dir = '';
  const pairing = new PairingCodes();
  const devices = new DeviceStore(null);
  const reached: string[] = [];
  const hands = { armed: false, broken: false };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'skynet-review3-remote-'));
    writeFileSync(join(dir, 'index.html'), '<html><head></head><body>SKYNET</body></html>');
    server = await startRemoteServer({
      port: 0,
      rendererDir: dir,
      devices,
      pairing,
      auditFile: null,
      ownAddresses: () => OWN,
      // What services/remote.ts hands it: `callAsRemote` behind the gate.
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
    const headers: Record<string, string> = { Origin: base, ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}) };
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers } as unknown as string[]);
      socket.addEventListener('open', () => resolve(socket));
      socket.addEventListener('error', () => reject(new Error('ws error')));
    });
    const next = (): Promise<Record<string, unknown>> => new Promise((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(String(e.data)) as Record<string, unknown>), { once: true }));
    ws.send(JSON.stringify({ t: 'auth', token: paired.token }));
    expect(await next()).toMatchObject({ t: 'auth', ok: true });
    let id = 0;
    return {
      call: async (channel, args = []) => { ws.send(JSON.stringify({ t: 'call', id: ++id, ch: channel, args })); return next(); },
      close: () => ws.close()
    };
  }

  it('REPRODUCED AS FOUND, then held: the page in a browser on this PC, hands armed: ACCEPT (a key into the terminal) is refused in words', async () => {
    const browser = await device();
    hands.armed = false;
    reached.length = 0;
    // CONTROL: not armed, the page on this PC does everything it always did.
    expect(await browser.call('console:write', ['s', '\r'])).toMatchObject({ ok: true, value: { done: 'console:write' } });
    hands.armed = true;
    // Before the gate this reached `writeAgent`: a pinch on ACCEPT answered the prompt.
    const answer = await browser.call('console:write', ['s', '\r']);
    expect(answer).toMatchObject({ t: 'result', ok: false });
    expect(String(answer['error'])).toMatch(/^HANDS ARE ARMED AT THIS PC — /);
    for (const [channel, args] of [['console:send', ['s', 'yes']], ['console:groupPost', ['g', 'go']], ['console:start', ['root', 'u1', { prompt: 'do it' }]], ['session:stop', ['s']], ['console:restart', ['root', 'u1']], ['console:answerRequest', ['r', true]]] as const) {
      const refused = await browser.call(channel, [...args]);
      expect(refused['ok'], channel).toBe(false);
      expect(String(refused['error']), channel).toContain('HANDS ARE ARMED AT THIS PC');
    }
    expect(reached).toEqual(['console:write']);
    // Looking is not refused, nor is a plain START.
    expect(await browser.call('console:buffer', ['s'])).toMatchObject({ ok: true });
    expect(await browser.call('console:status')).toMatchObject({ ok: true });
    expect(await browser.call('console:start', ['root', 'u1'])).toMatchObject({ ok: true });
    browser.close();
  });

  it('A PHONE ON ANOTHER ADDRESS IS UNAFFECTED: armed, it still answers, sends and stops', async () => {
    const phone = await device(PHONE);
    hands.armed = true;
    reached.length = 0;
    for (const channel of ['console:write', 'console:send', 'console:groupPost', 'session:stop', 'console:restart', 'console:answerRequest', 'mailbox:send']) {
      expect(await phone.call(channel, ['a', 'b']), channel).toMatchObject({ ok: true, value: { done: channel } });
    }
    expect(reached).toHaveLength(7);
    phone.close();
  });

  it('this PC by way of its own tunnel name is this PC; and when the gesture service cannot be asked, hands are taken to be armed', async () => {
    const viaTunnel = await device('100.64.0.7');
    hands.armed = true;
    expect(String((await viaTunnel.call('console:write', ['s', '\r']))['error'])).toContain('HANDS ARE ARMED AT THIS PC');
    hands.armed = false;
    hands.broken = true;
    expect(String((await viaTunnel.call('console:send', ['s', 'x']))['error'])).toContain('HANDS ARE ARMED AT THIS PC');
    // It is not asked at all for what is never refused, nor for a phone.
    expect(await viaTunnel.call('console:buffer', ['s'])).toMatchObject({ ok: true });
    const phone = await device(PHONE);
    expect(await phone.call('console:send', ['s', 'x'])).toMatchObject({ ok: true });
    hands.broken = false;
    viaTunnel.close();
    phone.close();
  });
});
