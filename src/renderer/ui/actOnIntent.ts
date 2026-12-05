import type { Intent, IntentContext } from '@shared/intent.js';
import { resolveIntent } from '@shared/intent.js';
import type { Actor } from '@shared/commands.js';
import { replyFor } from '@shared/desktop.js';
import { ARM_BY_HAND, GESTURE_SAY, HAND_WAIT_MS, PAUSE_BY_SENTENCE, STOP_ALSO_SAY, carryOutGestureByHand, carryOutGestureVoice, handWaitLine, pauseIfArmed, type GestureHandApi, type GestureVoiceApi, type GestureVoiceOptions, type GestureVoiceRequest } from '@shared/gesture-os-words.js';
import { useBoardStore } from '../store/useBoardStore.js';
// 2026-09-27: the board by voice on every board, and its read-back edits.
import { boardHits, clearPendingEdit, hasPendingEdit, runBoardOp } from './boardVoice.js';
import type { AgentName } from '@shared/console-voice.js';
import type { VoiceHeard } from '@shared/voice.js';
import { confirmIfArmed } from './armedConfirm.js';

/**
 * Words to action, for every producer that speaks them.
 *
 * The Face's brief: "One intent bus, several producers: voice, gesture, the panel, you." This is
 * the consumer end in the renderer — the single place that turns a resolved intent into something
 * happening, so a gesture and a spoken sentence that mean the same thing do the same thing, by
 * construction rather than by two implementations agreeing.
 *
 * A trained gesture carries WORDS (packages/shared/gesture-library.ts), which is what makes this
 * possible: "THUMBS UP" does not map to a handler, it maps to "undo", and undo is resolved here
 * exactly as it would be if it had been said out loud.
 */

/**
 * Gesture control of the desktop, as far as a SENTENCE may reach it from this window (docs/13 § Voice):
 * the status, arm, pause and the check. The two channels that flip the switch and that clear an
 * emergency stop are not here and are spelled nowhere in this file (test/gesture-panel.test.ts holds
 * it to that): a sentence does not flip the switch and does not clear a stop.
 * Null when the running copy predates the channels.
 */
export function gestureVoiceApi(): GestureVoiceApi | null {
  const api = window.skynet as unknown as Record<string, unknown>;
  const names = ['gestureOs:status', 'gestureOs:resume', 'gestureOs:pause', 'gestureOs:check'];
  if (!names.every((name) => typeof api[name] === 'function')) return null;
  return {
    status: () => window.skynet['gestureOs:status'](),
    /*
     * 2026-11-29, after the security review: A SENTENCE DOES NOT ARM. "Gesture mode" from a
     * loudspeaker armed a paused system. `gestureOs:resume` called with NOTHING is a sentence to
     * main: it arms nothing, answers `code: 'show-hand'`, and waits ten seconds for one hand to
     * open, close and open again in front of the screen (2026-11-30: a motion; a still palm arms
     * nothing). At most three asks a minute: the fourth is refused with `code: 'asked-too-often'`.
     * Only the literal `ARM_BY_HAND` arms at once, and it is not passed here.
     */
    resume: () => window.skynet['gestureOs:resume'](),
    // Words paused it: main shows that as why it left ARMED (`pausedBy`, 2026-12-05).
    pause: () => window.skynet['gestureOs:pause'](PAUSE_BY_SENTENCE),
    check: () => window.skynet['gestureOs:check']()
  };
}

/**
 * The same three, for a person's OWN click or key press in this window (the command palette's
 * entries): ARM here is the button's, at once, because the hand is already on the keyboard. Never
 * built for a sentence: `actOnIntent` does not call this.
 */
function gestureHandApi(): GestureHandApi | null {
  const api = window.skynet as unknown as Record<string, unknown>;
  const names = ['gestureOs:status', 'gestureOs:resume', 'gestureOs:pause', 'gestureOs:check'];
  if (!names.every((name) => typeof api[name] === 'function')) return null;
  return {
    status: () => window.skynet['gestureOs:status'](),
    resume: () => window.skynet['gestureOs:resume'](ARM_BY_HAND),
    pause: () => window.skynet['gestureOs:pause'](),
    check: () => window.skynet['gestureOs:check']()
  };
}

