import { PROMPT_LIMITS, PROMPT_TO_NODE_KIND, type PromptSendRequest, type PromptSendResult } from '@shared/prompt.js';
import { pickHandsNode } from '@shared/face-brief.js';
import { SENT_NOTE, isHeldNote } from '@shared/agent-rest.js';
import { buildNodePrompt } from '@shared/node-build.js';
import { loadBoard } from './board-store.js';
import { startSession } from './session-manager.js';
import { describePromptFiles } from './prompt-send.js';

/** The board the Hands live on. JARVIS Prime is a root-board chip, whichever room the box is in. */
const HANDS_BOARD = 'root';

/**
 * A PROMPT → NODE box's send: brief JARVIS Prime to build the node William described.
 *
 * A fresh session when Prime is not running. When it is, the task is handed to it, typed when it is
 * next at rest: one agent has one session (packages/shared/launch-route.ts, 2026-12-05), where this
 * used to open a second Prime beside the first. Attachments go as PATHS in the brief,
 * because Claude Code reads files itself. Only claude.ai needs the bytes, so the quick-chat box's
 * byte caps do not apply here, only the count cap and "the file is really there".
 */
export async function buildNodeFromPrompt(request: PromptSendRequest): Promise<PromptSendResult> {
  const text = String(request?.text ?? '').slice(0, PROMPT_LIMITS.maxTextChars);
  const paths = Array.isArray(request?.files) ? request.files.filter((p): p is string => typeof p === 'string') : [];
  const fail = (message: string): PromptSendResult => ({ ok: false, stage: 'failed', attached: 0, message });

  if (!text.trim()) return fail('SAY WHAT NODE TO BUILD — THE BOX IS EMPTY');

  const load = loadBoard(request.boardId);
  if (!load.ok) return fail(load.error);
  const box = load.board.nodes.find((n) => n.id === request.nodeId);
  if (!box || box.kind !== PROMPT_TO_NODE_KIND) return fail('THAT IS NOT A PROMPT → NODE BOX');

  if (paths.length > PROMPT_LIMITS.maxFiles) return fail(`AT MOST ${PROMPT_LIMITS.maxFiles} FILES`);
  const described = describePromptFiles(paths);
  const missing = described.find((f) => f.error);
  if (missing) return fail(`CANNOT ATTACH ${missing.name}: ${missing.error}`);

  const home = request.boardId === HANDS_BOARD ? load : loadBoard(HANDS_BOARD);
  if (!home.ok) return fail(home.error);
  const hands = pickHandsNode(home.board.nodes);
  if (!hands) return fail('NO JARVIS PRIME CHIP ON THE ROOT BOARD — TAG ONE "hands"');

  const prompt = buildNodePrompt({
    boardId: request.boardId,
    boardName: load.board.name,
    box,
    text,
    files: described.map((f) => f.path)
  });

  // A running JARVIS PRIME is handed the build rather than given a second session beside it (2026-12-05).
  const result = await startSession(HANDS_BOARD, hands, { fresh: true, deliver: true, prompt });
  if (!result.ok) return fail(result.error);
  const withFiles = described.length ? ` WITH ${described.length} FILE${described.length === 1 ? '' : 'S'}` : '';
  if (result.focused && result.note !== SENT_NOTE && !isHeldNote(result.note)) return fail(result.note ?? 'JARVIS PRIME IS RUNNING AND DID NOT TAKE IT');
  return {
    ok: true,
    stage: 'sent',
    attached: described.length,
    message: result.focused
      ? `JARVIS PRIME IS BUILDING IT${withFiles} — ${result.note}`
      : `JARVIS PRIME IS BUILDING IT${withFiles} — IN ITS CONSOLE TAB`
  };
}
