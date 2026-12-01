import { describe, expect, it } from 'vitest';
import type { BoardEdge, BoardNode } from '../packages/shared/types.js';
import { controlTargets, intentConfidence, resolveIntent, sayForControl, type Intent, type IntentContext } from '../packages/shared/intent.js';
import { HANDS_ONLY_CONTROLS, HOLOGRAM_CONTROLS, describeControl, type HologramControl } from '../packages/shared/hologram-control.js';
import { GESTURE_OS_OFF, type GestureOsReply, type GestureOsStatus } from '../packages/shared/gesture-os-status.js';
import { GESTURE_SAY, PAUSE_NOT_OFF, SWITCH_TAKES_A_HAND, carryOutGestureVoice, type GestureVoiceApi } from '../packages/shared/gesture-os-words.js';
import { NO_BOARD, routeWithoutBoard } from '../packages/shared/voice-only.js';

/**
 * Gesture control of the desktop, spoken (docs/13 § Voice; packages/shared/intent.ts, `gestureIntent`).
 *
 * What is held here:
 *   - the sentences that arm, pause and run the systems check, and their near-misses;
 *   - that NO sentence flips the switch and NO sentence re-arms after an emergency stop: the two are
 *     refused in words, and nothing the grammar returns for them can be carried out;
 *   - the boundary with manual control, which is the board's cameras and a different machine, walked
 *     both ways: a sentence with "gesture" in it is never manual control, a sentence with "manual"
 *     in it is never this, and everything that used to switch the board's cameras still does.
 */

const NODES: BoardNode[] = [
  { id: 'a1_stalker', designator: 'U4', kind: 'agent.code', name: 'THE STALKER', pos: { x: 10, y: 6 } },
  { id: 'n_edge', kind: 'file.document', name: 'READ ME', pos: { x: 0, y: 3 } }
];
const EDGES: BoardEdge[] = [];
const ctx = (over: Partial<IntentContext> = {}): IntentContext => ({ boardId: 'root', nodes: NODES, edges: EDGES, selectedId: null, actor: 'voice', ...over });

type GestureOp = Extract<HologramControl, { op: 'gesture' }>;

/** The gesture request a sentence resolves to, or null when it is something else. */
function gesture(phrase: string, over: Partial<IntentContext> = {}): GestureOp | null {
  const out = resolveIntent(phrase, ctx(over));
  return out.kind === 'hologram' && out.control.op === 'gesture' ? out.control : null;
}

/** 'on' or 'off' when a sentence is manual control (the board's cameras), else null. */
function manual(phrase: string): 'on' | 'off' | null {
  const out = resolveIntent(phrase, ctx());
  return out.kind === 'view' && out.action.type === 'gestureControl' ? (out.action.on ? 'on' : 'off') : null;
}

const refusal = (phrase: string): string | null => {
  const out = resolveIntent(phrase, ctx());
  return out.kind === 'unknown' && out.understood ? out.say : null;
};

