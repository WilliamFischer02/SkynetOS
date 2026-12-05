import { useSyncExternalStore } from 'react';
import type { GestureOsReply, GestureOsStatus } from '@shared/gesture-os-status.js';
import { ARM_BY_HAND, GESTURE_SAY, OUT_BY_HAND, OUT_BY_SENTENCE, PAUSE_BY_SENTENCE, SWITCH_WORDS, carryOutGestureVoice, pinchCanPress, type GestureVoiceOptions, type GestureVoiceRequest, type GestureVoiceResult } from '@shared/gesture-os-words.js';

/**
 * Gesture control of the desktop, as the JARVIS window holds it (docs/13; docs/11 § Gesture control).
 *
 * One small store outside React: main pushes `gestureOs:state` up to ten times a second while hands
 * are tracked, and only the indicator and the panel need every one of them. The page itself reads
 * two coarse facts through `useGestureOsSelect` (is there anything to show, can a hand move the
 * mouse) and so re-renders when one of THOSE changes, not on every frame.
 *
 * The window never decides anything here. It shows the status main sends, and asks main for the six
 * things `gestureOs:*` allows. ARM, the button, arms at once (`arm`, below): it is a person's hand.
 * A SENTENCE that asks to arm reaches `voice`, which may only ask main for its hand wait and never
 * calls the button's arm. A request main refuses comes back as a sentence, which is kept as
 * `message` until the next request, so a refusal is read rather than missed.
 *
 * If the running copy has no gesture bridge (a window opened by a build older than the channels),
 * `supported` is false, nothing is asked, and the panel says so.
 */

export type GestureBusy = 'switch' | 'arm' | 'pause' | 'rearm' | 'check';

export interface GestureMessage {
  text: string;
  /** `fault`: it was not done. `bright`: it was, and main had something to add. */
  tone: 'bright' | 'fault';
}

export interface GestureOsSnapshot {
  supported: boolean;
  /** Null until main has answered once. */
  status: GestureOsStatus | null;
  message: GestureMessage | null;
  busy: GestureBusy | null;
}

type Invoke<T> = () => Promise<T>;

interface Bridge {
  status: Invoke<GestureOsStatus>;
  setEnabled: (on: boolean) => Promise<GestureOsReply>;
  /**
   * `gestureOs:resume`. With `ARM_BY_HAND` it arms at once; with nothing it is a sentence, and main waits for a hand.
   * With `OUT_BY_HAND` or `OUT_BY_SENTENCE` (2026-12-05) it says the globe was taken out, and by whom.
   */
  resume: (by?: typeof ARM_BY_HAND | typeof OUT_BY_HAND | typeof OUT_BY_SENTENCE) => Promise<GestureOsReply>;
  /** `gestureOs:pause`. With `PAUSE_BY_SENTENCE` (2026-12-05) main says a sentence paused it; with nothing it was his press. */
  pause: (by?: typeof PAUSE_BY_SENTENCE) => Promise<GestureOsReply>;
  rearm: Invoke<GestureOsReply>;
  check: Invoke<GestureOsReply>;
}

/** The bridge as this window has it, or null when the running copy predates it. */
function bridge(): Bridge | null {
  const api = (typeof window === 'undefined' ? undefined : window.skynet) as unknown as Record<string, unknown> | undefined;
  if (!api) return null;
  const names = ['gestureOs:status', 'gestureOs:setEnabled', 'gestureOs:resume', 'gestureOs:pause', 'gestureOs:rearm', 'gestureOs:check'] as const;
  if (!names.every((name) => typeof api[name] === 'function')) return null;
  const call = <T>(name: (typeof names)[number]) => (...args: unknown[]): Promise<T> => (api[name] as (...a: unknown[]) => Promise<T>)(...args);
  return {
    status: call<GestureOsStatus>('gestureOs:status'),
    setEnabled: call<GestureOsReply>('gestureOs:setEnabled'),
    resume: call<GestureOsReply>('gestureOs:resume'),
    pause: call<GestureOsReply>('gestureOs:pause'),
    rearm: call<GestureOsReply>('gestureOs:rearm'),
    check: call<GestureOsReply>('gestureOs:check')
  };
}

let snapshot: GestureOsSnapshot = { supported: true, status: null, message: null, busy: null };
const listeners = new Set<() => void>();

