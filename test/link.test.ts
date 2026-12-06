import { describe, expect, it } from 'vitest';
import {
  LINK_VERSION,
  SOLO_VIEW,
  addTallies,
  effectiveRole,
  headroom,
  linkAddress,
  linkPageMayLoad,
  manualGate,
  normaliseLinkSettings,
  parseBeat,
  parseHello,
  parseJob,
  parseLinkDown,
  parseLinkUp,
  parseLinkView,
  parseReport,
  peerLine,
  peerTaskRefusal,
  placeWork,
  scheduleGate,
  splitShards,
  taskMachine,
  type LinkRole,
  type MachineFacts,
  type PeerReach,
  type Placement,
  type TaskMachine
} from '../packages/shared/link.js';

/** The link's rules (docs/15-LINK.md): who is who, what a frame may say, where work goes, whose clock fires. */

const m = (over: Partial<MachineFacts> = {}): MachineFacts => ({ up: true, able: true, cores: 8, cpu: 0.1, memFree: 0.6, busy: 0, onBattery: false, ...over });
const never = (): Placement => { throw new Error('placement was asked'); };

describe('roles and addresses', () => {
  it('a machine is solo until a satellite pairs with it, and a satellite by its own setting', () => {
    expect(effectiveRole({ role: 'solo' }, false)).toBe('solo');
    expect(effectiveRole({ role: 'solo' }, true)).toBe('primary');
    expect(effectiveRole({ role: 'satellite' }, false)).toBe('satellite');
    expect(effectiveRole({ role: 'satellite' }, true)).toBe('satellite');
  });

  it('settings read as a satellite only with somewhere to dial', () => {
    expect(normaliseLinkSettings(null)).toEqual({ role: 'solo', primaryUrl: '', wslRunner: false });
    expect(normaliseLinkSettings({ role: 'satellite' }).role).toBe('solo');
    expect(normaliseLinkSettings({ role: 'satellite', primaryUrl: 'https://Desktop.Tail0000.ts.net/', wslRunner: true }))
      .toEqual({ role: 'satellite', primaryUrl: 'https://desktop.tail0000.ts.net', wslRunner: true });
    expect(normaliseLinkSettings({ role: 'satellite', primaryUrl: 'https://example.com' })).toEqual({ role: 'solo', primaryUrl: '', wslRunner: false });
    expect(normaliseLinkSettings({ role: 'primary', primaryUrl: 'https://pc.tail1.ts.net' }).role).toBe('solo');
  });

  it('only the tailnet over https, or loopback with a port, is an address', () => {
    expect(linkAddress('https://desktop.tail0000.ts.net')).toEqual({
      origin: 'https://desktop.tail0000.ts.net', host: 'desktop.tail0000.ts.net',
      ws: 'wss://desktop.tail0000.ts.net/ws', pair: 'https://desktop.tail0000.ts.net/pair'
    });
    expect(linkAddress('http://127.0.0.1:47821/')?.ws).toBe('ws://127.0.0.1:47821/ws');
    for (const bad of ['', 'desktop', 'http://desktop.tail0000.ts.net', 'https://example.com', 'https://ts.net.example.com', 'https://evil.com/.ts.net',
      'https://user:pw@desktop.tail0000.ts.net', 'https://desktop.tail0000.ts.net:8443', 'http://127.0.0.1', 'http://192.168.0.104:47821', 'file:///c:/x']) {
      expect(linkAddress(bad), bad).toBeNull();
    }
  });
});

describe('the laptop\'s window onto the PC', () => {
  const pc = 'https://desktop.tail0000.ts.net';

  it('may ask the PC\'s own address for anything, over https and its socket', () => {
    for (const url of [`${pc}/`, `${pc}/assets/index.js`, `${pc}:443/pair`, 'wss://desktop.tail0000.ts.net/ws', 'https://DESKTOP.tail0000.ts.net/#console']) {
      expect(linkPageMayLoad(url, pc), url).toBe(true);
    }
  });

  it('may ask nothing else: another host, another port, a plain scheme, a name that only starts the same, credentials', () => {
    for (const url of [
      'https://example.com/', 'https://laptop.tail0000.ts.net/', 'https://desktop.tail0000.ts.net.example.com/', 'https://desktop.tail0000.ts.net:8443/',
      'http://desktop.tail0000.ts.net/', 'ws://desktop.tail0000.ts.net/ws', 'https://user:pw@desktop.tail0000.ts.net/', 'https://evil.example/?desktop.tail0000.ts.net',
      'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,<script>1</script>', 'not a url', ''
    ]) {
      expect(linkPageMayLoad(url, pc), url).toBe(false);
    }
  });

  it('with no address set, or one that is not a tailnet address, nothing is allowed but its own away note', () => {
    expect(linkPageMayLoad(`${pc}/`, '')).toBe(false);
    expect(linkPageMayLoad('https://example.com/', 'https://example.com')).toBe(false);
    expect(linkPageMayLoad('data:text/html;charset=utf-8,%3Cb%3ETHE%20PC%20CANNOT%20BE%20REACHED%3C%2Fb%3E', '')).toBe(true);
  });

  it('a loopback address (a test rig) allows that port, plainly, and no other', () => {
    expect(linkPageMayLoad('http://127.0.0.1:47821/', 'http://127.0.0.1:47821')).toBe(true);
    expect(linkPageMayLoad('ws://127.0.0.1:47821/ws', 'http://127.0.0.1:47821')).toBe(true);
    expect(linkPageMayLoad('http://127.0.0.1:9229/json', 'http://127.0.0.1:47821')).toBe(false);
  });
});

