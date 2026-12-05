/**
 * Live hands for the Workbench: the feed, the route, and who may receive it
 * (docs/14-WORKBENCH.md § Presence; src/main/services/workbench-hands.ts; the two hooks in
 * src/main/services/gesture-os.ts).
 *
 * THE RULE held here, end to end, with the REAL desktop machine: WHILE THE WORKBENCH HAS THE HANDS
 * THE DESKTOP PRESSES NOTHING AND HOLDS NOTHING. Going inside lets go first (a button that was down
 * comes up before a single sample is sent to the window); inside, the very hand that was clicking a
 * moment ago produces no button, no movement, no wheel; nothing arms the desktop meanwhile, by ARM,
 * by a sentence or by a shown hand; and coming out leaves it PAUSED, never armed.
 *
 * And the contract: `workbench:hands` is an EVENT to the JARVIS window alone. Nothing can ask for it:
 * there is no channel, so no agent and no phone, and main's one `send` is to that window's webContents.
 *
 * THE MAP (`workbench:world`, src/main/services/workbench-world.ts) is held the same way: an event in
 * no invokable list, the store's whole snapshot sent on entering, again when a slot changes hands or
 * the disk's answer changed, and to no window but that one.
 *
 * The daemon and the injector are fakes that speak the real interfaces; time is a fake clock. Nothing
 * is spawned, no camera is opened and no input is injected anywhere.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: undefined, BrowserWindow: undefined, globalShortcut: undefined, screen: undefined }));
vi.mock('../src/main/services/confirm-window.js', () => ({ confirmBounds: () => [], nativeQuestionOpen: () => false, onNativeQuestion: () => () => {} }));
vi.mock('../src/main/services/home.js', () => ({ programRoot: () => 'X:/repo' }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ gesture: {} }), setGestureOsEnabled: () => ({ ok: true }) }));

import type { CheckLine, DaemonCalibration, DaemonCheck, DaemonHello, FrameHand, HandFrame } from '@shared/hand-frame.js';
import { POSES, mulberry32, type HandPose } from '@shared/hand-synth.js';
import { METRIC_POSES, metricFrame, metricHand } from '@shared/hand-synth-metric.js';
import { createOsControl, type OsStepInput } from '@shared/gesture-os.js';
import { gestureOsConfig } from '@shared/gesture-os-settings.js';
import { AGENT_METHODS, CHANNELS, CONFIRM_ALLOWED, EVENTS, HOLOGRAM_ALLOWED, REMOTE_METHODS, VISION_METHODS, VISION_SHARED, VOICE_METHODS, WORKBENCH_EVENTS, WORKBENCH_METHODS } from '@shared/ipc.js';
import * as ipcModule from '@shared/ipc.js';
import { SlotTable, WORLD_SLOTS, slotGraph, snapshotOf, type WorldSnapshot } from '@shared/workbench-slots.js';
import { WORLD_CHECK_MS, WORLD_FLAGS_EVERY, createWorkbenchWorld, type WorkbenchWorldDeps } from '../src/main/services/workbench-world.js';
import type { DisplayRect, HeldState, InjectReport, OsCommand, VirtualDesktop } from '@shared/os-command.js';
import type { WorkbenchHandSample } from '@shared/workbench-hands.js';
import { insideAfter, workbenchHasHands, type WorkbenchRequest } from '@shared/workbench-layout.js';
import type { DaemonEvent, DaemonStartResult, DaemonState, GestureDaemon } from '../src/main/services/gesture-daemon.js';
import type { GestureInjector, InjectorStatus } from '../src/main/services/gesture-inject.js';
import { WIRE_VERSION } from '../src/inject/wire.js';
import { SAY_ARM_INSIDE, SAY_IN_WORKBENCH, createGestureOs, type GestureOsDeps, type GestureOsService } from '../src/main/services/gesture-os.js';
import { WORKBENCH_RECHECK_MS, createWorkbenchFeed, type HandRoute, type WorkbenchFeedDeps } from '../src/main/services/workbench-hands.js';

const FRAME = 1000 / 60;
const T0 = 1_795_000_000_000;
const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const DESK: VirtualDesktop = { x: 0, y: 0, width: 1920, height: 1080, displays: [PRIMARY] };
const OPEN = POSES.openRelaxed;
/** The machine's own pinch, whatever its vocabulary is this week (test/gesture-os-service.test.ts presses with the same). */
const PINCH = METRIC_POSES.pinch;

/* ────────────────────────── the feed alone ────────────────────────── */

function feedRig(over: Partial<WorkbenchFeedDeps> = {}) {
  const log: string[] = [];
  const sent: WorkbenchHandSample[] = [];
  const state = { has: true, sendOk: true };
  const feed = createWorkbenchFeed({
    send: (sample) => { log.push('send'); if (!state.sendOk) return false; sent.push(sample); return true; },
    setRoute: (route) => { log.push(`route:${route}`); },
    windowHasWorkbench: () => state.has,
    log: (line) => { log.push(`log ${line}`); },
    ...over
  });
  let seq = 0;
  let t = 0;
  const frame = (hands: FrameHand[] = [metricHand(POSES.open, { at: [0.05, 0, 0] })]): HandFrame => { t += FRAME; return metricFrame({ seq: seq++, tMs: t, hands }); };
  const play = (ms: number, hands?: FrameHand[]): void => { for (let i = 0; i < Math.round(ms / FRAME); i++) feed.frame(frame(hands), 9000 + t); };
  return { feed, log, sent, state, play };
}

