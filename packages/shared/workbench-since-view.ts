import { PlaceIndex, clipWords, orbTitle, waitedWords } from './workbench-agents-view.js';
import type { WorkbenchDeed } from './workbench-deeds.js';
import {
  SINCE_MAX_FILES, SINCE_MAX_SESSIONS, SINCE_MAX_WINDOW_MS, SINCE_VERSION, type SinceFile, type SinceReport, type SinceSession, type SinceSessionState, type SinceWho
} from './workbench-since.js';
import { normalisePath } from './usage.js';

/**
 * "Since you left", the pure half (docs/14-WORKBENCH-IDEAS § 18; William, 2026-11-30: the first ten
 * seconds of a visit answer WHAT CHANGED). From a `SinceReport`: what is shown, in what order, and
 * for how long. src/renderer/hologram/since-layer.ts draws it and decides nothing.
 *
 * THE FIRST TEN SECONDS, in order:
 *
 *   0.0 s   THE WORDS, all at once, at the head of the view: when he left and how long ago; the
 *           sessions that are WAITING ON HIM, by name, before anything else; then the totals in
 *           words (files, edits, sessions; how many changed on disk with no agent; created;
 *           missing); then what the report could not say (`truncated`, `note`): a partial report is
 *           SAID, never hidden.
 *   2.0 s   THE PLACES, on the wall, oldest change first (the order it happened): each lights with a
 *           square ring that grows through 5, 9 and 13 pixels, a twelfth of a second a size, and
 *           STAYS LIT: a square round its tile, the tile glowing inside it, for as long as the
 *           words are up. All of them have lit by 8.5 s, however many there are (256 at most: one
 *           every 25 ms). A legend under the words names the marks, and is made of them.
 *   10.0 s  The words go, and the glow with them. THE SQUARES STAY, each until he has looked at
 *           its file (`markSeen`) or says they are all seen (`seenAll`).
 *
 * TOLD APART, by shape and never by colour:
 *   an agent wrote it              a solid ring, and a solid square;
 *   changed on disk while an       a DOTTED ring and square (no agent's WRITE explains it: that is
 *   agent was active, hand not     still doubt), with a prompt's chevron at its upper left corner.
 *   known                          `SinceWho` 'command' (2026-11-30; the name is from its first
 *                                  meaning, a shell command, and the meaning is now wider): the
 *                                  words say exactly that and no more. It is not "an agent wrote
 *                                  it", and it is not "no agent";
 *   changed on disk, no agent      a DOTTED ring and a dotted square, and its glow every second
 *   active                         pixel. Dotted is this language's word for doubt
 *                                  (docs/14-WORKBENCH-IDEAS, rule 6), and this is the machine's
 *                                  best guess: the words never say "you edited it";
 *   created since he left          the square's upper right corner is a plus;
 *   missing now                    it is a saltire (and the map draws the tile itself broken).
 * A changed file that has no slot on the map cannot be lit: it is COUNTED, in words
 * (`7 OF THEM HAVE NO PLACE ON THE MAP`). It is not given a place, and it is not left out.
 *
 * SKIPPED AT ONCE by any input (`skip`: the words go that frame, every mark is simply there);
 * REPLAYED on request (`play`, the deed `since`); and with NOTHING CHANGED it says so in one line
 * for two and a half seconds and gets out of the way.
 *
 * SILENT, by decision (`SINCE_CUES`): he is already looking at it. The one thing in it that is news
 * he must not miss, a waiting session, has its own sign from the agents' layer.
 *
 * Pure and timerless: the entry's clock is the Workbench's simulation time, handed in.
 */

/* ────────────────────────── the reader ────────────────────────── */

export type SinceRead = { ok: true; report: SinceReport } | { ok: false; reason: string };

const SESSION_STATES: readonly SinceSessionState[] = ['running', 'waiting', 'finished', 'failed', 'unknown'];
/**
 * Every answer to "who changed it" this window knows, in the order they are kept. 'command'
 * (2026-11-30): the file changed on disk while some agent session was active. Written as strings so
 * the reader takes it whether or not the contract's own union has been widened yet.
 */