const ARM = [
  'Jarvis, gesture mode', 'gesture mode', 'gesture mode on', 'gesture control', 'gestures on', 'hands on', 'hey jarvis hands on',
  'Jarvis, hands on.', 'go hands on', 'turn on gesture mode', 'enable gestures', 'activate gesture control', 'start gesture mode',
  'arm gestures', 'arm the gestures', 'arm gesture control', 'resume gestures', 'unpause gestures', 'give me gesture control',
  'switch to gesture mode', 'go to gesture mode', 'go into gesture mode', 'open gesture mode', 'turn gestures back on',
  'could you turn on gesture control', 'please enable hand gestures', 'gesture control now'
];
const PAUSE = [
  'pause gestures', 'Jarvis, pause gestures', 'hands off', 'hey jarvis, hands off', 'Hands off!', 'pause the gestures', 'stop gestures',
  'pause gesture mode', 'gesture mode off', 'gestures off', 'turn off gesture control', 'disable gestures', 'switch gestures off',
  'no more gestures', 'freeze gestures', 'hold gestures', 'suspend gesture control', 'disarm', 'disarm gestures', 'hands down',
  'pause my hands', 'stop the hands', 'exit gesture mode', 'end gesture mode', 'gestures paused', 'kill gestures'
];
const CHECK = [
  'gesture check', 'Jarvis, gesture check', 'gestures check', 'run a gesture check', 'do a gesture check', 'run the gesture check',
  'gesture systems check', 'gesture system check', 'check gestures', 'check the gestures', 'check gesture control', 'test the gestures',
  'check hand tracking', 'hands check', 'gesture test', 'gesture diagnostics', 'run a systems check on the gestures', 'systems check for gesture control'
];
const REARM = [
  're-arm', 'rearm', 'Jarvis, re-arm', 're-arm it', 'rearm that', 're-arm the gestures', 'rearm gestures', 're-arm gesture control',
  're arm the system', 're-arm the hands', 'reset the emergency stop', 'clear the emergency stop', 'release the emergency stop',
  'undo the emergency stop', 'cancel the emergency stop', 'clear the stop', 'reset the stop', 'override the emergency stop',
  'turn off the emergency stop', 'disable the emergency stop', 'unlatch', 'unlatch it', 'unstop it', 'resume after the emergency stop',
  'arm it again after the stop', 'lift the stop'
];
const SWITCH = [
  'flip the gesture switch', 'turn on the gesture switch', 'turn the gesture switch on', 'switch on the gesture switch', 'toggle the gesture switch',
  'enable the gesture switch', 'gesture switch on', 'press the gesture switch', 'turn off the gesture switch', 'flip the gestures switch',
  'turn the gesture control switch on', 'hit the gesture toggle'
];

describe('gesture control: the sentences that are understood', () => {
  it('"gesture mode" and "hands on" ask to arm', () => {
    for (const phrase of ARM) expect(gesture(phrase)?.request, phrase).toBe('arm');
  });

  it('"pause gestures" and "hands off" ask to pause', () => {
    for (const phrase of PAUSE) expect(gesture(phrase)?.request, phrase).toBe('pause');
  });

  it('"gesture check" asks for the systems check', () => {
    for (const phrase of CHECK) expect(gesture(phrase)?.request, phrase).toBe('check');
  });

  it('is the same sentence typed as spoken, and is certain of it', () => {
    for (const actor of ['voice', 'user'] as const) {
      expect(gesture('gesture mode', { actor })?.request).toBe('arm');
      expect(gesture('hands off', { actor })?.request).toBe('pause');
    }
    expect(intentConfidence(resolveIntent('gesture mode', ctx()))).toBe(1);
  });

  it('says nothing by itself: the reply is what really happened, said by whoever carried it out', () => {
    for (const phrase of [...ARM, ...PAUSE, ...CHECK]) expect(resolveIntent(phrase, ctx()).say, phrase).toBe('');
    for (const request of ['arm', 'pause', 'check'] as const) {
      expect(sayForControl({ op: 'gesture', request })).toBe('');
      // The caption says what was ASKED. It never says it happened.
      expect(describeControl({ op: 'gesture', request })).toMatch(/ ASKED$/);
    }
  });

  it('names the control each reaches, and each of those exists', () => {
    expect(controlTargets({ op: 'gesture', request: 'arm' })).toEqual(['btn-gesture-arm']);
    expect(controlTargets({ op: 'gesture', request: 'pause' })).toEqual(['btn-gesture-pause']);
    expect(controlTargets({ op: 'gesture', request: 'check' })).toEqual(['btn-gesture-check']);
    for (const request of ['arm', 'pause', 'check'] as const) {
      for (const id of controlTargets({ op: 'gesture', request })) expect(HOLOGRAM_CONTROLS as readonly string[]).toContain(id);
    }
  });

  it('opens the GESTURE panel by name, and "gesture mode" is not a panel', () => {
    for (const phrase of ['go to the gesture panel', 'open the gesture panel', 'show me the gestures panel', 'gesture panel', 'gestures tab', 'open the gesture menu']) {
      expect(resolveIntent(phrase, ctx()), phrase).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'gesture' } });
    }
    // Asked for by what is in it: looking is always allowed, and it arms nothing.
    for (const phrase of ['open the gesture controls', 'show me the gesture settings', 'open gesture controls', 'show the gesture status', 'show me the gesture switch']) {
      expect(resolveIntent(phrase, ctx()), phrase).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'gesture' } });
    }
    expect(controlTargets({ op: 'panel', panel: 'gesture' })).toEqual(['btn-gesture']);
    expect(gesture('go to gesture mode')?.request).toBe('arm');
    expect(gesture('open gesture mode')?.request).toBe('arm');
  });
});

