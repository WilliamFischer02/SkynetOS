/**
 * LINKING A VAULT'S NOTES TO EACH OTHER: the pure half.
 *
 * William, 2026-12-05: "the obsidian automation should also automatically create references /
 * interconnections in all my obsidian files so they visually connect to eachother in the dot matrix
 * in relation to their references to eachother". Asked how (a managed block at the end of each note,
 * or links in the text): "Add the managed blocks and links, I guess its alright to double up unless
 * thats avoidable, I just like the idea of topics appearing as blocks at the bottom of the note as
 * well as the text itself having the link". Promised: a preview before anything is written, and an
 * undo. This file decides WHAT would be written; src/main/services/vault-links.ts reads the vault,
 * keeps the plan, writes, and undoes.
 *
 * RELATED. Two notes are related by what the vault already says, each with a score and a reason:
 *   mentioned here       this note links to the other, or names its title or an alias in its text  3
 *   mentions this note   the other does that to this one                                            2
 *   shared tag `#x`      a tag both carry, worth more the fewer notes carry it                 up to 2.5
 *   similar words        TF-IDF cosine over their words, at least 0.2                         3 x cosine
 * A link and a plain mention score the same, so turning a mention into a link changes no score: that
 * is what makes a second run over this run's output change nothing. A note qualifies as a topic at a
 * score of 1, except one related by TAGS ALONE (option A, William, 2026-12-05): that takes a rare
 * shared tag (on at most max(3, 2% of the notes): `rareTagLimit`), or two shared tags worth 1
 * together. Plugin files, templates and conflict copies make no tag look common.
 *
 * INLINE LINKS. In each note, the first plain-text mention of another note's title or alias becomes
 * `[[Title]]`, or `[[Title|as written]]` when the words differ from the title. A note's inline links
 * are its N most related notes among those it links or names (N = 5), the ones it already links
 * counting towards N: so a run never adds more than N, and the next run adds none. Never in the
 * frontmatter, code (fenced, indented, inline), a link or an embed, a URL, HTML, math, a heading, a
 * callout's title, a table, a comment, a tag, a `key:: value` line, or the managed block. A title is
 * linked only when it is worth it: at least two words that are not common ones, or one uncommon word
 * of five letters or more (that one only in its own case); never a title two notes share, never the
 * note itself, never next to a bracket.
 *
 * HOW MANY TOPICS (William, 2026-12-05: "5-10 topics per note adjusted to importance / how recent
 * the note and how often its visited"). A note's cap is 5 + round(5 x importance), never a floor.
 * Importance is 0.4 x visits + 0.4 x recency + 0.2 x backlinks, each a rank within the vault
 * (`percentileRanks`: one huge count is only the top rank). Visits are opens in Obsidian and agents'
 * reads (vault-access.json); recency is his last edit, or his last visit when later, and SkynetOS's
 * own writes are never an edit (main hands in the time from before them), else a run would make its
 * notes recent and the next run rewrite them. A block already written keeps the cap of that write
 * while the new cap is within one of it (`LinkHistory.caps`): it is rewritten when its topics
 * change, or its cap moves by two or more.
 *
 * THE BLOCK. At the very end of the note, its most related notes up to its cap, as an Obsidian
 * callout between two comment lines Obsidian hides in reading view:
 *
 *     %% skynet:related start: written by SkynetOS, replaced on each run; edit outside it %%
 *     > [!related]+ Related topics
 *     > - [[Note A]] · mentioned here
 *     > - [[Note B]] · shared tag `#garden`
 *     %% skynet:related end %%
 *
 * A later run replaces that block where it stands and touches nothing around it. A block he typed
 * into (any line inside that is not a callout line), doubled, or broke is left alone and said. A tag
 * is written as code, so the block never adds a tag to the note.
 *
 * HIS EDITS ARE KEPT. Outside the block, the run only wraps words in `[[ ]]`. A link he took out of a
 * note after a run is not put back, and a block he deleted is not added again (`LinkHistory`, kept by
 * main from the runs it applied).
 *
 * BYTE-FAITHFUL. The plan is a list of edits on the note's own text: line endings, a BOM, the trailing
 * newline or its lack, and the frontmatter are never touched. A CRLF note gets a CRLF block.
 *
 * Paths are vault-relative with forward slashes, as Obsidian writes them.
 */
import { buildLinkIndex, comparePaths, parseLinks, resolveLink, type LinkIndex } from './vault-graph.js';

/* ────────────────────────── options ────────────────────────── */

export interface LinkOptions {
  /** A note's inline links: its this-many most related notes among those it links or names. */
  maxInline: number;
  /** Topics in a note's block, at most: from `minBlock` for the least used note to `maxBlock` for the most (`capFor`). Never a floor. */
  minBlock: number;
  maxBlock: number;
  /** A related note scoring below this is not listed (a rare shared tag excepted: see `rareTagShare`). */
  minScore: number;
  /** A tag on at most max(3, this share of the vault's notes) is rare, and relates two notes by itself. */
  rareTagShare: number;
  /** A title of one uncommon word (or of one uncommon word among common ones) needs this many letters. */
  minLetters: number;
  /** Words in common below this cosine do not make two notes related. */
  minSimilarity: number;
  /** A tag on more notes than this proposes no pairs by itself (it still adds to a pair's score). */
  maxTagGroup: number;
  /** Notes proposed by similar words, at most, for each note. */
  maxSimilar: number;
}

export const LINK_DEFAULTS: Readonly<LinkOptions> = {
  maxInline: 5,
  minBlock: 5,
  maxBlock: 10,
  minScore: 1,
  rareTagShare: 0.02,
  minLetters: 5,
  minSimilarity: 0.2,
  maxTagGroup: 80,
  maxSimilar: 10
};

const W_OUT = 3;
const W_IN = 2;
const W_TAGS_MAX = 2.5;
const W_TEXT = 3;
/** A note's importance: how much he visits it and how lately he touched it first (his words), then how many notes point at it. */
const W_VISITS = 0.4;
const W_RECENT = 0.4;
const W_BACKLINKS = 0.2;
const MAX_PHRASE_WORDS = 12;
const MAX_TOKENS = 40_000;
const MAX_TERMS = 48;
const MIN_TERMS = 8;
const CONTEXT = 48;

/* ────────────────────────── the block ────────────────────────── */

export const BLOCK_START = '%% skynet:related start: written by SkynetOS, replaced on each run; edit outside it %%';
export const BLOCK_END = '%% skynet:related end %%';
/** `+`: foldable and open, so the topics show at the bottom of the note as he asked; one character to fold it. */
export const BLOCK_CALLOUT = '> [!related]+ Related topics';
const START_PREFIX = '%% skynet:related start';

export interface BlockEntry {
  /** The related note's path, and its title as shown. */
  target: string;
  title: string;
  /** The wikilink written: `[[Title]]`, or `[[Folder/Title|Title]]` when two notes share the name. */
  link: string;
  /** Why it is listed, in words. */
  why: string;
  score: number;
  /** Related by shared tags alone: no link, no mention, no similar words. */
  tagOnly?: boolean;
}

/** The block's lines, joined by the note's own line ending, with no line ending after the last. */
export function renderBlock(entries: readonly BlockEntry[], eol: string): string {
  return [BLOCK_START, BLOCK_CALLOUT, ...entries.map((e) => `> - ${e.link} · ${e.why}`), BLOCK_END].join(eol);
}

interface Line {
  start: number;
  /** Before the line ending. */
  end: number;
  /** After the line ending. */
  next: number;
  eol: string;
}