export const SINCE_WHO: readonly string[] = ['agent', 'command', 'you'];
/** Was it (also) this? `who` as the contract types it, asked by the word. */
export const sinceBy = (file: Pick<SinceFile, 'who'>, who: 'agent' | 'command' | 'you'): boolean => (file.who as readonly string[]).includes(who);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/**
 * A `SinceReport` as it arrived over IPC, CHECKED before any of it is drawn: whole, or refused in
 * words that say what was wrong. What comes back is a copy holding only the fields the contract names.
 */
export function readSinceReport(raw: unknown): SinceRead {
  const no = (reason: string): SinceRead => ({ ok: false, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('IT IS NOT A REPORT');
  const o = raw as Record<string, unknown>;
  if (o['v'] !== SINCE_VERSION) return no(`IT IS VERSION ${typeof o['v'] === 'number' ? o['v'] : 'UNKNOWN'} — THIS WINDOW READS ${SINCE_VERSION}`);
  const from = o['from'], to = o['to'];
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to) || to < from) return no('IT DOES NOT SAY FROM WHEN TO WHEN');
  if (!Array.isArray(o['files'])) return no('IT HAS NO LIST OF FILES');
  if (!Array.isArray(o['sessions'])) return no('IT HAS NO LIST OF SESSIONS');
  const fileList = o['files'] as unknown[], sessionList = o['sessions'] as unknown[];
  if (fileList.length > SINCE_MAX_FILES) return no(`IT LISTS ${fileList.length} FILES — AT MOST ${SINCE_MAX_FILES}`);
  if (sessionList.length > SINCE_MAX_SESSIONS) return no(`IT LISTS ${sessionList.length} SESSIONS — AT MOST ${SINCE_MAX_SESSIONS}`);
  const files: SinceFile[] = [];
  for (let i = 0; i < fileList.length; i++) {
    const e = fileList[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') return no(`FILE ${i} IS NOT A FILE`);
    if (typeof e['path'] !== 'string' || !e['path']) return no(`FILE ${i} HAS NO PATH`);
    const who = Array.isArray(e['who']) ? (SINCE_WHO as readonly unknown[] as SinceWho[]).filter((w) => (e['who'] as unknown[]).includes(w)) : [];
    if (!who.length) return no(`FILE ${i} DOES NOT SAY WHO CHANGED IT`);
    if (typeof e['lastAt'] !== 'number' || !Number.isFinite(e['lastAt'])) return no(`FILE ${i} HAS NO TIME`);
    const file: SinceFile = {
      path: normalisePath(e['path']), who,
      sessions: Array.isArray(e['sessions']) ? (e['sessions'] as unknown[]).filter((s): s is string => typeof s === 'string' && s.length > 0).slice(0, SINCE_MAX_SESSIONS) : [],
      edits: Math.max(1, count(e['edits'])), lastAt: e['lastAt']
    };
    if (e['created'] === true) file.created = true;
    if (e['missing'] === true) file.missing = true;
    files.push(file);
  }
  const sessions: SinceSession[] = [];
  for (let i = 0; i < sessionList.length; i++) {
    const e = sessionList[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') return no(`SESSION ${i} IS NOT A SESSION`);
    if (typeof e['id'] !== 'string' || !e['id']) return no(`SESSION ${i} HAS NO ID`);
    const session: SinceSession = {
      id: e['id'].slice(0, 200),
      // A state this window does not know claims nothing.
      state: SESSION_STATES.includes(e['state'] as SinceSessionState) ? (e['state'] as SinceSessionState) : 'unknown',
      turns: count(e['turns']), files: count(e['files']),
      lastAt: typeof e['lastAt'] === 'number' && Number.isFinite(e['lastAt']) ? e['lastAt'] : to
    };
    if (typeof e['label'] === 'string' && e['label'].trim()) session.label = e['label'].trim().slice(0, 80);
    if (typeof e['node'] === 'string' && e['node']) session.node = e['node'].slice(0, 200);
    if (typeof e['cwd'] === 'string' && e['cwd']) session.cwd = normalisePath(e['cwd']);
    sessions.push(session);
  }
  const t = o['totals'] as Record<string, unknown> | null | undefined;
  if (!t || typeof t !== 'object') return no('IT HAS NO TOTALS');
  const totals = {
    // A total is never less than what is listed: the list is the proof.
    files: Math.max(count(t['files']), files.length), edits: count(t['edits']), sessions: Math.max(count(t['sessions']), sessions.length),
    waiting: Math.max(count(t['waiting']), sessions.filter((s) => s.state === 'waiting').length), yours: count(t['yours']), created: count(t['created']), missing: count(t['missing'])
  };
  const report: SinceReport = { v: SINCE_VERSION, from, to, first: o['first'] === true, files, sessions, totals, truncated: o['truncated'] === true };
  if (typeof o['note'] === 'string' && o['note'].trim()) report.note = o['note'].trim().slice(0, 160);
  return { ok: true, report };
}

/* ────────────────────────── when, in words ────────────────────────── */

const DAY = 86_400_000;

/**
 * The time of day he left, and which day, in his own time zone: `18:04`, `18:04 YESTERDAY`,
 * `18:04, 3 DAYS AGO`. `tzOffsetMin` is minutes EAST of UTC (the caller knows where it is; this
 * module reads no clock and no zone).
 */
export function clockWords(from: number, to: number, tzOffsetMin: number): string {
  const shift = (Number.isFinite(tzOffsetMin) ? tzOffsetMin : 0) * 60_000;
  const a = from + shift, b = to + shift;
  const mins = Math.floor((((a % DAY) + DAY) % DAY) / 60_000);
  const clock = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  const days = Math.floor(b / DAY) - Math.floor(a / DAY);
  return days <= 0 ? clock : days === 1 ? `${clock} YESTERDAY` : `${clock}, ${days} DAYS AGO`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/* ────────────────────────── the words ────────────────────────── */

export type SinceTone =
  /** When: the head of the block. */
  | 'head'
  /** Something he should not miss: a session waiting on him; a report that is partial. */
  | 'alert'
  | 'body'
  | 'dim';

export interface SinceLine { text: string; tone: SinceTone }

/** What a mark at the corner of a tile means, for the legend: which kinds of change the listed files hold. */
export interface SinceLegend { agent: boolean; command: boolean; disk: boolean; created: boolean; missing: boolean }

/**
 * Each is worded as exactly what the contract lets the machine say (packages/shared/workbench-since.ts
 * `SinceWho`, restated 2026-11-30 after a review) and claims no more. `command`: some agent session
 * was active around the change, and whose hand it was is not known; not that an agent wrote it.
 * `disk`: no agent session anywhere was active around it; not that he edited it.
 */
export const SINCE_LEGEND_WORDS = Object.freeze({
  agent: 'BY AN AGENT', command: 'CHANGED ON DISK WHILE AN AGENT WAS ACTIVE, HAND NOT KNOWN', disk: 'CHANGED ON DISK, NO AGENT ACTIVE', created: 'CREATED', missing: 'MISSING'
});

export interface SinceWordsOptions {
  /** How many characters a line may be. */
  cols: number;
  /** Minutes east of UTC. */
  tzOffsetMin: number;
  /** Of the listed files, how many have no slot on the map. */
  unplaced: number;
}

const SEP = ' · ';

/** Parts joined by a middle dot into as few lines as hold them, none longer than `cols`. */
export function packParts(parts: readonly string[], cols: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const raw of parts) {
    const part = raw.length > cols ? `${raw.slice(0, Math.max(0, cols - 2))}..` : raw;
    if (!line) line = part;
    else if (line.length + SEP.length + part.length <= cols) line = `${line}${SEP}${part}`;
    else { lines.push(line); line = part; }
  }
  if (line) lines.push(line);
  return lines;
}

/** True when the report holds nothing to show: no file changed, no session ran, nobody waits. */
export function nothingChanged(report: SinceReport): boolean {
  return report.totals.files === 0 && report.totals.sessions === 0 && report.totals.waiting === 0 && report.files.length === 0 && report.sessions.length === 0;
}

/**
 * The words of the entry, top to bottom. Waiting sessions are named FIRST, straight under the line
 * that says since when. Every figure is one the report carries: nothing is worked out that it does
 * not say (how many files agents wrote is given only when the list is whole, so it can be counted).
 */
export function sinceWords(report: SinceReport, opts: SinceWordsOptions): SinceLine[] {
  const cols = Math.max(16, Math.floor(opts.cols));
  const lines: SinceLine[] = [];
  const push = (parts: readonly string[], tone: SinceTone): void => { for (const text of packParts(parts, cols)) lines.push({ text, tone }); };
  const when = report.first ? 'NO EARLIER VISIT ON RECORD' : `SINCE ${clockWords(report.from, report.to, opts.tzOffsetMin)}`;
  const span = report.first ? `THE LAST ${waitedWords(report.to - report.from)}` : `AWAY ${waitedWords(report.to - report.from)}`;
  const partial: string[] = [];
  if (report.truncated) {
    if (report.totals.files > report.files.length) partial.push(`LIST CUT: ${report.totals.files} FILES CHANGED, ${report.files.length} SHOWN`);
    else if (report.totals.sessions > report.sessions.length) partial.push(`LIST CUT: ${report.totals.sessions} SESSIONS, ${report.sessions.length} SHOWN`);
    else if (report.to - report.from >= SINCE_MAX_WINDOW_MS) partial.push(`AWAY LONGER THAN ${Math.round(SINCE_MAX_WINDOW_MS / DAY)} DAYS: CUT THERE`);
    else partial.push('THIS REPORT WAS CUT SHORT');
  }
  if (report.note) partial.push(`PARTIAL: ${clipWords(report.note, Math.max(8, cols - 9))}`);

  if (nothingChanged(report)) {
    // One line, and out of the way. A partial report still says it is partial: "nothing" may only be "nothing read".
    push([report.first ? `NOTHING CHANGED IN ${span}` : `NOTHING CHANGED ${when}`], 'head');
    for (const p of partial) push([p], 'alert');
    return lines;
  }

  push([when, span], 'head');

  // Waiting first, by name.
  const waiting = report.sessions.filter((s) => s.state === 'waiting');
  const waitingTotal = Math.max(report.totals.waiting, waiting.length);
  if (waitingTotal > 0) {
    const names = waiting.map((s) => orbTitle(s));
    const head = `WAITING ON YOU: `;
    let text = head;
    let named = 0;
    for (const name of names) {
      const more = waitingTotal - named - 1;
      const tail = more > 0 ? `, +${more} MORE` : '';
      const next = `${text}${named ? ', ' : ''}${name}`;
      if (next.length + tail.length > cols && named > 0) break;
      text = next;
      named++;
    }
    if (named < waitingTotal) text = named ? `${text}, +${waitingTotal - named} MORE` : `${plural(waitingTotal, 'SESSION IS', 'SESSIONS ARE')} WAITING ON YOU`;
    push([text], 'alert');
  }

  const t = report.totals;
  push([t.files ? plural(t.files, 'FILE CHANGED', 'FILES CHANGED') : 'NO FILE CHANGED', ...(t.edits ? [plural(t.edits, 'EDIT', 'EDITS')] : []), plural(t.sessions, 'SESSION', 'SESSIONS')], 'body');

  const who: string[] = [];
  // How many an agent wrote can be counted only from a whole list.
  if (!report.truncated && report.files.length) {
    who.push(`${report.files.filter((f) => sinceBy(f, 'agent')).length} BY AGENTS`);
    // Changed while an agent was active, and no agent's write explains it: counted apart, and said as exactly that.
    const ran = report.files.filter((f) => sinceBy(f, 'command') && !sinceBy(f, 'agent')).length;
    if (ran) who.push(`${ran} ${SINCE_LEGEND_WORDS.command}`);
  }
  if (t.yours) who.push(`${t.yours} ${SINCE_LEGEND_WORDS.disk}`);
  if (t.created) who.push(`${t.created} CREATED`);
  if (t.missing) who.push(`${t.missing} MISSING`);
  if (who.length) push(who, 'body');

  const by = (state: SinceSessionState): number => report.sessions.filter((s) => s.state === state).length;
  const states: string[] = [];
  if (by('running')) states.push(`${by('running')} RUNNING`);
  if (by('finished')) states.push(`${by('finished')} FINISHED`);
  if (by('failed')) states.push(`${by('failed')} FAILED`);
  if (by('unknown')) states.push(`${by('unknown')} NOT KNOWN`);
  if (t.sessions > report.sessions.length) states.push(`${t.sessions - report.sessions.length} NOT LISTED`);
  if (states.length) push(states, 'dim');

  if (opts.unplaced > 0) push([`${opts.unplaced} OF THEM ${opts.unplaced === 1 ? 'HAS' : 'HAVE'} NO PLACE ON THE MAP`], 'dim');
  for (const p of partial) push([p], 'alert');
  return lines;
}

/** One line for the corner readout, which stays for exact figures after the entry has gone. */
export function sinceLine(report: SinceReport, tzOffsetMin: number): string {
  if (nothingChanged(report)) return report.first ? 'NOTHING CHANGED IN THE LAST DAY' : `NOTHING CHANGED SINCE ${clockWords(report.from, report.to, tzOffsetMin)}`;
  const t = report.totals;
  const parts = [report.first ? 'NO EARLIER VISIT' : `SINCE ${clockWords(report.from, report.to, tzOffsetMin)}`, plural(t.files, 'FILE', 'FILES'), plural(t.sessions, 'SESSION', 'SESSIONS')];
  if (t.waiting) parts.push(`${t.waiting} WAITING`);
  if (report.truncated || report.note) parts.push('PARTIAL');
  return parts.join(SEP);
}

/* ────────────────────────── the sequence ────────────────────────── */

export const SINCE_TIMING = Object.freeze({
  /** The entry: the first ten seconds. */
  totalMs: 10_000,
  /** The places light between these, oldest first... */
  placesFromMs: 2000,
  placesToMs: 8500,
  /** ...no closer together than this and no further apart than this. */
  gapMinMs: 25,
  gapMaxMs: 400,
  /** A ring holds each of its sizes for one step of the 12 fps timeline. */
  ringStepMs: 1000 / 12,
  /** Nothing changed: one line, for this long, and gone. Twice as long when the report is partial and has more to say. */
  quietMs: 2500
});

/** The ring's three sizes, tile pixels: it grows through them and is gone. */
export const SINCE_RING: readonly number[] = [5, 9, 13];

/** What a place's mark says, as bits. */
export const SK = Object.freeze({ agent: 1, disk: 2, created: 4, missing: 8, command: 16 });

export type SincePhase =
  /** A report is here and the entry has not been played: the marks are simply there. */
  | 'idle'
  | 'playing'
  /** Played to its end, or skipped: the words are gone and the marks stay. */
  | 'over';

/**
 * One report, as a sequence. `setReport` builds it (an event: it may allocate); `play`, `skip` and
 * `run` move through it and allocate nothing.
 */
export class SinceView {
  report: SinceReport | null = null;
  /** The words, top to bottom, and the legend's kinds. */
  lines: SinceLine[] = [];
  legend: SinceLegend = { agent: false, command: false, disk: false, created: false, missing: false };
  /** Nothing changed: one line, briefly. */
  quiet = false;
  /** Changed files with a place on the map, in the order they light (oldest change first). */
  count = 0;
  readonly slot = new Int32Array(SINCE_MAX_FILES);
  readonly kind = new Uint8Array(SINCE_MAX_FILES);
  /** When each lights, ms into the entry. */
  readonly litAt = new Float64Array(SINCE_MAX_FILES);
  /** He has looked at it: its mark is gone. */
  readonly seen = new Uint8Array(SINCE_MAX_FILES);
  readonly paths: string[] = new Array<string>(SINCE_MAX_FILES).fill('');
  /** ms since epoch of each one's newest change: a file changed AGAIN after he looked at it is marked again. */
  readonly lastAt = new Float64Array(SINCE_MAX_FILES);
  /** Listed files that have no slot on the map: counted in the words, never drawn. */
  unplaced = 0;
  phase: SincePhase = 'idle';
  /** ms into the entry, as of the last `run`. */
  t = 0;
  /** The register `run` reads the simulation's time from. */
  readonly clock = new Float64Array(1);
  private startedAt = 0;
  private reduced = false;
  private opts: SinceWordsOptions = { cols: 64, tzOffsetMin: 0, unplaced: 0 };
  private readonly index = new Map<string, number>();

  setReducedMotion(on: boolean): void { this.reduced = on; }

  /** How long the entry lasts for this report. */
  get totalMs(): number {
    if (!this.quiet) return SINCE_TIMING.totalMs;
    return this.report && (this.report.truncated || this.report.note) ? SINCE_TIMING.quietMs * 2 : SINCE_TIMING.quietMs;
  }

  /** What he has looked at, by path, with the change he saw. */
  private looked(): Map<string, number> {
    const had = new Map<string, number>();
    for (let i = 0; i < this.count; i++) if (this.seen[i]) had.set(this.paths[i]!, this.lastAt[i]!);
    return had;
  }

  /**
   * A new report (already read: `readSinceReport`), the map, and how the words are to be set. The
   * entry is not started: `play` does that. A report of the SAME absence (the same `from`: main sent
   * it again) keeps what he had already looked at, unless that file has changed since; a report of
   * another absence starts with every mark on the wall.
   *
   * THE SAME ABSENCE, SENT AGAIN, DOES NOT TOUCH THE ENTRY (2026-11-30: main sends the report again
   * on every request that says he is inside, the D key's among them). Playing, it goes on from where
   * it was, with the fresher figures; over, it stays over. It is never played again over him.
   */
  setReport(report: SinceReport | null, places: PlaceIndex | null, opts: { cols: number; tzOffsetMin: number }): void {
    const same = report !== null && this.report !== null && report.from === this.report.from;
    const had = same ? this.looked() : new Map<string, number>();
    this.report = report;
    if (!same) { this.phase = 'idle'; this.t = 0; }
    this.opts = { cols: opts.cols, tzOffsetMin: opts.tzOffsetMin, unplaced: 0 };
    this.lay(places, had);
  }

  /** The map changed: every file's place is looked up again. The entry goes on from where it was. */
  setPlaces(places: PlaceIndex | null): void {
    this.lay(places, this.looked());
  }

  /** The words set for another width (the window was resized, or moved to another display). */
  setCols(cols: number): void {
    if (cols === this.opts.cols) return;
    this.opts = { ...this.opts, cols };
    if (this.report) this.lines = sinceWords(this.report, this.opts);
  }

  private lay(places: PlaceIndex | null, had: ReadonlyMap<string, number>): void {
    const report = this.report;
    this.count = 0;
    this.unplaced = 0;
    this.index.clear();
    this.legend = { agent: false, command: false, disk: false, created: false, missing: false };
    if (!report) { this.lines = []; this.quiet = false; return; }
    this.quiet = nothingChanged(report);
    // In the order it happened: the oldest change first. Equal times keep the order of their paths.
    const ordered = [...report.files].sort((a, b) => a.lastAt - b.lastAt || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const f of ordered) {
      const slot = places ? places.slotOf(f.path) : -1;
      if (slot < 0) { this.unplaced++; continue; }
      if (this.count >= SINCE_MAX_FILES || this.index.has(f.path)) continue;
      const i = this.count++;
      // An agent's own write outranks the rest; then "while an agent was active"; then a change with no agent active.
      const agent = sinceBy(f, 'agent');
      const command = !agent && sinceBy(f, 'command');
      this.slot[i] = slot;
      this.kind[i] = (agent ? SK.agent : command ? SK.command : SK.disk) | (f.created ? SK.created : 0) | (f.missing ? SK.missing : 0);
      this.paths[i] = f.path;
      this.lastAt[i] = f.lastAt;
      this.seen[i] = had.get(f.path) === f.lastAt ? 1 : 0;
      this.index.set(f.path, i);
      if (agent) this.legend.agent = true; else if (command) this.legend.command = true; else this.legend.disk = true;
      if (f.created) this.legend.created = true;
      if (f.missing) this.legend.missing = true;
    }
    const T = SINCE_TIMING;
    const gap = this.count ? Math.min(T.gapMaxMs, Math.max(T.gapMinMs, (T.placesToMs - T.placesFromMs) / this.count)) : 0;
    for (let i = 0; i < this.count; i++) this.litAt[i] = T.placesFromMs + i * gap;
    this.opts = { ...this.opts, unplaced: this.unplaced };
    this.lines = sinceWords(report, this.opts);
  }

  /** Start the entry, or start it again (the deed `since`): from the top, at simulation time `simTime`. */
  play(simTime: number): void {
    if (!this.report) return;
    this.startedAt = simTime;
    this.t = 0;
    this.phase = 'playing';
  }

  /** Any input: over at once. The words are gone this frame and every mark is simply there. */
  skip(): void {
    if (this.phase === 'playing') this.phase = 'over';
  }

  /** The simulation's time is `simTime`: for a test. The frame loop writes `clock[0]` and calls `run`. */
  advance(simTime: number): void {
    this.clock[0] = simTime;
    this.run();
  }

  run(): void {
    if (this.phase !== 'playing') return;
    const t = this.clock[0]! - this.startedAt;
    // The clock went back (a scrub, a reset): the entry is not replayed by accident.
    this.t = t > 0 ? t : 0;
    if (this.t >= this.totalMs) this.phase = 'over';
  }

  /** The words are on the picture this frame. */
  get wordsShown(): boolean { return this.phase === 'playing'; }
  /** The legend under them: from the moment the first place lights. */
  get legendShown(): boolean { return this.phase === 'playing' && !this.quiet && this.count > 0 && this.t >= SINCE_TIMING.placesFromMs; }

  /**
   * What place `i` shows now: -1 nothing (not lit yet, or he has looked at it); 0, 1, 2 its ring at
   * that size of `SINCE_RING`; 3 its mark. Reduced motion: no ring grows; a place is marked when its
   * time comes.
   */
  stage(i: number): number {
    if (i < 0 || i >= this.count || this.seen[i]) return -1;
    if (this.phase !== 'playing') return 3;
    const dt = this.t - this.litAt[i]!;
    if (dt < 0) return -1;
    if (this.reduced) return 3;
    const step = Math.floor(dt / SINCE_TIMING.ringStepMs);
    return step < SINCE_RING.length ? step : 3;
  }

  /** How many places have lit so far. */
  get lit(): number {
    if (this.phase !== 'playing') return this.count;
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.t >= this.litAt[i]!) n++;
    return n;
  }

  /** He has looked at this file (selected it, or held the lens on it): its mark goes. False when it had none. */
  markSeen(path: string): boolean {
    const i = this.index.get(normalisePath(path));
    if (i === undefined || this.seen[i]) return false;
    this.seen[i] = 1;
    return true;
  }

  /** "Mark all seen." */
  seenAll(): void { this.seen.fill(1, 0, this.count); }

  /** How many marks are still on the wall. */
  get unseen(): number {
    let n = 0;
    for (let i = 0; i < this.count; i++) if (!this.seen[i]) n++;
    return n;
  }
}

/* ────────────────────────── what it leads to, and what is heard ────────────────────────── */

/** Play it again, or put it away: the deed `since` (workbench-deeds.ts), a view deed any hand, key or sentence may ask for. */
export function sinceDeed(on: boolean): WorkbenchDeed {
  return { deed: 'since', on };
}

export type SinceEventKind = 'began' | 'skipped' | 'replayed' | 'ended';

/**
 * Sound and the wrist: NOTHING, for every one of them. He is already looking at the entry
 * (docs/14-WORKBENCH-IDEAS § 4, "what stays silent, on both": the lens, since you left, tours), and
 * the one thing in it that is news, a waiting session, is signed once by the agents' layer
 * (workbench-agents-view.ts `AGENT_CUES`): signing it here too would be two signs for one wait.
 */
export const SINCE_CUES: Readonly<Record<SinceEventKind, { sound: null; wrist: null; why: string }>> = Object.freeze({
  began: { sound: null, wrist: null, why: 'he has just come in and is looking at it; the way in has its own steps and the glass' },
  skipped: { sound: null, wrist: null, why: 'whatever he did to skip it makes its own sound; a second one would be for nothing' },
  replayed: { sound: null, wrist: null, why: 'he asked for it and is looking at it' },
  ended: { sound: null, wrist: null, why: 'the words leaving is not an event' }
});
