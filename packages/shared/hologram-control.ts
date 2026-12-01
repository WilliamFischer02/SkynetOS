/**
 * Every control in the JARVIS Voice window, by a stable id, so a spoken command can press it.
 *
 * William, 2026-09-26: "all of the Jarvis Voice UI, every submenu and button, should have voice
 * commands preset: 'Jarvis, go to the train panel', 'Jarvis, open the profiles dropdown', 'Jarvis,
 * turn off talkback'." The intent grammar (packages/shared/intent.ts) maps a sentence to a
 * `HologramControl`; main sends it to the hologram window on the `hologram:control` event; the
 * renderer performs it exactly as a click on the control with that `data-control` id would.
 *
 * The renderer MUST give each interactive element `data-control={id}` from `HOLOGRAM_CONTROLS`,
 * and the grammar MUST only name ids from this list. Add here first, then on both sides.
 */

import type { GestureVoiceRequest } from './gesture-os-words.js';
import type { WorkbenchSaid } from './workbench-sentences.js';

/** `gesture` (2026-11-29, docs/13): gesture control of the desktop, its systems check and its switch. */
export const HOLOGRAM_PANELS = ['main', 'train', 'desk', 'actions', 'say', 'gesture'] as const;
export type HologramPanel = (typeof HOLOGRAM_PANELS)[number];

/** `sessions` (2026-09-27): the session picker under the caption, shown when more than one Claude Code session is live. */
export const HOLOGRAM_DROPDOWNS = ['profiles', 'voices', 'monitors', 'sessions'] as const;
export type HologramDropdown = (typeof HOLOGRAM_DROPDOWNS)[number];

/** Buttons and inputs. The spoken names live in intent.ts; these are the ids the DOM carries. */
export const HOLOGRAM_CONTROLS = [
  'btn-mic',
  'btn-say',
  'btn-desk',
  'btn-train',
  'btn-actions',
  'btn-minimise',
  'btn-close',
  'btn-train-action',
  'btn-dictate',
  'btn-use-voice',
  'btn-record',
  'btn-play',
  'btn-create-profile',
  'btn-save-action',
  'btn-discard-action',
  'btn-send',
  'input-text',
  'dropdown-profiles',
  'dropdown-voices',
  'dropdown-monitors',
  'dropdown-sessions',
  // 2026-11-29, the GESTURE panel (docs/13): its nav button, ARM, PAUSE and the systems check.
  'btn-gesture',
  'btn-gesture-arm',
  'btn-gesture-pause',
  'btn-gesture-check',
  // 2026-11-30, the Workbench (docs/14): the button that goes inside the globe and comes back out.
  'btn-workbench'
] as const;
export type HologramControlId = (typeof HOLOGRAM_CONTROLS)[number];

/**
 * THE TWO CONTROLS THAT ARE NOT IN THE LIST, ON PURPOSE (docs/13 § Safety, S3 and S5).
 *
 * The GESTURE panel has a switch (`gesture.os.enabled`) and, after an emergency stop, RE-ARM. Neither
 * has an id here, so no `press` can name one; neither carries a `data-control` attribute, so nothing
 * that looks a control up by id can find one; and both act only on a click or key press the browser
 * itself vouches for (`isTrusted`), so a click made by script does nothing. A sentence cannot switch
 * hands on and cannot clear a stop. These are the names they carry instead (`data-hands-only`), so a
 * test can find them and prove they are outside every list a voice can reach
 * (test/hologram-controls.test.ts, test/gesture-panel.test.ts).
 */
export const HANDS_ONLY_CONTROLS = ['gesture-switch', 'gesture-rearm'] as const;
export type HandsOnlyControl = (typeof HANDS_ONLY_CONTROLS)[number];

/** What a sentence may ask of gesture control. Arm, pause, check: no switch, no re-arm (gesture-os-words.ts). */
export type GestureControlRequest = GestureVoiceRequest;