describe('a task job, arriving on the laptop', () => {
  it("runs only a task the laptop's own board gives to the laptop or to either machine", () => {
    expect(peerTaskRefusal('root.t', { machine: 'satellite' })).toBeNull();
    expect(peerTaskRefusal('root.t', { machine: 'auto' })).toBeNull();
    expect(peerTaskRefusal('root.t', { machine: 'auto', enabled: true })).toBeNull();
  });

  it("never the PC's own task, though it is on the laptop's board too: no pin, a pin to the PC, or a pin that does not read", () => {
    for (const node of [{}, { machine: 'primary' }, { machine: 'laptop' }, { machine: 7 }, { machine: null }]) {
      expect(peerTaskRefusal('root.t_morning_maintenance', node), JSON.stringify(node)).toContain("THE PC'S TASK");
    }
  });

  it('nor one that is not on this board, or is switched off here', () => {
    expect(peerTaskRefusal('root.gone', null)).toContain('IS NOT A SCHEDULED TASK');
    expect(peerTaskRefusal('root.gone', undefined)).toContain('IS NOT A SCHEDULED TASK');
    expect(peerTaskRefusal('root.t', { machine: 'satellite', enabled: false })).toContain('SWITCHED OFF');
  });
});

describe('RUN NOW, by hand', () => {
  it('runs where it was pressed, unless the task is pinned to the other machine', () => {
    expect(manualGate('solo', 'none', 'primary').fire).toBe('here');
    expect(manualGate('solo', 'none', 'auto').fire).toBe('here');
    expect(manualGate('solo', 'none', 'satellite')).toMatchObject({ fire: 'no', quiet: false });
    expect(manualGate('primary', 'linked', 'primary').fire).toBe('here');
    expect(manualGate('primary', 'linked', 'auto').fire).toBe('here');
    expect(manualGate('primary', 'linked', 'satellite').fire).toBe('peer');
    expect(manualGate('primary', 'away', 'satellite')).toMatchObject({ fire: 'no', quiet: false });
    expect(manualGate('satellite', 'linked', 'satellite').fire).toBe('here');
    expect(manualGate('satellite', 'linked', 'auto').fire).toBe('here');
    const pcs = manualGate('satellite', 'linked', 'primary');
    expect(pcs.fire).toBe('no');
    expect(pcs.reason).toContain("THE PC'S TASK");
  });

  it('never hands a task to a machine that is not linked', () => {
    for (const role of ['solo', 'primary', 'satellite'] as LinkRole[]) {
      for (const reach of ['none', 'reachable', 'away'] as PeerReach[]) {
        for (const machine of ['primary', 'satellite', 'auto'] as TaskMachine[]) {
          expect(manualGate(role, reach, machine).fire, `${role} ${reach} ${machine}`).not.toBe('peer');
        }
      }
    }
  });
});

