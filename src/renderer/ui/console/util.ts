import { PHASE_WORD, phaseRank, type AgentPhase, type AgentStatus, type ConsoleAgent } from '@shared/agent-state.js';
import { UPLOAD_CHUNK_BYTES, MAX_UPLOAD_BYTES, agentKey, quotePath } from '@shared/console.js';
import type { SessionInfo, SkynetBridge } from '@shared/ipc.js';

/** One agent as the console draws it: the node, its newest session, and what that session is doing. */
export interface Row {
  agent: ConsoleAgent;
  key: string;
  session: SessionInfo | null;
  status: AgentStatus | null;
  /** `off` is not running; `external` is a popout the console cannot see into; `broken` cannot start here. */
  light: AgentPhase | 'off' | 'external' | 'broken';
}

export type Selection =
  | { kind: 'agent'; key: string }
  | { kind: 'group'; id: string }
  | { kind: 'queue' }
  /** JARVIS Voice's own conversation, read-only (console/jarvis-pane.tsx; at the PC only). */
  | { kind: 'jarvis' };

/** The views under the tabs. PR · CI left on 2026-12-05: its PRs and runs are the rail on the stage's right edge (ci-rail.tsx). */
export type AgentView = 'chat' | 'terminal' | 'kit' | 'fix';

export function lightOf(agent: ConsoleAgent, session: SessionInfo | null, status: AgentStatus | null): Row['light'] {
  if (!agent.resolves) return 'broken';
  if (!session) return 'off';
  if (session.state === 'error') return 'error';
  if (session.mode !== 'embedded') return session.state === 'exited' ? 'ended' : 'external';
  if (status) return status.phase;
  return session.state === 'exited' ? 'ended' : 'starting';
}

export const LIGHT_WORD: Record<Row['light'], string> = {
  ...PHASE_WORD,
  off: 'NOT RUNNING',
  external: 'IN ITS OWN WINDOW',
  broken: 'BROKEN'
};

export function rankOf(light: Row['light']): number {
  if (light === 'broken') return 9;
  if (light === 'off') return 8;
  if (light === 'external') return 4;
  return phaseRank(light);
}

export function buildRows(roster: ConsoleAgent[], sessions: SessionInfo[], statuses: AgentStatus[]): Row[] {
  const byStatus = new Map(statuses.map((s) => [s.sessionId, s]));
  return roster.map((agent) => {
    // The newest session for the node: `sessions` arrives newest first.
    const session = sessions.find((s) => s.boardId === agent.boardId && s.nodeId === agent.nodeId) ?? null;
    const status = session ? byStatus.get(session.id) ?? null : null;
    return { agent, key: agentKey(agent.boardId, agent.nodeId), session, status, light: lightOf(agent, session, status) };
  }).sort((a, b) =>
    rankOf(a.light) - rankOf(b.light) ||
    a.agent.boardName.localeCompare(b.agent.boardName) ||
    a.agent.name.localeCompare(b.agent.name));
}

export function isRunning(row: Row): boolean {
  return !!row.session && (row.session.state === 'running' || row.session.state === 'starting');
}

/** The id of the session the console can drive, if this agent has one. */
export function liveId(row: Row | null): string | null {
  return row?.session && row.session.mode === 'embedded' ? row.session.id : null;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d`;
}

export function clock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const isRemote = (): boolean => document.documentElement.classList.contains('remote');
export const isCompact = (): boolean => document.documentElement.classList.contains('compact');

/* ───────────────────────────── attachments ───────────────────────────── */

export interface Attachment {
  id: string;
  name: string;
  /** 0…1 while it is being sent; 1 once the PC has it. */
  progress: number;
  /** Where it is on the PC, once it is. */
  path: string | null;
  error: string | null;
}

function newId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16).replace(/[^a-z0-9]/g, 'x');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Get files to the PC and report each one's path there.
 *
 * At the desk a dropped file already HAS a path on this disk (the preload reads it), so nothing is
 * copied. A pasted image, or anything from a paired device, is sent in pieces to `console:upload`,
 * which keeps it under userData/console-uploads/ and answers with where.
 */
export async function attachFiles(
  api: SkynetBridge,
  files: File[],
  onChange: (update: (list: Attachment[]) => Attachment[]) => void
): Promise<void> {
  const local = typeof api.pathsForFiles === 'function' ? files.map((f) => { try { return api.pathsForFiles([f])[0] ?? ''; } catch { return ''; } }) : files.map(() => '');
  for (let n = 0; n < files.length; n++) {
    const file = files[n]!;
    const id = newId();
    const name = file.name || `pasted-${Date.now()}.png`;
    const set = (patch: Partial<Attachment>): void => onChange((list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    if (local[n]) {
      onChange((list) => [...list, { id, name, progress: 1, path: local[n]!.replace(/\\/g, '/'), error: null }]);
      continue;
    }
    onChange((list) => [...list, { id, name, progress: 0, path: null, error: null }]);
    if (file.size > MAX_UPLOAD_BYTES) { set({ error: 'TOO LARGE — 25 MB A FILE' }); continue; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pieces = Math.max(1, Math.ceil(bytes.length / UPLOAD_CHUNK_BYTES));
      let path: string | null = null;
      for (let index = 0; index < pieces; index++) {
        const slice = bytes.subarray(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES);
        const result = await api['console:upload']({ id, name, index, last: index === pieces - 1, data: toBase64(slice) });
        if (!result.ok) throw new Error(result.error ?? 'NOT SAVED');
        if (result.path) path = result.path;
        set({ progress: (index + 1) / pieces });
      }
      if (!path) throw new Error('THE PC DID NOT SAY WHERE IT PUT THE FILE');
      set({ progress: 1, path });
    } catch (err) {
      set({ error: (err as Error).message.toUpperCase() });
    }
  }
}

/** The prompt as it is sent: his words, then the paths of what he attached. */
export function withAttachments(text: string, attachments: Attachment[]): string {
  const paths = attachments.filter((a) => a.path).map((a) => quotePath(a.path!));
  if (!paths.length) return text;
  const lead = text.trim() || 'Look at the attached.';
  return `${lead}\n\nAttached (files on this PC, read them from these paths):\n${paths.map((p) => `- ${p}`).join('\n')}`;
}
