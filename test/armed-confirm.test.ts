import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GESTURE_OS_OFF, type GestureOsStatus } from '../packages/shared/gesture-os-status.js';
import { ARMED_CONFIRM_WHY, ARMED_INERT, pinchCanPress } from '../packages/shared/gesture-os-words.js';
import { CHANNELS, HOLOGRAM_ALLOWED } from '../packages/shared/ipc.js';
import { levelOf } from '../packages/shared/away.js';
import { AWAY_MODES } from '../packages/shared/presence.js';
import { ARMED_ASKS, ARMED_DOES_NOT_ASK, ARMED_EXEMPT, ARMED_EXEMPT_KINDS, confirmIfArmed, handsArmed } from '../src/renderer/ui/armedConfirm.js';

/**
 * THE RULE (src/renderer/ui/armedConfirm.ts): while hands are armed, anything that destroys,
 * discards or grants authority asks first; opening and starting things does not.
 *
 * A pinch is a real left click (docs/13; the security review of 2026-11-29), and gestures control
 * the program as well as the cursor: a pinch opens and launches as a click does. What it must not
 * do alone is what cannot be taken back, so that asks in the confirmation window, the one surface
 * a gesture provably cannot press (S6). Held here: the gate itself, with a bridge made of plain
 * functions, and the THREE lists of the policy against the code, so the next person sees which side
 * a control is on and why. The lists are total over CHANNELS (2026-11-30): a control on none of them
 * was simply pressed by a stray pinch and no test failed, so now a channel on none fails here. What
 * the confirmation window does with a pinch is main's, and main's tests'.
 */

const read = (file: string): string => readFileSync(join(process.cwd(), file), 'utf8');
const status = (over: Partial<GestureOsStatus> = {}): GestureOsStatus => ({ ...GESTURE_OS_OFF, ...over });

/** A bridge of plain functions on `window.skynet`, recording what was asked of it. */
function bridge(over: Record<string, unknown>): { asked: [string, string][] } {
  const asked: [string, string][] = [];
  (globalThis as unknown as { window: unknown }).window = {
    skynet: {
      'command:confirmDestructive': async (summary: string, detail: string) => { asked.push([summary, detail]); return true; },
      ...over
    }
  };
  return { asked };
}

afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

describe('can a pinch press something right now', () => {
  it('yes exactly while armed, or while a hand has the pointer whatever the phase says', () => {
    expect(pinchCanPress(null)).toBe(false);
    expect(pinchCanPress(GESTURE_OS_OFF)).toBe(false);
    for (const phase of ['off', 'starting', 'checking', 'paused', 'stopped', 'fault'] as const) expect(pinchCanPress(status({ enabled: true, phase })), phase).toBe(false);
    expect(pinchCanPress(status({ enabled: true, phase: 'armed' }))).toBe(true);
    // Waiting for a hand to be shown is not armed: nothing is pressed until it is.
    expect(pinchCanPress(status({ enabled: true, phase: 'paused', indicator: { state: 'paused', reason: 'show-hand' } }))).toBe(false);
    for (const state of ['engaged', 'down', 'dragging'] as const) expect(pinchCanPress(status({ enabled: true, phase: 'paused', indicator: { state, reason: null } })), state).toBe(true);
  });
});