/** Every line with its offsets. A line ending is CRLF, LF or a lone CR. */
function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  const n = text.length;
  for (;;) {
    let k = start;
    while (k < n && text.charCodeAt(k) !== 10 && text.charCodeAt(k) !== 13) k++;
    if (k >= n) {
      out.push({ start, end: n, next: n, eol: '' });
      return out;
    }
    const eol = text.charCodeAt(k) === 13 && text.charCodeAt(k + 1) === 10 ? '\r\n' : text[k]!;
    out.push({ start, end: k, next: k + eol.length, eol });
    start = k + eol.length;
  }
}

/** The line ending most of the note uses: CRLF when it outnumbers LF, else LF. */
function dominantEol(text: string): string {
  let crlf = 0;
  let lf = 0;
  for (let k = 0; k < text.length; k++) {
    if (text.charCodeAt(k) !== 10) continue;
    if (k > 0 && text.charCodeAt(k - 1) === 13) crlf++;
    else lf++;
  }
  return crlf > lf ? '\r\n' : '\n';
}

/** The lines inside fenced code (``` or ~~~, inside a quote too), fences included. */
function fencedLines(text: string, lines: readonly Line[]): Uint8Array {
  const out = new Uint8Array(lines.length);
  let fence: { char: string; length: number } | null = null;
  lines.forEach((line, k) => {
    const s = text.slice(line.start, line.end).replace(/^(?: {0,3}>[ \t]?)+/, '');
    if (fence) {
      out[k] = 1;
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(s);
      if (closer && closer[1]![0] === fence.char && closer[1]!.length >= fence.length) fence = null;
      return;
    }
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(s);
    if (!opener) return;
    const rest = s.slice(opener[0].length);
    if (opener[1]![0] === '~' || !rest.includes('`')) {
      fence = { char: opener[1]![0]!, length: opener[1]!.length };
      out[k] = 1;
    }
  });
  return out;
}

export interface BlockSpan {
  /** From the start of the first marker line to the end of the last, its line ending not included. */
  start: number;
  end: number;
  eol: string;
}

/**
 * This run's block in a note: null when there is none; `damaged` when there is more than one, a
 * marker without its partner, or any line between the markers that is not a callout line (he typed
 * there): such a note is left alone. Markers inside fenced code are not markers.
 */
export function findManagedBlock(text: string): BlockSpan | null | 'damaged' {
  if (!text.includes('skynet:related')) return null;
  const lines = linesOf(text);
  const fenced = fencedLines(text, lines);
  const starts: number[] = [];
  const ends: number[] = [];
  lines.forEach((line, k) => {
    if (fenced[k]) return;
    const s = text.slice(line.start, line.end).replace(/[ \t]+$/, '');
    if (s.startsWith(START_PREFIX) && s.endsWith('%%')) starts.push(k);
    else if (s === BLOCK_END) ends.push(k);
  });
  if (!starts.length && !ends.length) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0]! <= starts[0]!) return 'damaged';
  for (let k = starts[0]! + 1; k < ends[0]!; k++) {
    if (!text.slice(lines[k]!.start, lines[k]!.end).startsWith('>')) return 'damaged';
  }
  const first = lines[starts[0]!]!;
  return { start: first.start, end: lines[ends[0]!]!.end, eol: first.eol || dominantEol(text) };
}

/* ────────────────────────── edits ────────────────────────── */

export interface LinkEdit {
  /** Replace text[start, end) with `text`; start === end inserts. Offsets into the note's own text. */
  start: number;
  end: number;
  text: string;
}

/** The note with these edits made. They must not overlap; any order. */
export function applyEdits(text: string, edits: readonly LinkEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at || edit.end < edit.start || edit.end > text.length) throw new Error('overlapping or out-of-range edit');
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

/* ────────────────────────── words ────────────────────────── */

/**
 * Words too common to be a topic by themselves: English function words, everyday words, and the
 * names notes are given for what they are rather than what they are about. A title made only of
 * these is never linked; they are also left out of the words two notes are compared by.
 */
const STOPWORDS: ReadonlySet<string> = new Set(`
a about above across after again against all almost alone along already also although always am among an and another any anybody anyone anything anyway are around as at away
back be became because become been before began being below best better between both bring brought but by
came can cannot could did do does doing done down during each either else enough even ever every everyone everything
few find first for found from further get gets getting give given go goes going gone good got great
had has have having he her here hers herself him himself his how however i if in into is it its itself
just keep kind knew know known last later least less let like little long look looked looking lot lots
made main make makes making many may maybe me mean means might mine more most mostly much must my myself
near need needs never new next no none nor not nothing now of off often oh ok okay old on once one only onto or other others otherwise our ours ourselves out over own
part per perhaps please put quite rather really right said same saw say says see seem seemed seems seen several shall she should show since so some someone something sometimes somewhere soon still such sure
take taken than that the their theirs them themselves then there therefore these they thing things think this those though thought three through thus till to today together tomorrow too took toward towards two
under until up upon us use used uses using very via want wanted was way ways we well went were what whatever when where whether which while who whole whom whose why will with within without would
yes yesterday yet you your yours yourself yourselves
able actually add added almost based call called change changes come comes day days different done example examples general important information
issue issues level line lines number numbers order point points possible problem problems question questions reason result results second set
start started stuff time times today week weeks month months year years morning evening night
note notes idea ideas index inbox home homepage todo todos task tasks project projects journal daily weekly monthly yearly log logs readme
untitled archive archives archived template templates meeting meetings draft drafts misc miscellaneous people person resource resources
reference references summary summaries overview list lists page pages doc docs document documents file files folder folders test tests testing
temp tmp copy welcome guide guides plan plans planning review reviews notebook diary scratch random thoughts link links source sources
attachment attachments image images media asset assets dashboard map maps moc topic topics area areas goal goals checklist workflow
default sample demo final version versions update updates changelog report reports data info contact contacts settings config setup
`.split(/\s+/).filter(Boolean));

const LETTER = /\p{L}/u;
const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;
/** A title or alias with any of these is never matched in the text: it would break a link, start markup, or make a Dataview field. */
const BAD_TITLE = /[[\]|#^\\:%<>{}`*_~=$"\r\n]/;
/**
 * A note whose name has any of these is never linked to, nor written: a wikilink cannot carry it
 * (`[ ] | # ^ \`), or the block's line would turn into code, math, a comment or a Dataview field.
 */
const LINK_BREAKER = /[[\]|#^\\`$\r\n]|%%|::/;

const normPhrase = (s: string): string => s.replace(/[ \t]+/g, ' ').trim().toLowerCase();
const wordsOf = (s: string): string[] => (s.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
const lettersIn = (s: string): number => (s.match(/\p{L}/gu) ?? []).length;

/** How a title or alias may be matched: null when it may not be at all. */
function phraseRule(phrase: string, minLetters: number): { exact: boolean } | null {
  const p = phrase.trim();
  if (!p || BAD_TITLE.test(p) || !LETTER.test(p) || lettersIn(p) < 3) return null;
  const words = wordsOf(p);
  if (!words.length || words.length > MAX_PHRASE_WORDS) return null;
  const content = words.filter((w) => LETTER.test(w) && w.length >= 2 && !STOPWORDS.has(w));
  if (content.length >= 2 && lettersIn(p) >= minLetters) return { exact: false };
  // One uncommon word: long enough, and only in the case it is written in.
  if (content.length === 1 && lettersIn(content[0]!) >= minLetters) return { exact: true };
  return null;
}

/** Whether a title or alias is worth linking where it is mentioned (the guard, for the tests and the docs). */
export function phraseAllowed(phrase: string, minLetters = LINK_DEFAULTS.minLetters): boolean {
  return phraseRule(phrase, minLetters) !== null;
}

/** How many notes a tag may be on and still be rare: max(3, round(share x notes)). 2% of 210 notes is 4. */
export function rareTagLimit(notes: number, share: number = LINK_DEFAULTS.rareTagShare): number {
  return Math.max(3, Math.round(Math.max(0, notes) * Math.max(0, share)));
}

/**
 * Each value's rank within the vault, from 0 to 1: the share of the OTHER notes whose value is
 * smaller. Ties share the lower rank, so a value every note has (no visits at all, one date for
 * every file) ranks 0 and lifts nothing; one huge number is only the top rank, never more.
 */
export function percentileRanks(values: readonly number[]): number[] {
  const n = values.length;
  if (n <= 1) return values.map(() => 0);
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < v) lo = mid + 1;
      else hi = mid;
    }
    return lo / (n - 1);
  });
}