export type HologramControl =
  | { op: 'panel'; panel: HologramPanel }
  | { op: 'dropdown'; name: HologramDropdown; open: boolean }
  | { op: 'talkback'; on: boolean }
  | { op: 'mic'; on: boolean }
  | { op: 'desk'; on: boolean }
  | { op: 'press'; id: HologramControlId }
  | { op: 'dictate'; on: boolean }
  /**
   * TRAIN ACTION's light. With `name` (2026-11-12, "teach you to <name>"), main runs the lesson itself:
   * the recording starts under that name, and the stop (`on: false` while a lesson is on) saves it,
   * reads it back and asks whether to do it back (services/teach.ts). Without a name, the window's button.
   */
  | { op: 'train-action'; on: boolean; name?: string }
  /**
   * Gesture control of the desktop (2026-11-29, docs/13): what ARM, PAUSE and CHECK do, asked for by
   * a sentence. `request` is the whole vocabulary: there is no op that flips the switch and none that
   * re-arms. Whoever performs it reads the status first and says what really happened
   * (`carryOutGestureVoice`): with the switch off it says so and does nothing.
   *
   * `switchWords`: the sentence used the switch's own words ("turn off gestures", "disable gesture
   * control"). It still only pauses or arms; the answer then says plainly that the switch did not move.
   */
  | { op: 'gesture'; request: GestureControlRequest; switchWords?: true }
  /**
   * The Workbench (2026-11-30, docs/14): go inside the globe, fullscreen (`on`), or come back out.
   * It changes this window's VIEW and nothing else: no file, no program, no setting but the layout.
   *
   * `said` (2026-11-30, wave 3; workbench-sentences.ts): a sentence FOR the Workbench, heard while he
   * was already inside it: what was asked, and by a voice or a key. It rides this op, always with
   * `on: true`, because the window that reads sentences does not have what the sentence is about:
   * what "this" is, the map and the sessions are in the JARVIS window, which binds it there to one
   * deed of the closed list (workbench-deeds.ts) or to a refusal in words. A window that does not
   * know `said` performs "go inside", which is where he already is, so nothing happens.
   *
   * `said` IS MAIN'S TO ATTACH (2026-11-30; src/main/services/workbench-door.ts `vouchWorkbenchControl`).
   * A window that sends one over `hologram:control` is refused, or, from the board window for the
   * sentence main handed out for the turn now running, has it REPLACED by main's own reading of that
   * sentence. So what arrives here was read by main out of what main heard or was typed, never taken
   * from a window.
   */
  | { op: 'workbench'; on: boolean; said?: WorkbenchSaid }
  | { op: 'minimise' }
  | { op: 'close' }
  /** Close the window AND stop the microphone and speech. Never the computer. */
  | { op: 'shutdown' };

export function isHologramControlId(value: string): value is HologramControlId {
  return (HOLOGRAM_CONTROLS as readonly string[]).includes(value);
}

/** What the caption says while a control is being performed by voice, so the action is visible. */
export function describeControl(control: HologramControl): string {
  switch (control.op) {
    case 'panel': return `${control.panel.toUpperCase()} PANEL`;
    case 'dropdown': return `${control.open ? 'OPEN' : 'CLOSE'} ${control.name.toUpperCase()}`;
    case 'talkback': return `TALKBACK ${control.on ? 'ON' : 'OFF'}`;
    case 'mic': return `MIC ${control.on ? 'ON' : 'OFF'}`;
    case 'desk': return `DESK ${control.on ? 'ON' : 'OFF'}`;
    case 'press': return control.id.replace(/^btn-/, '').replace(/-/g, ' ').toUpperCase();
    case 'dictate': return control.on ? 'DICTATING' : 'DICTATION OFF';
    case 'train-action': return control.on ? (control.name ? `LEARNING ${control.name.toUpperCase()}` : 'RECORDING YOUR ACTIONS') : 'RECORDING STOPPED';
    // What was ASKED, never what happened: the outcome replaces it once main has answered.
    case 'gesture': return control.request === 'arm' ? 'GESTURE MODE ASKED' : control.request === 'pause' ? 'PAUSE GESTURES ASKED' : 'GESTURE CHECK ASKED';
    // A sentence for the Workbench: what was ASKED. What happened is the window's to say, once it has bound it.
    case 'workbench': return control.said ? `${control.said.ask.ask.toUpperCase()} ASKED` : control.on ? 'GOING INSIDE' : 'COMING BACK OUT';
    case 'minimise': return 'MINIMISED';
    case 'close': return 'CLOSING';
    case 'shutdown': return 'SHUTTING DOWN JARVIS VOICE';
  }
}