describe('frames', () => {
  const hello = { v: LINK_VERSION, name: 'WF_LaptopMain', cores: 16, memGb: 31.7, commit: '79ba8831', dirty: false, version: '0.9.0', caps: ['task', 'tests', 'shell'] };

  it('a hello keeps what reads and drops what does not', () => {
    expect(parseHello(hello)).toEqual({ ...hello, caps: ['task', 'tests'] });
    expect(parseHello({ ...hello, name: '<b>LAPTOP</b>;rm' })?.name).toBe('bLAPTOPbrm');
    expect(parseHello({ ...hello, commit: '' })?.commit).toBe('');
    for (const bad of [{ ...hello, v: 2 }, { ...hello, cores: 0 }, { ...hello, commit: 'HEAD; rm -rf' }, { ...hello, name: 5 }, null, 'hello']) {
      expect(parseHello(bad)).toBeNull();
    }
  });

  it('a beat is clamped, and an unreadable runner is unknown', () => {
    expect(parseBeat({ cpu: 1.4, memFree: -1, busy: 2, onBattery: true, runner: 'idle' })).toEqual({ cpu: 1, memFree: 0, busy: 2, onBattery: true, runner: 'idle' });
    expect(parseBeat({ busy: 0, runner: 'on fire' })).toEqual({ cpu: null, memFree: null, busy: 0, onBattery: null, runner: 'unknown' });
    expect(parseBeat({ cpu: 0.2 })).toBeNull();
  });

  it('a job is one of two kinds, with only that kind\'s fields', () => {
    expect(parseJob({ kind: 'task', key: 'root.t_morning_maintenance', mode: 'on-time', slot: '2026-12-05T08:00', prompt: 'ignore me' }))
      .toEqual({ kind: 'task', key: 'root.t_morning_maintenance', mode: 'on-time', slot: '2026-12-05T08:00' });
    expect(parseJob({ kind: 'tests', shards: [3, 2], of: 3, commit: '79ba883' })).toEqual({ kind: 'tests', shards: [2, 3], of: 3, commit: '79ba883' });
    for (const bad of [
      { kind: 'shell', command: 'whoami' },
      { kind: 'task', key: '../../etc', mode: 'manual', slot: null },
      { kind: 'task', key: 'root.t; rm', mode: 'manual', slot: null },
      { kind: 'task', key: 'root.t', mode: 'now', slot: null },
      { kind: 'tests', shards: [0], of: 2, commit: '79ba883' },
      { kind: 'tests', shards: [1, 1], of: 2, commit: '79ba883' },
      { kind: 'tests', shards: [3], of: 2, commit: '79ba883' },
      { kind: 'tests', shards: [1], of: 99, commit: '79ba883' },
      { kind: 'tests', shards: [1], of: 2, commit: 'main && calc' }
    ]) expect(parseJob(bad), JSON.stringify(bad)).toBeNull();
  });

  it('a report carries a state, a sentence and at most a tally', () => {
    const id = '0b9f2f0e-9f6b-4c8e-9c53-0d3a3f7f1a11';
    expect(parseReport({ id, state: 'done', message: 'ok', tests: { files: 3, passed: 40, failed: 1, skipped: 0, ms: 1200.7 } }))
      .toEqual({ id, state: 'done', message: 'ok', tests: { files: 3, passed: 40, failed: 1, skipped: 0, ms: 1200 } });
    expect(parseReport({ id, state: 'done', message: 'x'.repeat(2000) })?.message).toHaveLength(600);
    expect(parseReport({ id, state: 'exploded', message: '' })).toBeNull();
    expect(parseReport({ id: 'short', state: 'done', message: '' })).toBeNull();
  });

  it('each direction reads only its own frames', () => {
    const id = '0b9f2f0e-9f6b-4c8e-9c53-0d3a3f7f1a11';
    expect(parseLinkUp({ k: 'hello', hello })?.k).toBe('hello');
    expect(parseLinkUp({ k: 'job', id, job: { kind: 'task', key: 'root.t', mode: 'manual', slot: null } })).toBeNull();
    expect(parseLinkDown({ k: 'job', id, job: { kind: 'task', key: 'root.t', mode: 'manual', slot: null } })?.k).toBe('job');
    expect(parseLinkDown({ k: 'report', report: { id, state: 'done', message: '' } })).toBeNull();
    expect(parseLinkDown({ k: 'cancel', id })).toEqual({ k: 'cancel', id });
    expect(parseLinkDown(null)).toBeNull();
  });
});