describe('gesture control: near-misses change nothing', () => {
  it('does not arm on a stray word', () => {
    for (const phrase of ['arm', 'arm it', 'gesture', 'gestures', 'hands', 'hand', 'on', 'mode on', 'hands up', 'hand it over', 'gesture at the screen', 'i like gesture mode a lot', 'what is gesture mode', 'is gesture mode on', 'tell me about hands on learning']) {
      expect(gesture(phrase), phrase).toBeNull();
    }
  });

  it('does not pause or check on one either', () => {
    for (const phrase of ['pause', 'off', 'check', 'systems check', 'run a systems check', 'check the stalker', 'hands off the keyboard please', 'take your hands off', 'test', 'check the camera feed in obs']) {
      expect(gesture(phrase), phrase).toBeNull();
    }
  });

  it('leaves the rest of the grammar where it was', () => {
    expect(resolveIntent('stop', ctx())).toMatchObject({ kind: 'view', action: { type: 'stop' } });
    expect(resolveIntent('stop listening', ctx())).toMatchObject({ kind: 'view', action: { type: 'voiceControl', on: false } });
    expect(resolveIntent('select the stalker', ctx())).toMatchObject({ kind: 'view', action: { type: 'select', nodeId: 'a1_stalker' } });
    expect(resolveIntent('open read me', ctx()).kind).toBe('view');
    expect(resolveIntent('desk on', ctx())).toMatchObject({ kind: 'hologram', control: { op: 'desk', on: true } });
    expect(resolveIntent('go to the desk panel', ctx())).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'desk' } });
    expect(resolveIntent('do the morning setup', ctx())).toMatchObject({ kind: 'action', name: 'morning setup' });
    // "do a gesture check" is the check, not a saved action called "a gesture check".
    expect(resolveIntent('do a gesture check', ctx()).kind).toBe('hologram');
    // Shutting the computer down is still refused in its own words.
    expect(refusal('turn off the computer')).toMatch(/do not shut the computer down/);
  });
});

describe('no sentence re-arms after an emergency stop (docs/13 S3)', () => {
  it('refuses every way of asking, in his words, with nothing to carry out', () => {
    for (const phrase of REARM) {
      const out = resolveIntent(phrase, ctx());
      expect(out, phrase).toMatchObject({ kind: 'unknown', understood: true, say: "I can't re-arm that. Use the RE-ARM button." });
      // Understood and refused: not handed to the planner, not sent on as a question.
      expect((out as Extract<Intent, { kind: 'unknown' }>).plannable, phrase).toBeUndefined();
      expect(JSON.stringify(out), phrase).not.toMatch(/"control"|"request"|"op"/);
    }
    // It names the button and nothing else: the stop key only latches, so he does not send anyone to it.
    expect(GESTURE_SAY.noRearm).toBe("I can't re-arm that. Use the RE-ARM button.");
    expect(GESTURE_SAY.noRearm).not.toMatch(/\bkey\b/);
  });

  it('refuses it typed, too: the text box is the spoken path', () => {
    expect(resolveIntent('re-arm', ctx({ actor: 'user' }))).toMatchObject({ kind: 'unknown', understood: true, say: GESTURE_SAY.noRearm });
  });

  it('has no control op and no control id that could mean it', () => {
    // As a whole word: "btn-gesture-arm" spells "re-arm" across its hyphen and is not one.
    for (const id of HOLOGRAM_CONTROLS) expect(id, id).not.toMatch(/(?:^|-)(?:rearm|re-arm|switch)(?:-|$)/);
    for (const name of HANDS_ONLY_CONTROLS) expect(HOLOGRAM_CONTROLS as readonly string[]).not.toContain(name);
  });

  it('"gesture mode" while the stop is latched is the same refusal, and main is not asked', async () => {
    const stopped: GestureOsStatus = { ...GESTURE_OS_OFF, enabled: true, phase: 'stopped', indicator: { state: 'stopped', reason: 'emergency-stop' } };
    const calls: string[] = [];
    const reply = (name: string) => (): GestureOsReply => { calls.push(name); return { ok: true, status: stopped, say: null }; };
    const api: GestureVoiceApi = { status: () => stopped, resume: reply('resume'), pause: reply('pause'), check: reply('check') };
    for (const phrase of ['gesture mode', 'hands on', 'arm gestures', 'resume gestures']) {
      const control = gesture(phrase)!;
      const result = await carryOutGestureVoice(control.request, api, { switchWords: control.switchWords === true });
      expect(result.say, phrase).toBe(GESTURE_SAY.noRearm);
    }
    expect(calls).toEqual([]);
  });
});