describe('the gate', () => {
  it('asks nothing and lets the click through when hands are not armed', async () => {
    for (const phase of ['off', 'paused', 'stopped', 'fault'] as const) {
      const { asked } = bridge({ 'gestureOs:status': async () => status({ enabled: phase !== 'off', phase }) });
      expect(await handsArmed()).toBe(false);
      expect(await confirmIfArmed('Kill this session?', 'Its process tree is ended.')).toBe(true);
      expect(asked).toEqual([]);
    }
  });

  it('a copy with no gesture control has no hands to arm', async () => {
    const { asked } = bridge({});
    expect(await handsArmed()).toBe(false);
    expect(await confirmIfArmed('Kill this session?', 'x')).toBe(true);
    expect(asked).toEqual([]);
  });

  it('armed: asks in the confirmation window, says why, and goes ahead only on a yes', async () => {
    const said: string[] = [];
    const yes = bridge({ 'gestureOs:status': async () => status({ enabled: true, phase: 'armed' }) });
    expect(await handsArmed()).toBe(true);
    expect(await confirmIfArmed('Kill this session?', 'Its process tree is ended.', (level, text) => said.push(`${level}: ${text}`))).toBe(true);
    expect(yes.asked).toEqual([['Kill this session?', `Its process tree is ended.\n\n${ARMED_CONFIRM_WHY}`]]);
    expect(ARMED_CONFIRM_WHY).toMatch(/a pinch is a real click/);
    expect(said).toEqual([]);

    const no = bridge({ 'gestureOs:status': async () => status({ enabled: true, phase: 'armed' }), 'command:confirmDestructive': async () => false });
    expect(no.asked).toEqual([]);
    expect(await confirmIfArmed('Kill this session?', 'x', (level, text) => said.push(`${level}: ${text}`))).toBe(false);
    expect(said).toEqual(['warn: cancelled: hands are armed, and that needed a yes']);
  });

  it('errs toward asking: a status that cannot be read is treated as armed, and a confirmation that cannot be asked is a no', async () => {
    const unknown = bridge({ 'gestureOs:status': async () => { throw new Error('no handler'); } });
    expect(await handsArmed()).toBe(true);
    expect(await confirmIfArmed('Open THE STALKER?', 'x')).toBe(true);
    expect(unknown.asked.length).toBe(1);

    const said: string[] = [];
    bridge({ 'gestureOs:status': async () => status({ enabled: true, phase: 'armed' }), 'command:confirmDestructive': async () => { throw new Error('window gone'); } });
    expect(await confirmIfArmed('Open THE STALKER?', 'x', (level, text) => said.push(`${level}: ${text}`))).toBe(false);
    expect(said[0]).toMatch(/^fault: NOT DONE — hands are armed and the confirmation could not be asked: window gone/);
    // Anything that is not a plain true is a no.
    bridge({ 'gestureOs:status': async () => status({ enabled: true, phase: 'armed' }), 'command:confirmDestructive': async () => 'yes' });
    expect(await confirmIfArmed('Open THE STALKER?', 'x')).toBe(false);
  });

  it('a paired device is out of reach of a pinch: its page goes ahead without reading a status it may not read', async () => {
    // What a phone's page really has: every channel is a function, main refuses `gestureOs:status`,
    // and a confirmation cannot be answered remotely. Before this rule that refused every gated control.
    let statusReads = 0;
    const phone = bridge({
      'gestureOs:status': async () => { statusReads += 1; throw new Error('NOT AVAILABLE REMOTELY'); },
      'command:confirmDestructive': async () => { throw new Error('CONFIRM ON THE DESKTOP'); }
    });
    (globalThis as unknown as { document?: unknown }).document = { documentElement: { dataset: { remote: '1' } } };
    try {
      expect(await handsArmed()).toBe(false);
      expect(await confirmIfArmed('Kill this session?', 'Its process tree is ended.')).toBe(true);
      expect(statusReads).toBe(0);
      expect(phone.asked.length).toBe(0);
    } finally {
      delete (globalThis as unknown as { document?: unknown }).document;
    }
    // The same bridge on the PC (no mark on the document) still errs toward asking.
    bridge({ 'gestureOs:status': async () => { throw new Error('no handler'); }, 'command:confirmDestructive': async () => { throw new Error('window gone'); } });
    expect(await handsArmed()).toBe(true);
    expect(await confirmIfArmed('Kill this session?', 'x')).toBe(false);
  });
});

describe('a gate with a direction: sleep now asks only at a level that starts an unattended agent', () => {
  const armed = { 'gestureOs:status': async () => status({ enabled: true, phase: 'armed' }) };
  /** The bridge for one press of "sleep now": the level main reports (or its failure to), and what came of it. */
  async function press(mode: string | Error, over: Record<string, unknown> = armed): Promise<{ asked: [string, string][]; slept: number; said: string[] }> {
    const out = { slept: 0, said: [] as string[] };
    const { asked } = bridge({
      'away:status': async () => { if (mode instanceof Error) throw mode; return { mode }; },
      'away:sleepNow': async () => { out.slept += 1; return { ok: true }; },
      ...over
    });
    // Imported with the bridge in place: the page's module reads `window` as it loads.
    const { sleepNow } = await import('../src/renderer/ui/AwayScreen.js');
    await sleepNow((level, line) => out.said.push(`${level}: ${line}`));
    return { asked, ...out };
  }

  it('armed at PLAN or WORK: asks first, names the level, and sleeps only on a yes', async () => {
    for (const mode of ['plan', 'work']) {
      const yes = await press(mode);
      expect(yes.asked.length, mode).toBe(1);
      expect(yes.asked[0]![0]).toBe('Go away and let JARVIS work unattended?');
      expect(yes.asked[0]![1]).toContain(`Away mode is at ${mode.toUpperCase()}`);
      expect(yes.asked[0]![1]).toContain(ARMED_CONFIRM_WHY);
      expect(yes.slept, mode).toBe(1);
      const no = await press(mode, { ...armed, 'command:confirmDestructive': async () => false });
      expect(no.slept, mode).toBe(0);
      expect(no.said).toEqual(['warn: cancelled: hands are armed, and that needed a yes']);
    }
  });

  it('armed at VISUAL or OFF: a sleep screen any movement ends starts no agent, and nothing is asked', async () => {
    for (const mode of ['visual', 'off']) {
      const result = await press(mode);
      expect(result.asked, mode).toEqual([]);
      expect(result.slept, mode).toBe(1);
    }
  });

  it('a level that cannot be read counts as one that starts an agent', async () => {
    const result = await press(new Error('no handler'));
    expect(result.asked.length).toBe(1);
    expect(result.asked[0]![1]).toContain('a level that could not be read');
    expect(result.slept).toBe(1);
    // And when the question cannot be asked either, it does not sleep.
    const stuck = await press(new Error('no handler'), { ...armed, 'command:confirmDestructive': async () => { throw new Error('window gone'); } });
    expect(stuck.slept).toBe(0);
  });

  it('not armed: Shift+Z is a key and the button is a click, and nothing is asked at any level', async () => {
    for (const mode of ['plan', 'work', 'visual']) {
      const result = await press(mode, { 'gestureOs:status': async () => status({ enabled: true, phase: 'paused' }) });
      expect(result.asked, mode).toEqual([]);
      expect(result.slept, mode).toBe(1);
    }
  });
});

