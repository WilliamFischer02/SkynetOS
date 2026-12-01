import type { IntentContext } from '@shared/intent.js';
import { resolveIntent } from '@shared/intent.js';
import type { AppEntry } from '@shared/desktop.js';
import { replyFor } from '@shared/desktop.js';
import type { BoardHit } from '@shared/board-voice.js';
import type { VoiceHeard } from '@shared/voice.js';
import { routeWithoutBoard } from '@shared/voice-only.js';
import { STOP_ALSO_SAY, carryOutGestureVoice, pauseIfArmed } from '@shared/gesture-os-words.js';
import { loadBoard } from './board-store.js';
import { converse } from './converse.js';
import { desktopStatus, haltPlan, listApps, runPlan } from './desktop.js';
import { catalogue } from './bookmarks.js';
import { dictateSetTarget } from './dictate-target.js';
import { gestureVoiceApi } from './gesture-os.js';
import { runNamedAction, sendHologramControl } from './hologram-control.js';
import { planAndRun } from './planner.js';
import { say, speechStatus, stopSpeaking } from './speech.js';
import { failTurn, finishTurn } from './turn.js';
import { vouchWorkbenchControl } from './workbench-door.js';
import { markTurn } from './turn-timing.js';
import { setVoiceEnabled } from './voice.js';
import { hologramSplit } from './window-split.js';

/**
 * A sentence with no board to act on it (docs/11 § The window → Voice only, 2026-11-11).
 *
 * The board window has always decided what a sentence means (src/renderer/ui/useVoice.ts →
 * actOnIntent). With SkynetOS started `--voice-only`, or the board closed while JARVIS stays up,
 * there is no board, and a sentence sent to it would sit until the turn's 60 s watchdog. So when
 * main finds no board window, it acts here instead, with the SAME grammar (`resolveIntent`) and the
 * SAME main-side functions the board's user-only channels reach:
 *
 *   desktop rules, the planner (`planAndRun`), conversation (`converse`), the JARVIS window's own
 *   controls, saved actions, dictation targets, the split screen, "stop", "stop listening".
 *
 * Everything that needs the board (an edit, a wire, a room, a selection, a read-back, zoom, manual
 * control, and the Face's "ask the face") is said as "The board is not open." Nothing here calls
 * `command:apply`'s bus or `prompt:send`, and a spoken deletion keeps its refusal
 * (`routeWithoutBoard`, packages/shared/voice-only.ts, test/voice-only.test.ts).
 *
 * The context is the root board read-only, so "select TIMESERVED" is recognised as the board's and
 * answered as such rather than as conversation. No room is walked and nothing is written.
 *
 * Turns end exactly as the board ends them: the line is handed to speech when speech is on, then
 * `finishTurn` waits for it to be said. The planner and conversation end their own turns.
 */

function contextWithoutBoard(heard: Pick<VoiceHeard, 'workbench'>): IntentContext {
  const root = loadBoard('root');
  const nodes = root.ok ? root.board.nodes : [];
  const edges = root.ok ? root.board.edges : [];
  const room = root.ok ? (root.board.engraving ?? root.board.name).toUpperCase() : 'ROOT';
  const boards: BoardHit[] = nodes.map((node) => ({ boardId: 'root', path: [], room, node }));
  let apps: AppEntry[] = [];
  let monitors = 0;
  try {
    apps = listApps();
    monitors = desktopStatus().monitors.length;
  } catch (err) {
    console.warn('[voice-only] the desktop catalogue did not load:', (err as Error).message);
  }
  return {
    boardId: 'root', nodes, edges, selectedId: null, actor: 'voice', apps, monitors, catalogue: catalogue(), boards, inRoom: false, pendingEdit: false,
    // 2026-11-30, the Workbench by voice: main's word on where the globe was as this sentence started its
    // turn (index.ts stamps it from `hologramWorkbenchHasHands()`). Only inside is a sentence the Workbench's.
    workbench: { inside: heard.workbench?.inside === true }
  };
}

/** Say the line when speech is on, then end the turn DONE once it has been said. */
async function sayAndFinish(turnId: number | undefined, line: string): Promise<void> {
  if (line) {
    try {
      if (speechStatus().enabled) await say({ text: line, interrupt: false });
    } catch (err) {
      console.warn('[voice-only] could not speak:', (err as Error).message);
    }
  }
  if (turnId !== undefined) await finishTurn(turnId, line || undefined);
}