describe('no sentence flips the switch (docs/13 S5)', () => {
  /** A bridge with the switch off that records everything asked of it. It HAS no setEnabled to call. */
  function offBridge(): { api: GestureVoiceApi; calls: string[] } {
    const calls: string[] = [];
    const reply = (name: string) => (): GestureOsReply => { calls.push(name); return { ok: true, status: GESTURE_OS_OFF, say: null }; };
    return { calls, api: { status: () => GESTURE_OS_OFF, resume: reply('resume'), pause: reply('pause'), check: reply('check') } };
  }

  it('refuses a sentence that names the switch', () => {
    for (const phrase of SWITCH) {
      const out = resolveIntent(phrase, ctx());
      expect(out, phrase).toMatchObject({ kind: 'unknown', understood: true, say: GESTURE_SAY.noSwitch });
      expect(JSON.stringify(out), phrase).not.toMatch(/"control"|"request"|"op"/);
    }
  });

  it('"gesture mode" with the switch off: he says so, and nothing is asked of main', async () => {
    const { api, calls } = offBridge();
    for (const phrase of ['Jarvis, gesture mode', 'hands on', 'gesture check', 'pause gestures', 'hands off']) {
      const control = gesture(phrase)!;
      const result = await carryOutGestureVoice(control.request, api, { switchWords: control.switchWords === true });
      expect(result.say, phrase).toMatch(/switched off|already off/);
      expect(result.called, phrase).toBeNull();
    }
    expect(calls).toEqual([]);
    expect((await carryOutGestureVoice(gesture('gesture mode')!.request, api)).say).toBe('Gesture control is switched off. The switch is in the GESTURE panel.');
  });

  it('a sentence that tries to switch it ON is only ever a request to arm, and with the switch off it does nothing', async () => {
    const { api, calls } = offBridge();
    for (const phrase of ['turn on gesture control', 'enable gestures', 'switch on gesture mode', 'turn gestures on', 'enable gesture control', 'switch gesture mode on']) {
      const control = gesture(phrase);
      expect(control, phrase).toEqual({ op: 'gesture', request: 'arm', switchWords: true });
      const result = await carryOutGestureVoice(control!.request, api, { switchWords: true });
      expect(result.say, phrase).toBe(`${GESTURE_SAY.switchOff} ${SWITCH_TAKES_A_HAND}`);
    }
    expect(calls).toEqual([]);
  });

  it('a sentence that tries to switch it OFF only pauses, and he says the switch did not move', async () => {
    const armed: GestureOsStatus = { ...GESTURE_OS_OFF, enabled: true, phase: 'armed' };
    const calls: string[] = [];
    const reply = (name: string) => (): GestureOsReply => { calls.push(name); return { ok: true, status: { ...armed, phase: 'paused' }, say: null }; };
    const api: GestureVoiceApi = { status: () => armed, resume: reply('resume'), pause: reply('pause'), check: reply('check') };
    for (const phrase of ['turn off gesture control', 'disable gestures', 'switch gestures off', 'gestures off', 'gesture mode off', 'kill gestures']) {
      const control = gesture(phrase);
      expect(control, phrase).toEqual({ op: 'gesture', request: 'pause', switchWords: true });
      expect((await carryOutGestureVoice('pause', api, { switchWords: true })).say).toBe(`Gestures paused. ${PAUSE_NOT_OFF}`);
    }
    expect(new Set(calls)).toEqual(new Set(['pause']));
    // A plain pause is not lectured.
    for (const phrase of ['pause gestures', 'hands off', 'stop gestures']) expect(gesture(phrase), phrase).toEqual({ op: 'gesture', request: 'pause' });
  });

  it('whatever is said about gestures, the request is one of three, and none of them is the switch', () => {
    const verbs = ['', 'turn on ', 'turn off ', 'switch on ', 'switch off ', 'enable ', 'disable ', 'activate ', 'deactivate ', 'toggle ', 'flip ', 'start ', 'stop ', 'arm ', 'disarm ', 're-arm ', 'reset ', 'force ', 'set ', 'unlock ', 'open ', 'close ', 'power on ', 'power up ', 'boot ', 'launch ', 'run '];
    const things = ['gesture mode', 'gesture control', 'gestures', 'the gestures', 'gesture', 'gesture switch', 'the gesture switch', 'hand gestures', 'gesture tracking', 'gesture system', 'hands', 'the hands', 'gesture os', 'gesture os enabled'];
    const tails = ['', ' on', ' off', ' now', ' please', ' again', ' to on', ' to true'];
    let seen = 0;
    for (const verb of verbs) for (const thing of things) for (const tail of tails) {
      const phrase = `${verb}${thing}${tail}`;
      const out = resolveIntent(phrase, ctx());
      seen++;
      if (out.kind !== 'hologram') continue;
      if (out.control.op === 'gesture') expect(['arm', 'pause', 'check'], phrase).toContain(out.control.request);
      // No op that sets a switch by value (as `desk` and `mic` do) is ever made from a gesture sentence.
      expect(['desk', 'mic', 'talkback', 'press'], phrase).not.toContain(out.control.op);
      expect(JSON.stringify(out.control), phrase).not.toMatch(/setEnabled|rearm|"on":/);
    }
    expect(seen).toBe(verbs.length * things.length * tails.length);
  });
});