/**
 * A sentence asked to arm, and he has said the motion to make ("Open your hand, close it, open it
 * again.", GESTURE_SAY.showHand, main's own words for it). What became of it is said too, when
 * main's wait ends. A timeout has no reply to come back in: it arrives only in the status main
 * pushes, as its sentence "I didn't see your hand.", and that is spoken when the wait ends unarmed
 * (`handWaitLine`). Armed, he says the hands have the pointer. Cut short with nothing said, nothing.
 */
function followHandWait(): void {
  const started = Date.now();
  let off: (() => void) | null = null;
  let timer = 0;
  const end = (): void => { off?.(); off = null; window.clearTimeout(timer); };
  const say = (line: string, ok: boolean): void => {
    if (!line) return;
    useBoardStore.getState().toast(ok ? 'ok' : 'warn', line);
    if (typeof window.skynet['speech:say'] !== 'function' || typeof window.skynet['speech:status'] !== 'function') return;
    void window.skynet['speech:status']().then((s) => (s.enabled ? window.skynet['speech:say']({ text: line }) : undefined)).catch(() => undefined);
  };
  try {
    off = window.skynet.on('gestureOs:state', (status) => {
      const line = handWaitLine(status, Date.now() - started);
      if (line === null) return;
      end();
      say(line, status.phase === 'armed');
    });
  } catch { return; }
  // Main's wait is ten seconds. If nothing was pushed by a little after that, stop listening: say nothing unproven.
  timer = window.setTimeout(end, HAND_WAIT_MS + 3000);
}

/**
 * Every sentence that means STOP also pauses gesture control when it is armed: "manual control
 * off", "disengage", "Jarvis, stop". One status read when it is not armed, and then nothing is asked
 * and nothing is said. What to add to the reply: '' when there was nothing to pause.
 */
async function stopGesturesToo(): Promise<string> {
  const hands = gestureVoiceApi();
  return hands ? STOP_ALSO_SAY[await pauseIfArmed(hands)] : '';
}

/**
 * Arm, pause or check gesture control of the desktop from the board window: a sentence, or the same
 * three entries in the command palette (2026-11-29, docs/13 § Voice). Returns what to say and whether
 * it was done; it shows nothing itself.
 *
 * Carried out HERE, not handed to the JARVIS window, because the reply has to be what really
 * happened and only the caller of `gestureOs:*` knows that: with the switch off the answer is that it
 * is off, and nothing is asked of main. (With no board open, main hands the same control to the
 * JARVIS window, which carries it out the same way and captions the result: HologramApp.)
 */
export async function gestureRequest(request: GestureVoiceRequest, options: GestureVoiceOptions & { byHand?: boolean } = {}): Promise<{ say: string; ok: boolean }> {
  const store = useBoardStore.getState();
  // `byHand`: the palette, a person's own key press. A sentence never sets it, and so never arms at once.
  const byHand = options.byHand === true ? gestureHandApi() : null;
  const hands = options.byHand === true ? null : gestureVoiceApi();
  if (!byHand && !hands) return { say: GESTURE_SAY.notInBuild, ok: false };
  const result = byHand ? await carryOutGestureByHand(request, byHand) : await carryOutGestureVoice(request, hands!, options);
  // Asked, not armed: main is waiting for a hand. How that ends is said when it ends. (The fourth ask
  // in a minute opens no wait: `capped`, and what he says is to use the ARM button. Nothing to follow.)
  if (result.arm === 'show-hand') followHandWait();
  // "Hands off" was manual control's sentence until this day: it still switches the board's cameras off.
  const manualWasOn = request === 'pause' && store.gestureStatus.phase !== 'off';
  if (manualWasOn) await store.setGestureEnabled(false);
  // The indicator lives in the JARVIS window: hands armed from here, or ASKED for (it then reads
  // OPEN CLOSE OPEN), bring it up, and a check brings its ten lines.
  if (result.called === 'resume' && result.ok && typeof window.skynet['hologram:open'] === 'function') {
    void window.skynet['hologram:open']().catch(() => undefined);
  }
  if (result.called === 'check' && typeof window.skynet['hologram:control'] === 'function') {
    void window.skynet['hologram:control']({ op: 'panel', panel: 'gesture' }).catch(() => undefined);
  }
  if (!manualWasOn) return { say: result.say, ok: result.ok };
  // Nothing of the desktop's was running: the sentence was, in effect, the board's.
  return { say: result.called ? `${result.say} Manual control off.` : 'Manual control off. The keyboard has it.', ok: true };
}