describe('the feed: frames become samples only while the Workbench has the hands', () => {
  it('sends nothing until the window has the Workbench layout, and tells the gesture service BEFORE the first sample', () => {
    const rig = feedRig();
    expect(rig.feed.route()).toBe('desktop');
    rig.play(500);
    expect(rig.log).toEqual([]);
    rig.feed.follow(true);
    expect(rig.log).toEqual(['route:workbench']);
    rig.play(100);
    expect(rig.log.slice(0, 2)).toEqual(['route:workbench', 'send']);
    expect(rig.sent).toHaveLength(6);
    expect(rig.feed.stats()).toEqual({ sent: 6, unsent: 0 });
    // Asked again, nothing is said twice.
    rig.feed.follow(true);
    expect(rig.log.filter((l) => l.startsWith('route'))).toEqual(['route:workbench']);
  });

  it('a sample carries the palm, its direction, the reading, the hand, its side, and the times; never a joint, never a picture', () => {
    const rig = feedRig();
    rig.feed.follow(true);
    const right = metricHand(POSES.open, { at: [0.05, 0.02, 0.01], id: 3 });
    const left = metricHand(POSES.fistThumbBeside, { at: [-0.2, 0, 0], id: 8, chirality: 'left' });
    rig.play(FRAME, [left, right]);
    const s = rig.sent[0]!;
    expect(Object.keys(s).sort()).toEqual(['frame', 'hands', 'pipelineMs', 'presence', 'seq', 't']);
    expect(s.hands.map((h) => [h.id, h.side, h.reading.pose])).toEqual([[3, 'right', 'open'], [8, 'left', 'fist']]);
    expect(Object.keys(s.hands[0]!).sort()).toEqual(['conf', 'id', 'normal', 'palm', 'reading', 'side']);
    expect(Object.keys(s.hands[0]!.reading).sort()).toEqual(['aperture2', 'apertureSource', 'confidence', 'curl', 'pointing', 'pose', 'together']);
    expect(s.hands[0]!.palm).toEqual(right.palm);
    expect(s.hands[0]!.normal).toEqual(right.palm_normal);
    expect(s.frame).toBe('desk');
    expect(s.pipelineMs).toBe(2);
    // Small: sixty of these a second is a few kilobytes.
    expect(JSON.stringify(s).length).toBeLessThan(900);
    // An empty frame is sent too: the window must know the feed is alive to say NO HAND and not NO DATA.
    rig.play(FRAME, []);
    expect(rig.sent[1]).toMatchObject({ hands: [], presence: false });
  });

  it('coming out gives the hands back, and stops sending at once', () => {
    const rig = feedRig();
    rig.feed.follow(true);
    rig.play(100);
    rig.feed.follow(false);
    expect(rig.feed.route()).toBe('desktop');
    const n = rig.sent.length;
    rig.play(500);
    expect(rig.sent).toHaveLength(n);
    expect(rig.log.filter((l) => l.startsWith('route'))).toEqual(['route:workbench', 'route:desktop']);
  });

  it('a window that stopped being the Workbench without saying so is noticed within a second, and the route goes back', () => {
    const rig = feedRig();
    rig.feed.follow(true);
    rig.play(300);
    rig.state.has = false;
    rig.play(WORKBENCH_RECHECK_MS + 50);
    expect(rig.feed.route()).toBe('desktop');
    expect(rig.log[rig.log.length - 1]).toBe('route:desktop');
    // Not being able to tell is "no": the hands go back to the (paused) desktop.
    const blind = feedRig({ windowHasWorkbench: () => { throw new Error('the window is gone'); } });
    blind.feed.follow(true);
    blind.play(50);
    expect(blind.feed.route()).toBe('desktop');
    expect(blind.sent).toEqual([]);
  });

  it('if the gesture service cannot be told to stand down, the Workbench does not get the hands', () => {
    const rig = feedRig({ setRoute: (route: HandRoute) => { if (route === 'workbench') throw new Error('no service'); } });
    rig.feed.follow(true);
    expect(rig.feed.route()).toBe('desktop');
    rig.play(200);
    expect(rig.sent).toEqual([]);
    expect(rig.log.some((l) => l.startsWith('log the gesture service did not take the route workbench'))).toBe(true);
  });

  it('a sample that cannot be sent is counted and nothing else: no throw, no route change', () => {
    const rig = feedRig();
    rig.feed.follow(true);
    rig.state.sendOk = false;
    rig.play(100);
    expect(rig.feed.stats()).toEqual({ sent: 0, unsent: 6 });
    expect(rig.feed.route()).toBe('workbench');
    const thrower = feedRig({ send: () => { throw new Error('webContents destroyed'); } });
    thrower.feed.follow(true);
    expect(() => thrower.play(50)).not.toThrow();
    expect(thrower.feed.stats().unsent).toBe(3);
  });
});

/* ────────────────────────── who may receive it ────────────────────────── */

const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');

