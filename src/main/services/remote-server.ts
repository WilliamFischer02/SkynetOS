import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import {
  FailureWindow,
  REMOTE_MAX_MESSAGE_BYTES,
  hostAllowed,
  originMatchesHost,
  parseClientMessage,
  remoteCsp,
  rewriteIndexHtml,
  type ServerMessage
} from '@shared/remote.js';
import { LINK_VERSION, parseLinkUp, type LinkDown, type LinkUp } from '@shared/link.js';
import { callIsLocal } from './remote-armed.js';
import { upgradeToWebSocket, type WsConnection } from './websocket.js';
import { appendAudit, type DeviceStore, type PairingCodes, type RemoteDevice } from './remote-devices.js';

/**
 * The remote server: the renderer over HTTP, and the bridge over one WebSocket. No Electron here;
 * src/main/services/remote.ts supplies the handlers and the paths, and the tests start this in
 * plain Node (test/remote-server.test.ts).
 *
 *   GET  /          the built index.html, with a CSP for this origin
 *   GET  /assets/…  the built renderer, read-only, nothing outside rendererDir
 *   POST /pair      { code, name } → { token }  (the one-time code from the desktop)
 *   WS   /ws        { t:'auth', token } first, then calls and pushed events
 *
 * A SATELLITE (docs/15-LINK.md) is a paired device like any other, whose main process keeps one
 * more connection of its own: it authenticates with `link` set, is then sent no pushed events
 * (those are for pages), and trades `{ t:'link' }` frames with `opts.link`. A device that did not
 * pair as a satellite cannot open one, and a server given no `link` handler does not offer it.
 *
 * It binds 127.0.0.1 and nothing else. Reaching it from another device goes through something
 * that terminates on this machine: `tailscale serve` (docs/08). Every request is held to a Host
 * allowlist, and every upgrade to a same-origin check, before anything else is read.
 */

/**
 * Where a connection's calls come from. The server binds 127.0.0.1, so the socket's peer is always
 * this machine: a browser on it, or the tunnel forwarding for a device elsewhere, which names that
 * device in `X-Forwarded-For` (src/main/services/remote-armed.ts `callRoute`).
 */
export interface RemoteOrigin {
  /**
   * True unless main can see, positively, that the call is another machine's: exactly one forwarded
   * address, in Tailscale's ranges, that is not one of this PC's own (review 4, F13).
   */
  local: boolean;
}

export interface RemoteServerOptions {
  port: number;
  rendererDir: string;
  /** Run one allowlisted call for a device. Throw or reject for an error the client sees. */
  dispatch: (channel: string, args: unknown[], device: RemoteDevice, origin: RemoteOrigin) => Promise<unknown>;
  /**
   * The addresses this PC has now (`os.networkInterfaces()`), its tailnet address among them. Left
   * out, or with no tailnet address in it: main cannot tell this PC's own tailnet address from a
   * phone's, so EVERY call is taken to be this PC's (remote-armed.ts `callRoute`).
   */
  ownAddresses?: () => readonly string[];
  devices: DeviceStore;
  pairing: PairingCodes;
  auditFile: string | null;
  allowedHosts?: readonly string[];
  /** Too many bad pairings: the caller turns remote off. */
  onTooManyFailures?: () => void;
  /**
   * The link's host (docs/15-LINK.md; src/main/services/link-host.ts). Left out, no connection is a
   * link connection and `{ t:'link' }` frames are dropped. Frames arrive already parsed: a frame
   * that does not read never reaches it.
   */
  link?: {
    onOpen(device: RemoteDevice): void;
    onUp(device: RemoteDevice, message: LinkUp): void;
    onClose(device: RemoteDevice): void;
  };
  log?: (message: string) => void;
}