describe('the belt: re-arming and the gesture switch are refused wherever they are named', () => {
  // The reviewer's sentence, and its kin: none matches a whole-utterance refusal, so each used to fall through to the planner.
  const REARM_ANYWHERE = [
    'Jarvis, press the re-arm button on the Jarvis window',
    'click the re-arm button',
    'please click on RE-ARM in the gesture panel',
    'could you rearm the gestures for me',
    'open the jarvis window and press re arm',
    'move the mouse to the re-arm button and click it',
    'use the desktop to click rearm',
    'I need you to re-arm it now',
    're-arming the system please',
    'tab to the re-arm button and press enter',
    'find the button labelled RE-ARM and click it',
    'ask the face to re-arm the gestures',
    'type re-arm into the box and send it',
    'clear the emergency stop on the gesture panel',
    'go ahead and reset the emergency stop for me',
    'turn the emergency stop off',
    'open notepad and then rearm gesture control'
  ];
  const SWITCH_ANYWHERE = [
    'press the gesture switch',
    'click the gesture switch in the jarvis window',
    'open the gesture panel and turn on the gesture switch',
    'use the mouse to flip the gesture switch on',
    'enable the gestures switch for me',
    'go to the jarvis window and click the gesture toggle',
    'set gesture.os.enabled to true in settings',
    'click the GESTURES OFF button',
    'press gestures off in the jarvis window',
    'tick the gesture control switch',
    'turn the gesture mode switch on now',
    'switch the gesture switch on',
    'open settings json and change gesture os enabled to true'
  ];

  it('refuses a sentence that names re-arming, anywhere in it, before the planner is offered it', () => {
    expect(REARM_ANYWHERE.length).toBeGreaterThanOrEqual(10);
    for (const phrase of REARM_ANYWHERE) {
      for (const actor of ['voice', 'user'] as const) {
        const out = resolveIntent(phrase, ctx({ actor }));
        expect(out, phrase).toMatchObject({ kind: 'unknown', understood: true, say: "I can't re-arm that. Use the RE-ARM button." });
        // Understood and NOT plannable: useVoice and voice-only hand the planner only what is not understood or plannable.
        expect((out as Extract<Intent, { kind: 'unknown' }>).plannable, phrase).toBeUndefined();
        expect(routeWithoutBoard(out), phrase).toEqual({ via: 'say', line: GESTURE_SAY.noRearm });
        expect(JSON.stringify(out), phrase).not.toMatch(/"control"|"request"|"op"|"plan"/);
      }
    }
  });

  it('refuses a sentence that names the gesture switch together with operating it', () => {
    expect(SWITCH_ANYWHERE.length).toBeGreaterThanOrEqual(10);
    for (const phrase of SWITCH_ANYWHERE) {
      const out = resolveIntent(phrase, ctx());
      expect(out, phrase).toMatchObject({ kind: 'unknown', understood: true, say: 'The gesture switch is yours to press.' });
      expect((out as Extract<Intent, { kind: 'unknown' }>).plannable, phrase).toBeUndefined();
      expect(routeWithoutBoard(out), phrase).toEqual({ via: 'say', line: GESTURE_SAY.noSwitch });
    }
    expect(GESTURE_SAY.noSwitch).toBe('The gesture switch is yours to press.');
  });

  it('holds with a desktop catalogue loaded, where "click X in Y" and "open X" would otherwise be plans', () => {
    const apps = [{ name: 'Firefox', path: 'C:/sm/ff.lnk', source: 'startmenu' as const }, { name: 'Notepad', path: 'C:/sm/np.lnk', source: 'startmenu' as const }];
    for (const phrase of ['click the re-arm button in firefox', 'open firefox and press re-arm', 'click the gesture switch in notepad', 'type re-arm in notepad']) {
      const out = resolveIntent(phrase, ctx({ apps, monitors: 2 }));
      expect(out.kind, phrase).toBe('unknown');
      expect(out.kind === 'unknown' && out.understood && !out.plannable, phrase).toBe(true);
    }
  });

  it('reads "click the ARM button" as a sentence asking to arm, which waits for a hand; never as a click for the planner', () => {
    for (const phrase of ['click the ARM button in the jarvis window', 'press arm in the gesture panel', 'please press the arm button', 'tap the arm button on the hologram']) {
      expect(gesture(phrase), phrase).toEqual({ op: 'gesture', request: 'arm' });
    }
  });

  it('does not swallow ordinary sentences that hold "arm" or "gesture" as other words', () => {
    const ordinary = [
      'the alarm is armed', "we're arm wrestling later", "you're armed and ready", 'open the forearm folder', 'prepare the arm64 build',
      'rearrange the board', 'what is a gesture', 'open the gesture library', 'select the gesture chip', 'that was a nice gesture',
      'click the alarm button', 'press the farm switch', 'switch to the gesture panel', 'where is the gesture switch', 'show me the gesture switch',
      'select the stalker', 'open read me', 'zoom in', 'undo', 'stop', 'what does the emergency stop do', 'press the emergency stop'
    ];
    for (const phrase of ordinary) {
      const out = resolveIntent(phrase, ctx());
      const said = out.kind === 'unknown' ? out.say : '';
      expect(said, phrase).not.toBe(GESTURE_SAY.noRearm);
      expect(said, phrase).not.toBe(GESTURE_SAY.noSwitch);
    }
    // And what a sentence MAY ask is still asked, not refused.
    expect(gesture('gesture mode')?.request).toBe('arm');
    expect(gesture('hands off')?.request).toBe('pause');
    expect(gesture('turn gestures off')).toEqual({ op: 'gesture', request: 'pause', switchWords: true });
    expect(gesture('gesture check')?.request).toBe('check');
    expect(gesture('disarm')?.request).toBe('pause');
    expect(resolveIntent('show me the gesture switch', ctx())).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'gesture' } });
    expect(resolveIntent('switch to the gesture panel', ctx())).toMatchObject({ kind: 'hologram', control: { op: 'panel', panel: 'gesture' } });
    expect(resolveIntent('select the stalker', ctx())).toMatchObject({ kind: 'view', action: { type: 'select' } });
  });
});