describe('`workbench:hands` is an event for the JARVIS window alone', () => {
  it('is an event and not a channel: nothing can ask main for hands', () => {
    expect(EVENTS as readonly string[]).toContain('workbench:hands');
    expect(CHANNELS as readonly string[]).not.toContain('workbench:hands');
    /*
     * REWRITTEN 2026-11-30 (wave 3): this line used to say "the only Workbench channel is the layout".
     * The Workbench now has exactly three invokable channels (WORKBENCH_METHODS): the layout, a deed,
     * and a tick for the wrist. What this test is FOR still holds, and is said of each by its payload:
     * none of the three is about hands. The layout answers a status, a deed answers done-or-refused in
     * words, a tick answers one boolean; nothing can ask main for a hand sample.
     */
    expect([...WORKBENCH_METHODS]).toEqual(['hologram:setWorkbench', 'hologram:deed', 'hologram:tick']);
    expect((CHANNELS as readonly string[]).filter((c) => /workbench|hands?\b/i.test(c))).toEqual(['hologram:setWorkbench']);
    const contract = read('packages/shared/ipc.ts');
    expect(contract).toContain("'hologram:deed': (deed: WorkbenchDeed, by: DeedBy) => DeedResult;");
    expect(contract).toContain("'hologram:tick': (kind: WindowTickKind) => boolean;");
    for (const list of [AGENT_METHODS, REMOTE_METHODS, VOICE_METHODS, VISION_METHODS, VISION_SHARED, CONFIRM_ALLOWED, HOLOGRAM_ALLOWED, WORKBENCH_METHODS] as readonly (readonly string[])[]) {
      expect(list).not.toContain('workbench:hands');
      expect(list.filter((c) => /^workbench:/.test(c))).toEqual([]);
    }
  });

  it("main's one send is to the JARVIS window's own webContents: not the board, not a remote device", () => {
    const index = read('src/main/index.ts');
    // Named once in main's wiring, in a send to `hologramWindow()`.
    expect(index.match(/'workbench:hands'/g)).toHaveLength(1);
    const at = index.indexOf("'workbench:hands'");
    const block = index.slice(index.lastIndexOf('initWorkbenchHands({', at), index.indexOf('setGestureOsFrameTap(', at));
    expect(block).toMatch(/const holo = hologramWindow\(\);\s+if \(!holo \|\| holo\.webContents\.isLoading\(\)\) return false;\s+holo\.webContents\.send\('workbench:hands' satisfies EventName, sample\);/);
    expect(block).not.toMatch(/toBoard|boardWindow|broadcast|remote/i);
    // Nowhere else in main is it sent: not from the service, not from the remote server, not from ipc.ts.
    for (const file of ['src/main/ipc.ts', 'src/main/services/workbench-hands.ts', 'src/main/services/gesture-os.ts', 'src/main/services/hologram-window.ts']) {
      expect(read(file), file).not.toMatch(/\.send\([^)]*workbench:hands/);
    }
  });

  it('the route follows the GLOBE: the one place it is set from a window is the answer to `hologram:setWorkbench`, and the window closing', () => {
    const ipc = read('src/main/ipc.ts');
    // The hands first (the desktop lets go before anything else happens), then the map (`workbench:world`, below).
    // The hands by where the globe is (the layout, or inside in the window as it is); the map is handed the layout's
    // `on` and asks that same fact itself (`layout`, services/workbench-world.ts).
    /*
     * REWRITTEN 2026-11-30 (wave 3). The handler used to be those three lines and `return status`. It is
     * now, in this order: the stations kept (a request that carries only them returns before anything is
     * laid out or followed); the layout; the hands; the map; then, ONLY when the request says where the
     * globe is (`on` or `inside`, never for a sound or a display alone), what changed and the agents follow
     * the same one fact; and the answer carries the stations.
     */
    expect(ipc).toMatch(/'hologram:setWorkbench': \(req\) => \{\s+const kept = keepStations\(req\);\s+if \(kept\.alone\) return withStations\(hologramStatus\(\), kept\);\s+const status = setHologramWorkbench\(req\);\s+workbenchHandsFollow\(hologramWorkbenchHasHands\(\)\);\s+workbenchWorldFollow\(status\.workbench\?\.on === true\);\s+if \(req\?\.on !== undefined \|\| req\?\.inside !== undefined\) \{\s+workbenchSinceFollow\(hologramWorkbenchHasHands\(\)\);\s+workbenchAgentsFollow\(hologramWorkbenchHasHands\(\)\);\s+\}\s+return withStations\(status, kept\);\s+\}/);
    expect(ipc.match(/workbenchHandsFollow\(/g)).toHaveLength(1);
    expect(ipc.match(/workbenchSinceFollow\(/g)).toHaveLength(1);
    expect(ipc.match(/workbenchAgentsFollow\(/g)).toHaveLength(1);
    const index = read('src/main/index.ts');
    expect(index).toContain('onHologramClosed(() => workbenchFeed.follow(false));');
    expect(index).toContain('setRoute: (route) => setGestureOsRoute(route)');
    // The gesture service's two hooks are reachable from no channel.
    expect(ipc).not.toMatch(/setGestureOsRoute|setGestureOsFrameTap/);
  });

  it('one answer decides it everywhere: the request, the once-a-second look, and every change main makes by itself', () => {
    const index = read('src/main/index.ts');
    const block = index.slice(index.indexOf('initWorkbenchHands({'), index.indexOf('initWorkbenchWorld({'));
    // The look that hands the route back when the window stopped being the Workbench asks the SAME question the
    // request does: asked of the layout alone, it would take the hands from a globe inside in the window within a second.
    expect(block).toContain('windowHasWorkbench: () => hologramWorkbenchHasHands(),');
    expect(block).not.toMatch(/windowHasWorkbench: \(\) => workbenchLayoutStatus\(\)/);
    // A reload, a dead page, a display that went: the route is worked out again at once, by the feed's own `follow`.
    expect(block).toContain('onHologramWorkbenchHands((has) => workbenchFeed.follow(has));');
    // And that answer is the layout file's one rule over the two things main keeps: nothing else is in it.
    const main = read('src/main/services/hologram-window.ts');
    expect(main).toMatch(/export function hologramWorkbenchHasHands\(\): boolean \{\s+return workbenchHasHands\(workbench !== null, insideInWindow\);\s+\}/);
    // `inside` is written in the request's answer and cleared where a page or its window goes: nowhere else.
    const code = main.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code.match(/insideInWindow = /g)).toHaveLength(4);
    expect(code).toContain('let insideInWindow = false;');
    expect(code.match(/insideInWindow = false;/g)).toHaveLength(3);
    expect(code).toContain('insideInWindow = inside;');
    expect(code.match(/setInside\(/g)).toHaveLength(4);
    expect(code).toContain("const pageGone = (): void => { if (win === created) setInside(false); };");
    expect(code).toContain("created.webContents.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) pageGone(); });");
    expect(code).toContain("created.webContents.on('render-process-gone', pageGone);");
    expect(code).toContain('setInside(win !== null && !win.isDestroyed() && insideAfter(insideInWindow, want));');
    // No channel reads or writes it but the layout's own, and no setting holds it: it is this run's, this page's.
    expect(read('src/main/ipc.ts')).not.toMatch(/insideInWindow|setInside/);
    expect([...read('src/main/services/settings.ts').matchAll(/export function (setHologramWorkbench\w+)/g)].map((m) => m[1])).toEqual(['setHologramWorkbenchDisplay', 'setHologramWorkbenchSound']);
  });

  it('the feed module can press nothing: it imports no Electron, no injector and no input command', () => {
    const source = read('src/main/services/workbench-hands.ts');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(['@shared/hand-frame.js', '@shared/workbench-hands.js']);
    // The code, without its comments (which say in words where the samples go).
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/gesture-inject|os-command|SendInput|OsCommand|webContents|ipcMain|require\(/);
  });

  it('the window subscribes to the event and asks for nothing', () => {
    const page = read('src/renderer/hologram/useWorkbench.ts');
    expect(page).toContain("window.skynet.on('workbench:hands'");
    // REWRITTEN 2026-11-30 (wave 3): "the only channel the page side of the Workbench invokes is the layout" is no
    // longer true. It invokes the Workbench's own three (WORKBENCH_METHODS: the layout, a deed, a tick).
    const invoked = [...page.matchAll(/\['([a-zA-Z]+:[a-zA-Z]+)'\]/g)].map((m) => m[1]);
    expect(invoked).toContain('hologram:setWorkbench');
    // Whatever else it invokes is a channel that EXISTS and that the JARVIS window is allowed (its own older ones:
    // a line said aloud, the session filter). A name main does not have, or one this window may not call, fails here.
    expect([...new Set(invoked)].filter((c) => !(HOLOGRAM_ALLOWED as readonly string[]).includes(c!))).toEqual([]);
    // And none of them hands it a hand: hands arrive as the event above, and only as that.
    expect([...new Set(invoked)].filter((c) => /hands?|frame|sample/i.test(c!))).toEqual([]);
  });
});

/* ────────────────────────── the map: `workbench:world` ────────────────────────── */

/** The store's part, with the REAL slot table and the real `snapshotOf`; the disk's answers are a fake's. */
function worldRig(over: Partial<WorkbenchWorldDeps> = {}) {
  const table = new SlotTable(slotGraph(WORLD_SLOTS), { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] });
  const flags = new Map<string, { dir?: boolean; missing?: boolean }>();
  const state = { has: true, sendOk: true, flagsRev: 0, asked: 0, at: 5000 };
  const sent: WorldSnapshot[] = [];
  const log: string[] = [];
  const tickers: { fn: () => void; ms: number; id: number }[] = [];
  /** What the next look at the disk will find, resolved when the test says so. */
  const answers: { resolve: (changed: number) => void; reject: (err: Error) => void }[] = [];
  let ids = 1;
  const snapshot = (): WorldSnapshot => snapshotOf(table, { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] }, state.at, (path) => flags.get(path));
  const world = createWorkbenchWorld({
    snapshot,
    rev: () => table.rev * 1_000_003 + state.flagsRev,
    refreshFlags: () => { state.asked++; return new Promise<number>((resolve, reject) => { answers.push({ resolve, reject }); }); },
    send: (snap) => { if (!state.sendOk) return false; sent.push(snap); return true; },
    windowHasWorkbench: () => state.has,
    setTicker: (fn, ms) => { const id = ids++; tickers.push({ fn, ms, id }); return id; },
    clearTicker: (handle) => { const i = tickers.findIndex((t) => t.id === handle); if (i >= 0) tickers.splice(i, 1); },
    log: (line) => { log.push(line); },
    ...over
  });
  /** `n` looks, a second apart: what the ticker does. */
  const looks = (n = 1): void => { for (let i = 0; i < n; i++) for (const t of [...tickers]) t.fn(); };
  /** The disk answered: `changed` answers are different from before. */
  const answer = async (changed: number, mark?: () => void): Promise<void> => {
    mark?.();
    if (changed > 0) state.flagsRev++;
    answers.shift()!.resolve(changed);
    await Promise.resolve(); await Promise.resolve();
  };
  return { world, table, flags, state, sent, log, tickers, answers, looks, answer, snapshot };
}

describe('`workbench:world`: the whole map, to the JARVIS window alone, and only while it has the Workbench', () => {
  it('is an event and not a channel, and is in NO invokable list by any name', () => {
    expect(EVENTS as readonly string[]).toContain('workbench:world');
    expect(CHANNELS as readonly string[]).not.toContain('workbench:world');
    // Every list of names the bridge, an agent, a phone or a window is served from: all of them, found by reading the module.
    // (The two lists of EVENTS are not invokable lists: EVENTS, and WORKBENCH_EVENTS, which names this one.)
    const lists = Object.entries(ipcModule).filter(([name, value]) => name !== 'EVENTS' && name !== 'WORKBENCH_EVENTS' && Array.isArray(value) && value.every((v) => typeof v === 'string')) as [string, readonly string[]][];
    expect(lists.map(([name]) => name)).toEqual(expect.arrayContaining(['CHANNELS', 'AGENT_METHODS', 'REMOTE_METHODS', 'VISION_METHODS', 'VOICE_METHODS', 'VISION_SHARED', 'HOLOGRAM_ALLOWED', 'CONFIRM_ALLOWED', 'WINDOW_METHODS', 'GESTURE_OS_METHODS', 'WORKBENCH_METHODS']));
    for (const [name, list] of lists) {
      expect(list, name).not.toContain('workbench:world');
      expect(list.filter((c) => /world/i.test(c)), name).toEqual([]);
    }
    // REWRITTEN 2026-11-30 (wave 3): "two events and still one channel" is now FOUR events and THREE channels,
    // exactly these, and no `workbench:*` name is invokable.
    expect((EVENTS as readonly string[]).filter((e) => /workbench/i.test(e))).toEqual(['workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents']);
    expect([...WORKBENCH_EVENTS]).toEqual(['workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents']);
    expect([...WORKBENCH_METHODS]).toEqual(['hologram:setWorkbench', 'hologram:deed', 'hologram:tick']);
    expect((CHANNELS as readonly string[]).filter((c) => /^workbench:/.test(c))).toEqual([]);
  });

  it('a snapshot is sent on ENTERING: nothing before, the store\'s whole map at once, before any look', () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/src/main/index.ts', 1000);
    rig.table.claim('C:/dev/SkynetOS/src/main/ipc.ts', 1001);
    rig.table.claim('C:/dev/other/readme.md', 1002);
    // Outside the Workbench nothing is sent and nothing ticks, however much the map changes.
    expect(rig.sent).toEqual([]);
    expect(rig.tickers).toEqual([]);
    rig.world.follow(true);
    expect(rig.sent).toHaveLength(1);
    // What the store returns, untouched: the payload is the store's own type and nothing is added or left out.
    expect(rig.sent[0]).toEqual(rig.snapshot());
    expect(Object.keys(rig.sent[0]!).sort()).toEqual(['at', 'containers', 'entries', 'n', 'rev', 'roots']);
    expect(rig.sent[0]!.entries.map((e) => e.path).sort()).toEqual(['c:/dev/other/readme.md', 'c:/dev/skynetos/src/main/index.ts', 'c:/dev/skynetos/src/main/ipc.ts']);
    expect(rig.sent[0]!.n).toBe(WORLD_SLOTS);
    // One ticker, once a second; and the disk was asked at once, so a file that is gone is drawn broken soon.
    expect(rig.tickers.map((t) => t.ms)).toEqual([WORLD_CHECK_MS]);
    expect(rig.state.asked).toBe(1);
    expect(rig.world.stats()).toEqual({ sent: 1, unsent: 0 });
  });

  it('a slot changing hands sends the map again at the next look: once for a burst, and never when nothing changed', async () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    rig.world.follow(true);
    await rig.answer(0);
    // Ten seconds in which nothing changed: not one more message.
    rig.looks(10);
    expect(rig.sent).toHaveLength(1);
    // A file that already has its slot is used again: nobody's slot changed, nothing is sent.
    rig.table.claim('C:/dev/SkynetOS/a.ts', 2000);
    rig.looks(1);
    expect(rig.sent).toHaveLength(1);
    // Fifty files claim slots between two looks: one message, carrying all of them.
    for (let i = 0; i < 50; i++) rig.table.claim(`C:/dev/SkynetOS/src/part-${i}/index.ts`, 3000 + i);
    rig.looks(1);
    expect(rig.sent).toHaveLength(2);
    expect(rig.sent[1]!.entries).toHaveLength(51);
    expect(rig.sent[1]!.rev).toBeGreaterThan(rig.sent[0]!.rev);
    rig.looks(5);
    expect(rig.sent).toHaveLength(2);
    // One that gives its slot up is a change of hands too.
    rig.table.release('C:/dev/SkynetOS/a.ts');
    rig.looks(1);
    expect(rig.sent).toHaveLength(3);
    expect(rig.sent[2]!.entries.some((e) => e.path === 'c:/dev/skynetos/a.ts')).toBe(false);
  });

  it('the disk is asked every third look and never twice at once; only an answer that changed sends the map, and a path that is gone stays on it, broken', async () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/kept.ts', 1000);
    rig.table.claim('C:/dev/SkynetOS/gone.ts', 1001);
    rig.world.follow(true);
    expect(rig.state.asked).toBe(1);
    // The first answer has not come back: the looks that would ask again do not.
    rig.looks(WORLD_FLAGS_EVERY * 2);
    expect(rig.state.asked).toBe(1);
    await rig.answer(0);
    expect(rig.sent).toHaveLength(1);
    rig.looks(WORLD_FLAGS_EVERY - 1);
    expect(rig.state.asked).toBe(1);
    rig.looks(1);
    expect(rig.state.asked).toBe(2);
    // This time one path no longer resolves: the map goes again, at once, with that entry marked and still there.
    await rig.answer(1, () => { rig.flags.set('c:/dev/skynetos/gone.ts', { missing: true }); });
    expect(rig.sent).toHaveLength(2);
    expect(rig.sent[1]!.entries.find((e) => e.path === 'c:/dev/skynetos/gone.ts')).toMatchObject({ missing: true });
    expect(rig.sent[1]!.entries).toHaveLength(2);
    // And it is not sent a second time by the next look.
    rig.looks(2);
    expect(rig.sent).toHaveLength(2);
    // A disk that could not be asked is said, and the map stays as it was.
    rig.looks(1);
    expect(rig.state.asked).toBe(3);
    rig.answers.shift()!.reject(new Error('EIO'));
    await Promise.resolve(); await Promise.resolve();
    expect(rig.log).toEqual(['the disk could not be asked about the map: EIO']);
    expect(rig.sent).toHaveLength(2);
    rig.looks(WORLD_FLAGS_EVERY);
    expect(rig.state.asked).toBe(4);
  });

  it('a map that could not be sent (the page still loading) is sent at the next look; a send that throws is counted and nothing else', () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    rig.state.sendOk = false;
    rig.world.follow(true);
    expect(rig.sent).toEqual([]);
    expect(rig.world.stats()).toEqual({ sent: 0, unsent: 1 });
    rig.state.sendOk = true;
    rig.looks(1);
    expect(rig.sent).toHaveLength(1);
    rig.looks(3);
    expect(rig.sent).toHaveLength(1);
    const thrower = worldRig({ send: () => { throw new Error('webContents destroyed'); } });
    expect(() => { thrower.world.follow(true); thrower.looks(2); }).not.toThrow();
    expect(thrower.world.stats()).toEqual({ sent: 0, unsent: 3 });
    expect(thrower.log[0]).toBe('the map could not be sent: webContents destroyed');
    expect(thrower.world.following()).toBe(true);
  });

  it('asked for again while inside (a reloaded page, another display): the whole map again, and still one ticker', () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    rig.world.follow(true);
    rig.world.follow(true);
    expect(rig.sent).toHaveLength(2);
    expect(rig.sent[1]).toEqual(rig.sent[0]);
    expect(rig.tickers).toHaveLength(1);
  });

  it('coming out stops it: no ticker, no message, and a late answer from the disk sends nothing', async () => {
    const rig = worldRig();
    rig.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    rig.world.follow(true);
    rig.world.follow(false);
    expect(rig.world.following()).toBe(false);
    expect(rig.tickers).toEqual([]);
    rig.table.claim('C:/dev/SkynetOS/b.ts', 2000);
    await rig.answer(1, () => { rig.flags.set('c:/dev/skynetos/a.ts', { missing: true }); });
    rig.looks(5);
    expect(rig.sent).toHaveLength(1);
    // Going in again starts from the whole map as it now is.
    rig.world.follow(true);
    expect(rig.sent).toHaveLength(2);
    expect(rig.sent[1]!.entries).toHaveLength(2);
    expect(rig.sent[1]!.entries.find((e) => e.path === 'c:/dev/skynetos/a.ts')).toMatchObject({ missing: true });
  });

  it('a window that stopped being the Workbench without saying so is noticed at the next look, and nothing more is sent', () => {
    const rig = worldRig();
    rig.world.follow(true);
    rig.state.has = false;
    rig.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    rig.looks(1);
    expect(rig.world.following()).toBe(false);
    expect(rig.tickers).toEqual([]);
    expect(rig.sent).toHaveLength(1);
    // Not being able to tell is "no".
    const blind = worldRig({ windowHasWorkbench: () => { throw new Error('the window is gone'); } });
    blind.world.follow(true);
    blind.table.claim('C:/dev/SkynetOS/a.ts', 1000);
    blind.looks(1);
    expect(blind.world.following()).toBe(false);
    expect(blind.sent).toHaveLength(1);
  });

  it("main's one send is to the JARVIS window's own webContents, carrying the store's map: no other window, no remote device", () => {
    const index = read('src/main/index.ts');
    expect(index.match(/'workbench:world'/g)).toHaveLength(1);
    const at = index.indexOf("'workbench:world'");
    const block = index.slice(index.lastIndexOf('initWorkbenchWorld({', at), index.indexOf('onHologramClosed(() => workbenchMap.follow(false));', at));
    expect(block).toMatch(/const holo = hologramWindow\(\);\s+if \(!holo \|\| holo\.webContents\.isLoading\(\)\) return false;\s+holo\.webContents\.send\('workbench:world' satisfies EventName, snapshot\);/);
    expect(block).not.toMatch(/toBoard|boardWindow|broadcast|remote|getAllWindows/i);
    // The payload and the two questions are the store's own functions, unwrapped.
    expect(block).toContain('snapshot: () => worldSnapshot(),');
    expect(block).toContain('rev: () => worldRev(),');
    expect(block).toContain('refreshFlags: () => refreshWorldFlags(),');
    expect(index).toContain('onHologramClosed(() => workbenchMap.follow(false));');
    // Nowhere else in main is it sent, and the three fan-outs that reach other windows or a phone never carry it.
    for (const file of ['src/main/ipc.ts', 'src/main/services/workbench-world.ts', 'src/main/services/workbench-hands.ts', 'src/main/services/globe-atlas-store.ts', 'src/main/services/hologram-window.ts', 'src/main/services/activity-feed.ts']) {
      expect(read(file), file).not.toMatch(/\.send\([^)]*workbench:world/);
      expect(read(file), file).not.toMatch(/(?:toBoard|toBoardAndHologram|remoteBroadcast|sendToHologram)\(\s*'workbench:world'/);
    }
    expect(index).not.toMatch(/(?:toBoard|toBoardAndHologram|remoteBroadcast)\(\s*'workbench:world'/);
    // It follows the layout from one place, and no channel reaches the store's map.
    const ipc = read('src/main/ipc.ts');
    expect(ipc.match(/workbenchWorldFollow\(/g)).toHaveLength(1);
    expect(ipc).not.toMatch(/worldSnapshot|refreshWorldFlags|worldRev/);
  });

  it('the module can open, read and press nothing: it imports one type and holds no window', () => {
    const source = read('src/main/services/workbench-world.ts');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['@shared/workbench-slots.js']);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/webContents|ipcMain|BrowserWindow|node:fs|require\(|readFile/);
  });
});