function set(patch: Partial<GestureOsSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = (): GestureOsSnapshot => snapshot;

/** Everything, for the indicator and the panel: re-renders on every status main pushes. */
export function useGestureOs(): GestureOsSnapshot {
  return useSyncExternalStore(subscribe, read, read);
}

/** One fact, for the page: re-renders only when that fact changes. `select` must return a primitive. */
export function useGestureOsSelect<T extends string | number | boolean | null>(select: (snap: GestureOsSnapshot) => T): T {
  return useSyncExternalStore(subscribe, () => select(snapshot), () => select(snapshot));
}

const message = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Can a pinch press a control in this window right now, by the last status main pushed? The JARVIS
 * window may not ask in the confirmation window (`command:confirmDestructive` is not in
 * HOLOGRAM_ALLOWED), so while this is true its controls that replay, record, discard or switch
 * desktop control on do nothing and say to pause first (HologramApp.tsx).
 */
export function gestureOsArmed(): boolean {
  return pinchCanPress(snapshot.status);
}

/**
 * Read the status once and follow `gestureOs:state`. Returns the unsubscribe. Called by the page when
 * it mounts; with no bridge it marks the store unsupported and follows nothing.
 */
export function connectGestureOs(): () => void {
  const b = bridge();
  if (!b) {
    set({ supported: false, status: null });
    return () => undefined;
  }
  set({ supported: true });
  let live = true;
  void b.status().then((status) => { if (live) set({ status }); }).catch((err: unknown) => {
    if (live) set({ message: { text: `MAIN DID NOT ANSWER: ${message(err)}`, tone: 'fault' } });
  });
  let off: () => void = () => undefined;
  try {
    off = window.skynet.on('gestureOs:state', (status) => { if (live) set({ status }); });
  } catch (err) {
    // Without the pushes the indicator would stand still and look current. Say so instead.
    set({ message: { text: `MAIN'S STATUS IS NOT BEING FOLLOWED: ${message(err)}`, tone: 'fault' } });
  }
  return () => { live = false; off(); };
}

/** Ask main for one thing, keep what it answered, and keep its sentence when it had one. */
async function ask(busy: GestureBusy, make: (b: Bridge) => Promise<GestureOsReply>): Promise<GestureOsReply | null> {
  const b = bridge();
  if (!b) {
    set({ supported: false, message: { text: GESTURE_SAY.notInBuild, tone: 'fault' } });
    return null;
  }
  set({ busy, message: null });
  try {
    const reply = await make(b);
    const said = typeof reply?.say === 'string' ? reply.say.trim() : '';
    set({
      busy: null,
      ...(reply?.status ? { status: reply.status } : {}),
      // A refused re-arm with no sentence has one cause main can have: no hand on the real mouse in the last second.
      message: said ? { text: said, tone: reply.ok ? 'bright' : 'fault' } : reply?.ok ? null : { text: busy === 'rearm' ? SWITCH_WORDS.rearmNeedsMouse : 'Main refused, and did not say why.', tone: 'fault' }
    });
    return reply;
  } catch (err) {
    set({ busy: null, message: { text: `MAIN DID NOT ANSWER: ${message(err)}`, tone: 'fault' } });
    return null;
  }
}

/**
 * What the panel's controls do. `setEnabled` and `rearm` are called from exactly one place each, the
 * click handlers of the switch and of RE-ARM (GesturePanel.tsx), and those handlers act only on a
 * click the browser vouches for. Nothing a sentence can reach calls either: `voice` below is handed
 * `status`, `resume`, `pause` and `check` and no more.
 */
export const gestureOs = {
  setEnabled: (on: boolean): Promise<GestureOsReply | null> => ask('switch', (b) => b.setEnabled(on === true)),
  /** ARM, pressed by a person (the panel vouches for the click before it calls this): at once. */
  arm: (): Promise<GestureOsReply | null> => ask('arm', (b) => b.resume(ARM_BY_HAND)),
  /**
   * The Workbench's globe is back out (2026-12-05), and this is whose press took it out: `hand`, an event
   * the browser vouched for (OUT clicked, Esc, F11); anything else is `sentence`. Main arms the desktop for
   * a person's press if the hands went in armed or by ARM, and opens the show-hand wait for words.
   */
  out: (by: 'hand' | 'sentence'): Promise<GestureOsReply | null> => ask('arm', (b) => b.resume(by === 'hand' ? OUT_BY_HAND : OUT_BY_SENTENCE)),
  pause: (): Promise<GestureOsReply | null> => ask('pause', (b) => b.pause()),
  rearm: (): Promise<GestureOsReply | null> => ask('rearm', (b) => b.rearm()),
  check: (): Promise<GestureOsReply | null> => ask('check', (b) => b.check()),

  /** A spoken request, carried out here when it reaches this window (`hologram:control`, op `gesture`). */
  async voice(request: GestureVoiceRequest, options: GestureVoiceOptions = {}): Promise<GestureVoiceResult> {
    const b = bridge();
    if (!b) return { say: GESTURE_SAY.notInBuild, called: null, ok: false, arm: null, status: null };
    // `resume` with NOTHING: that is a sentence to main, which arms nothing and waits for a hand. Never ARM_BY_HAND here.
    // `pause` says it was a sentence, so the panel can say why it paused (`pausedBy` `voice`); it pauses the same.
    const result = await carryOutGestureVoice(request, { status: b.status, resume: () => b.resume(), pause: () => b.pause(PAUSE_BY_SENTENCE), check: b.check }, options);
    // What it is now waiting for is read in the panel as well as in the caption.
    if (result.say && result.arm !== 'armed') set({ message: { text: result.say, tone: result.ok ? 'bright' : 'fault' } });
    if (result.status) set({ status: result.status });
    return result;
  },

  /** A click that was not a person's (a script, a voice `press`) reached a hands-only control: say so, do nothing. */
  refused(text: string): void {
    set({ message: { text, tone: 'fault' } });
  }
};