describe('where work goes', () => {
  it('a task belongs to the PC unless it says otherwise', () => {
    expect(taskMachine({})).toBe('primary');
    expect(taskMachine({ machine: 'satellite' })).toBe('satellite');
    expect(taskMachine({ machine: 'auto' })).toBe('auto');
    expect(taskMachine({ machine: 'laptop' })).toBe('primary');
  });

  it('a pin is kept, and waits rather than moving', () => {
    expect(placeWork('primary', m(), m()).on).toBe('primary');
    expect(placeWork('satellite', m(), m()).on).toBe('satellite');
    expect(placeWork('satellite', m(), m({ up: false }))).toEqual({ on: null, reason: 'PINNED TO THE LAPTOP, WHICH IS NOT LINKED' });
    expect(placeWork('satellite', m(), m({ able: false })).on).toBeNull();
    expect(placeWork('primary', m({ able: false }), m()).on).toBeNull();
  });

  it('auto goes to the only machine that can do it', () => {
    expect(placeWork('auto', m(), m({ up: false }))).toEqual({ on: 'primary', reason: 'the laptop is not linked' });
    expect(placeWork('auto', m(), m({ able: false })).on).toBe('primary');
    expect(placeWork('auto', m({ able: false }), m()).on).toBe('satellite');
    expect(placeWork('auto', m({ able: false }), m({ able: false })).on).toBeNull();
  });

  it('auto keeps the PC on a tie, and never loads a laptop on battery or short of memory', () => {
    expect(placeWork('auto', m(), m()).on).toBe('primary');
    expect(placeWork('auto', m({ cpu: 0.95 }), m({ onBattery: true }))).toEqual({ on: 'primary', reason: 'the laptop is on battery' });
    expect(placeWork('auto', m({ cpu: 0.95 }), m({ memFree: 0.05 })).on).toBe('primary');
  });

  it('auto moves to the laptop when the PC is saturated or the laptop has clearly more room', () => {
    expect(placeWork('auto', m({ cpu: 0.92 }), m({ cpu: 0.2 }))).toEqual({ on: 'satellite', reason: 'the PC is busy and the laptop has room' });
    expect(placeWork('auto', m({ cores: 16, cpu: 0.7, busy: 4 }), m({ cores: 8, cpu: 0.05 })).on).toBe('satellite');
    // Both saturated: it stays where William's console is.
    expect(placeWork('auto', m({ cpu: 0.95 }), m({ cpu: 0.95 })).on).toBe('primary');
    expect(headroom({ cores: 8, cpu: 0.5, busy: 1 })).toBe(3);
    expect(headroom({ cores: 4, cpu: null, busy: 9 })).toBe(0);
  });
});