describe('the policy: what destroys, discards or grants authority asks first; opening and starting does not', () => {
  /**
   * The windows a hand can press: the board and JARVIS. Every other SkynetOS window is unpressable
   * by a hand already (main's `agent-surface`; the confirmation window by S6), so the pages of
   * those windows are not walked.
   *
   * The console window is one of those since the merge of 2026-11-30 (docs/12): ui/ConsoleApp.tsx
   * and everything under ui/console/. That its pages are that window's alone, and that main really
   * makes the window unpressable, is held by a test of its own below, not taken on trust here.
   */
  const OTHER_WINDOWS = ['vision-train.ts', 'vision.ts', 'voice.ts', 'ConfirmApp.tsx', 'ConsoleApp.tsx'];
  const consolePage = (file: string): boolean => /[\\/]ui[\\/]console[\\/]/.test(file) || /[\\/]ui[\\/]ConsoleApp\.tsx$/.test(file);
  const everyPage: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) everyPage.push(full);
    }
  };
  walk(join(process.cwd(), 'src/renderer'));
  const files = everyPage.filter((file) => !OTHER_WINDOWS.some((name) => file.endsWith(name)) && !consolePage(file));
  const short = (file: string): string => file.replace(/\\/g, '/').replace(/^.*\/src\/renderer\//, '');
  const text = new Map(everyPage.map((file) => [file, readFileSync(file, 'utf8')]));
  /** The JARVIS window's own pages. It may not call the confirmation channel, so its gate is a control that goes inert. */
  const jarvis = (file: string): boolean => file === 'ui/HologramApp.tsx' || file.startsWith('hologram/');

  /**
   * Every place a channel's NAME stands in the board's and JARVIS's pages, the policy file apart:
   *   call   `…['channel'](`, the bridge called by its name
   *   probe  `typeof window.skynet['channel']`, `typeof api['channel']`, `has('channel')`: "does this build have it"
   *   other  anything else: the name kept in a list, the function kept in a variable, the name passed on
   * An event of the same name (`on('turn:state'`) is not the channel and is not counted.
   */
  interface Mention { file: string; src: string; at: number; kind: 'call' | 'probe' | 'other' }
  const mentions = (channel: string): Mention[] => {
    const out: Mention[] = [];
    const needle = `'${channel}'`;
    for (const file of files) {
      if (file.endsWith('armedConfirm.ts')) continue;
      const src = text.get(file)!;
      for (let at = src.indexOf(needle); at >= 0; at = src.indexOf(needle, at + 1)) {
        const before = src.slice(Math.max(0, at - 48), at);
        if (/\bon\($/.test(before)) continue;
        const call = before.endsWith('[') && src.startsWith('](', at + needle.length);
        const probe = /typeof (?:window\.skynet|api)\[$/.test(before) || /\bhas\($/.test(before);
        out.push({ file: short(file), src, at, kind: call ? 'call' : probe ? 'probe' : 'other' });
      }
    }
    return out;
  };

  /** Another function has begun: a store action, a component's handler, or a function at the top of the file. */
  const NEXT_FUNCTION = /\n {2}\w+: async \(|\n {2}const \w+ = (?:useCallback\()?async |\n(?:export )?(?:async )?function \w+/;
  const before = (src: string, at: number, gate: string): boolean => {
    const lead = src.slice(Math.max(0, at - 1600), at);
    const from = lead.lastIndexOf(gate);
    return from >= 0 && !NEXT_FUNCTION.test(lead.slice(from));
  };
  /** Is the gate asked before this call, in the same handler? (Within 1,600 characters, with no other function begun between.) */
  const gated = (src: string, at: number): boolean => before(src, at, 'confirmIfArmed(');
  /** The JARVIS window's gate: the control does nothing while armed, and says to pause first. */
  const inert = (src: string, at: number): boolean => before(src, at, 'gestureOsArmed()) { note(ARMED_INERT); return; }');

  const ASKS = Object.keys(ARMED_ASKS);
  const DOES_NOT_ASK = Object.keys(ARMED_DOES_NOT_ASK);
  const EXEMPT = Object.keys(ARMED_EXEMPT);
  const exemptKind = (channel: string): string => /^([a-z]+): /.exec((ARMED_EXEMPT as Record<string, string>)[channel] ?? '')?.[1] ?? '';

  it('is TOTAL: every channel a page can invoke is on exactly one of the three lists', () => {
    /*
     * The set is DERIVED, and from the one place that cannot miss a call. The bridge every window
     * gets is built in the preload by walking CHANNELS, with no generic invoke beside it, so CHANNELS
     * is every channel a page can reach: whether or not a page calls it today, and however the call
     * is spelled (a name in a list, a function in a variable, `api[effect.channel]`). A scan of the
     * pages for calls would miss exactly those; this cannot. A channel added to packages/shared/ipc.ts
     * is therefore undecided here until someone puts it on a list in src/renderer/ui/armedConfirm.ts.
     */
    const preload = read('src/preload/index.ts');
    expect(preload).toContain('CHANNELS.map((channel) => [channel, (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)])');
    expect(preload.split('ipcRenderer.invoke(').length - 1).toBe(1);
    expect(preload.split('ipcRenderer.send').length - 1).toBe(0);
    // And no page has a road to main of its own.
    for (const file of everyPage) expect(text.get(file), short(file)).not.toMatch(/ipcRenderer|from 'electron'|require\(/);
    expect(new Set<string>(CHANNELS).size).toBe(CHANNELS.length);
    expect(CHANNELS.length).toBeGreaterThan(150);

    const on = new Map<string, string[]>();
    for (const [list, channels] of [['ASKS', ASKS], ['DOES_NOT_ASK', DOES_NOT_ASK], ['EXEMPT', EXEMPT]] as const) {
      for (const channel of channels) on.set(channel, [...(on.get(channel) ?? []), list]);
    }
    expect(CHANNELS.filter((channel) => !on.has(channel)), 'on NO list: decide each one in src/renderer/ui/armedConfirm.ts, and say why').toEqual([]);
    expect([...on].filter(([, lists]) => lists.length > 1).map(([channel, lists]) => `${channel}: ${lists.join(' and ')}`), 'on two lists').toEqual([]);
    expect([...on.keys()].filter((channel) => !(CHANNELS as readonly string[]).includes(channel)), 'on a list, and not a channel any more').toEqual([]);
    expect(ASKS.length + DOES_NOT_ASK.length + EXEMPT.length).toBe(CHANNELS.length);
    // The same thing as a type, so the typecheck says it before a test is run.
    expect(read('src/renderer/ui/armedConfirm.ts')).toContain('export type EveryChannelIsDecided = Nothing<Exclude<Channel, ArmedDecided>>;');
  });

  it('ASKS: every call of each of these goes through the gate', () => {
    expect([...ASKS].sort()).toEqual([
      'app:setAutostart', 'away:setMode', 'away:sleepNow', 'console:voice', 'desktop:recordStart', 'desktop:setEnabled', 'dictate:toggle',
      'gesture:deleteGesture', 'gesture:repair',
      // 2026-12-05, the link (docs/15): becoming a satellite, pairing, unpairing, and a test run on both machines.
      'link:pair', 'link:runTests', 'link:set', 'link:unpair', 'mailbox:archive', 'mailbox:send', 'models:setFableReset', 'phantom:approve', 'phantom:dismiss',
      'profile:record', 'remote:pairCode', 'remote:revoke', 'remote:setEnabled', 'service:stop', 'session:stop', 'settings:setPlan', 'update:install',
      'voice:setEnabled'
    ]);
    for (const channel of ASKS) {
      const sites = mentions(channel);
      expect(sites.filter((site) => site.kind === 'call').length, `${channel} is called somewhere`).toBeGreaterThan(0);
      for (const site of sites) {
        // A name in a list or a function in a variable can be called where no gate is looked for. Not for these.
        expect(site.kind, `${channel} in ${site.file} is neither called by name nor probed: a gate cannot be checked there`).not.toBe('other');
        if (site.kind !== 'call') continue;
        // The JARVIS window cannot ask (the last test below): there, asking first is the control going inert.
        const held = jarvis(site.file) ? inert(site.src, site.at) : gated(site.src, site.at);
        expect(held, `${channel} in ${site.file}`).toBe(true);
      }
    }
    // Nothing in packages/shared hands a page one of these names to call by: each is spelled in the page that calls it.
    for (const name of readdirSync(join(process.cwd(), 'packages/shared')).filter((n) => n.endsWith('.ts') && n !== 'ipc.ts')) {
      const shared = read(`packages/shared/${name}`);
      for (const channel of ASKS) expect(shared.includes(`'${channel}'`), `${channel} in packages/shared/${name}`).toBe(false);
    }
    // And the one call the JARVIS window makes by a name it is handed (`api[effect.channel]`) can be handed none of them.
    const handed = /\{ kind: 'call'; channel: ([^}]+) \}/.exec(read('src/renderer/hologram/controls.ts'))![1]!.split('|').map((part) => part.trim().replace(/'/g, ''));
    expect(handed).toEqual(['hologram:minimize', 'hologram:close', 'hologram:shutdown']);
    for (const channel of handed) expect(ASKS, channel).not.toContain(channel);

    // Some ask only in the direction that matters. Remote ON (off is the safe way), and CLEAR (setting a time is typed):
    expect(read('src/renderer/ui/RemotePanel.tsx')).toMatch(/if \(on && !\(await confirmIfArmed\('Allow remote devices\?'/);
    expect(read('src/renderer/ui/FableCores.tsx')).toMatch(/if \(iso === null && !\(await confirmIfArmed\('Forget the restart time\?'/);
    // Voice ON opens a microphone; OFF is the hard mute and is never held up.
    const store = read('src/renderer/store/useBoardStore.ts').replace(/\r\n/g, '\n');
    expect(store).toMatch(/\n {2}setVoiceEnabled: async \(on\) => \{\n(?: {4}\/\/[^\n]*\n)* {4}if \(on && !\(await confirmIfArmed\('Switch voice on\?'/);
    // Sleep now asks only at a level that starts an unattended agent (PLAN, WORK), and a level that cannot be read counts as one.
    const away = read('src/renderer/ui/AwayScreen.tsx').replace(/\r\n/g, '\n');
    expect(away).toContain("try { mode = (await window.skynet['away:status']()).mode; }");
    expect(away).toContain('const startsAgent = mode === null || levelOf(mode) !== null;');
    expect(away).toMatch(/if \(startsAgent && !\(await confirmIfArmed\(\n {4}'Go away and let JARVIS work unattended\?'/);
    expect(levelOf('off')).toBeNull();
    expect(levelOf('visual')).toBeNull();
    expect([levelOf('plan'), levelOf('work')]).toEqual(['plan', 'work']);
    // One door: Shift+Z, the palette's entry and the AWAY section's button all go through it, so none of the three can skip the question.
    expect(mentions('away:sleepNow').map((site) => `${site.file} ${site.kind}`)).toEqual(['ui/AwayScreen.tsx call']);
    expect(away.split('void sleepNow(toast)').length - 1).toBe(2);
    expect(read('src/renderer/ui/CommandPalette.tsx')).toMatch(/id: 'act\.sleep',[\s\S]{0,400}run: \(\) => void sleepNow\(s\.toast\)/);
    // The away mode asks only toward a level that runs an agent, and only when that is a loosening; minutes and model are typed.
    expect(away).toContain('const loosens = to !== undefined && levelOf(to) !== null && AWAY_MODES.indexOf(to) > AWAY_MODES.indexOf(status.mode);');
    expect(away).toMatch(/if \(loosens && !\(await confirmIfArmed\(\n {6}'Let JARVIS work while you are away\?'/);
    expect([...AWAY_MODES]).toEqual(['off', 'visual', 'plan', 'work']);
    // The console by voice asks only before it STOPS an agent (its session is ended mid-task); show, status, start and tell do not.
    const act = read('src/renderer/ui/actOnIntent.ts').replace(/\r\n/g, '\n');
    expect(act).toMatch(/if \(intent\.op\.type === 'stop' && !\(await confirmIfArmed\('Stop this agent\?'[^\n]*\n {8}return 'Not stopped\. Hands are armed, and that needed a yes\.';\n {6}\}\n {6}try \{\n {8}const result = await window\.skynet\['console:voice'\]\(intent\.op\);/);
    expect(mentions('console:voice').map((site) => `${site.file} ${site.kind}`)).toEqual(['ui/actOnIntent.ts probe', 'ui/actOnIntent.ts call']);
    // Start with Windows asks both ways: ON starts the program by itself, OFF throws the Run value away.
    expect(read('src/renderer/ui/SystemSettings.tsx').replace(/\r\n/g, '\n')).toMatch(/if \(!\(await confirmIfArmed\(what, detail, toast\)\)\) return;\n {4}const result = await window\.skynet\['app:setAutostart'\]\(on\);/);
  });

  it('DOES NOT ASK: opening and starting behave for a pinch exactly as for a mouse click', () => {
    expect([...DOES_NOT_ASK].sort()).toEqual([
      'avatar:preview', 'avatar:setEnabled', 'away:wake', 'command:apply', 'command:redo', 'command:undo', 'converse:ask',
      'desktop:actionRun', 'desktop:actionSave', 'desktop:halt', 'desktop:plan', 'desktop:recordStop', 'desktop:run', 'dictate:setTarget',
      'drag:startFile', 'explorer:drag', 'explorer:open', 'gesture:saveGesture', 'gesture:setEnabled', 'gesture:train',
      'gestureOs:check', 'gestureOs:pause', 'gestureOs:resume', 'gestureOs:setEnabled',
      // 2026-11-30, wave 3: `hologram:deed`. A deed from inside the globe opens, shows or starts, and does not ask.
      'hologram:control', 'hologram:deed', 'hologram:open', 'hologram:runAction', 'hologram:setEnabled', 'hologram:shutdown', 'hologram:split',
      'ingest:create', 'jarvis:summon', 'link:show', 'node:add', 'node:open', 'node:paste', 'pick:target',
      'profile:create', 'profile:play', 'profile:setText', 'prompt:build', 'prompt:pickFiles', 'prompt:send', 'remote:tailscaleServe',
      'service:start', 'session:start', 'settings:addUsageReadings',
      'speech:say', 'speech:setBackend', 'speech:setEnabled', 'speech:setVoice', 'speech:stop',
      'task:runNow', 'terminal:open', 'turn:stop', 'update:check', 'voice:typed'
    ]);
    for (const channel of DOES_NOT_ASK) {
      const sites = mentions(channel);
      // On this list because a control in a pressable window reaches it. One that nothing reaches belongs under EXEMPT, `elsewhere`.
      expect(sites.length, `${channel} is reached from the board or JARVIS`).toBeGreaterThan(0);
      for (const site of sites) expect(gated(site.src, site.at), `${channel} in ${site.file} has grown a gate`).toBe(false);
    }
    // So a spoken "open the stalker" while hands are armed opens it, as a click does: the store's open has no gate anywhere in it.
    const store = read('src/renderer/store/useBoardStore.ts').replace(/\r\n/g, '\n');
    const openNode =/\n {2}openNode: async \(nodeId\) => \{[\s\S]*?\n {2}\},\n/.exec(store)![0];
    expect(openNode).not.toContain('confirmIfArmed');
    for (const action of ['startSession', 'startService', 'openTerminal', 'summonJarvis', 'setGestureEnabled', 'undo', 'redo']) {
      const body = new RegExp(`\\n {2}${action}: async \\([^)]*\\) => \\{[\\s\\S]*?\\n {2}\\},\\n`).exec(store)![0];
      expect(body, action).not.toContain('confirmIfArmed');
    }
    // What main is trusted to ask for itself, it does ask, and in the window a hand cannot press.
    expect(read('src/main/services/remote.ts')).toMatch(/export async function runTailscaleServe\(\)[\s\S]{0,600}await confirmThemed\(/);
  });

  it('EXEMPT: each says what kind of thing it is, and the kinds are held to the code', () => {
    const kinds: Record<string, string[]> = {};
    for (const channel of EXEMPT) {
      const kind = exemptKind(channel);
      expect(ARMED_EXEMPT_KINDS as readonly string[], `${channel}: "${(ARMED_EXEMPT as Record<string, string>)[channel]}" starts with no kind`).toContain(kind);
      (kinds[kind] ??= []).push(channel);
    }
    // Everything that is not a plain read is named here too, so making a channel exempt as one of these takes two hands.
    expect(kinds['view']!.sort()).toEqual([
      'console:resize', 'console:seen', 'console:showBoard',
      'hologram:close', 'hologram:minimize', 'hologram:setDesk', 'hologram:setSessionFilter', 'hologram:setSize', 'hologram:setWorkbench', 'settings:setUiScale', 'window:maximize', 'window:minimize'
    ]);
    // 2026-11-30, wave 3: `hologram:tick`, the Workbench saying one of its own hand's events happened (the wrist).
    expect(kinds['page']!.sort()).toEqual(['avatar:watchNodes', 'board:context', 'hologram:tick', 'turn:report', 'watch:board']);
    // No control sends a tick: it is called from the Workbench's own frame loop and events, never from a handler a pinch can reach by itself.
    expect((ARMED_EXEMPT as Record<string, string>)['hologram:tick']).toMatch(/^page: .*no control sends it/);
    expect(kinds['key']).toEqual(['gestureOs:rearm']);
    expect(kinds['gate']).toEqual(['command:confirmDestructive']);
    expect(kinds['elsewhere']!.sort()).toEqual([
      // An agent's four doors (skynet-comms, over the pipe): no window may call them at all.
      'agent:request', 'agent:roster', 'agent:send',
      'confirm:answer',
      // The console window's own (docs/12): a hand cannot press that window (the test below).
      'console:addAgent', 'console:answerRequest', 'console:choose', 'console:groupPost', 'console:groupRemove', 'console:groupSave',
      // 2026-12-05: JARVIS Voice's conversation, read by the console's pane alone (docs/07 § JARVIS Voice).
      'console:jarvis', 'console:openUrl',
      'console:restart', 'console:send', 'console:setFolders', 'console:setMain', 'console:start', 'console:upload',
      // 2026-12-05: linking his vault's notes from the vault's cloud; APPLY and UNDO ask in the themed window themselves.
      'console:vaultLinksApply', 'console:vaultLinksPlan', 'console:vaultLinksUndo',
      'console:write',
      'gesture:addSample', 'gesture:dropSample', 'gesture:resetSamples', 'gesture:saveCalibration', 'gesture:setFrames',
      'gesture:setMode', 'gesture:setTravel', 'gesture:tune', 'group:read', 'phantom:propose', 'vision:events', 'vision:report', 'voice:captured', 'voice:levels', 'voice:mic'
    ]);
    // elsewhere: no control in the board or the JARVIS window reaches it. One that gains a caller there fails here, and is decided then.
    for (const channel of kinds['elsewhere']!) {
      expect(mentions(channel).map((site) => site.file), `${channel} is now reached from a window a hand can press: it is not exempt any more`).toEqual([]);
    }
    // read: a channel whose name is a verb that does something is not a read, whatever its reason says.
    const DOES = /^(?:set|save|delete|remove|add|create|send|stop|start|run|install|toggle|apply|undo|redo|approve|dismiss|archive|repair|tune|reset|drop|open|close|wake|sleep|revoke|pair|paste|propose|say|play|halt|plan|train|rearm|pause|shutdown|minimi[sz]e|maximi[sz]e|answer|typed|captured|report|control|split|check|summon|build|drag|pick|record$)/;
    for (const channel of kinds['read']!) expect(DOES.test(channel.split(':')[1]!), `${channel} is listed as a read`).toBe(false);
    // key: main takes a re-arm only from a hand on the real mouse, and refuses one that is not.
    expect(read('src/main/services/gesture-os.ts')).toMatch(/return refuse\(SAY_REARM_HAND\)/);
    // view: the one layout that travels with a grant (DESK) is switched only after that grant's own gate.
    expect(read('src/renderer/ui/HologramApp.tsx')).toMatch(/setDesktopStatus\(await api\['desktop:setEnabled'\]\(on\)\);[\s\S]{0,200}api\['hologram:setDesk'\]\(on\)/);
    expect(mentions('hologram:setDesk').filter((site) => site.kind === 'call').length).toBe(1);
  });

  it('each entry says why it is where it is, and the rule is written once', () => {
    for (const why of [...Object.values(ARMED_ASKS), ...Object.values(ARMED_DOES_NOT_ASK), ...Object.values(ARMED_EXEMPT)]) {
      expect(why.length, why).toBeGreaterThan(20);
      // One line each.
      expect(why, why).not.toMatch(/\n/);
    }
    // The rule is written once, at the top of the gate's own file, in one sentence (the line break in it is the comment's).
    expect(read('src/renderer/ui/armedConfirm.ts').replace(/\r?\n \* /g, ' ')).toContain('THE RULE: while hands are armed, anything that destroys, discards or grants authority asks first; opening and starting things does not.');
  });

  it('the gate is used nowhere else: twenty-five calls, in the eleven files the policy names', () => {
    const using = files.filter((file) => !file.endsWith('armedConfirm.ts')).map((file) => ({ file: short(file), n: text.get(file)!.split('confirmIfArmed(').length - 1 })).filter((f) => f.n > 0);
    expect(Object.fromEntries(using.map((f) => [f.file, f.n]))).toEqual({
      'store/useBoardStore.ts': 5,
      'ui/AboutBox.tsx': 1,
      'ui/AwayScreen.tsx': 2,
      'ui/FableCores.tsx': 1,
      'ui/GestureCatalogue.tsx': 2,
      // 2026-12-05: the LINK panel (role, address, pair, unpair, the runner, a test run on both machines).
      'ui/LinkPanel.tsx': 6,
      'ui/Mailbox.tsx': 2,
      'ui/PlanDialog.tsx': 1,
      'ui/RemotePanel.tsx': 3,
      'ui/SystemSettings.tsx': 1,
      // 2026-11-30: the console by voice, before it stops an agent.
      'ui/actOnIntent.ts': 1
    });
  });

  it('the console window: its pages are skipped because a hand cannot press it, and that is held to main', () => {
    const consolePages = everyPage.filter(consolePage).map(short).sort();
    // 2026-12-05: the CI rail, JARVIS Voice's conversation, the vault's cloud and the subagent bots joined them.
    expect(consolePages).toEqual([
      'ui/ConsoleApp.tsx', 'ui/console/ci-rail.tsx', 'ui/console/fix.tsx', 'ui/console/jarvis-pane.tsx', 'ui/console/panes.tsx',
      'ui/console/util.ts', 'ui/console/vault-matrix.tsx', 'ui/console/workers.tsx'
    ]);
    // WHY they may be skipped. Main hands the machine every window of this process but the board and
    // JARVIS as a surface no button goes down on, named by exclusion, so the console is one
    // (test/gesture-os-service.test.ts § the console window, which runs the real machine over it).
    expect(read('src/main/index.ts')).toContain('agentSurfaces: () => agentSurfaceBounds(BrowserWindow.getAllWindows(), boardWindow(), hologramWindow()),');
    const reader = /export function agentSurfaceBounds\([\s\S]*?\n}\n/.exec(read('src/main/services/gesture-os.ts').replace(/\r\n/g, '\n'))![0];
    expect(reader).toContain('win !== board && win !== hologram');
    expect(reader).not.toMatch(/console/i);
    // Those pages are that window's alone: mounted for `#console` (and for a paired device, which no
    // hand in front of this PC's camera can press), and imported by no page of the board or of JARVIS.
    const entry = read('src/renderer/main.tsx');
    expect(entry).toContain("const isConsole = !isLink && (window.location.hash.startsWith('#console') || (remoteClient !== null && !wantsBoard));");
    /*
     * The LINK window (2026-12-05, docs/15) is unpressable for the same reason, by the same line of
     * main: it is neither the board nor JARVIS. Its one page is the LINK panel, which the board hosts
     * too; there it asks, and in its own window (`standalone`) it does not, each of the six times.
     */
    expect(entry).toContain("const isLink = window.location.hash.startsWith('#link');");
    expect(entry.split('<LinkApp />').length - 1).toBe(1);
    expect(read('src/main/services/satellite-window.ts')).toContain('const hash = `link?ui=');
    const linkPanel = read('src/renderer/ui/LinkPanel.tsx');
    expect(linkPanel.split('!standalone && !(await confirmIfArmed(').length - 1).toBe(6);
    expect(linkPanel.split('confirmIfArmed(').length - 1).toBe(6);
    expect(linkPanel).toContain('<LinkPanel standalone />');
    expect(entry.split('<ConsoleApp />').length - 1).toBe(2);
    expect(read('src/main/services/console-window.ts')).toContain('const hash = `console?ui=');
    for (const file of files) {
      if (short(file) === 'main.tsx') continue;
      expect(text.get(file), short(file)).not.toMatch(/from '[^']*(?:\/console\/|ConsoleApp)[^']*'/);
    }
    // Nor can that window use the gate as it stands: it may not read whether hands are armed (S5),
    // and a status that cannot be read is treated as armed. So none of its pages reaches for it.
    expect(read('src/main/ipc.ts')).toMatch(/if \(isGestureOsMethod\(channel\) && event\.sender !== boardWindow\(\)\?\.webContents && !isHologramSender\(event\.sender\)\) \{/);
    for (const file of everyPage.filter(consolePage)) expect(text.get(file), short(file)).not.toMatch(/confirmIfArmed|gestureOs:/);
    // What that window can do that destroys or grants authority is written down, for the day it is made pressable.
    const wouldAsk = Object.entries(ARMED_EXEMPT as Record<string, string>).filter(([, why]) => /would ask \((?:destroys|discards|grants authority)\)$/.test(why)).map(([channel]) => channel).sort();
    expect(wouldAsk).toEqual(['console:answerRequest', 'console:groupRemove', 'console:restart', 'console:setFolders', 'console:write']);
    // And every channel that window owns says so, in the same words.
    for (const [channel, why] of Object.entries(ARMED_EXEMPT as Record<string, string>)) {
      if (channel.startsWith('console:') && exemptKind(channel) === 'elsewhere') expect(why, channel).toMatch(/^elsewhere: the console window's own: /);
      if (/^(?:agent|group):/.test(channel)) expect(why, channel).toMatch(/^elsewhere: an agent's door \(skynet-comms, over the pipe\)/);
    }
    // An agent's four doors are refused to every window by name, so no page of any window can reach them.
    expect(read('src/main/ipc.ts')).toContain("if (channel === 'agent:send' || channel === 'agent:roster' || channel === 'group:read' || channel === 'agent:request') {");
  });

  it('the JARVIS window cannot ask in the confirmation window: TRAIN ACTION, DISCARD, DESK ON, MIC ON, RECORD and starting DICTATE go inert while armed, and Play does not', () => {
    // Why it cannot: the channel is not one this window may call.
    expect(HOLOGRAM_ALLOWED as readonly string[]).not.toContain('command:confirmDestructive');
    const page = read('src/renderer/ui/HologramApp.tsx');
    // Starting a recording of the whole PC, discarding a recording, switching desktop control on.
    expect(page).toMatch(/if \(gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}\s*try \{\s*const r = await api\['desktop:recordStart'\]\(\)/);
    expect(page).toMatch(/onDiscard=\{\(\) => \{ if \(gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \} setPending\(null\)/);
    expect(page).toMatch(/if \(what === 'DESKTOP' && on && gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}/);
    // 2026-11-30, the three that open a microphone. The MIC switch ON (OFF is the hard mute, never held up):
    expect(page).toMatch(/if \(what === 'MIC' && on && gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}/);
    // a voice profile's RECORD:
    expect(page).toMatch(/if \(gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}\s*setRecording\(true\);[\s\S]{0,120}await window\.skynet\['profile:record'\]\(/);
    // and DICTATE, when the press would START it (a state that is not known counts as starting). Stopping is never held up.
    expect(page).toMatch(/if \(\(dictate \? dictate\.phase === 'idle' : true\) && gestureOsArmed\(\)\) \{ note\(ARMED_INERT\); return; \}\s*try \{ setDictate\(await api\['dictate:toggle'\]\(\)\)/);
    expect(page.split('gestureOsArmed()').length - 1).toBe(6);
    // The SPEECH switch is a loudspeaker and is not one of them: only MIC and DESKTOP are named beside the gate.
    expect(page).not.toMatch(/what === 'SPEECH' &&[^\n]*gestureOsArmed/);
    expect(ARMED_INERT).toMatch(/PAUSE GESTURES/);
    // Play starts something he saved: a pinch plays it as a click does.
    expect(page).toMatch(/onRun=\{async \(action\) => \{\s*try \{\s*const r = await api\['desktop:actionRun'\]/);
    // Stopping a recording, pausing, and switching desktop control OFF are never held up.
    expect(page).not.toMatch(/stopRecording[^\n]*\n[^\n]*gestureOsArmed/);
    // And no page of this window reaches for the gate it cannot use.
    for (const file of files.filter((f) => jarvis(short(f)))) expect(text.get(file), short(file)).not.toContain('confirmIfArmed');
  });
});