/**
 * Everything the grammar needs to know about the board right now.
 *
 * `heard` is the sentence being resolved, when there is one (useVoice.ts). It carries main's word on
 * where the JARVIS window's globe is (`VoiceHeard.workbench`, 2026-11-30): only while he is INSIDE is
 * a sentence read as one for the Workbench (workbench-sentences.ts). With no sentence, or from a main
 * that does not say, none is.
 */
export function intentContext(actor: Actor, heard?: Pick<VoiceHeard, 'workbench'>): IntentContext | null {
  const state = useBoardStore.getState();
  if (!state.board) return null;
  return {
    workbench: { inside: heard?.workbench?.inside === true },
    boardId: state.boardId,
    nodes: state.board.nodes,
    edges: state.board.edges,
    selectedId: state.selectedId,
    actor,
    apps: state.desktopApps,
    monitors: state.desktopMonitors,
    catalogue: state.desktopCatalogue,
    // 2026-09-27 (board-voice.ts): every board, the room depth, and a read-back waiting for "go".
    boards: boardHits(),
    inRoom: state.stack.length > 1,
    pendingEdit: hasPendingEdit(),
    // 2026-11-28 (console-voice.ts): the agents a spoken name can mean.
    agents: consoleAgents()
  };
}

/*
 * The console's roster, for the grammar. Read when this window opens and again whenever a sentence
 * is resolved more than 15 s after the last read, so the list a sentence is matched against is
 * never older than the sentence before it. A copy of SkynetOS that predates the console has no
 * such channel, and then no sentence is a console command.
 */
let agentCache: AgentName[] = [];
let agentsReadAt = 0;
function consoleAgents(): AgentName[] {
  const now = Date.now();
  if (now - agentsReadAt > 15_000 && typeof window.skynet?.['console:roster'] === 'function') {
    agentsReadAt = now;
    void window.skynet['console:roster']()
      .then((roster) => {
        agentCache = roster.map((a) => ({ boardId: a.boardId, nodeId: a.nodeId, name: a.name, designator: a.designator, cwd: a.cwd, boardName: a.boardName }));
      })
      .catch(() => { agentsReadAt = 0; });
  }
  return agentCache;
}
if (typeof window !== 'undefined') consoleAgents();

/**
 * Do what the intent says, and report what happened in one line.
 *
 * Returns the sentence to show the user — every path says something, because a gesture or a spoken
 * command that silently does nothing is indistinguishable from one that was not recognised.
 */