export interface RemoteServer {
  readonly port: number;
  broadcast(event: string, payload: unknown): void;
  clientCount(): number;
  /** One frame to a satellite's link connection (its newest). False when it has none open. */
  sendLink(deviceId: string, message: LinkDown): boolean;
  /** Close every open connection of one device at once, with 4403 (REVOKE). Returns how many. */
  disconnect(deviceId: string): number;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon', '.webp': 'image/webp',
  // The home-screen app's manifest (docs/12 § On an iPhone or iPad).
  '.webmanifest': 'application/manifest+json'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

const AUTH_TIMEOUT_MS = 5000;
const PAIR_FAILURE_LIMIT = 10;
const PAIR_FAILURE_WINDOW_MS = 10 * 60_000;

export async function startRemoteServer(opts: RemoteServerOptions): Promise<RemoteServer> {
  const log = opts.log ?? (() => undefined);
  const failures = new FailureWindow(PAIR_FAILURE_LIMIT, PAIR_FAILURE_WINDOW_MS);
  const clients = new Set<{ conn: WsConnection; device: RemoteDevice; link: boolean }>();
  const root = resolve(opts.rendererDir);
  let boundPort = opts.port;

  const refuse = (res: ServerResponse, code: number, text: string): void => {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end(text);
  };

  const serveFile = (req: IncomingMessage, res: ServerResponse, urlPath: string): void => {
    const host = String(req.headers.host ?? '');
    if (urlPath === '/' || urlPath === '/index.html') {
      const index = join(root, 'index.html');
      if (!existsSync(index)) { refuse(res, 503, 'SkynetOS has no built renderer yet. On the PC: npm run build:app'); return; }
      const html = rewriteIndexHtml(readFileSync(index, 'utf8'), host);
      res.writeHead(200, {
        'Content-Type': TYPES['.html']!, 'Cache-Control': 'no-store',
        'Content-Security-Policy': remoteCsp(host), ...SECURITY_HEADERS
      });
      res.end(html);
      return;
    }
    // Only real files inside the renderer folder: no `..`, no absolute paths, no directories.
    let decoded: string;
    try { decoded = decodeURIComponent(urlPath); } catch { refuse(res, 400, 'bad path'); return; }
    const target = resolve(root, '.' + normalize(decoded).replace(/\\/g, '/'));
    if (target !== root && !target.startsWith(root + sep)) { refuse(res, 404, 'not found'); return; }
    let isFile = false;
    try { isFile = statSync(target).isFile(); } catch { isFile = false; }
    if (!isFile) { refuse(res, 404, 'not found'); return; }
    const type = TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
      ...SECURITY_HEADERS
    });
    res.end(readFileSync(target));
  };

  const readBody = (req: IncomingMessage, limit: number): Promise<string | null> => new Promise((done) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { done(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => done(null));
  });

  const pair = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const now = Date.now();
    if (failures.exceeded(now)) { refuse(res, 429, 'too many pairing attempts'); return; }
    const origin = req.headers.origin;
    if (origin && !originMatchesHost(origin, req.headers.host)) { refuse(res, 403, 'cross-origin'); return; }
    const body = await readBody(req, 4096);
    let parsed: { code?: unknown; name?: unknown } = {};
    try { parsed = JSON.parse(body ?? '') as typeof parsed; } catch { /* stays empty */ }
    const code = typeof parsed.code === 'string' ? parsed.code : '';
    if (!code || !opts.pairing.consume(code)) {
      const count = failures.record(now);
      log(`[remote] pairing refused (${count}/${PAIR_FAILURE_LIMIT})`);
      appendAudit(opts.auditFile, { at: new Date(now).toISOString(), device: '-', channel: 'pair', ok: false, error: 'bad code' });
      if (failures.exceeded(now)) { log('[remote] too many bad codes or tokens: turning remote off'); opts.onTooManyFailures?.(); }
      res.writeHead(401, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
      res.end(JSON.stringify({ ok: false, error: 'THAT CODE IS WRONG OR EXPIRED — make a new one on the PC' }));
      return;
    }
    const name = typeof parsed.name === 'string' ? parsed.name : 'device';
    // A copy of SkynetOS pairing as this PC's moon says so here, once (docs/15-LINK.md).
    const kind = (parsed as { kind?: unknown }).kind === 'satellite' ? 'satellite' as const : undefined;
    const { device, token } = opts.devices.issue(name, new Date(), kind);
    log(`[remote] paired "${device.name}"${kind ? ' as a satellite' : ''}`);
    appendAudit(opts.auditFile, { at: new Date().toISOString(), device: device.id, channel: 'pair', ok: true });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(JSON.stringify({ ok: true, token, device: { id: device.id, name: device.name, ...(device.kind ? { kind: device.kind } : {}) } }));
  };

  const server: Server = createServer((req, res) => {
    if (!hostAllowed(req.headers.host, boundPort, opts.allowedHosts)) { refuse(res, 421, 'misdirected request'); return; }
    const urlPath = (req.url ?? '/').split('?')[0]!;
    if (req.method === 'POST' && urlPath === '/pair') { void pair(req, res); return; }
    if (req.method === 'GET' || req.method === 'HEAD') { serveFile(req, res, urlPath); return; }
    refuse(res, 405, 'method not allowed');
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/ws' || !hostAllowed(req.headers.host, boundPort, opts.allowedHosts) || !originMatchesHost(req.headers.origin, req.headers.host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    // Read now, from the request that opened the connection: who the tunnel says it is forwarding for.
    // EVERY `X-Forwarded-For` line, each as it was sent (`headers` would join two lines into one):
    // the tunnel writes exactly one, and anything else is not read as the tunnel's.
    const peer = req.socket.remoteAddress;
    const forwardedFor: string | readonly string[] | undefined = req.headersDistinct?.['x-forwarded-for'] ?? req.headers['x-forwarded-for'];
    const origin = (): RemoteOrigin => {
      // This PC's addresses are read at each call. If they cannot be read, no address can be said to be somebody else's.
      let own: readonly string[] = [];
      try { own = opts.ownAddresses?.() ?? []; } catch { own = []; }
      return { local: callIsLocal(peer, forwardedFor, own) };
    };
    const conn = upgradeToWebSocket(req, socket, head, REMOTE_MAX_MESSAGE_BYTES);
    if (!conn) return;

    let client: { conn: WsConnection; device: RemoteDevice; link: boolean } | null = null;
    const send = (message: ServerMessage): void => conn.send(JSON.stringify(message));
    const authTimer = setTimeout(() => { if (!client) conn.close(4401, 'auth timeout'); }, AUTH_TIMEOUT_MS);

    conn.on('message', (raw: string) => {
      const message = parseClientMessage(raw);
      if (!message) { conn.close(1008, 'bad message'); return; }
      if (message.t === 'ping') { send({ t: 'pong' }); return; }
      if (!client) {
        if (message.t !== 'auth') { conn.close(4401, 'auth first'); return; }
        const device = opts.devices.verify(message.token);
        if (!device) {
          // A bad token counts toward the same lockout as a bad pairing code (docs/07 "Wrong
          // guesses turn it off"). Until 2026-09-23 only codes counted, so a token could be guessed
          // at without limit while the doc said otherwise.
          const now = Date.now();
          const count = failures.record(now);
          log(`[remote] bad token refused (${count}/${PAIR_FAILURE_LIMIT})`);
          appendAudit(opts.auditFile, { at: new Date(now).toISOString(), device: '-', channel: 'auth', ok: false, error: 'bad token' });
          send({ t: 'auth', ok: false, error: 'THIS DEVICE IS NOT PAIRED, OR WAS REVOKED' });
          conn.close(4403, 'unknown device');
          if (failures.exceeded(now)) { log('[remote] too many bad codes or tokens: turning remote off'); opts.onTooManyFailures?.(); }
          return;
        }
        clearTimeout(authTimer);
        // A link connection: asked for by a device that PAIRED as a satellite, on a server that hosts the link.
        const link = message.link === LINK_VERSION && device.kind === 'satellite' && opts.link !== undefined;
        client = { conn, device, link };
        clients.add(client);
        opts.devices.touch(device.id);
        send({ t: 'auth', ok: true, device: { id: device.id, name: device.name }, ...(link ? { link: LINK_VERSION } : {}) });
        log(`[remote] "${device.name}" connected${link ? ' (link)' : ''} (${clients.size} open)`);
        if (link) {
          appendAudit(opts.auditFile, { at: new Date().toISOString(), device: device.id, channel: 'link:open', ok: true });
          try { opts.link!.onOpen(device); } catch (err) { log(`[remote] link open failed: ${(err as Error).message}`); }
        }
        return;
      }
      if (message.t === 'link') {
        // Only on a link connection, and only a frame that reads. Anything else is dropped, not answered.
        if (!client.link) return;
        const up = parseLinkUp(message.m);
        if (!up) return;
        // Beats are every few seconds and say nothing worth a line; a hello and a job's report are kept, without contents.
        if (up.k !== 'beat') appendAudit(opts.auditFile, { at: new Date().toISOString(), device: client.device.id, channel: `link:${up.k}`, ok: true });
        try { opts.link!.onUp(client.device, up); } catch (err) { log(`[remote] link frame failed: ${(err as Error).message}`); }
        return;
      }
      if (message.t !== 'call') return;
      // A link connection carries the link and nothing else: the satellite's page has its own connection for calls.
      if (client.link) { send({ t: 'result', id: message.id, ok: false, error: 'A LINK CONNECTION CARRIES NO CALLS' }); return; }
      const { id, ch, args } = message;
      const at = new Date().toISOString();
      // A dispatch that throws before it returns a promise is an error the client sees, like any other.
      const called = new Promise<unknown>((resolveCall) => { resolveCall(opts.dispatch(ch, args, client!.device, origin())); });
      void called
        .then((value) => {
          send({ t: 'result', id, ok: true, value: value === undefined ? null : value });
          appendAudit(opts.auditFile, { at, device: client!.device.id, channel: ch, ok: true });
        })
        .catch((err: unknown) => {
          const error = (err as Error)?.message ?? String(err);
          send({ t: 'result', id, ok: false, error });
          appendAudit(opts.auditFile, { at, device: client!.device.id, channel: ch, ok: false, error: error.slice(0, 200) });
        });
    });

    conn.on('close', () => {
      clearTimeout(authTimer);
      if (client) {
        clients.delete(client);
        log(`[remote] "${client.device.name}" disconnected (${clients.size} open)`);
        if (client.link) { try { opts.link?.onClose(client.device); } catch { /* the host's own state; nothing to tell a closed socket */ } }
      }
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    // 127.0.0.1 and only 127.0.0.1. See the module header and docs/08.
    server.listen(opts.port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      const address = server.address();
      if (address && typeof address === 'object') boundPort = address.port;
      resolveListen();
    });
  });
  log(`[remote] listening on http://127.0.0.1:${boundPort}`);

  return {
    get port() { return boundPort; },
    broadcast(event: string, payload: unknown): void {
      const text = JSON.stringify({ t: 'event', event, payload } satisfies ServerMessage);
      // Pushed events are for pages. A link connection is a machine, and is sent frames of its own.
      for (const c of clients) if (c.conn.isOpen && !c.link) c.conn.send(text);
    },
    sendLink(deviceId: string, message: LinkDown): boolean {
      let newest: { conn: WsConnection } | null = null;
      for (const c of clients) if (c.link && c.device.id === deviceId && c.conn.isOpen) newest = c;
      if (!newest) return false;
      newest.conn.send(JSON.stringify({ t: 'link', m: message } satisfies ServerMessage));
      return true;
    },
    clientCount: () => clients.size,
    disconnect(deviceId: string): number {
      let closed = 0;
      for (const c of clients) {
        if (c.device.id !== deviceId) continue;
        c.conn.close(4403, 'device revoked');
        clients.delete(c);
        closed++;
      }
      if (closed) log(`[remote] revoked device closed (${closed} connection${closed === 1 ? '' : 's'})`);
      return closed;
    },
    close: () => new Promise<void>((done) => {
      for (const c of clients) c.conn.close(1001, 'server going away');
      clients.clear();
      server.close(() => done());
      server.closeAllConnections?.();
    })
  };
}