/** A note's cap of topics: minBlock + round((maxBlock - minBlock) x importance), importance taken in [0, 1]. 5 to 10 by default. */
export function capFor(importance: number, min: number = LINK_DEFAULTS.minBlock, max: number = LINK_DEFAULTS.maxBlock): number {
  const x = Number.isFinite(importance) ? Math.min(1, Math.max(0, importance)) : 0;
  return Math.max(min, Math.min(max, min + Math.round((max - min) * x)));
}

/**
 * A OneDrive or Windows conflict copy, by its name without `.md`: `Name - Copy`, `Name - Copy (2)`,
 * `Name-DESKTOP-ABC1234`, `Name-LAPTOP-…`, or `Name-<a machine's name>` for the names given.
 */
export function isConflictCopyName(base: string, machines: readonly string[] = []): boolean {
  if (/ - Copy(?: \(\d+\))?$/i.test(base)) return true;
  if (/-(?:DESKTOP|LAPTOP)-[A-Z0-9]{4,}$/i.test(base)) return true;
  const lower = base.toLowerCase();
  return machines.some((m) => m.trim() && lower.endsWith(`-${m.trim().toLowerCase()}`));
}

/* ────────────────────────── a note's parts ────────────────────────── */

/** Where the body begins: after a frontmatter that opens on the first line and is closed. 0 when there is none. */
function frontmatterEnd(text: string, lines: readonly Line[]): number {
  const first = lines[0];
  if (!first) return 0;
  const head = text.slice(first.start, first.end).replace(/^﻿/, '').replace(/[ \t]+$/, '');
  if (head !== '---' || !first.eol) return 0;
  for (let k = 1; k < lines.length; k++) {
    const s = text.slice(lines[k]!.start, lines[k]!.end).replace(/[ \t]+$/, '');
    if (s === '---' || s === '...') return lines[k]!.next;
  }
  return 0;
}

const unquote = (s: string): string => {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"') && t.length >= 2) || (t.startsWith("'") && t.endsWith("'") && t.length >= 2)) return t.slice(1, -1).trim();
  return t.replace(/\s+#.*$/, '').trim();
};

/** A property's values: a block list, a flow list `[a, b]`, or one scalar. Enough for aliases, tags and a plugin's mark. */
function readProperties(yaml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let key: string | null = null;
  for (const raw of yaml.split(/\r\n|\n|\r/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const item = /^[ \t]*-[ \t]+(.*)$/.exec(raw);
    if (item && key) {
      out.get(key)!.push(unquote(item[1]!));
      continue;
    }
    const top = /^([^\s#\-:][^:]*?):(?:[ \t]+(.*))?$/.exec(raw);
    if (top && !/^[ \t]/.test(raw)) {
      key = top[1]!.trim().toLowerCase();
      const value = (top[2] ?? '').trim();
      const list = out.get(key) ?? [];
      if (value.startsWith('[') && value.endsWith(']')) list.push(...value.slice(1, -1).split(',').map(unquote).filter(Boolean));
      else if (value) list.push(unquote(value));
      out.set(key, list);
      continue;
    }
    if (!/^[ \t]/.test(raw)) key = null;
  }
  return out;
}

/** 1 for every masked position. */
type Mask = Uint8Array;

function fill(mask: Mask, a: number, b: number): void {
  for (let k = Math.max(0, a); k < Math.min(mask.length, b); k++) mask[k] = 1;
}

function fillAll(mask: Mask, text: string, re: RegExp): void {
  for (const m of text.matchAll(re)) fill(mask, m.index ?? 0, (m.index ?? 0) + m[0].length);
}

/** Backtick code spans on one line: a run is closed only by a run of the same length. */
function maskInlineCode(mask: Mask, text: string, line: Line): void {
  let i = line.start;
  while (i < line.end) {
    if (text[i] !== '`') {
      i++;
      continue;
    }
    let j = i;
    while (j < line.end && text[j] === '`') j++;
    const run = j - i;
    let k = j;
    let close = -1;
    while (k < line.end) {
      if (text[k] !== '`') {
        k++;
        continue;
      }
      let m = k;
      while (m < line.end && text[m] === '`') m++;
      if (m - k === run) {
        close = k;
        break;
      }
      k = m;
    }
    if (close < 0) {
      i = j;
      continue;
    }
    fill(mask, i, close + run);
    i = close + run;
  }
}

interface Masks {
  /** Not prose: frontmatter, the block, code, comments, math, links and embeds, URLs, HTML, footnotes, block ids, template syntax, tags. */
  prose: Mask;
  /** Prose, and also where a link may not go: headings, callout titles, indented code, tables, field lines, HTML lines. */
  linkable: Mask;
  /** Tags found in the body, lowercased → as written. */
  tags: Map<string, string>;
  /** The words two notes are compared by: prose, with each link's shown text in its place. */
  words: string[];
  /** Templater syntax (`<% %>`) outside code and comments: a template kept outside a templates folder. */
  template: boolean;
}

const RE_COMMENT = /%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g;
const RE_MATH_BLOCK = /\$\$[\s\S]*?(?:\$\$|$)/g;
const RE_MATH_INLINE = /\$(?=[^\s$])[^$\n\r]*?[^\s$\\]\$|\$[^\s$\\]\$/g;
const RE_WIKI = /!?\[\[[^[\]\n\r]*\]\]/g;
const RE_MD_LINK = /!?\[(?:[^[\]\n\r]|\[[^[\]\n\r]*\])*\]\([^()\n\r]*(?:\([^()\n\r]*\)[^()\n\r]*)*\)/g;
const RE_REF_LINK = /!?\[[^[\]\n\r]*\]\[[^[\]\n\r]*\]/g;
const RE_REF_DEF = /^ {0,3}\[[^\]\n\r]+\]:.*$/gm;
const RE_AUTOLINK = /<[a-z][a-z0-9+.-]*:[^>\s]*>/gi;
const RE_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]*|\b(?:mailto|obsidian|file|tel):[^\s<>]*|\bwww\.[^\s<>]+|[\w.+-]+@[\w-]+\.[\w.-]+/gi;
const RE_HTML = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n\r]*)?\/?>/g;
const RE_FOOTNOTE = /\[\^[^\]\n\r]*\]/g;
const RE_BLOCK_ID = /(?:^|[ \t])\^[A-Za-z0-9-]+(?=[ \t]*$)/gm;
const RE_TEMPLATE = /<%[\s\S]*?(?:%>|$)|\{\{[^}\n\r]*\}\}/g;
const RE_TAG = /(^|\s)#([\p{L}\p{N}_/-]+)/gmu;