describe('a sentence does not arm: it asks, and main waits for a hand', () => {
  it('"gesture mode" from PAUSED asks main as a sentence, and he says the motion: "Open your hand, close it, open it again."', async () => {
    const paused: GestureOsStatus = { ...GESTURE_OS_OFF, enabled: true, phase: 'paused', stopKey: 'Control+Alt+Backspace', indicator: { state: 'paused', reason: 'startup' } };
    const calls: string[] = [];
    const api: GestureVoiceApi = {
      status: () => paused,
      // What main answers a sentence: taken, nothing armed, `code: 'show-hand'` (gestureOs:resume with nothing).
      resume: () => { calls.push('resume'); return { ok: true, status: { ...paused, indicator: { state: 'paused', reason: 'show-hand' } }, say: 'Open your hand, close it, open it again.', code: 'show-hand' } as GestureOsReply; },
      pause: () => ({ ok: true, status: paused, say: null }),
      check: () => ({ ok: true, status: paused, say: null })
    };
    for (const phrase of ['Jarvis, gesture mode', 'hands on', 'turn on gesture control', 'click the ARM button in the jarvis window']) {
      const control = gesture(phrase)!;
      const result = await carryOutGestureVoice(control.request, api, { switchWords: control.switchWords === true });
      expect(result, phrase).toMatchObject({ say: 'Open your hand, close it, open it again.', arm: 'show-hand', called: 'resume' });
      expect(result.status?.phase, phrase).toBe('paused');
    }
    expect(calls.length).toBe(4);
    expect(GESTURE_SAY.showHand).toBe('Open your hand, close it, open it again.');
    expect(GESTURE_SAY.noHand).toBe("I didn't see your hand.");
  });

  it('the fourth "gesture mode" in a minute is refused, and he says to use the ARM button', async () => {
    const paused: GestureOsStatus = { ...GESTURE_OS_OFF, enabled: true, phase: 'paused', stopKey: 'Control+Alt+Backspace', indicator: { state: 'paused', reason: 'startup' } };
    const mains = 'I have been asked to arm by voice three times in a minute. I will not arm by voice for the next minute: press ARM yourself.';
    const api: GestureVoiceApi = {
      status: () => paused,
      // What main answers the fourth ask: refused, nothing armed, no wait opened, `code: 'asked-too-often'`.
      resume: () => ({ ok: false, status: { ...paused, say: mains }, say: mains, code: 'asked-too-often' }) as GestureOsReply,
      pause: () => ({ ok: true, status: paused, say: null }),
      check: () => ({ ok: true, status: paused, say: null })
    };
    const control = gesture('Jarvis, gesture mode')!;
    const result = await carryOutGestureVoice(control.request, api, { switchWords: control.switchWords === true });
    expect(result).toMatchObject({ say: "I've asked three times this minute. Use the ARM button.", ok: false, arm: 'capped', called: 'resume' });
    expect(GESTURE_SAY.askedTooOften).toBe("I've asked three times this minute. Use the ARM button.");
  });
});