export async function actOnIntent(intent: Intent): Promise<string> {
  const store = useBoardStore.getState();

  switch (intent.kind) {
    case 'command': {
      // Attributed to whoever produced it: the history says which hand moved a node.
      store.setInputSource(intent.request.actor === 'gesture' ? 'gesture' : 'user');
      const result = await store.runCommand(intent.request.command, intent.request.label);
      store.setInputSource('user');
      return result.ok ? intent.say : result.error;
    }

    case 'confirm': {
      /*
       * Deletion. docs/07: a human confirms it in the same exchange, and neither a microphone nor a
       * camera is one. The request carries no approval, so it is not sent — the user is told to do
       * it by hand instead, which is the whole point of the refusal.
       */
      store.toast('warn', intent.say);
      return intent.say;
    }

    case 'view': {
      const action = intent.action;
      switch (action.type) {
        case 'select': store.select(action.nodeId); break;
        case 'clearSelection': store.select(null); break;
        case 'open': await store.openNode(action.nodeId); break;
        case 'descend': await store.descend(action.nodeId); break;
        case 'ascend': await store.ascend(); break;
        case 'undo': await store.undo(); break;
        case 'redo': await store.redo(); break;
        case 'zoom': {
          // Zoom lives in the canvas's key handling, so the same key is pressed.
          const code = action.to === 'out' ? 'Minus' : 'Equal';
          if (typeof action.to === 'number') {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: String(action.to), code: `Digit${action.to}`, bubbles: true }));
          } else {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: action.to === 'out' ? '-' : '+', code, bubbles: true }));
          }
          break;
        }
        case 'gestureControl': {
          await store.setGestureEnabled(action.on);
          // 2026-11-29: OFF means hands off everything. If gesture control of the desktop is armed,
          // it is paused too, and the reply says so. ON starts the board's cameras and nothing else.
          const also = action.on ? '' : await stopGesturesToo();
          if (also) return `${intent.say} ${also}`;
          break;
        }
        case 'voiceControl':
          await store.setVoiceEnabled(action.on);
          break;
        case 'faceSend': {
          // The only path from a sentence to claude.ai, and only because William named the Face.
          store.setVoiceMoment({ stage: 'sending', text: action.text });
          try {
            const result = await window.skynet['prompt:send']({ boardId: 'root', text: action.text, files: [] });
            store.toast(result.stage === 'failed' ? 'fault' : result.ok ? 'ok' : 'warn', result.message);
            return result.ok ? intent.say : result.message;
          } catch (err) {
            const why = `NOT SENT — ${(err as Error).message}`;
            store.toast('fault', why);
            return why;
          }
        }
        case 'matrix':
          store.setMatrixOpen(action.open);
          break;
        case 'stop': {
          // "Jarvis, stop": what Esc does in the hologram window. Speech, the desktop, the caption.
          // 2026-09-27: and a read-back board edit that was waiting for "go" is dropped.
          // 2026-11-29: and hands that are driving the desktop are paused, first. Someone who says
          // "stop" to a pointer that is moving means the pointer. It is the one thing "stop" says
          // aloud, because he has to know his hands no longer have it.
          const hands = await stopGesturesToo();
          if (clearPendingEdit()) { store.setVoiceMoment(null); return hands ? `Cancelled. ${hands}` : 'Cancelled.'; }
          store.setVoiceMoment(null);
          if (typeof window.skynet['speech:stop'] === 'function') void window.skynet['speech:stop']().catch(() => undefined);
          if (typeof window.skynet['desktop:halt'] === 'function') void window.skynet['desktop:halt']().catch(() => undefined);
          if (hands) return hands;
          break;
        }
      }
      return intent.say;
    }

    case 'hologram': {
      /*
       * A control in the JARVIS Voice window, by voice. Main opens the window if it must and hands
       * the control to it; the renderer there presses the element with that data-control id, so a
       * spoken "go to the train panel" and a click on TRAIN are the same event.
       */
      if (intent.control.op === 'gesture') {
        // Gesture control of the desktop: arm, pause, check. Never the switch, never RE-ARM (gestureRequest, above).
        const done = await gestureRequest(intent.control.request, { switchWords: intent.control.switchWords === true });
        if (!done.ok) store.toast('warn', done.say);
        return done.say;
      }
      if (typeof window.skynet['hologram:control'] !== 'function') return 'RESTART SKYNETOS TO DRIVE THE JARVIS WINDOW BY VOICE — THE RUNNING COPY PREDATES IT';
      try {
        const result = await window.skynet['hologram:control'](intent.control);
        if (!result.ok) {
          const why = result.error ?? 'THE JARVIS WINDOW DID NOT ANSWER';
          store.toast('warn', why);
          return why;
        }
        // Main's own line when it has one (a lesson's read-back, teach.ts); else the grammar's.
        return (typeof result.said === 'string' && result.said) || intent.say;
      } catch (err) {
        const why = (err as Error).message || 'THE JARVIS WINDOW DID NOT ANSWER';
        store.toast('fault', why);
        return why;
      }
    }

    case 'action': {
      // A saved desktop action by name. Main says which one it found before it moves anything,
      // and refuses in the desktop's own words when desktop control is off.
      if (typeof window.skynet['hologram:runAction'] !== 'function') return 'RESTART SKYNETOS TO RUN SAVED ACTIONS — THE RUNNING COPY PREDATES IT';
      try {
        const result = await window.skynet['hologram:runAction'](intent.name);
        if (!result.ok) {
          const why = result.error ?? 'THAT ACTION DID NOT RUN';
          store.toast('warn', why);
          return why;
        }
        return `${result.name ?? intent.name} done.`;
      } catch (err) {
        const why = (err as Error).message || 'THAT ACTION DID NOT RUN';
        store.toast('fault', why);
        return why;
      }
    }

    case 'desktop': {
      /*
       * The desktop, through the user-only `desktop:run`. Main refuses unless desktop control is
       * switched on, and the refusal is a sentence, so it is shown and spoken like any result.
       */
      if (typeof window.skynet['desktop:run'] !== 'function') return 'RESTART SKYNETOS TO CONTROL THE DESKTOP — THE RUNNING COPY PREDATES IT';
      try {
        const result = await window.skynet['desktop:run'](intent.plan);
        const reply = replyFor(intent.plan, result);
        if (!result.ok) store.toast('warn', reply);
        return reply;
      } catch (err) {
        const reply = (err as Error).message || 'THE DESKTOP DID NOT ANSWER';
        store.toast('fault', reply);
        return reply;
      }
    }

    case 'board': {
      /*
       * 2026-09-27, the board by voice on any board (board-voice.ts, boardVoice.ts). A write is
       * only HELD here and read back; it lands on a spoken "go" through `runCommand` as the user,
       * and it is never a DESTRUCTIVE command, so this path cannot reach the deletion dialog.
       */
      try {
        const done = await runBoardOp(intent.op);
        const line = done.say ?? intent.say;
        if (!done.ok) store.toast('warn', line);
        return line;
      } catch (err) {
        const why = (err as Error).message || 'THE BOARD DID NOT ANSWER';
        store.toast('fault', why);
        return why;
      }
    }

    case 'dictate': {
      // 2026-09-27: a dictation target window, "send it", "stop transcribing" (dictate-target.ts).
      if (typeof window.skynet['dictate:setTarget'] !== 'function') return 'RESTART SKYNETOS TO DICTATE INTO A WINDOW — THE RUNNING COPY PREDATES IT';
      try {
        const result = await window.skynet['dictate:setTarget'](intent.request);
        if (!result.ok) store.toast('warn', result.said);
        return result.said || intent.say;
      } catch (err) {
        const why = (err as Error).message || 'DICTATION DID NOT ANSWER';
        store.toast('fault', why);
        return why;
      }
    }

    case 'split': {
      // 2026-09-27: a chip's terminal on monitor one's left, JARVIS beside it (window-split.ts).
      if (typeof window.skynet['hologram:split'] !== 'function') return 'RESTART SKYNETOS TO SPLIT THE SCREEN — THE RUNNING COPY PREDATES IT';
      try {
        const result = await window.skynet['hologram:split'](intent.request);
        if (!result.ok) store.toast('warn', result.said);
        return result.said || intent.say;
      } catch (err) {
        const why = (err as Error).message || 'THE SPLIT DID NOT ANSWER';
        store.toast('fault', why);
        return why;
      }
    }

    case 'console': {
      // 2026-11-28: the console's agents by voice (docs/12 § JARVIS). Main does it and words it.
      if (typeof window.skynet['console:voice'] !== 'function') return 'RESTART SKYNETOS TO REACH THE CONSOLE BY VOICE — THE RUNNING COPY PREDATES IT';
      // 2026-11-30 (armedConfirm.ts): STOP ends that agent's session, so while hands are armed it asks
      // first, as the board's own kill does. Show, status, start and tell are a sentence's and do not.
      if (intent.op.type === 'stop' && !(await confirmIfArmed('Stop this agent?', 'Its session is ended, and whatever it was in the middle of is lost. Its conversation is kept and resumes at the next start.', store.toast))) {
        return 'Not stopped. Hands are armed, and that needed a yes.';
      }
      try {
        const result = await window.skynet['console:voice'](intent.op);
        if (!result.ok) store.toast('warn', result.say);
        return result.say || intent.say;
      } catch (err) {
        const why = (err as Error).message || 'THE CONSOLE DID NOT ANSWER';
        store.toast('fault', why);
        return why;
      }
    }

    case 'ambiguous':
      store.toast('warn', intent.say);
      return intent.say;

    case 'unknown':
      store.toast('warn', intent.say);
      return intent.say;
  }
}

/** Resolve and act in one step, for a producer that has words and nothing else. */
export async function sayAndAct(words: string, actor: Actor): Promise<string> {
  const context = intentContext(actor);
  if (!context) return 'THE BOARD IS NOT LOADED YET';
  return actOnIntent(resolveIntent(words, context));
}