/** What of a note is prose, where a link may go, its tags, and (when asked) its words. */
function masksOf(text: string, lines: readonly Line[], bodyStart: number, block: BlockSpan | null, withWords = true): Masks {
  const n = text.length;
  const base = new Uint8Array(n);
  fill(base, 0, bodyStart);
  if (block) fill(base, block.start, block.end);
  const fenced = fencedLines(text, lines);
  lines.forEach((line, k) => {
    if (fenced[k]) fill(base, line.start, line.end);
    else maskInlineCode(base, text, line);
  });
  fillAll(base, text, RE_COMMENT);
  // Templater's `<% %>`, or core Templates' `{{date}}`, `{{time}}`, `{{title}}`, outside code and comments.
  let template = false;
  for (const m of text.matchAll(/<%[\s\S]*?%>|\{\{(?:date|time|title)(?::[^}\n\r]*)?\}\}/g)) if (!base[m.index ?? 0]) { template = true; break; }
  for (const re of [RE_MATH_BLOCK, RE_MATH_INLINE, RE_URL, RE_AUTOLINK, RE_HTML, RE_FOOTNOTE, RE_BLOCK_ID, RE_TEMPLATE, RE_REF_DEF]) fillAll(base, text, re);

  // The words: what is left, with each link's shown text standing in for it.
  const words = withWords ? wordsForComparing(text, base) : [];

  for (const re of [RE_WIKI, RE_MD_LINK, RE_REF_LINK]) fillAll(base, text, re);

  // Tags: `#word` after a space or at a line's start, in what is left.
  const tags = new Map<string, string>();
  const prose = base;
  for (const m of text.matchAll(RE_TAG)) {
    const at = (m.index ?? 0) + m[1]!.length;
    const end = at + 1 + m[2]!.length;
    let clear = true;
    for (let k = at; k < end; k++) if (base[k]) { clear = false; break; }
    if (!clear) continue;
    const tag = m[2]!.replace(/\/+$/, '');
    if (!tag || !/[^\p{N}]/u.test(tag)) continue;
    if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    fill(prose, at, end);
  }

  const linkable = Uint8Array.from(prose);
  lines.forEach((line, k) => {
    if (line.end <= bodyStart || fenced[k]) return;
    const s = text.slice(line.start, line.end);
    const next = lines[k + 1] ? text.slice(lines[k + 1]!.start, lines[k + 1]!.end) : null;
    const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(s);
    const setext = !!s.trim() && next !== null && !fenced[k + 1] && /^ {0,3}(?:=+|-+)[ \t]*$/.test(next);
    const calloutTitle = /^[ \t]*(?:>[ \t]?)+[ \t]*\[![^\]\n\r]*\]/.test(s);
    const indented = /^(?: {4,}|\t)/.test(s) && !/^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(s.trimStart());
    if (heading || setext || calloutTitle || indented || s.includes('|') || s.includes('::') || /<[A-Za-z/!]/.test(s)) fill(linkable, line.start, line.end);
  });
  return { prose, linkable, tags, words, template };
}

/** The words of a note to compare by: prose, a wikilink as the text it shows, an embed as nothing. */
function wordsForComparing(text: string, mask: Mask): string[] {
  let visible = '';
  let k = 0;
  while (k < text.length) {
    let j = k;
    const masked = mask[k];
    while (j < text.length && mask[j] === masked) j++;
    visible += masked ? ' ' : text.slice(k, j);
    k = j;
  }
  const shown = visible
    .replace(RE_WIKI, (whole) => {
      if (whole.startsWith('!')) return ' ';
      const inside = whole.slice(2, -2);
      const bar = inside.indexOf('|');
      return ` ${bar >= 0 ? inside.slice(bar + 1) : inside.replace(/[#^]/g, ' ')} `;
    })
    .replace(RE_MD_LINK, (whole) => (whole.startsWith('!') ? ' ' : ` ${whole.slice(1, whole.indexOf(']('))} `));
  const out: string[] = [];
  for (const m of shown.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (out.length >= MAX_TOKENS) break;
    const w = m[0].toLowerCase();
    if (w.length < 3 || !LETTER.test(w) || STOPWORDS.has(w)) continue;
    out.push(w);
  }
  return out;
}

/** The note's text with every masked position as U+0001, the same length, so offsets agree. */
function maskedText(text: string, mask: Mask): string {
  const parts: string[] = [];
  let k = 0;
  while (k < text.length) {
    let j = k;
    const masked = mask[k];
    while (j < text.length && mask[j] === masked) j++;
    parts.push(masked ? '\u0001'.repeat(j - k) : text.slice(k, j));
    k = j;
  }
  return parts.join('');
}

/* ────────────────────────── the linker ────────────────────────── */

export interface LinkNoteInput {
  path: string;
  /** The whole note, decoded; null when it was not read (kept only in the cloud). */
  text: string | null;
  /** Whether a run may write it at all. */
  writable: boolean;
  /** Why not, in words, when it may not. */
  why?: string;
  /** How often he opened it in Obsidian, and agents read it, since counting began (userData/vault-access.json). */
  opens?: number;
  reads?: number;
  /**
   * When he last touched it, in ms: his last edit, or his last visit when that is later. SkynetOS's
   * own writes are never an edit (main gives the time from before them). Absent: unknown, the oldest.
   */
  touchedMs?: number;
  touchedBy?: 'edit' | 'visit';
}

/**
 * What earlier runs wrote, by lowercased path: the targets each note was given inline links to, the
 * notes whose last write left a block, and the cap that write used (so a cap that moved by one does
 * not rewrite a block).
 */
export interface LinkHistory {
  links: Map<string, Set<string>>;
  blocks: Set<string>;
  caps?: Map<string, number>;
}

/** How much a note is used, and the cap of topics that gives it. */
export interface NoteImportance {
  /** 0 to 1: 0.4 x its visits' rank + 0.4 x its recency's rank + 0.2 x its backlinks' rank, within the vault. */
  importance: number;
  /** The cap that importance gives, before any hold. */
  cap: number;
  /** The block kept the cap of its last write, this one being within one of it. */
  held: boolean;
  opens: number;
  reads: number;
  touchedMs: number;
  touchedBy: 'edit' | 'visit';
  /** Other notes that link to it or name it (plugin files, templates and conflict copies not counted). */
  backlinks: number;
}

export interface InlineLink {
  target: string;
  title: string;
  /** The words as they were in the note, and the link that replaces them. */
  written: string;
  link: string;
  /** Where, in the note's text, and the words around it on its line. */
  at: number;
  before: string;
  after: string;
}

export type BlockAction = 'add' | 'replace' | 'remove' | 'same' | 'none';

export interface NoteLinkPlan {
  path: string;
  /** Why nothing is written into it; null when it may be written (it may still need nothing). */
  skipped: string | null;
  inline: InlineLink[];
  block: BlockEntry[];
  blockAction: BlockAction;
  edits: LinkEdit[];
  /** Links he took out, and a block he deleted, that this run leaves out. */
  declined: number;
  /** The cap of topics its block was held to (after any hold), and why it is that. */
  cap: number;
  importance: NoteImportance;
}

interface Prepared {
  path: string;
  title: string;
  text: string | null;
  writable: boolean;
  why: string | null;
  /** Never a topic and never written: a plugin's file, a template, a conflict copy, or a name a link cannot carry. */
  excluded: boolean;
  bodyStart: number;
  block: BlockSpan | null | 'damaged';
  aliases: string[];
  tags: Map<string, string>;
  terms: Map<string, number>;
  rawTargets: string[];
}

interface Mention {
  target: number;
  start: number;
  end: number;
  linkable: boolean;
}

interface Phrase {
  target: number;
  norm: string;
  /** Matched only in exactly this form, or null for any case. */
  exact: string | null;
}

interface TrieNode {
  next: Map<string, TrieNode>;
  phrases: Phrase[];
}

const titleOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.replace(/\.md$/i, '');
};

/**
 * The linker, in steps, so main can yield between them: prepare every note, build the vault's
 * indexes, find each note's references, then plan each note. `step(n)` does about n notes' work and
 * says whether it is done; `plans()` finishes and answers.
 */
