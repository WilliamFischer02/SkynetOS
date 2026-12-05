/**
 * A remote call from THIS PC while hands can press (review 3, finding F8; 2026-11-30).
 *
 * WHAT WAS FOUND. While hands are armed a pinch is a real left click (docs/13). Main keeps a pinch
 * off every SkynetOS window that shows an agent's terminal or its permission prompt (docs/13 S6,
 * `agentSurfaceBounds`): the console window among them. But the console is also a web page a paired
 * device opens (docs/08, docs/12 § From the phone), and that page can be opened in a browser ON THIS
 * PC. A browser is not a SkynetOS window, so the veto does not cover it: a pinch on its ACCEPT strip
 * answered an agent's permission prompt, by way of the remote door.
 *
 * THE RULE. Main knows where a paired device's call comes from. The remote server binds 127.0.0.1
 * and nothing else, so the socket's own peer is always this machine: either a browser on it, or the
 * tunnel (`tailscale serve`) forwarding for a device elsewhere, which names that device in
 * `X-Forwarded-For`. A call is FROM THIS PC unless main can see, positively, that it is another
 * machine's: exactly one forwarded address, in Tailscale's own ranges, that is not this PC's
 * (`callRoute`, below; review 4, F13: until then it was "unless the header names something that is
 * not this PC's own address", which a guest of this PC, a LAN address and three spellings of
 * loopback all were). And a call from this PC, while a pinch can press, is refused for anything that
 * types into or answers an agent, stops something, or that the board itself would ask about first
 * while hands are armed (src/renderer/ui/armedConfirm.ts `ARMED_ASKS`: the page cannot ask, because
 * the confirmation window is the desktop's). In words: HANDS ARE ARMED AT THIS PC.
 *
 * A phone on the tailnet is unaffected, armed or not: William holding it is not a hand in the
 * air. And not armed, nothing here refuses anything.
 *
 * What it cannot tell apart: his real mouse in that browser from a pinch in it. Both are refused
 * while hands are armed; he pauses gestures, or uses the console window, which a pinch cannot press.
 * And a device that reaches this PC through any tunnel but Tailscale's (docs/08: Cloudflare is the
 * fallback) is not told apart from this PC either: while hands are armed here it is refused the
 * same things, in the same words.
 *
 * It lives in main, not in packages/shared: no page is handed these channel names to call by
 * (test/armed-confirm.test.ts holds that of every shared file).
 *
 * Pure. The lists below are TOTAL over `REMOTE_METHODS`: a channel added to the remote door fails the
 * typecheck here (and test/review3-typing-remote.test.ts) until someone decides which side it is on.
 */
import type { RemoteMethod } from '@shared/ipc.js';

/** Refused from this PC while hands can press. Channel, and what it does. */
export const LOCAL_ARMED_REFUSED = {
  'console:write': "sends keys into an agent's terminal: Enter at a prompt answers it",
  'console:send': 'types a line into an agent and presses Enter',
  'console:start': 'WITH A TASK ONLY: hands a running agent a task, typed with its Enter. A plain START is not held up',
  'console:groupPost': 'types a message into every member of a group',
  'console:choose': 'types /model or /effort into a running agent',
  'console:answerRequest': 'grants or declines what an agent asked for',
  'console:restart': "ends an agent's session and starts it again",
  'console:setFolders': 'changes where an agent works and the folders it may use',
  'console:groupRemove': 'takes a group chat off the console',
  'session:stop': 'kills a running session',
  'service:stop': 'ends a running process',
  'phantom:approve': 'writes a recommended node into the board',
  'phantom:dismiss': 'deletes a recommendation',
  'mailbox:send': "sends mail that is read into the next agent session's briefing",
  'mailbox:archive': 'moves a message out of the inbox',
  'away:sleepNow': 'can start an unattended agent at once'
} as const satisfies Partial<Record<RemoteMethod, string>>;

/**
 * Decided, and NOT refused: it reads, shows, starts or adds, as a pinch on the board itself may
 * (the board's own rule: opening and starting are what a click is for; every board edit is on
 * Ctrl+Z, and a destructive one is already refused from any remote device).
 */