/**
 * "Stop", "hands off" and "manual control off" all mean stop: whatever else they do, gesture control
 * of the desktop is paused when it is armed, and the line says what really happened (docs/13 § Voice;
 * `pauseIfArmed`, packages/shared/gesture-os-words.ts, the same function the board window calls).
 * Not armed, nothing is asked of it and nothing is added. It is handed `gestureVoiceApi`, which has
 * no switch and no re-arm in it.
 */
async function alsoPauseGestures(line: string): Promise<string> {
  const also = STOP_ALSO_SAY[await pauseIfArmed(gestureVoiceApi)];
  return [line, also].filter(Boolean).join(' ');
}

/** What the result of a main-side call says, in one line, as actOnIntent words it for the board. */
async function carryOut(route: ReturnType<typeof routeWithoutBoard>, intent: ReturnType<typeof resolveIntent>): Promise<string> {
  switch (route.via) {
    case 'desktop': {
      if (intent.kind !== 'desktop') return intent.say;
      const result = await runPlan(intent.plan);
      return replyFor(intent.plan, result);
    }
    case 'hologram': {
      if (intent.kind !== 'hologram') return intent.say;
      if (intent.control.op === 'gesture') {
        // "Gesture mode", "pause gestures", "check gestures" (2026-11-29, docs/13 § Voice). Carried out
        // HERE, in main, not forwarded to a window: the reply is what gesture control really answered
        // (armed, refused and why, the check's own lines). A sentence reaches arm, pause and check and
        // nothing else: the switch and the re-arm are not in `gestureVoiceApi` (S3, S5).
        const result = await carryOutGestureVoice(intent.control.request, gestureVoiceApi, { switchWords: intent.control.switchWords === true });
        return result.say;
      }
      // A sentence for the Workbench: what goes to the JARVIS window is main's own reading of the sentence main
      // handed out for this turn (services/workbench-door.ts), with who asked taken from where main got it.
      const vouched = vouchWorkbenchControl(intent.control, 'main');
      if (!vouched.ok) return vouched.error;
      const result = await sendHologramControl(vouched.control);
      return result.ok ? (result.said || intent.say) : (result.error ?? 'THE JARVIS WINDOW DID NOT ANSWER');
    }
    case 'action': {
      if (intent.kind !== 'action') return intent.say;
      const result = await runNamedAction(intent.name);
      return result.ok ? `${result.name ?? intent.name} done.` : (result.error ?? 'THAT ACTION DID NOT RUN');
    }
    case 'dictate': {
      if (intent.kind !== 'dictate') return intent.say;
      const result = await dictateSetTarget(intent.request);
      return result.said || intent.say;
    }
    case 'split': {
      if (intent.kind !== 'split') return intent.say;
      const result = await hologramSplit(intent.request);
      return result.said || intent.say;
    }
    case 'stop':
      try { haltPlan(); } catch { /* no plan */ }
      try { stopSpeaking(); } catch { /* no sidecar */ }
      // "Jarvis, stop" stops the hands too.
      return alsoPauseGestures(route.line);
    case 'voice':
      setVoiceEnabled(route.on);
      return route.line;
    case 'say':
      // "Hands off", "manual control off": the board's part needs the board, and is said as such; the
      // hands on the DESKTOP are paused all the same.
      if (intent.kind === 'view' && intent.action.type === 'gestureControl' && !intent.action.on) return alsoPauseGestures(route.line);
      return route.line;
    case 'plan':
      // Handled by the caller: the planner and conversation own their turns.
      return route.line;
  }
}

/**
 * Act on one sentence that started a turn, with no board window. Never throws: a failure ends the
 * turn FAILED with the reason, so the hologram shows it and the follow-up does not open.
 */
export async function actWithoutBoard(heard: VoiceHeard): Promise<void> {
  const turnId = heard.turnId;
  const text = typeof heard.text === 'string' ? heard.text.trim() : '';
  if (!text) return;
  try {
    const intent = resolveIntent(text, contextWithoutBoard(heard));
    const route = routeWithoutBoard(intent);
    console.log(`[voice-only] no board: "${text}" -> ${intent.kind} via ${route.via}`);
    if (route.via === 'plan') {
      const planned = await planAndRun(text);
      if (planned.handled) return;
      if (!route.understood) {
        await converse(text, 'voice');
        return;
      }
    }
    markTurn('intent', { path: 'no-board' });
    const line = await carryOut(route, intent);
    await sayAndFinish(turnId, line);
  } catch (err) {
    const why = (err as Error).message || 'THAT DID NOT WORK';
    console.warn(`[voice-only] "${text}" failed: ${why}`);
    if (turnId !== undefined) failTurn(turnId, why);
  }
}