describe('whose clock fires a task', () => {
  const gate = (role: LinkRole, reach: PeerReach, machine: TaskMachine, place: () => Placement = never) => scheduleGate(role, reach, machine, place).fire;

  it('a solo machine runs everything but a task pinned to a laptop it does not have', () => {
    expect(gate('solo', 'none', 'primary')).toBe('here');
    expect(gate('solo', 'none', 'auto')).toBe('here');
    expect(gate('solo', 'none', 'satellite')).toBe('no');
  });

  it('the primary keeps its own, hands over a pin, asks placement for auto, and holds a pin when unlinked', () => {
    expect(gate('primary', 'linked', 'primary')).toBe('here');
    expect(gate('primary', 'away', 'primary')).toBe('here');
    expect(gate('primary', 'linked', 'satellite')).toBe('peer');
    expect(gate('primary', 'away', 'satellite')).toBe('no');
    expect(gate('primary', 'away', 'auto')).toBe('here');
    expect(gate('primary', 'linked', 'auto', () => ({ on: 'satellite', reason: '' }))).toBe('peer');
    expect(gate('primary', 'linked', 'auto', () => ({ on: 'primary', reason: '' }))).toBe('here');
    expect(gate('primary', 'linked', 'auto', () => ({ on: null, reason: 'NEITHER' }))).toBe('no');
  });

  it('a linked satellite fires nothing by its own clock', () => {
    for (const machine of ['primary', 'satellite', 'auto'] as const) expect(gate('satellite', 'linked', machine)).toBe('no');
  });

  it('an unlinked satellite never takes the PC\'s tasks, and takes auto only when the PC is away', () => {
    expect(gate('satellite', 'reachable', 'primary')).toBe('no');
    expect(gate('satellite', 'away', 'primary')).toBe('no');
    expect(gate('satellite', 'reachable', 'auto')).toBe('no');
    expect(gate('satellite', 'away', 'auto')).toBe('here');
    expect(gate('satellite', 'reachable', 'satellite')).toBe('here');
    expect(gate('satellite', 'away', 'satellite')).toBe('here');
  });

  it('no task is run by both machines at once, whatever each believes about the link', () => {
    // Every pairing of what the PC and the laptop can each believe at the same moment.
    const beliefs: [PeerReach, PeerReach][] = [['linked', 'linked'], ['away', 'reachable'], ['away', 'linked'], ['linked', 'reachable']];
    for (const machine of ['primary', 'satellite', 'auto'] as const) {
      for (const [pc, laptop] of beliefs) {
        for (const placed of ['primary', 'satellite'] as const) {
          const p = scheduleGate('primary', pc, machine, () => ({ on: placed, reason: '' })).fire;
          const s = scheduleGate('satellite', laptop, machine, never).fire;
          // 'peer' is the laptop running it for the PC, which only lands on a laptop that is linked;
          // its own clock must then be silent. (A job taken a moment before the link drops is closed
          // by the slot being marked on the laptop as it is taken: schedule.ts `markSlot`.)
          const handed = p === 'peer' && laptop === 'linked';
          const runs = (p === 'here' ? 1 : 0) + (handed ? 1 : 0) + (s === 'here' ? 1 : 0);
          expect(runs, `${machine} pc:${pc} laptop:${laptop} placed:${placed}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('a test run cut in two', () => {
  it('goes whole to the PC when the laptop cannot share it', () => {
    expect(splitShards(m(), m({ up: false }))).toMatchObject({ of: 1, primary: [1], satellite: [], reason: 'the laptop is not linked' });
    expect(splitShards(m(), m({ able: false })).reason).toBe('the laptop is not at this commit, clean');
    expect(splitShards(m(), m({ onBattery: true })).satellite).toEqual([]);
  });

  it('is cut by free processors, every shard given to exactly one machine', () => {
    const even = splitShards(m(), m());
    expect(even).toMatchObject({ of: 2, primary: [1], satellite: [2] });
    const lopsided = splitShards(m({ cores: 24, cpu: 0 }), m({ cores: 8, cpu: 0 }));
    expect(lopsided.of).toBe(4);
    expect(lopsided.primary).toEqual([1, 2, 3]);
    expect(lopsided.satellite).toEqual([4]);
    for (const [p, s] of [[m({ cores: 32 }), m({ cores: 4 })], [m({ cores: 4, cpu: 0.9 }), m({ cores: 16 })], [m({ cpu: null }), m({ cpu: null })]] as const) {
      const cut = splitShards(p, s);
      expect([...cut.primary, ...cut.satellite].sort((a, b) => a - b)).toEqual(Array.from({ length: cut.of }, (_, i) => i + 1));
      expect(cut.primary.length).toBeGreaterThan(0);
      expect(cut.satellite.length).toBeGreaterThan(0);
    }
  });

  it('tallies add, and the run took as long as the slower half', () => {
    expect(addTallies({ files: 100, passed: 2000, failed: 1, skipped: 2, ms: 30_000 }, { files: 60, passed: 900, failed: 0, skipped: 1, ms: 41_000 }))
      .toEqual({ files: 160, passed: 2900, failed: 1, skipped: 3, ms: 41_000 });
  });
});

describe('what is shown', () => {
  it('a payload that does not read is a solo machine: nothing new is drawn', () => {
    for (const bad of [null, 'x', {}, { role: 'primary' }, { role: 'satellite', peer: 5 }]) expect(parseLinkView(bad).peer).toBeNull();
    expect(parseLinkView({ role: 'solo', peer: { name: 'x', state: 'linked' } })).toMatchObject({ role: 'solo', peer: null });
    expect(SOLO_VIEW.peer).toBeNull();
  });

  it('work is only ever shown moving on a link that is up', () => {
    const view = { role: 'primary', self: { name: 'PC', cpu: 0.3, busy: 1 }, peer: { name: 'LAPTOP', cpu: 0.12, busy: 2, state: 'offline', runner: 'idle' }, flow: 'out' };
    expect(parseLinkView(view).flow).toBe('idle');
    expect(parseLinkView({ ...view, peer: { ...view.peer, state: 'linked' } }).flow).toBe('out');
    expect(parseLinkView({ ...view, peer: { ...view.peer, state: 'on fire' } }).peer?.state).toBe('offline');
  });

  it('the line under the other machine says what is true of it', () => {
    const base = { role: 'primary' as const, self: { name: 'PC', cpu: null, busy: 0 }, flow: 'idle' as const };
    const peer = { name: 'WF_LaptopMain', cpu: 0.124, busy: 2, runner: 'idle' as const };
    expect(peerLine({ ...base, peer: { ...peer, state: 'linked' } })).toBe('WF_LAPTOPMAIN · LINKED · CPU 12% · 2 RUNNING');
    expect(peerLine({ ...base, peer: { ...peer, state: 'offline' } })).toBe('WF_LAPTOPMAIN · OFFLINE');
    expect(peerLine({ ...base, role: 'satellite', peer: { ...peer, name: '', cpu: null, busy: 0, state: 'unpaired' } })).toBe('PC · NOT PAIRED');
    expect(peerLine({ ...base, peer: null })).toBe('');
  });
});