/* ────────────────────────── the rule, with the real machine ────────────────────────── */

class Clock {
  now = T0;
  mono = 1000;
  private tickers: { every: number; next: number; fn: () => void; id: number }[] = [];
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private nextId = 1;
  setTimer = (fn: () => void, ms: number): unknown => { const id = this.nextId++; this.timers.push({ at: this.mono + ms, fn, id }); return id; };
  clearTimer = (handle: unknown): void => { this.timers = this.timers.filter((t) => t.id !== handle); };
  setTicker = (fn: () => void, ms: number): unknown => { const id = this.nextId++; this.tickers.push({ every: ms, next: this.mono + ms, fn, id }); return id; };
  clearTicker = (handle: unknown): void => { this.tickers = this.tickers.filter((t) => t.id !== handle); };
  advance(ms: number): void {
    const end = this.mono + ms;
    for (;;) {
      const timer = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      const ticker = this.tickers.filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!timer && !ticker) break;
      const due = timer && (!ticker || timer.at <= ticker.next) ? timer.at : ticker!.next;
      this.now += due - this.mono; this.mono = due;
      if (timer && due === timer.at) { this.timers = this.timers.filter((t) => t !== timer); timer.fn(); } else if (ticker) { ticker.next += ticker.every; ticker.fn(); }
    }
    this.now += end - this.mono; this.mono = end;
  }
}