export const LOCAL_ARMED_ALLOWED = [
  'board:load', 'board:loadRoom', 'board:list', 'app:version', 'settings:read',
  'target:resolveNode', 'target:resolveBoard', 'target:verify', 'mosaic:forNode', 'mosaic:boardTile',
  'usage:summary', 'usage:routes', 'hardware:snapshot', 'models:status', 'away:status', 'away:wake',
  'prompt:send', 'prompt:build', 'mailbox:list', 'artifact:resolve', 'artifact:resolveBoard',
  'explorer:list', 'watch:board', 'node:add', 'node:paste', 'jarvis:summon', 'avatar:frames', 'avatar:status',
  'task:status', 'task:runNow', 'session:start', 'session:list', 'session:resumeCommand',
  'service:start', 'service:list', 'service:tail', 'phantom:list', 'phantom:propose',
  'command:apply', 'command:undo', 'command:redo', 'command:history',
  'console:roster', 'console:status', 'console:buffer', 'console:resize', 'console:seen',
  'console:env', 'console:prefs', 'console:setMain', 'console:feed', 'console:ci', 'console:vault', 'console:upload',
  'console:groupSave', 'console:groupFeed', 'console:candidates', 'console:addAgent', 'console:loadout',
  'console:browse', 'console:requests'
] as const satisfies readonly RemoteMethod[];

/** Every remote channel is on exactly one of the two lists: a new one does not compile until it is. */
type Undecided = Exclude<RemoteMethod, keyof typeof LOCAL_ARMED_REFUSED | (typeof LOCAL_ARMED_ALLOWED)[number]>;
export const EVERY_REMOTE_CHANNEL_IS_DECIDED: [Undecided] extends [never] ? true : never = true;

/* ───────────────────────────── where a call comes from ───────────────────────────── */

/*
 * AN ADDRESS IS A NUMBER (review 4, F13; 2026-11-30). Until then addresses were compared as text, and
 * a call was another machine's whenever the tunnel's header named anything that was not, letter for
 * letter, loopback or one of this PC's own. So `0::1`, `::0001` and `::ffff:7f00:1` (loopback, spelled
 * three other ways) were another machine, and so was 172.28.80.5: the range of a WSL2 or Hyper-V guest
 * of this very PC, whose window is on this desktop where a pinch can press it.
 *
 * Now every address is PARSED, to the one number it is, and compared as that number. And the rule is
 * turned round: nothing is another machine for want of looking like this one (`callRoute`, below).
 */

/** One address: IPv4 as 32 bits, IPv6 as 128. An IPv4 address written inside IPv6 (`::ffff:a.b.c.d`) IS that IPv4 address. */
type Address = { v: 4; n: number } | { v: 6; n: bigint };

/** Dotted decimal, four parts, each 0 to 255 with no leading zero (`010` is octal to some readers and ten to others: not read). */
function parseIpv4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n;
}

/** RFC 4291 text: up to eight groups of one to four hex digits, at most one `::`, an IPv4 tail allowed in the last 32 bits. */
function parseIpv6(text: string): bigint | null {
  if (!/^[0-9a-f:.]{2,45}$/.test(text)) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (half: string, last: boolean): number[] | null => {
    if (half === '') return [];
    const out: number[] = [];
    const parts = half.split(':');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.includes('.')) {
        // Dotted decimal stands for the LAST two groups, and nowhere else.
        if (!last || i !== parts.length - 1) return null;
        const v4 = parseIpv4(part);
        if (v4 === null) return null;
        out.push(Math.floor(v4 / 65536), v4 % 65536);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };
  const head = groupsOf(halves[0]!, halves.length === 1);
  const tail = halves.length === 2 ? groupsOf(halves[1]!, true) : [];
  if (head === null || tail === null) return null;
  let groups: number[];
  if (halves.length === 2) {
    // `::` stands for one or more groups of zeros.
    if (head.length + tail.length > 7) return null;
    groups = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  let n = 0n;
  for (const group of groups) n = (n << 16n) | BigInt(group);
  return n;
}

/**
 * Text to the address it is, or null when it is not ONE address. A port is allowed and dropped
 * (`a.b.c.d:port`, `[v6]:port`: the form some proxies write), and so are the brackets alone. A zone
 * (`%12`) is dropped only where `zone` allows it: an interface's own address carries one, a forwarded
 * address has no business with one.
 */
function parseAddress(raw: unknown, zone: boolean): Address | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim().toLowerCase();
  if (!text || text.length > 64) return null;
  const bracketed = /^\[([^\]]*)\](?::(\d{1,5}))?$/.exec(text);
  if (bracketed) {
    if (bracketed[2] !== undefined && Number(bracketed[2]) > 65535) return null;
    text = bracketed[1]!;
    if (!text.includes(':')) return null;
  } else {
    const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(text);
    if (withPort) {
      if (Number(withPort[2]) > 65535) return null;
      text = withPort[1]!;
    }
  }
  if (zone) {
    const at = text.indexOf('%');
    if (at > 0) text = text.slice(0, at);
  }
  if (!text.includes(':')) {
    const v4 = parseIpv4(text);
    return v4 === null ? null : { v: 4, n: v4 };
  }
  const v6 = parseIpv6(text);
  if (v6 === null) return null;
  // ::ffff:a.b.c.d, however it is spelled: the IPv4 address itself.
  if (v6 >> 32n === 0xffffn) return { v: 4, n: Number(v6 & 0xffffffffn) };
  return { v: 6, n: v6 };
}