export class VaultLinker {
  private readonly options: LinkOptions;
  private readonly notes: Prepared[] = [];
  private readonly inputs: readonly LinkNoteInput[];
  private readonly attachments: readonly string[];
  private readonly history: LinkHistory;
  private readonly machines: readonly string[];
  private phase: 'prepare' | 'build' | 'scan' | 'similar' | 'plan' | 'done' = 'prepare';
  private cursor = 0;

  private index: LinkIndex | null = null;
  private byLowerPath = new Map<string, number>();
  private trie: TrieNode = { next: new Map(), phrases: [] };
  /** Lowercased name → how many notes have it: a link by name needs it unique. */
  private nameCount = new Map<string, number>();
  private tagNotes = new Map<string, number[]>();
  private vectors: (Map<string, number> | null)[] = [];
  private postings = new Map<string, { note: number; weight: number }[]>();
  private refs: Set<number>[] = [];
  private refsIn: Set<number>[] = [];
  private linked: Set<number>[] = [];
  private mentions: Mention[][] = [];
  private similar: Map<number, number>[] = [];
  /** A tag on at most this many notes is rare (`rareTagLimit` over the notes read that may be topics). */
  private rareLimit = 3;
  private importance: NoteImportance[] = [];
  private results: NoteLinkPlan[] = [];

  constructor(notes: readonly LinkNoteInput[], attachments: readonly string[] = [], options: Partial<LinkOptions> = {}, history?: LinkHistory, machines: readonly string[] = []) {
    this.inputs = [...notes].sort((a, b) => comparePaths(a.path, b.path));
    this.attachments = attachments;
    this.options = { ...LINK_DEFAULTS, ...options };
    this.history = history ?? { links: new Map(), blocks: new Set() };
    this.machines = machines;
  }

  /** About `units` notes' work. True when the plan is finished. */
  step(units: number): boolean {
    let left = Math.max(1, units);
    while (left > 0 && this.phase !== 'done') {
      const n = this.inputs.length;
      switch (this.phase) {
        case 'prepare':
          if (this.cursor < n) { this.notes.push(this.prepare(this.inputs[this.cursor]!)); this.cursor++; left--; }
          else { this.phase = 'build'; this.cursor = 0; }
          break;
        case 'build':
          this.build();
          left -= Math.max(1, Math.ceil(n / 20));
          this.phase = 'scan';
          break;
        case 'scan':
          if (this.cursor < n) { this.scan(this.cursor); this.cursor++; left--; }
          else {
            for (let i = 0; i < n; i++) for (const j of this.refs[i]!) this.refsIn[j]!.add(i);
            this.rank();
            this.phase = 'similar';
            this.cursor = 0;
          }
          break;
        case 'similar':
          if (this.cursor < n) { this.findSimilar(this.cursor); this.cursor++; left--; }
          else { this.phase = 'plan'; this.cursor = 0; }
          break;
        case 'plan':
          if (this.cursor < n) { this.results.push(this.plan(this.cursor)); this.cursor++; left--; }
          else this.phase = 'done';
          break;
        default:
          break;
      }
    }
    return this.phase === 'done';
  }

  /** Every note's plan, in path order. */
  plans(): NoteLinkPlan[] {
    while (!this.step(1_000_000)) { /* finish */ }
    return this.results;
  }

  /* ── prepare: one note's parts ── */