const HELLO: DaemonHello = {
  type: 'hello', v: 1, daemon: '0.1.0', source: 'orbbec', device: { name: 'Orbbec Gemini 335', serial: 'CP1234', firmware: '1.4.60', usb: 'usb3' },
  model: { name: 'mediapipe-hands', runtime: 'gpu', warm_ms: 12 }, t_mono_ns: 1, t_wall_ms: T0
};
const LINES: CheckLine[] = [
  { n: 1, id: 'sidecar', state: 'pass', value: 'daemon 0.1.0' }, { n: 2, id: 'camera-link', state: 'pass', value: 'Gemini 335' },
  { n: 3, id: 'camera-streams', state: 'pass', value: '60 fps' }, { n: 4, id: 'depth-quality', state: 'pass', value: '91 %' },
  { n: 5, id: 'camera-moved', state: 'skip', value: 'none' }, { n: 6, id: 'model', state: 'pass', value: 'gpu' },
  { n: 7, id: 'watch-link', state: 'skip', value: 'no watch' }, { n: 8, id: 'watch-clock', state: 'skip', value: 'no watch' }
];

class FakeDaemon implements GestureDaemon {
  phase: DaemonState['phase'] = 'stopped';
  private frames = new Set<(frame: HandFrame, receivedAt: number) => void>();
  private events = new Set<(event: DaemonEvent) => void>();
  start(): Promise<DaemonStartResult> { this.phase = 'ready'; return Promise.resolve({ ok: true, hello: HELLO }); }
  stop(): Promise<void> { this.phase = 'stopped'; return Promise.resolve(); }
  state(): DaemonState {
    return { phase: this.phase, hello: this.phase === 'ready' ? HELLO : null, status: null, port: 7421, watchPort: null, version: '0.1.0', restarts: 0, say: null, checkRefused: null, stderrTail: [], counters: { messages: 0, frames: 0, parseFailures: 0, seqGaps: 0, handsDropped: 0 } };
  }
  check(): Promise<DaemonCheck | null> { return Promise.resolve({ type: 'check', lines: LINES, took_ms: 900 }); }
  haptic(): boolean { return true; }
  mode(): boolean { return true; }
  watch(): boolean { return true; }
  pushCalibration(_calibration: DaemonCalibration | null): boolean { return true; }
  onFrame(cb: (frame: HandFrame, receivedAt: number) => void): () => void { this.frames.add(cb); return () => this.frames.delete(cb); }
  onEvent(cb: (event: DaemonEvent) => void): () => void { this.events.add(cb); return () => this.events.delete(cb); }
  deliver(frame: HandFrame, receivedAt: number): void { for (const cb of this.frames) cb(frame, receivedAt); }
}