const sameAddress = (a: Address, b: Address): boolean => a.v === b.v && a.n === b.n;

/** 127.0.0.0/8, and ::1. */
const isLoopback = (a: Address): boolean => (a.v === 4 ? Math.floor(a.n / 0x1000000) === 127 : a.n === 1n);

/**
 * Tailscale's own ranges: 100.64.0.0/10 for IPv4, fd7a:115c:a1e0::/48 for IPv6. Every device of a
 * tailnet has its addresses in these, and `tailscale serve` names the caller by one of them.
 */
const inTailnet = (a: Address): boolean => (a.v === 4 ? Math.floor(a.n / 0x400000) === 0x64400000 / 0x400000 : a.n >> 80n === 0xfd7a115ca1e0n);

/** The routes a call can have come by. The words are fixed: a test names each (test/review4-remote.test.ts). */
export const CALL_ROUTES = {
  /** The peer is not loopback. The server listens on 127.0.0.1 only, so this is not a connection it takes. */
  foreign: 'not from loopback: not a call this server takes',
  /** Loopback, and nobody forwarded for: a browser or a program on this PC, straight to the port. */
  straight: 'straight to the port, on this PC',
  /** Loopback, the tunnel forwarding for one of THIS PC's own tailnet addresses: a browser here, by the tunnel's name. */
  tunnelHere: 'through the tunnel, from this PC',
  /** Loopback, the tunnel forwarding for one tailnet address that is not this PC's: the phone. */
  tunnelElsewhere: 'through the tunnel, from another machine of the tailnet',
  /** Loopback, and something was forwarded for that does not say "another machine of the tailnet". */
  unclear: 'forwarded, with nothing that says another machine: taken to be this PC'
} as const;

export interface CallRoute {
  /** True unless main can see, positively, that the call is another machine's. */
  local: boolean;
  route: (typeof CALL_ROUTES)[keyof typeof CALL_ROUTES];
}

/**
 * Where does this call come from?
 *
 * `peer`: the socket's remote address. `forwardedFor`: every `X-Forwarded-For` of the request that
 * opened the connection (one string a header line; an array, one entry a line). `own`: the addresses
 * this PC has now (`os.networkInterfaces()`).
 *
 * HOW A CALL ARRIVES (remote-server.ts, docs/08). The server listens on 127.0.0.1 and nowhere else:
 * no LAN address, no tailnet address. So there are two routes and no third:
 *   - straight to the port, from a browser or a program ON THIS PC: nobody is forwarded for;
 *   - through `tailscale serve`, which runs on this PC, accepts the tailnet's HTTPS and connects on to
 *     127.0.0.1, naming the device it forwards for in ONE `X-Forwarded-For`: that device's tailnet
 *     address. That is the only way a phone arrives.
 *
 * THE RULE: A CALL IS ANOTHER MACHINE'S ONLY WHEN WHAT MAIN CAN SEE SAYS SO, POSITIVELY. All of:
 *   - the peer is loopback (anything else is not a call this server takes);
 *   - exactly one address is forwarded for, on one header line;
 *   - it parses as an address;
 *   - it lies in Tailscale's ranges (100.64.0.0/10, fd7a:115c:a1e0::/48);
 *   - this PC's own tailnet address is in `own`, so main can tell the two apart, and it is not that one.
 * Everything else is THIS PC: no forwarded address, more than one, one that does not parse, a
 * private-LAN or virtual-adapter range (a WSL2 or Hyper-V guest of this PC is in one), a public
 * address (a tunnel other than Tailscale's: not told apart, so not exempt), any spelling of loopback,
 * and any tailnet address while this PC's own cannot be seen.
 *
 * WHAT IT CANNOT TELL, and does not pretend to: a program on this PC that writes the header itself
 * (a browser page cannot, on a WebSocket: that is what keeps a pinch out); and a virtual machine on
 * this PC that has joined the tailnet as a device of its own, which is, to everything main can see,
 * another machine.
 */