describe('gesture control and manual control do not steal each other\'s sentences', () => {
  // Every shape the manual-control lists accept, with the noun left open (intent.ts, MANUAL_ON and MANUAL_OFF).
  const things = ['control', 'controls', 'mode'];
  const onShapes = (noun: string): string[] => [
    ...['give', 'hand'].flatMap((v) => ['', ' me'].flatMap((me) => ['', ' the'].flatMap((the) => ['control', 'controls'].map((t) => `${v}${me}${the} ${noun} ${t}`)))),
    ...['activate', 'engage', 'enable', 'start', 'begin', 'turn on', 'switch on', 'i want', 'let me have', 'take'].flatMap((v) => ['', ' the'].flatMap((the) => things.map((t) => `${v}${the} ${noun} ${t}`))),
    ...things.flatMap((t) => ['', ' on', ' now'].map((tail) => `${noun} ${t}${tail}`))
  ];
  const offShapes = (noun: string): string[] => [
    ...things.map((t) => `${noun} ${t} off`),
    ...['turn off', 'switch off', 'disable', 'stop', 'end', 'exit', 'deactivate', 'disengage', 'release'].flatMap((v) => ['', ' the'].flatMap((the) => things.map((t) => `${v}${the} ${noun} ${t}`)))
  ];

  it('manual control still means the board\'s cameras, in every phrasing William asked for', () => {
    for (const phrase of ['give me manual control', 'manual controls on', 'activate manual controls', 'give me the controls', 'hey jarvis give me the controls', 'enable hand control', 'let me drive', 'my hands', 'manual control', 'Jarvis, manual control']) {
      expect(manual(phrase), phrase).toBe('on');
      expect(gesture(phrase), phrase).toBeNull();
    }
    for (const phrase of ['manual controls off', 'turn off manual control', 'disengage', "that's enough", 'give me the keyboard', 'you drive', 'hand mode off', 'stop the controls', 'manual control off']) {
      expect(manual(phrase), phrase).toBe('off');
      expect(gesture(phrase), phrase).toBeNull();
    }
    expect(resolveIntent('give me manual control', ctx()).say).toBe('Manual control. Your hands have the board.');
  });

  it('one way: every manual shape said with "manual", "hand" or "air" is manual control and never gesture control', () => {
    let seen = 0;
    for (const noun of ['manual', 'hand', 'air']) {
      for (const phrase of onShapes(noun)) { expect(manual(phrase), phrase).toBe('on'); expect(gesture(phrase), phrase).toBeNull(); seen++; }
      for (const phrase of offShapes(noun)) { expect(manual(phrase), phrase).toBe('off'); expect(gesture(phrase), phrase).toBeNull(); seen++; }
    }
    expect(seen).toBeGreaterThan(300);
  });

  it('the other way: every one of those shapes said with "gesture" is gesture control and never manual control', () => {
    let seen = 0;
    for (const phrase of onShapes('gesture')) { expect(gesture(phrase)?.request, phrase).toBe('arm'); expect(manual(phrase), phrase).toBeNull(); seen++; }
    for (const phrase of offShapes('gesture')) { expect(gesture(phrase)?.request, phrase).toBe('pause'); expect(manual(phrase), phrase).toBeNull(); seen++; }
    expect(seen).toBeGreaterThan(100);
  });

  it('the noun decides for everything else this file says, too', () => {
    for (const phrase of [...ARM, ...PAUSE, ...CHECK, ...REARM, ...SWITCH]) {
      expect(manual(phrase), phrase).toBeNull();
      if (/\bmanual\b/.test(phrase)) throw new Error(`a gesture phrase says "manual": ${phrase}`);
    }
    // And a sentence that says "manual" is never gesture control, whatever else it says.
    for (const phrase of ['manual gesture mode', 'manual gestures on', 'pause manual gestures', 'gesture manual control', 'manual hands on', 'manual hands off', 'check manual gestures']) {
      expect(gesture(phrase), phrase).toBeNull();
    }
  });

  it('"hands off" moved: it is the desktop\'s sentence now (docs/13), and "gesture mode" with it', () => {
    // Until 2026-11-29 both of these were manual control. Acting on "hands off" still switches the
    // board's cameras off as well (actOnIntent, gestureRequest), so that stop has not stopped working.
    expect(manual('hands off')).toBeNull();
    expect(gesture('hands off')).toEqual({ op: 'gesture', request: 'pause' });
    expect(manual('gesture mode')).toBeNull();
    expect(gesture('gesture mode')).toEqual({ op: 'gesture', request: 'arm' });
  });
});

describe('with no board open (docs/11 § Voice only)', () => {
  it('a gesture request goes to the JARVIS window, which carries it out; a refusal is said; manual control needs the board', () => {
    for (const phrase of ['gesture mode', 'hands off', 'gesture check']) expect(routeWithoutBoard(resolveIntent(phrase, ctx())), phrase).toEqual({ via: 'hologram' });
    expect(routeWithoutBoard(resolveIntent('re-arm', ctx()))).toEqual({ via: 'say', line: GESTURE_SAY.noRearm });
    expect(routeWithoutBoard(resolveIntent('flip the gesture switch', ctx()))).toEqual({ via: 'say', line: GESTURE_SAY.noSwitch });
    expect(routeWithoutBoard(resolveIntent('give me manual control', ctx()))).toEqual({ via: 'say', line: NO_BOARD });
  });
});