/** The injector's owner, and a model of the helper behind it: it holds what it is told to hold. */
class FakeInjector implements GestureInjector {
  held: HeldState = { left: false, right: false, ctrl: false };
  cursor = { x: 960, y: 540 };
  batches: OsCommand[][] = [];
  private seq = 0;
  private reports = new Set<(report: InjectReport, seq: number, detail: never) => void>();
  send(commands: readonly OsCommand[]): number {
    this.batches.push([...commands]);
    for (const c of commands) {
      if (c.op === 'move') this.cursor = { x: c.x, y: c.y };
      else if (c.op === 'button') this.held = { ...this.held, [c.button]: c.down };
      else if (c.op === 'ctrl') this.held = { ...this.held, ctrl: c.down };
      else if (c.op === 'release' || c.op === 'recover') this.held = { left: false, right: false, ctrl: false };
    }
    return ++this.seq;
  }
  onReport(cb: (report: InjectReport, seq: number, detail: never) => void): () => void { this.reports.add(cb); return () => this.reports.delete(cb); }
  onStatus(): () => void { return () => undefined; }
  status(): InjectorStatus {
    return { phase: 'ready', mightHold: { ...this.held }, owed: { left: false, right: false, ctrl: false }, recoveryOwed: false, restarts: 0, info: { wire: WIRE_VERSION, pid: 4242, dpiBefore: 0, dpiAfter: 2, elevated: false, dry: false, inputSize: 40, hook: true } };
  }
  releaseAll(): Promise<boolean> { return Promise.resolve(true); }
  dispose(): Promise<void> { return Promise.resolve(); }
  report(): void {
    const report: InjectReport = { held: { ...this.held }, cursor: { ...this.cursor }, physicalAt: null, blocked: false, console: false, desktop: DESK, sent: this.batches.length, failed: 0 };
    for (const cb of this.reports) cb(report, this.seq, { clicksByHand: 0 } as never);
  }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise<void>((res) => setImmediate(res)); };

/** Everything that is INPUT: what must never be written while the Workbench has the hands. */
const isInput = (c: OsCommand): boolean => c.op === 'button' || c.op === 'move' || c.op === 'wheel' || c.op === 'ctrl';

class Rig {
  readonly clock = new Clock();
  readonly daemon = new FakeDaemon();
  readonly injector = new FakeInjector();
  readonly inputs: OsStepInput[] = [];
  readonly tapped: { seq: number; atMs: number }[] = [];
  readonly svc: GestureOsService;
  private seq = 0;
  private gesture: unknown = { os: { enabled: false } };

  constructor() {
    const deps: GestureOsDeps = {
      config: () => gestureOsConfig(this.gesture),
      writeEnabled: (on) => { this.gesture = { os: { enabled: on } }; return { ok: true }; },
      createDaemon: () => this.daemon,
      createInjector: () => this.injector,
      createMachine: (config) => { const real = createOsControl(config); return { step: (input) => { this.inputs.push(input); return real.step(input); } }; },
      confirmRects: () => [],
      nativeQuestion: () => false,
      agentRects: () => [],
      automationRecent: () => false,
      pendingRecovery: () => null,
      showIndicator: () => true,
      calibration: () => null,
      displays: () => DESK.displays,
      elevated: () => Promise.resolve(false),
      registerStopKey: () => true,
      unregisterStopKey: () => undefined,
      publish: () => undefined,
      now: () => this.clock.now,
      perfNow: () => this.clock.mono,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
      setTicker: this.clock.setTicker,
      clearTicker: this.clock.clearTicker,
      log: () => undefined,
      expectedWire: WIRE_VERSION,
      onFrame: (frame, atMs) => { this.tapped.push({ seq: frame.seq, atMs }); }
    };
    this.svc = createGestureOs(deps);
    // The helper's own idle reports, as the real one sends them.
    this.clock.setTicker(() => this.injector.report(), 60);
  }

  async on(): Promise<void> {
    const reply = this.svc.setEnabled(true);
    await settle();
    this.injector.report();
    await settle();
    await reply;
  }

  frame(hands: FrameHand[]): void {
    this.clock.advance(FRAME);
    this.daemon.deliver(metricFrame({ seq: this.seq++, tMs: this.clock.mono, hands }), this.clock.mono - 0.25);
  }

  play(ms: number, pose: HandPose): void {
    const rng = mulberry32(5);
    for (let i = 0; i < Math.round(ms / FRAME); i++) this.frame([metricHand(pose, { at: [0, 0, 0], noiseM: 0.0004, rng })]);
  }

  /** An open hand offered, then the machine's pinch, held: the left button is down. */
  pinchAndHold(): void {
    this.play(500, OPEN);
    this.play(400, PINCH);
  }

  inputSince(batch: number): OsCommand[] { return this.injector.batches.slice(batch).flat().filter(isInput); }
}