export function callRoute(peer: string | undefined, forwardedFor: string | readonly string[] | undefined, own: readonly string[]): CallRoute {
  const from = parseAddress(peer, true);
  if (!from || !isLoopback(from)) return { local: true, route: CALL_ROUTES.foreign };
  if (forwardedFor === undefined) return { local: true, route: CALL_ROUTES.straight };
  const unclear: CallRoute = { local: true, route: CALL_ROUTES.unclear };
  const lines: readonly unknown[] = typeof forwardedFor === 'string' ? [forwardedFor] : forwardedFor;
  if (!Array.isArray(lines)) return unclear;
  // No header line at all, or one with nothing on it: nobody is forwarded for.
  if (lines.length === 0) return { local: true, route: CALL_ROUTES.straight };
  const line: unknown = lines[0];
  if (lines.length === 1 && typeof line === 'string' && !line.trim()) return { local: true, route: CALL_ROUTES.straight };
  // More than one line, or more than one address on the line: not what the tunnel writes.
  if (lines.length !== 1 || typeof line !== 'string' || line.includes(',')) return unclear;
  const named = parseAddress(line, false);
  if (!named || !inTailnet(named)) return unclear;
  const mine: Address[] = [];
  const listed: readonly unknown[] = Array.isArray(own) ? own : [];
  for (const address of listed) {
    const parsed = parseAddress(address, true);
    if (parsed) mine.push(parsed);
  }
  // Is it this PC's own? Main can say no only if it can see this PC's own tailnet address.
  if (!mine.some(inTailnet)) return unclear;
  if (mine.some((address) => sameAddress(address, named))) return { local: true, route: CALL_ROUTES.tunnelHere };
  return { local: false, route: CALL_ROUTES.tunnelElsewhere };
}

/** Does this call come from THIS machine? `callRoute`, and nothing else: true unless it is positively another machine's. */
export function callIsLocal(peer: string | undefined, forwardedFor: string | readonly string[] | undefined, own: readonly string[]): boolean {
  return callRoute(peer, forwardedFor, own).local;
}

/* ───────────────────────────── the refusal ───────────────────────────── */

const REFUSED: ReadonlyMap<string, string> = new Map(Object.entries(LOCAL_ARMED_REFUSED));

/**
 * Why a remote call is refused, or null when it is not. `local`: `callIsLocal`. `armed`:
 * `pinchCanPress` on the gesture service's status; true as well when that could not be asked.
 */
export function localArmedRefusal(channel: string, args: readonly unknown[], local: boolean, armed: boolean): string | null {
  if (!local || !armed) return null;
  const what = REFUSED.get(channel);
  if (what === undefined) return null;
  if (channel === 'console:start') {
    // START alone opens a session, as a click on a chip does. Only a task is typed into a running one.
    // "Alone" is NO task: none given, or blank. Anything else under `prompt` (review 4: an array was
    // let through as "no task") is not a plain START, whatever the handler would then make of it.
    const options = args[2];
    const prompt = options !== null && typeof options === 'object' ? (options as { prompt?: unknown }).prompt : undefined;
    if (prompt === undefined || prompt === null || (typeof prompt === 'string' && !prompt.trim())) return null;
  }
  return `HANDS ARE ARMED AT THIS PC — A PINCH IS A CLICK, AND THIS PAGE IS OPEN ON THE PC ITSELF. "${channel}" ${what.replace(/^WITH A TASK ONLY: /, '').replace(/\. A plain START.*$/, '')}: NOT DONE. PAUSE GESTURES FIRST, OR USE THE CONSOLE WINDOW`;
}

/**
 * THE GATE EVERY REMOTE CALL PASSES (services/remote.ts wraps `callAsRemote` in it). `canPress`:
 * can a pinch press something right now (`pinchCanPress` on the gesture service's status). It is
 * asked only for a call from this PC; if it cannot be asked, the answer is taken to be yes.
 */
export function guardedDispatch(
  dispatch: (channel: string, args: unknown[], deviceId: string) => Promise<unknown>,
  canPress: () => boolean
): (channel: string, args: unknown[], device: { id: string }, origin: { local: boolean }) => Promise<unknown> {
  return (channel, args, device, origin) => {
    let armed = false;
    if (origin.local && REFUSED.has(channel)) {
      try { armed = canPress() === true; } catch { armed = true; }
    }
    const refusal = localArmedRefusal(channel, args, origin.local, armed);
    if (refusal) return Promise.reject(new Error(refusal));
    return dispatch(channel, args, device.id);
  };
}