  private prepare(input: LinkNoteInput): Prepared {
    const title = titleOf(input.path);
    const segments = input.path.split('/');
    const template = segments.slice(0, -1).some((s) => /^_?templates?$/i.test(s));
    const copy = isConflictCopyName(title, this.machines);
    const prepared: Prepared = {
      path: input.path,
      title,
      text: input.text,
      writable: input.writable,
      why: input.writable ? null : input.why ?? 'not read',
      excluded: template || copy || LINK_BREAKER.test(title) || /\.excalidraw$/i.test(title),
      bodyStart: 0,
      block: null,
      aliases: [],
      tags: new Map(),
      terms: new Map(),
      rawTargets: []
    };
    // What a note is decides first; then a block he typed into; then why main could not let it be written.
    const structural = template ? 'a template' : copy ? 'a conflict copy' : /\.excalidraw$/i.test(title) ? 'a plugin\'s file' : LINK_BREAKER.test(title) ? 'a name a link cannot carry' : null;
    prepared.why = structural ?? (input.writable ? null : input.why ?? (input.text === null ? 'not read' : 'not writable'));
    if (input.text === null) return prepared;

    const text = input.text;
    const lines = linesOf(text);
    prepared.bodyStart = frontmatterEnd(text, lines);
    const props = prepared.bodyStart ? readProperties(text.slice(lines[0]!.next, prepared.bodyStart)) : new Map<string, string[]>();
    if (props.has('kanban-plugin') || props.has('excalidraw-plugin') || text.includes('%% kanban:settings')) {
      prepared.excluded = true;
      prepared.why = 'a plugin\'s file';
    }
    prepared.aliases = (props.get('aliases') ?? props.get('alias') ?? []).flatMap((a) => (a.includes(',') ? a.split(',') : [a])).map((a) => a.trim()).filter(Boolean);
    for (const raw of props.get('tags') ?? []) {
      for (const t of raw.split(/[,\s]+/)) {
        const tag = t.replace(/^#/, '').replace(/\/+$/, '').trim();
        if (tag && /[^\p{N}]/u.test(tag) && !prepared.tags.has(tag.toLowerCase())) prepared.tags.set(tag.toLowerCase(), tag);
      }
    }
    prepared.block = findManagedBlock(text);
    const block = prepared.block === 'damaged' ? null : prepared.block;
    const masks = masksOf(text, lines, prepared.bodyStart, block);
    for (const [k, v] of masks.tags) if (!prepared.tags.has(k)) prepared.tags.set(k, v);
    for (const w of masks.words) prepared.terms.set(w, (prepared.terms.get(w) ?? 0) + 1);
    if (masks.template && !prepared.excluded) {
      // Templater syntax outside code: a template kept outside a templates folder. Never written, never a topic.
      prepared.excluded = true;
      prepared.why = 'a template';
    }
    if (prepared.block === 'damaged' && !prepared.excluded && (prepared.why === null || input.writable)) prepared.why = 'its related block was edited by hand: left alone';
    // Links, with this run's own block left out: its links are its output, not the vault's word.
    const withoutBlock = block ? text.slice(0, block.start) + text.slice(block.start, block.end).replace(/[^\r\n]/g, ' ') + text.slice(block.end) : text;
    prepared.rawTargets = parseLinks(withoutBlock).map((l) => l.target);
    return prepared;
  }

  /* ── build: the vault's indexes ── */

  private build(): void {
    const notes = this.notes;
    const n = notes.length;
    this.index = buildLinkIndex([...notes.map((p) => p.path), ...this.attachments]);
    notes.forEach((p, i) => {
      this.byLowerPath.set(p.path.toLowerCase(), i);
      const name = p.title.toLowerCase();
      this.nameCount.set(name, (this.nameCount.get(name) ?? 0) + 1);
    });
    this.refs = notes.map(() => new Set<number>());
    this.refsIn = notes.map(() => new Set<number>());
    this.linked = notes.map(() => new Set<number>());
    this.mentions = notes.map(() => []);
    this.similar = notes.map(() => new Map<number, number>());

    // Titles and aliases: who each phrase names. A phrase naming two notes names neither.
    const owners = new Map<string, Set<number>>();
    const phrases: Phrase[] = [];
    notes.forEach((p, i) => {
      if (p.excluded) return;
      const seen = new Set<string>();
      for (const phrase of [p.title, ...p.aliases]) {
        const rule = phraseRule(phrase, this.options.minLetters);
        if (!rule) continue;
        const norm = normPhrase(phrase);
        const key = `${rule.exact ? phrase.trim() : norm}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const set = owners.get(norm) ?? new Set<number>();
        set.add(i);
        owners.set(norm, set);
        phrases.push({ target: i, norm, exact: rule.exact ? phrase.trim().replace(/[ \t]+/g, ' ') : null });
      }
    });
    for (const phrase of phrases) {
      if (owners.get(phrase.norm)!.size !== 1) continue;
      let node = this.trie;
      for (const word of wordsOf(phrase.norm)) {
        let child = node.next.get(word);
        if (!child) {
          child = { next: new Map(), phrases: [] };
          node.next.set(word, child);
        }
        node = child;
      }
      node.phrases.push(phrase);
    }

    // Tags: which notes carry each. A note that is never a topic (a conflict copy repeats its
    // original's tags) does not make a tag look common.
    notes.forEach((p, i) => {
      if (p.excluded) return;
      for (const tag of p.tags.keys()) {
        const list = this.tagNotes.get(tag) ?? [];
        list.push(i);
        this.tagNotes.set(tag, list);
      }
    });

    // Words: TF-IDF over the notes that were read and may be topics, each note's strongest terms, normalised.
    const readCount = notes.filter((p) => p.text !== null && !p.excluded).length;
    this.rareLimit = rareTagLimit(readCount, this.options.rareTagShare);
    const df = new Map<string, number>();
    for (const p of notes) if (!p.excluded) for (const term of p.terms.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    const maxDf = Math.min(400, Math.max(3, Math.floor(readCount * 0.25)));
    this.vectors = notes.map((p) => {
      if (p.excluded || p.terms.size < MIN_TERMS) return null;
      const weighted: [string, number][] = [];
      for (const [term, tf] of p.terms) {
        const d = df.get(term) ?? 1;
        if (d > maxDf) continue;
        weighted.push([term, (1 + Math.log(tf)) * Math.log(readCount / d)]);
      }
      weighted.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const top = weighted.slice(0, MAX_TERMS).filter(([, w]) => w > 0);
      const norm = Math.sqrt(top.reduce((s, [, w]) => s + w * w, 0));
      if (!(norm > 0)) return null;
      return new Map(top.map(([t, w]) => [t, w / norm]));
    });
    this.vectors.forEach((vector, i) => {
      if (!vector) return;
      for (const [term, weight] of vector) {
        if ((df.get(term) ?? 0) < 2) continue;
        const list = this.postings.get(term) ?? [];
        list.push({ note: i, weight });
        this.postings.set(term, list);
      }
    });
    void n;
  }

  /* ── scan: what one note links to and names ── */

  private scan(i: number): void {
    const p = this.notes[i]!;
    if (p.text === null || !this.index) return;
    for (const target of p.rawTargets) {
      const r = resolveLink(target, p.path, this.index);
      if (r.kind !== 'resolved') continue;
      const j = this.byLowerPath.get(r.path.toLowerCase());
      if (j === undefined || j === i) continue;
      this.linked[i]!.add(j);
      this.refs[i]!.add(j);
    }
    const text = p.text;
    const lines = linesOf(text);
    const block = p.block === 'damaged' ? null : p.block;
    const masks = masksOf(text, lines, p.bodyStart, block, false);
    const masked = maskedText(text, masks.prose);
    const tokens: { start: number; end: number; lower: string }[] = [];
    for (const m of masked.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (tokens.length >= MAX_TOKENS) break;
      tokens.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, lower: m[0].toLowerCase() });
    }
    const found: Mention[] = [];
    let t = 0;
    while (t < tokens.length) {
      let node = this.trie.next.get(tokens[t]!.lower);
      let best: { phrase: Phrase; end: number; last: number } | null = null;
      let d = 0;
      while (node && d < MAX_PHRASE_WORDS) {
        const s = tokens[t]!.start;
        const e = tokens[t + d]!.end;
        for (const phrase of node.phrases) {
          if (phrase.target === i) continue;
          if (this.matches(text, masked, phrase, s, e)) {
            best = { phrase, end: e, last: t + d };
            break;
          }
        }
        d++;
        if (t + d >= tokens.length) break;
        node = node.next.get(tokens[t + d]!.lower);
      }
      if (!best) {
        t++;
        continue;
      }
      const s = tokens[t]!.start;
      let linkable = true;
      for (let k = s; k < best.end; k++) if (masks.linkable[k]) { linkable = false; break; }
      // Never next to a bracket: `[Title]` or `![Title` would become a broken link.
      const before = text[s - 1] ?? '';
      const after = text[best.end] ?? '';
      if (before === '[' || before === '!' || after === ']') linkable = false;
      found.push({ target: best.phrase.target, start: s, end: best.end, linkable });
      this.refs[i]!.add(best.phrase.target);
      t = best.last + 1;
    }
    this.mentions[i] = found;
  }

  /** Is text[s, e) this phrase, as a whole word, on one line, in prose? */
  private matches(text: string, masked: string, phrase: Phrase, s: number, e: number): boolean {
    const span = masked.slice(s, e);
    if (span.includes('\u0001') || /[\r\n]/.test(span)) return false;
    if (phrase.exact !== null ? span.replace(/[ \t]+/g, ' ') !== phrase.exact : normPhrase(span) !== phrase.norm) return false;
    const before = text[s - 1] ?? '';
    const after = text[e] ?? '';
    if (WORD_CHAR.test(before) || WORD_CHAR.test(after)) return false;
    if ('-/\\@.'.includes(before) && before !== '') return false;
    if (after === '-' || after === '/' || after === '\\' || after === '@') return false;
    if (after === '.' && WORD_CHAR.test(text[e + 1] ?? '')) return false;
    return true;
  }

  /* ── importance: how many topics each note's block may hold ── */

  /**
   * Each note's importance from three signals, each ranked within the notes that may be topics
   * (`percentileRanks`), so one huge count cannot dominate: visits (opens + reads), recency (his
   * last touch: SkynetOS's writes are not one), and backlinks. Weighted 0.4, 0.4, 0.2.
   */
  private rank(): void {
    const n = this.notes.length;
    const count = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    const backlinks = this.notes.map((_, i) => {
      let c = 0;
      for (const j of this.refsIn[i]!) if (!this.notes[j]!.excluded) c++;
      return c;
    });
    const signals = this.notes.map((_, i) => {
      const input = this.inputs[i]!;
      return {
        opens: count(input.opens),
        reads: count(input.reads),
        touchedMs: count(input.touchedMs),
        touchedBy: input.touchedBy === 'visit' ? ('visit' as const) : ('edit' as const),
        backlinks: backlinks[i]!
      };
    });
    const pop: number[] = [];
    for (let i = 0; i < n; i++) if (!this.notes[i]!.excluded) pop.push(i);
    const visits = percentileRanks(pop.map((i) => signals[i]!.opens + signals[i]!.reads));
    const recent = percentileRanks(pop.map((i) => signals[i]!.touchedMs));
    const linked = percentileRanks(pop.map((i) => signals[i]!.backlinks));
    const importance = new Array<number>(n).fill(0);
    pop.forEach((i, k) => {
      importance[i] = Math.round((W_VISITS * visits[k]! + W_RECENT * recent[k]! + W_BACKLINKS * linked[k]!) * 1000) / 1000;
    });
    this.importance = signals.map((s, i) => ({
      importance: importance[i]!,
      cap: capFor(importance[i]!, this.options.minBlock, this.options.maxBlock),
      held: false,
      ...s
    }));
  }

  /* ── similar words ── */

  private findSimilar(i: number): void {
    const vector = this.vectors[i];
    if (!vector) return;
    const acc = new Map<number, number>();
    for (const [term, weight] of vector) {
      const list = this.postings.get(term);
      if (!list) continue;
      for (const { note, weight: other } of list) if (note !== i) acc.set(note, (acc.get(note) ?? 0) + weight * other);
    }
    const ranked = [...acc].filter(([, c]) => c >= this.options.minSimilarity).sort((a, b) => b[1] - a[1] || comparePaths(this.notes[a[0]]!.path, this.notes[b[0]]!.path));
    for (const [j, c] of ranked.slice(0, this.options.maxSimilar)) this.similar[i]!.set(j, c);
  }

  private cosine(i: number, j: number): number {
    const a = this.vectors[i];
    const b = this.vectors[j];
    if (!a || !b) return 0;
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    let sum = 0;
    for (const [term, w] of small) {
      const other = large.get(term);
      if (other !== undefined) sum += w * other;
    }
    return sum;
  }

  /**
   * How related j is to i, and why, in words. `tagOnly`: by shared tags alone (no link, no mention,
   * words below the similarity floor); then `shared` counts them and `rare` says one is rare.
   */
  private relate(i: number, j: number): { score: number; why: string; tagOnly: boolean; shared: number; rare: boolean } {
    const out = this.refs[i]!.has(j);
    const back = this.refs[j]!.has(i);
    let score = (out ? W_OUT : 0) + (back ? W_IN : 0);
    const reasons: string[] = [];
    if (out && back) reasons.push('mentioned both ways');
    else if (out) reasons.push('mentioned here');
    else if (back) reasons.push('mentions this note');
    const a = this.notes[i]!.tags;
    const b = this.notes[j]!.tags;
    const shared = [...a.keys()].filter((t) => b.has(t)).map((t) => ({ tag: t, df: this.tagNotes.get(t)?.length ?? 2 }));
    if (shared.length) {
      shared.sort((x, y) => x.df - y.df || (x.tag < y.tag ? -1 : 1));
      score += Math.min(W_TAGS_MAX, shared.reduce((s, x) => s + 2 / Math.log2(1 + x.df), 0));
      const shown = shared.slice(0, 2).map((x) => `\`#${a.get(x.tag)}\``);
      reasons.push(`shared tag${shown.length > 1 ? 's' : ''} ${shown.join(', ')}`);
    }
    const c = this.cosine(i, j);
    const similar = c >= this.options.minSimilarity;
    if (similar) {
      score += W_TEXT * c;
      reasons.push('similar words');
    }
    return {
      score: Math.round(score * 1000) / 1000,
      why: reasons.join(', '),
      tagOnly: !out && !back && !similar && shared.length > 0,
      shared: shared.length,
      rare: shared.some((x) => x.df <= this.rareLimit)
    };
  }

  /**
   * Whether j may be one of i's topics. Option A (William, 2026-12-05): related by tags alone, it
   * takes a rare shared tag, or at least two shared tags worth `minScore` together. Any other
   * reason: `minScore`, as before.
   */
  private qualifies(r: { score: number; tagOnly: boolean; shared: number; rare: boolean }): boolean {
    if (r.tagOnly) return r.rare || (r.shared >= 2 && r.score >= this.options.minScore);
    return r.score >= this.options.minScore;
  }

  /** The wikilink to j as written in i, checked to land on j: by name when that is unique, else by its path. */
  private linkTo(i: number, j: number): string | null {
    const target = this.notes[j]!;
    if (!this.index || LINK_BREAKER.test(target.title)) return null;
    const lands = (link: string): boolean => {
      const r = resolveLink(link, this.notes[i]!.path, this.index!);
      return r.kind === 'resolved' && r.path === target.path;
    };
    if ((this.nameCount.get(target.title.toLowerCase()) ?? 0) === 1 && lands(target.title)) return target.title;
    const byPath = target.path.replace(/\.md$/i, '');
    if (!LINK_BREAKER.test(byPath) && lands(byPath)) return byPath;
    return null;
  }

  /* ── plan: one note ── */

  private plan(i: number): NoteLinkPlan {
    const p = this.notes[i]!;
    const imp = this.importance[i]!;
    const empty: NoteLinkPlan = { path: p.path, skipped: p.why, inline: [], block: [], blockAction: 'none', edits: [], declined: 0, cap: imp.cap, importance: imp };
    if (p.text === null || !p.writable || p.why || p.excluded || p.block === 'damaged') {
      if (!empty.skipped) empty.skipped = p.excluded ? 'not linked' : 'not writable';
      return empty;
    }
    const text = p.text;
    const lower = p.path.toLowerCase();
    const gave = this.history.links.get(lower);
    let declined = 0;

    // The cap. A block already there keeps the cap of its last write while the new one is within
    // one of it: a cap that wobbles by one never rewrites a block by itself (its topics changing does).
    const prior = this.history.caps?.get(lower);
    const hold = !!p.block && typeof prior === 'number' && Number.isFinite(prior) && Math.abs(imp.cap - prior) <= 1;
    const cap = hold ? prior! : imp.cap;
    const importance: NoteImportance = { ...imp, held: hold && prior !== imp.cap };

    // The block's topics: every note that qualifies, strongest first, up to the cap.
    const candidates = new Set<number>([...this.refs[i]!, ...this.refsIn[i]!, ...this.similar[i]!.keys()]);
    for (const tag of p.tags.keys()) {
      const group = this.tagNotes.get(tag) ?? [];
      if (group.length <= this.options.maxTagGroup) for (const j of group) candidates.add(j);
    }
    candidates.delete(i);
    const scored: { j: number; score: number; why: string; link: string; tagOnly: boolean }[] = [];
    for (const j of candidates) {
      if (this.notes[j]!.excluded) continue;
      const r = this.relate(i, j);
      if (!this.qualifies(r)) continue;
      const link = this.linkTo(i, j);
      if (!link) continue;
      scored.push({ j, score: r.score, why: r.why, link, tagOnly: r.tagOnly });
    }
    scored.sort((a, b) => b.score - a.score || comparePaths(this.notes[a.j]!.path, this.notes[b.j]!.path));
    const entries: BlockEntry[] = scored.slice(0, cap).map((s) => {
      const title = this.notes[s.j]!.title;
      return { target: this.notes[s.j]!.path, title, link: s.link === title ? `[[${title}]]` : `[[${s.link}|${title}]]`, why: s.why, score: s.score, tagOnly: s.tagOnly };
    });

    // Inline links: of the notes it links or names where a link may go, the N most related; those linked already count.
    const firstLinkable = new Map<number, Mention>();
    for (const m of this.mentions[i]!) if (m.linkable && !firstLinkable.has(m.target)) firstLinkable.set(m.target, m);
    const pool = new Set<number>([...this.linked[i]!, ...firstLinkable.keys()]);
    const ranked = [...pool].filter((j) => !this.notes[j]!.excluded).map((j) => ({ j, score: this.relate(i, j).score }));
    ranked.sort((a, b) => b.score - a.score || comparePaths(this.notes[a.j]!.path, this.notes[b.j]!.path));
    const inline: InlineLink[] = [];
    for (const { j } of ranked.slice(0, this.options.maxInline)) {
      if (this.linked[i]!.has(j)) continue;
      if (gave?.has(this.notes[j]!.path.toLowerCase())) {
        declined++;
        continue;
      }
      const m = firstLinkable.get(j);
      if (!m) continue;
      const link = this.linkTo(i, j);
      if (!link) continue;
      const written = text.slice(m.start, m.end);
      inline.push({
        target: this.notes[j]!.path,
        title: this.notes[j]!.title,
        written,
        link: link === written ? `[[${link}]]` : `[[${link}|${written}]]`,
        at: m.start,
        ...contextAround(text, m.start, m.end)
      });
    }
    inline.sort((a, b) => a.at - b.at);
    const edits: LinkEdit[] = inline.map((l) => ({ start: l.at, end: l.at + l.written.length, text: l.link }));

    // The block: added, replaced where it stands, removed, or left as it is.
    let blockAction: BlockAction = 'none';
    // A damaged block was turned away above, so this is this run's block, or none.
    const existing = p.block;
    if (existing) {
      const rendered = entries.length ? renderBlock(entries, existing.eol) : null;
      if (rendered === null) {
        let from = existing.start;
        while (from > 0 && (text[from - 1] === '\n' || text[from - 1] === '\r')) from--;
        edits.push({ start: from, end: existing.end, text: '' });
        blockAction = 'remove';
      } else if (rendered === text.slice(existing.start, existing.end)) blockAction = 'same';
      else {
        edits.push({ start: existing.start, end: existing.end, text: rendered });
        blockAction = 'replace';
      }
    } else if (entries.length) {
      if (this.history.blocks.has(lower)) declined++;
      else {
        const eol = dominantEol(text);
        const finalEol = /(?:\r\n|\n|\r)$/.exec(text)?.[0] ?? '';
        const endsWithEol = finalEol !== '';
        // A blank line already at the end: the text before its last line ending ends a line too.
        const blankBefore = endsWithEol && /(?:^|\r\n|\n|\r)[ \t]*$/.test(text.slice(0, text.length - finalEol.length)) && text.length > finalEol.length;
        const lead = text.length === 0 ? '' : blankBefore ? '' : endsWithEol ? eol : eol + eol;
        edits.push({ start: text.length, end: text.length, text: lead + renderBlock(entries, eol) + (endsWithEol ? eol : '') });
        blockAction = 'add';
      }
    }
    // A block taken out, or one he deleted and is not given again, lists nothing.
    return { path: p.path, skipped: null, inline, block: blockAction === 'remove' || blockAction === 'none' ? [] : entries, blockAction, edits, declined, cap, importance };
  }
}

/** The words around a mention on its line, about 48 characters each way, cut at a space. */
function contextAround(text: string, start: number, end: number): { before: string; after: string } {
  let lineStart = start;
  while (lineStart > 0 && text[lineStart - 1] !== '\n' && text[lineStart - 1] !== '\r') lineStart--;
  let lineEnd = end;
  while (lineEnd < text.length && text[lineEnd] !== '\n' && text[lineEnd] !== '\r') lineEnd++;
  let before = text.slice(Math.max(lineStart, start - CONTEXT), start);
  if (start - CONTEXT > lineStart && before.includes(' ')) before = before.slice(before.indexOf(' ') + 1);
  let after = text.slice(end, Math.min(lineEnd, end + CONTEXT));
  if (end + CONTEXT < lineEnd && after.includes(' ')) after = after.slice(0, after.lastIndexOf(' '));
  return { before: before.replace(/\s+/g, ' ').trim(), after: after.replace(/\s+/g, ' ').trim() };
}

/** Every note's plan, at once. */
export function planVaultLinks(notes: readonly LinkNoteInput[], attachments: readonly string[] = [], options: Partial<LinkOptions> = {}, history?: LinkHistory, machines: readonly string[] = []): NoteLinkPlan[] {
  return new VaultLinker(notes, attachments, options, history, machines).plans();
}

/* ────────────────────────── the preview's totals ────────────────────────── */

export interface LinkTotals {
  /** Notes looked at, notes that would be written, and notes needing nothing. */
  notes: number;
  toWrite: number;
  unchanged: number;
  inlineLinks: number;
  /** Entries in the blocks of the notes written. */
  blockEntries: number;
  newBlocks: number;
  changedBlocks: number;
  removedBlocks: number;
  /** Links he took out and blocks he deleted that are left out. */
  declined: number;
  /** Notes not written, by why. */
  skipped: Record<string, number>;
  /** Of the notes that will have a block after the run: how many have each cap ("5" to "10"), and how many fill it. */
  caps: Record<string, number>;
  atCap: number;
  /** Entries, in the blocks written, related by shared tags alone. */
  tagOnlyEntries: number;
}

export function summarisePlans(plans: readonly NoteLinkPlan[]): LinkTotals {
  const totals: LinkTotals = { notes: plans.length, toWrite: 0, unchanged: 0, inlineLinks: 0, blockEntries: 0, newBlocks: 0, changedBlocks: 0, removedBlocks: 0, declined: 0, skipped: {}, caps: {}, atCap: 0, tagOnlyEntries: 0 };
  for (const plan of plans) {
    totals.declined += plan.declined;
    if (plan.skipped) {
      totals.skipped[plan.skipped] = (totals.skipped[plan.skipped] ?? 0) + 1;
      continue;
    }
    if (plan.blockAction === 'add' || plan.blockAction === 'replace' || plan.blockAction === 'same') {
      totals.caps[String(plan.cap)] = (totals.caps[String(plan.cap)] ?? 0) + 1;
      if (plan.block.length >= plan.cap) totals.atCap++;
    }
    if (!plan.edits.length) {
      totals.unchanged++;
      continue;
    }
    totals.toWrite++;
    totals.inlineLinks += plan.inline.length;
    if (plan.blockAction === 'add' || plan.blockAction === 'replace') {
      totals.blockEntries += plan.block.length;
      for (const entry of plan.block) if (entry.tagOnly) totals.tagOnlyEntries++;
    }
    if (plan.blockAction === 'add') totals.newBlocks++;
    if (plan.blockAction === 'replace') totals.changedBlocks++;
    if (plan.blockAction === 'remove') totals.removedBlocks++;
  }
  return totals;
}

/* ────────────────────────── on the wire ────────────────────────── */

/** One note of the preview: its new inline links with the words around each, and its block's topics. */
export interface LinkPreviewNote {
  path: string;
  inline: { title: string; written: string; link: string; before: string; after: string }[];
  block: { title: string; why: string }[];
  blockAction: BlockAction;
  /** Its cap of topics, and the visits, last touch and backlinks that give it. */
  cap: number;
  importance: NoteImportance;
}

/** The last run that was applied in this vault, for UNDO LAST RUN. */
export interface LinkRunInfo {
  runId: string;
  appliedAt: string;
  written: number;
  /** Notes put back by an undo, and whether every one has been. */
  restored: number;
  undone: boolean;
  /** OneDrive conflict copies of the notes it wrote, found since. */
  conflicts: string[];
}

export interface VaultLinksPlan {
  runId: string;
  vault: string;
  name: string;
  createdAt: string;
  totals: LinkTotals & { ms: number };
  notes: LinkPreviewNote[];
  lastRun: LinkRunInfo | null;
}

export type VaultLinksPlanResult = { ok: true; plan: VaultLinksPlan } | { ok: false; error: string };

export interface LinkSkip {
  path: string;
  reason: string;
}

export type VaultLinksApplyResult =
  | { ok: true; runId: string; written: number; skipped: LinkSkip[]; conflicts: string[]; cancelled: boolean }
  | { ok: false; error: string };

export type VaultLinksUndoResult =
  | { ok: true; runId: string; restored: number; already: number; left: LinkSkip[]; conflicts: string[]; cancelled: boolean }
  | { ok: false; error: string };

/** The preview of one note's plan, as the console shows it. */
export function previewOf(plan: NoteLinkPlan): LinkPreviewNote {
  return {
    path: plan.path,
    inline: plan.inline.map((l) => ({ title: l.title, written: l.written, link: l.link, before: l.before, after: l.after })),
    block: plan.block.map((e) => ({ title: e.title, why: e.why })),
    blockAction: plan.blockAction,
    cap: plan.cap,
    importance: plan.importance
  };
}

/** A run's id: when it was planned, and six hex digits. Nothing else is accepted as one. */
export const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