describe('while the Workbench has the hands, the desktop presses nothing and holds nothing', () => {
  it('CONTROL: armed and on the desktop route, this very hand does press the left button', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.resume('hand').ok).toBe(true);
    expect(rig.svc.status().phase).toBe('armed');
    rig.pinchAndHold();
    expect(rig.injector.held.left).toBe(true);
    expect(rig.inputSince(0).some((c) => c.op === 'button' && c.button === 'left' && c.down)).toBe(true);
  });

  it('going inside lets go FIRST, and from then on the same hand produces no input at all', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.resume('hand');
    rig.pinchAndHold();
    expect(rig.injector.held.left).toBe(true);

    const before = rig.injector.batches.length;
    rig.svc.setRoute('workbench');
    // The first thing the injector heard was a release, in the same turn: nothing is held.
    expect(rig.injector.batches[before]![0]).toMatchObject({ op: 'release' });
    expect(rig.injector.held).toEqual({ left: false, right: false, ctrl: false });
    expect(rig.svc.route()).toBe('workbench');
    // 2026-12-05: armed going in, so it says a person's press that takes the globe out goes on on the desktop
    // (test/gesture-os-service.test.ts, "ARM opens the Workbench"). Paused here all the same.
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_INSIDE });

    // Two seconds of the hand that was just clicking: open, pinch, hold, open, pinch again.
    const mark = rig.injector.batches.length;
    const steps = rig.inputs.length;
    for (let i = 0; i < 2; i++) { rig.play(300, OPEN); rig.play(400, PINCH); rig.play(300, OPEN); }
    expect(rig.inputSince(mark)).toEqual([]);
    expect(rig.injector.held).toEqual({ left: false, right: false, ctrl: false });
    // Every step the machine took inside was a paused one, and none asked it to resume.
    const inside = rig.inputs.slice(steps);
    expect(inside.length).toBeGreaterThan(100);
    expect(inside.every((input) => input.facts.paused === true)).toBe(true);
    expect(inside.some((input) => input.resume === true)).toBe(false);
  });

  it('nothing arms the desktop from inside: not ARM, not a sentence, not a hand held up', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.setRoute('workbench');
    const arm = rig.svc.resume('hand');
    // 2026-12-05: ARM inside is taken as "go on on the desktop when I come out by my own press"; it arms nothing here.
    expect(arm).toMatchObject({ ok: true, say: SAY_ARM_INSIDE, status: { phase: 'paused' } });
    const sentence = rig.svc.resume('sentence');
    // Refused; with ARM pressed, it says the way that does arm (his own press out) rather than "stays paused".
    expect(sentence).toMatchObject({ ok: false, say: SAY_ARM_INSIDE });
    // The show-hand motion (open, close, open), which a sentence's wait would arm on: nothing is waiting, nothing arms.
    rig.play(400, OPEN); rig.play(500, POSES.fist); rig.play(500, OPEN);
    expect(rig.svc.status().phase).toBe('paused');
    rig.play(400, PINCH);
    expect(rig.inputSince(0)).toEqual([]);
    expect(rig.inputs.some((input) => input.resume === true)).toBe(false);
  });

  it('a wait for a shown hand that was open when the Workbench took the hands is closed, and cannot arm inside', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.resume('sentence')).toMatchObject({ ok: true, code: 'show-hand' });
    rig.svc.setRoute('workbench');
    rig.play(400, OPEN); rig.play(400, POSES.fist); rig.play(500, OPEN);
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.inputs.some((input) => input.resume === true)).toBe(false);
  });

  it('coming out leaves it PAUSED, never armed: the hand still presses nothing until a person arms it again', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.resume('hand');
    expect(rig.svc.status().phase).toBe('armed');
    rig.svc.setRoute('workbench');
    rig.play(500, OPEN);
    rig.svc.setRoute('desktop');
    expect(rig.svc.route()).toBe('desktop');
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.svc.status().say).not.toBe(SAY_IN_WORKBENCH);
    const mark = rig.injector.batches.length;
    rig.pinchAndHold();
    expect(rig.inputSince(mark)).toEqual([]);
    expect(rig.inputs.some((input) => input.resume === true && input.atMs > 0 && rig.inputs.indexOf(input) > 5)).toBe(false);
    // ARM, pressed by a person, afterwards: armed again, and now it presses.
    expect(rig.svc.resume('hand').ok).toBe(true);
    rig.play(300, OPEN);
    rig.pinchAndHold();
    expect(rig.injector.held.left).toBe(true);
  });

  it('the switch going on while already inside ends paused and stays so; the camera runs and the frames are tapped', async () => {
    const rig = new Rig();
    rig.svc.setRoute('workbench');
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ enabled: true, phase: 'paused' });
    // 2026-12-05: ARM inside arms nothing here (it is kept for the way out, by his press): still paused.
    expect(rig.svc.resume('hand').status.phase).toBe('paused');
    rig.pinchAndHold();
    expect(rig.inputSince(0)).toEqual([]);
    // The Workbench needs the switch on and nothing armed: every frame reached the tap, on the service's one clock.
    expect(rig.tapped).toHaveLength(Math.round(500 / FRAME) + Math.round(400 / FRAME));
    for (let i = 1; i < rig.tapped.length; i++) {
      expect(rig.tapped[i]!.seq).toBe(rig.tapped[i - 1]!.seq + 1);
      expect(rig.tapped[i]!.atMs - rig.tapped[i - 1]!.atMs).toBeCloseTo(FRAME, 2);
    }
  });

  it('the feed and the service together: inside, samples flow and the desktop is silent; outside, neither', async () => {
    const rig = new Rig();
    const sent: WorkbenchHandSample[] = [];
    const feed = createWorkbenchFeed({ send: (s) => { sent.push(s); return true; }, setRoute: (route) => rig.svc.setRoute(route), windowHasWorkbench: () => true, log: () => undefined });
    // The tap is wired after the rig is made, as index.ts wires it after the service exists.
    const tap = rig.tapped;
    const forward = (): void => { /* frames are forwarded below from the rig's own tap record */ };
    void forward;
    await rig.on();
    rig.svc.resume('hand');
    const deliver = (ms: number, pose: HandPose): void => {
      const from = tap.length;
      rig.play(ms, pose);
      // Each tapped frame goes to the feed exactly as the service's `onFrame` would hand it over.
      for (let i = from; i < tap.length; i++) feed.frame(metricFrame({ seq: tap[i]!.seq, tMs: tap[i]!.atMs - T0, hands: [metricHand(pose, { at: [0, 0, 0] })] }), tap[i]!.atMs);
    };
    deliver(300, OPEN);
    expect(sent).toEqual([]);
    feed.follow(true);
    expect(rig.svc.status().phase).toBe('paused');
    const mark = rig.injector.batches.length;
    deliver(400, OPEN);
    deliver(300, PINCH);
    expect(sent.length).toBe(Math.round(400 / FRAME) + Math.round(300 / FRAME));
    expect(rig.inputSince(mark)).toEqual([]);
    feed.follow(false);
    expect(rig.svc.status().phase).toBe('paused');
    const n = sent.length;
    deliver(300, PINCH);
    expect(sent).toHaveLength(n);
    expect(rig.inputSince(mark)).toEqual([]);
  });

  /*
   * INSIDE IN THE WINDOW (2026-11-30). No display could be filled, so the window's Workbench layout is OFF from
   * first to last, and the globe is inside all the same: the page said so (`hologram:setWorkbench { inside: true }`).
   * The route is then `workbench` by the page's word alone, and the rule above must hold exactly as it does for the
   * fullscreen. Main's two facts and its one answer are the layout file's own functions (`insideAfter`,
   * `workbenchHasHands`: what services/hologram-window.ts keeps and returns, held against the real module in
   * test/workbench-window.test.ts); the feed is the real one, wired as index.ts wires it; the machine is the real one.
   */
  function insideRig() {
    const rig = new Rig();
    const sent: WorkbenchHandSample[] = [];
    const main = { layoutOn: false, inside: false };
    const has = (): boolean => workbenchHasHands(main.layoutOn, main.inside);
    // The look once a second asks the SAME question the request's answer does (index.ts `windowHasWorkbench`).
    const feed = createWorkbenchFeed({ send: (s) => { sent.push(s); return true; }, setRoute: (route) => rig.svc.setRoute(route), windowHasWorkbench: has, log: () => undefined });
    /** A request from the page, as main takes it: its word is kept, and the route follows the one answer. */
    const page = (req: WorkbenchRequest): void => { main.inside = insideAfter(main.inside, req); feed.follow(has()); };
    /** Camera frames to the service, and each one it tapped on to the feed, as `onFrame` hands it over. */
    const deliver = (ms: number, pose: HandPose): void => {
      const from = rig.tapped.length;
      rig.play(ms, pose);
      for (let i = from; i < rig.tapped.length; i++) feed.frame(metricFrame({ seq: rig.tapped[i]!.seq, tMs: rig.tapped[i]!.atMs - T0, hands: [metricHand(pose, { at: [0, 0, 0] })] }), rig.tapped[i]!.atMs);
    };
    return { rig, sent, main, feed, page, deliver };
  }
  const NOTHING_HELD: HeldState = { left: false, right: false, ctrl: false };

  it('INSIDE IN THE WINDOW, no display filled: it lets go FIRST, presses and holds nothing for as long as the page\'s word stands, and nothing arms it', async () => {
    const { rig, sent, main, feed, page, deliver } = insideRig();
    await rig.on();
    expect(rig.svc.resume('hand').ok).toBe(true);
    // Armed, on the desktop, and holding the left button down: the worst moment to go inside.
    deliver(500, OPEN);
    deliver(400, PINCH);
    expect(rig.injector.held.left).toBe(true);
    expect(sent).toEqual([]);

    const before = rig.injector.batches.length;
    page({ inside: true });
    expect(main.layoutOn).toBe(false);
    expect(feed.route()).toBe('workbench');
    expect(rig.svc.route()).toBe('workbench');
    // The first thing the injector heard was a release, in the same turn, before a single sample left for the window.
    expect(rig.injector.batches[before]![0]).toMatchObject({ op: 'release' });
    expect(rig.injector.held).toEqual(NOTHING_HELD);
    // 2026-12-05: armed going in, so its words say his own way out goes on on the desktop. Paused here all the same.
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_INSIDE });
    expect(sent).toEqual([]);

    // Three seconds of the hand that was just clicking: past three of the feed's looks at whether the window still
    // has the hands. Asked of the layout alone, the first look would have handed them back to the desktop.
    const mark = rig.injector.batches.length;
    const steps = rig.inputs.length;
    for (let i = 0; i < 3; i++) { deliver(300, OPEN); deliver(400, PINCH); deliver(300, OPEN); }
    expect(3000).toBeGreaterThan(2 * WORKBENCH_RECHECK_MS);
    expect(feed.route()).toBe('workbench');
    expect(rig.svc.route()).toBe('workbench');
    expect(sent).toHaveLength(3 * (2 * Math.round(300 / FRAME) + Math.round(400 / FRAME)));
    expect(rig.inputSince(mark)).toEqual([]);
    expect(rig.injector.held).toEqual(NOTHING_HELD);
    // Every step the machine took meanwhile was a paused one, and none asked it to resume.
    const inside = rig.inputs.slice(steps);
    expect(inside.length).toBeGreaterThan(150);
    expect(inside.every((input) => input.facts.paused === true)).toBe(true);
    expect(inside.some((input) => input.resume === true)).toBe(false);

    // Nothing arms the desktop from in here: not ARM, not a sentence, not a hand held up; and a request that is
    // not a word about the globe (the sound, the D key) changes nothing about who has the hands.
    // (2026-12-05: ARM is answered, and kept for his own way out; it arms nothing in here.)
    expect(rig.svc.resume('hand')).toMatchObject({ ok: true, say: SAY_ARM_INSIDE, status: { phase: 'paused' } });
    expect(rig.svc.resume('sentence')).toMatchObject({ ok: false, say: SAY_ARM_INSIDE });
    deliver(400, OPEN); deliver(500, POSES.fist); deliver(500, OPEN);
    page({ sound: 'full' });
    page({ display: 'next' });
    deliver(400, PINCH);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_INSIDE });
    expect(feed.route()).toBe('workbench');
    expect(rig.inputSince(mark)).toEqual([]);
    expect(rig.inputs.slice(steps).some((input) => input.resume === true)).toBe(false);
  });

  it('INSIDE IN THE WINDOW: coming out leaves it PAUSED, never armed, by `inside: false` and by `on: false` alike', async () => {
    for (const out of [{ inside: false }, { on: false }] as WorkbenchRequest[]) {
      const { rig, sent, feed, page, deliver } = insideRig();
      await rig.on();
      rig.svc.resume('hand');
      expect(rig.svc.status().phase).toBe('armed');
      page({ inside: true });
      deliver(1200, OPEN);
      const steps = rig.inputs.length;
      page(out);
      expect(feed.route()).toBe('desktop');
      expect(rig.svc.route()).toBe('desktop');
      expect(rig.svc.status().phase).toBe('paused');
      expect(rig.svc.status().say).not.toBe(SAY_IN_WORKBENCH);
      // The hand that was armed before it went in presses nothing now, and no sample leaves for the window.
      const mark = rig.injector.batches.length;
      const n = sent.length;
      deliver(500, OPEN);
      deliver(400, PINCH);
      expect(rig.inputSince(mark)).toEqual([]);
      expect(rig.injector.held).toEqual(NOTHING_HELD);
      expect(sent).toHaveLength(n);
      expect(rig.inputs.slice(steps).some((input) => input.resume === true)).toBe(false);
      // ARM, pressed by a person, afterwards: armed again, and now it presses.
      expect(rig.svc.resume('hand').ok).toBe(true);
      rig.play(300, OPEN);
      rig.pinchAndHold();
      expect(rig.injector.held.left).toBe(true);
    }
  });

  it('INSIDE IN THE WINDOW, and the page goes without a word (a reload, a closed window): the hands come back PAUSED, at once when main says so and within a second if nobody did', async () => {
    // Main cleared the word and told the feed (hologram-window.ts `pageGone`; index.ts `onHologramWorkbenchHands`).
    const told = insideRig();
    await told.rig.on();
    told.rig.svc.resume('hand');
    told.page({ inside: true });
    told.deliver(600, PINCH);
    told.main.inside = false;
    told.feed.follow(workbenchHasHands(told.main.layoutOn, told.main.inside));
    expect(told.rig.svc.route()).toBe('desktop');
    expect(told.rig.svc.status().phase).toBe('paused');

    // Nobody told the feed: its own look finds the word gone.
    const quiet = insideRig();
    await quiet.rig.on();
    quiet.rig.svc.resume('hand');
    quiet.page({ inside: true });
    const steps = quiet.rig.inputs.length;
    quiet.deliver(600, OPEN);
    quiet.main.inside = false;
    const mark = quiet.rig.injector.batches.length;
    quiet.deliver(WORKBENCH_RECHECK_MS + 50, PINCH);
    expect(quiet.feed.route()).toBe('desktop');
    expect(quiet.rig.svc.route()).toBe('desktop');
    expect(quiet.rig.svc.status().phase).toBe('paused');
    // Held down the whole time, on both sides of the hand-back: not one button, not one movement.
    quiet.deliver(600, PINCH);
    expect(quiet.rig.inputSince(mark)).toEqual([]);
    expect(quiet.rig.injector.held).toEqual(NOTHING_HELD);
    expect(quiet.rig.inputs.slice(steps).some((input) => input.resume === true)).toBe(false);
  });
});

describe('the two hooks in the gesture service are the whole of the change', () => {
  const service = read('src/main/services/gesture-os.ts');
  it('each is marked WORKBENCH, and there are no others', () => {
    expect(service).toContain("paused: userPaused || route === 'workbench',");
    // 2026-12-05: the same refusal; its words say so when his own press out will arm the desktop (SAY_ARM_INSIDE).
    expect(service).toContain("if (route === 'workbench') return refuse(carry ? SAY_ARM_INSIDE : SAY_IN_WORKBENCH);");
    expect(service).toMatch(/if \(deps\.onFrame\) \{\s+try \{ deps\.onFrame\(frame, at\);/);
    // The route is written in one method and nowhere else.
    expect(service.match(/route = 'workbench'/g)).toHaveLength(1);
    expect(service.match(/route = 'desktop'/g)).toHaveLength(1);
    // Going in: paused and let go BEFORE the route is taken.
    const into = service.slice(service.indexOf("if (next === 'workbench') {"), service.indexOf("route = 'workbench';"));
    expect(into).toMatch(/userPaused = true;\s+pendingResume = false;\s+letGo\('paused'\);/);
    // Coming out never resumes.
    const out = service.slice(service.indexOf("route = 'desktop';"), service.indexOf('route: () => route'));
    expect(out).toContain('userPaused = true;');
    expect(out).not.toMatch(/pendingResume = true|armNow\(/);
  });

  it('the service still originates no command but `release`', () => {
    const ops = [...service.matchAll(/\{ op: '([a-z]+)'/g)].map((m) => m[1]);
    expect([...new Set(ops)]).toEqual(['release']);
  });
});
