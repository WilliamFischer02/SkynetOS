/**
 * The pronunciation engine (docs/11-JARVIS-VOICE.md § Speech). Pure.
 *
 * William, 2026-12-05: "the voice is clearly accurate to the samples provided but it … mispronounces
 * certain words, so if a pronunciation engine could be integrated that would be excellent." And:
 * "Jarvis mispronounced 'Phantom Suite' … reading them really quickly and out of cadence."
 *
 * F5-TTS reads CHARACTERS (f5_tts 1.1.22, `convert_char_to_pinyin` + `list_str_to_idx`: one vocab
 * entry per character, pinyin only for Chinese, anything unknown becomes a space). It has no
 * phoneme input, so every fix is a respelling in plain letters: "SkynetOS" → "Skynet O S",
 * "4.2" → "four point two", "AE-Phantom_Suite" → "After Effects Phantom Suite". The same rewrite
 * also feeds F5's duration estimate, which is proportional to the text's length in bytes: a name
 * written short ("AE", "OS", "U3") but said long was given too little time and came out rushed.
 *
 * `pronounce(text)` runs ONE left-to-right pass over the line and rewrites what F5 (or Windows'
 * voice) would misread: the user's lexicon first (`%APPDATA%/SkynetOS/voice/lexicon.json`, loaded by
 * services/speech.ts through `parseLexiconText`), then numbers (dates, times, money, units,
 * ordinals, versions, ranges, fractions), links and paths, the built-in lexicon, and finally the
 * word itself (joined-up names, initialisms, ALL CAPS). Every rewrite is recorded as a span, so a
 * position in what was SAID maps back to the line as WRITTEN (`originalOffset`, `mapWordMarks`):
 * the caption keeps showing "U3" while the voice says "U three".
 */

import type { SpeechWord } from './speech.js';

/* ────────────────────────── types ────────────────────────── */

export interface LexiconEntry {
  /** As written in the line: a word, several words, or a token with punctuation ("C#", "e.g."). */
  word: string;
  /** What is said instead, in plain letters. Final: it is not rewritten again. */
  say: string;
  caseSensitive: boolean;
}

export interface CompiledLexicon {
  exact: Map<string, string>;
  folded: Map<string, string>;
  reExact: RegExp | null;
  reFolded: RegExp | null;
  size: number;
}

/** One rewrite: `source[from, to)` was said as `text[spokenFrom, spokenTo)`. */
export interface SpokenSpan {
  from: number;
  to: number;
  spokenFrom: number;
  spokenTo: number;
}

export interface Pronounced {
  /** The line as written. */
  source: string;
  /** The line as it is to be said. */
  text: string;
  /** Every rewrite, in order. Empty when the line is said exactly as written. */
  spans: SpokenSpan[];
}

export interface PronounceOptions {
  /** William's own lexicon. It wins over everything else, built-in words included. */
  lexicon?: CompiledLexicon | null;
}

/** Bounds on `lexicon.json`: a file he edits by hand must never stall or crash speech. */
export const LEXICON_LIMITS = { maxBytes: 256 * 1024, maxEntries: 2000, maxWord: 64, maxSay: 128 } as const;

/* ────────────────────────── number words ────────────────────────── */

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'];

function under100(n: number): string {
  if (n < 20) return ONES[n]!;
  const ones = n % 10;
  return ones ? `${TENS[Math.floor(n / 10)]} ${ONES[ones]}` : TENS[Math.floor(n / 10)]!;
}

function under1000(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (!hundreds) return under100(rest);
  return rest ? `${ONES[hundreds]} hundred and ${under100(rest)}` : `${ONES[hundreds]} hundred`;
}

/** Digit by digit: "007" → "zero zero seven". */
export function digitWords(digits: string): string {
  return [...digits].filter((c) => c >= '0' && c <= '9').map((c) => ONES[Number(c)]).join(' ');
}

/** A whole number, the British way ("three hundred and twelve", "two thousand and twenty six"). */
export function cardinal(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (!Number.isInteger(n)) return decimalWords(String(n));
  if (n < 0) return `minus ${cardinal(-n)}`;
  if (n === 0) return 'zero';
  if (n >= 1e15) return digitWords(String(n));
  const groups: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 1000)) groups.push(x % 1000);
  const words: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]!;
    if (!g) continue;
    let w = under1000(g);
    if (i === 0 && groups.length > 1 && g < 100) w = `and ${w}`;
    words.push(i ? `${w} ${SCALES[i]}` : w);
  }
  return words.join(' ');
}

const ORDINAL_IRREGULAR: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

/** "first", "twenty third", "one hundred and first". */
export function ordinal(n: number): string {
  const words = cardinal(n).split(' ');
  const last = words.pop() ?? '';
  const ord = ORDINAL_IRREGULAR[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return [...words, ord].join(' ');
}

/** A four-digit number read in pairs, as model numbers are: "fifty seventy", "ten eighty". */
export function pairWords(n: number): string {
  if (n < 1000 || n > 9999) return cardinal(n);
  if (n % 1000 === 0) return cardinal(n);
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  if (lo === 0) return `${under100(hi)} hundred`;
  if (lo < 10) return `${under100(hi)} oh ${ONES[lo]}`;
  return `${under100(hi)} ${under100(lo)}`;
}

/** A year: "twenty twenty six", "nineteen oh five", but "two thousand and seven". */
export function yearWords(n: number): string {
  if (n >= 2000 && n <= 2009) return cardinal(n);
  return pairWords(n);
}

/** "4.25" → "four point two five". The whole part as a number, the fraction digit by digit. */
export function decimalWords(raw: string): string {
  const clean = raw.replace(/,/g, '');
  const negative = clean.startsWith('-');
  const [whole = '0', frac = ''] = clean.replace(/^-/, '').split('.');
  const head = integerWords(whole || '0', { noYear: true });
  const said = frac ? `${head} point ${digitWords(frac)}` : head;
  return negative ? `minus ${said}` : said;
}

interface NumberContext {
  /** Never read as a year ("1500 ms" is not "fifteen hundred milliseconds"). */
  noYear?: boolean;
  /** Read a dotted number as a version: "3.10" → "three point ten". */
  version?: boolean;
  /** A four-digit number after an all-capitals name is a model number: "RTX 5070". */
  model?: boolean;
}

function integerWords(digits: string, ctx: NumberContext = {}): string {
  const clean = digits.replace(/,/g, '');
  if (!/^\d+$/.test(clean)) return clean;
  if (clean.length > 1 && clean.startsWith('0')) return digitWords(clean);
  if (clean.length > 15) return digitWords(clean);
  const n = Number(clean);
  if (clean.length === 4 && ctx.model) return pairWords(n);
  if (!ctx.noYear && clean.length === 4 && !digits.includes(',') && n >= 1100 && n <= 2099) return yearWords(n);
  return cardinal(n);
}

/** Any number as written: "1,500", "4.2", "-3", "3.10" after "Python". */
function numberWords(raw: string, ctx: NumberContext = {}): string {
  const negative = raw.startsWith('-');
  const body = negative ? raw.slice(1) : raw;
  let said: string;
  if (body.includes('.')) {
    said = ctx.version ? body.split('.').map((p) => integerWords(p, { noYear: true })).join(' point ') : decimalWords(body);
  } else {
    said = integerWords(body, ctx);
  }
  return negative ? `minus ${said}` : said;
}

/** Digits inside a joined-up token: "U3", "x86", "h264", "RTX5070". */
function alnumDigits(digits: string): string {
  if (digits.length <= 2) return cardinal(Number(digits));
  if (digits.length === 4) return pairWords(Number(digits));
  return digitWords(digits);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_SHORT: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_RE = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)';

function monthIndex(name: string): number {
  const full = MONTHS.findIndex((m) => m.toLowerCase() === name.toLowerCase());
  return full >= 0 ? full : (MONTH_SHORT[name.toLowerCase()] ?? -1);
}

/* ────────────────────────── the lexicon ────────────────────────── */

/**
 * The words this app says, respelled for a character-reading model. Agent and product names,
 * William's repos (board/*.json, C:/dev), and the initialisms that read as words. Guesses where a
 * name is invented: lexicon.json overrides any of them.
 */
const BUILTIN: readonly (readonly [string, string, 'sensitive'?])[] = [
  // The app, its agents and its parts.
  ['SkynetOS', 'Skynet O S'],
  ['JARVIS', 'Jarvis'],
  ['AE', 'After Effects'],
  ['GRAINR', 'Grainer'],
  ['FLAYR', 'Flayer'],
  ['SITW', 'S I T W'],
  ['Goobtropolis', 'goob tropolis'],
  ['goobtab', 'goob tab'],
  // Operating systems and devices.
  ['OS', 'O S'],
  ['iOS', 'eye O S'],
  ['macOS', 'mac O S'],
  ['iPhone', 'eye phone'],
  ['iPad', 'eye pad'],
  ['NVIDIA', 'en vidia'],
  ['CUDA', 'koo da'],
  ['VRAM', 'V ram'],
  ['RAM', 'ram'],
  // Initialisms that would otherwise read as a word, and acronyms said as one.
  ['CI', 'C I'],
  ['ci', 'C I'],
  ['PR', 'P R'],
  ['UI', 'U I'],
  ['UX', 'U X'],
  ['ID', 'I D'],
  ['UUID', 'U U I D'],
  ['NSIS', 'N S I S'],
  ['AI', 'AI'],
  ['API', 'API'],
  ['APIs', 'APIs'],
  ['JSON', 'Jason'],
  ['JSONL', 'Jason L'],
  ['YAML', 'yammel'],
  ['SQL', 'sequel'],
  ['SQLite', 'sequel lite'],
  ['GUI', 'gooey'],
  ['ASCII', 'ask ee'],
  ['WAV', 'wave'],
  ['JPEG', 'jay peg'],
  ['GIF', 'gif'],
  ['OAuth', 'oh auth'],
  ['SaaS', 'sass'],
  ['ok', 'okay'],
  // Tools.
  ['Node.js', 'Node J S'],
  ['PixiJS', 'Pixie J S'],
  ['Pixi', 'Pixie'],
  ['Vitest', 'vee test'],
  ['Vite', 'veet'],
  ['eslint', 'E S lint'],
  ['pty', 'P T Y'],
  ['PyTorch', 'Pie Torch'],
  ['NumPy', 'Num Pie'],
  ['venv', 'V env'],
  ['stdin', 'standard in'],
  ['stdout', 'standard out'],
  ['stderr', 'standard error'],
  ['sudo', 'soo doo'],
  ['regex', 'rej ex'],
  ['async', 'ay sink'],
  ['README', 'read me'],
  ['TODO', 'to do'],
  ['nginx', 'engine X'],
  ['Kubernetes', 'koo ber net ees'],
  ['src', 'source'],
  ['pkg', 'package'],
  ['tmp', 'temp'],
  ['cfg', 'config'],
  ['C#', 'C sharp'],
  ['F#', 'F sharp'],
  ['C++', 'C plus plus'],
  ['.NET', 'dot net'],
  // Abbreviations. "etc" and "approx" leave their full stop where it was: it may end the sentence.
  ['e.g.', 'for example'],
  ['i.e.', 'that is'],
  ['a.m.', 'a.m.'],
  ['p.m.', 'p.m.'],
  ['etc', 'et cetera'],
  ['vs.', 'versus', 'sensitive'],
  ['vs', 'versus', 'sensitive'],
  ['approx', 'approximately'],
  ['w/', 'with'],
  ['w/o', 'without'],
  ['Mr.', 'Mister'],
  ['Mrs.', 'Missus'],
  ['Dr.', 'Doctor'],
  ['U.S.', 'U S'],
  ['U.K.', 'U K']
];

/** The built-in lexicon as word → respelling (William's lexicon.json overrides any of it). */
export const BUILTIN_LEXICON: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(BUILTIN.map(([w, s]) => [w, s])));

/** A short all-capitals key ("OS", "IT", "AE") is an initialism and matches only in capitals. */
function defaultCaseSensitive(word: string): boolean {
  return /^[A-Z]{1,5}$/.test(word);
}

const SAY_OK = /^[\p{L}\p{M}' .,\-]+$/u;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * lexicon.json, already parsed: `{ "words": { "Loci": "low sigh", "nginx": { "say": "engine X",
 * "case": "sensitive" } } }`, or the same object without the `words` wrapper. Bad entries are
 * skipped and named in `errors`; nothing here throws.
 */
export function parseLexicon(raw: unknown): { entries: LexiconEntry[]; errors: string[] } {
  const errors: string[] = [];
  const entries: LexiconEntry[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { entries, errors: ['THE LEXICON MUST BE A JSON OBJECT OF word → respelling'] };
  const o = raw as Record<string, unknown>;
  let words: Record<string, unknown>;
  if ('words' in o) {
    const w = o['words'];
    if (!w || typeof w !== 'object' || Array.isArray(w)) return { entries, errors: ['"words" MUST BE AN OBJECT OF word → respelling'] };
    words = w as Record<string, unknown>;
  } else {
    words = o;
  }
  const short = (s: string): string => (s.length > 24 ? `${s.slice(0, 24)}…` : s);
  for (const [rawKey, value] of Object.entries(words)) {
    if (entries.length >= LEXICON_LIMITS.maxEntries) {
      errors.push(`THE LEXICON HAS MORE THAN ${LEXICON_LIMITS.maxEntries} ENTRIES — THE REST ARE IGNORED`);
      break;
    }
    const key = rawKey.replace(/\s+/g, ' ').trim();
    if (!key) { errors.push('AN ENTRY HAS AN EMPTY WORD'); continue; }
    if (key.length > LEXICON_LIMITS.maxWord || CONTROL.test(key)) { errors.push(`"${short(key)}": THE WORD IS TOO LONG OR HAS CONTROL CHARACTERS`); continue; }
    let say: unknown;
    let caseRule: unknown;
    if (typeof value === 'string') say = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      say = (value as Record<string, unknown>)['say'];
      caseRule = (value as Record<string, unknown>)['case'];
    }
    if (typeof say !== 'string') { errors.push(`"${short(key)}": GIVE A RESPELLING AS TEXT, OR { "say": "…" }`); continue; }
    const said = say.replace(/\s+/g, ' ').trim();
    if (!said || said.length > LEXICON_LIMITS.maxSay || CONTROL.test(say) || !SAY_OK.test(said)) {
      errors.push(`"${short(key)}": A RESPELLING IS UP TO ${LEXICON_LIMITS.maxSay} LETTERS, SPACES, APOSTROPHES, HYPHENS, COMMAS AND FULL STOPS`);
      continue;
    }
    const caseSensitive = caseRule === 'sensitive' ? true : caseRule === 'insensitive' ? false : defaultCaseSensitive(key);
    entries.push({ word: key, say: said, caseSensitive });
  }
  return { entries, errors };
}

/** lexicon.json as text: bounded, BOM-tolerant, never throws. */
export function parseLexiconText(text: string): { entries: LexiconEntry[]; errors: string[] } {
  if (typeof text !== 'string') return { entries: [], errors: ['THE LEXICON IS NOT TEXT'] };
  if (text.length > LEXICON_LIMITS.maxBytes) return { entries: [], errors: [`THE LEXICON IS LARGER THAN ${LEXICON_LIMITS.maxBytes / 1024} KB — NOT READ`] };
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    return { entries: [], errors: [`THE LEXICON IS NOT JSON — ${(err as Error).message}`] };
  }
  return parseLexicon(raw);
}

const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

function alternation(keys: string[], flags: string): RegExp | null {
  if (!keys.length) return null;
  const sorted = [...new Set(keys)].sort((a, b) => b.length - a.length).map(escapeRe);
  // A key ending in a letter or digit must end a word: "OS" never matches the start of "OSes".
  return new RegExp(`(?:${sorted.join('|')})(?:(?<=[^\\p{L}\\p{N}])|(?![\\p{L}\\p{N}]))`, flags);
}

export function compileLexicon(entries: readonly LexiconEntry[]): CompiledLexicon {
  const exact = new Map<string, string>();
  const folded = new Map<string, string>();
  for (const e of entries) {
    if (e.caseSensitive) { if (!exact.has(e.word)) exact.set(e.word, e.say); }
    else {
      const k = e.word.toLowerCase();
      if (!folded.has(k)) folded.set(k, e.say);
    }
  }
  return {
    exact,
    folded,
    reExact: alternation([...exact.keys()], 'uy'),
    reFolded: alternation([...entries.filter((e) => !e.caseSensitive).map((e) => e.word)], 'uyi'),
    size: exact.size + folded.size
  };
}

let builtinCompiled: CompiledLexicon | null = null;
function builtinLexicon(): CompiledLexicon {
  if (!builtinCompiled) {
    builtinCompiled = compileLexicon(BUILTIN.map(([word, say, rule]) => ({ word, say, caseSensitive: rule === 'sensitive' ? true : defaultCaseSensitive(word) })));
  }
  return builtinCompiled;
}

function lexWord(lex: CompiledLexicon | null, w: string): string | null {
  if (!lex) return null;
  return lex.exact.get(w) ?? lex.folded.get(w.toLowerCase()) ?? null;
}

/* ────────────────────────── words ────────────────────────── */

const EXTENSIONS: Record<string, string> = {
  ts: 'T S', tsx: 'T S X', js: 'J S', jsx: 'J S X', mjs: 'M J S', cjs: 'C J S', json: 'Jason', jsonl: 'Jason L',
  md: 'M D', py: 'P Y', txt: 'text', log: 'log', exe: 'E X E', dll: 'D L L', jar: 'jar', zip: 'zip', png: 'P N G',
  jpg: 'jay peg', jpeg: 'jay peg', gif: 'gif', svg: 'S V G', wav: 'wave', mp3: 'M P three', mp4: 'M P four',
  pdf: 'P D F', docx: 'doc X', doc: 'doc', xlsx: 'X L S X', csv: 'C S V', html: 'H T M L', css: 'C S S',
  yml: 'yammel', yaml: 'yammel', toml: 'tom L', ps1: 'P S one', sh: 'S H', bat: 'bat', cmd: 'C M D', db: 'D B',
  sqlite: 'sequel lite', pt: 'P T', ckpt: 'checkpoint', safetensors: 'safe tensors', onnx: 'onyx', cpp: 'C P P',
  hpp: 'H P P', c: 'C', h: 'H', rs: 'R S', cs: 'C S', ini: 'I N I', cfg: 'config', io: 'I O', ai: 'A I', uk: 'U K',
  aiff: 'A I F F', mkv: 'M K V', psd: 'P S D', aep: 'A E P', fbx: 'F B X', glb: 'G L B', gltf: 'G L T F'
};

/** Two- and three-letter words that are words even in capitals ("THE AUDITOR", "LED OK"). */
const SHORT_CAPS_WORDS = new Set([
  'THE', 'AND', 'FOR', 'NEW', 'CAP', 'VIA', 'RUN', 'LOG', 'TOP', 'BUG', 'ONE', 'TWO', 'SIX', 'TEN', 'OFF', 'ALL', 'BIG',
  'RED', 'WEB', 'APP', 'MAP', 'ART', 'BOX', 'KEY', 'DAY', 'WAY', 'NOW', 'OUT', 'END', 'SET', 'GET', 'PUT', 'ADD', 'MIX',
  'FIX', 'OLD', 'HOT', 'ICE', 'SKY', 'SUN', 'MAN', 'MEN', 'CAT', 'DOG', 'OWL', 'ARK', 'AXE', 'OAK', 'MAX', 'YES', 'NOT',
  'BUT', 'ARE', 'WAS', 'HAS', 'HIS', 'HER', 'OUR', 'YOU', 'WHO', 'WHY', 'HOW', 'WHAT', 'SIR', 'LAB', 'JOB', 'TAB', 'PEN',
  'SOCK', 'ROM', 'LAN', 'WAN', 'SIM', 'PIN', 'POD', 'HUB', 'ZOO', 'GYM', 'FAN', 'CAR', 'BUS', 'WAR', 'GOD', 'AGE',
  'ON', 'IN', 'OF', 'TO', 'AT', 'BY', 'OR', 'IS', 'BE', 'DO', 'GO', 'NO', 'SO', 'UP', 'WE', 'MY', 'ME', 'HE', 'AN', 'AS', 'IF'
]);

/** Consonants a spoken English word may begin with; anything else in capitals is spelled ("NSIS"). */
const ONSETS = new Set([
  '', 'B', 'C', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'V', 'W', 'X', 'Y', 'Z',
  'BL', 'BR', 'CH', 'CL', 'CR', 'DR', 'DW', 'FL', 'FR', 'GH', 'GL', 'GN', 'GR', 'KL', 'KN', 'KR', 'PH', 'PL', 'PR',
  'PS', 'SC', 'SCH', 'SCR', 'SH', 'SHR', 'SK', 'SL', 'SM', 'SN', 'SP', 'SPH', 'SPL', 'SPR', 'ST', 'STR', 'SW', 'TH',
  'THR', 'TR', 'TW', 'WH', 'WR'
]);

const INTERJECTIONS = new Set(['hmm', 'hm', 'mm', 'mmm', 'shh', 'sh', 'psst', 'pst', 'tsk', 'brr', 'grr', 'pfft', 'zzz', 'nth']);

const spell = (letters: string): string => [...letters.toUpperCase()].join(' ');
const title = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

function pronounceable(caps: string): boolean {
  if (!/[AEIOU]/.test(caps) && !/.Y/.test(caps)) return false;
  // Y begins a word as a consonant ("YAML") and is a vowel after one ("SKYNET").
  const onset = /^Y?[^AEIOUY]*/.exec(caps)![0];
  return ONSETS.has(onset) && !/[^AEIOUY]{4,}/.test(caps);
}

/** An ALL-CAPS word: a word ("PHANTOM" → "Phantom") or an initialism ("PSU" → "P S U"). */
function capsWord(w: string): string {
  if (w.length <= 3) return SHORT_CAPS_WORDS.has(w) ? title(w) : spell(w);
  return pronounceable(w) ? title(w) : spell(w);
}

const SYMBOL_PIECES: Record<string, string> = { '+': 'plus', '++': 'plus plus', '&': 'and', '@': 'at', '=': 'equals', '—': '—', '–': '—', '#': 'sharp', '%': 'percent' };

interface WordContext {
  user: CompiledLexicon | null;
  builtin: CompiledLexicon;
}

/** One token, with no spaces in it, as it is to be said. Recursive over its parts. */
function speakWord(w: string, ctx: WordContext, depth = 0): string {
  if (!w || depth > 8) return w;
  const known = lexWord(ctx.user, w) ?? lexWord(ctx.builtin, w);
  if (known !== null) return known;
  const again = (part: string): string => speakWord(part, ctx, depth + 1);
  // Possessive: "SkynetOS's" → "Skynet O S's".
  const poss = /^(.+?)(['’]s)$/u.exec(w);
  if (poss) {
    const base = again(poss[1]!);
    return base === poss[1] ? w : `${base}'s`;
  }
  // A plural initialism: "PRs" → "P R's".
  const plural = /^(\p{Lu}{2,5})s$/u.exec(w);
  if (plural) {
    const base = again(plural[1]!);
    if (base !== plural[1]) return `${base}'s`;
  }
  // Separators: a path's slashes, a name's underscores and hyphens, a file's dots.
  if (/[\\/]/.test(w) && w.length > 1) return w.split(/[\\/]+/).filter(Boolean).map(again).join(' ');
  if (w.includes('_')) return w.split('_').filter(Boolean).map(again).join(' ');
  if (/^[^-].*-.*[^-]$/.test(w)) {
    const parts = w.split('-');
    const said = parts.map(again);
    return said.some((s, k) => s !== parts[k]) ? said.filter(Boolean).join(' ') : w;
  }
  if (/^\d+(?:\.\d+)?$/.test(w)) return numberWords(w);
  if (/(?:^|[\p{L}\p{N}])\.[\p{L}\p{N}]/u.test(w)) return dotted(w, ctx, depth);
  // Joined-up words and digits: "TruthQuestRetro", "MCCamOp", "Just1Nudge", "U3", "x86".
  if (/\p{Ll}\p{Lu}|\p{Lu}\p{Lu}\p{Ll}|\p{L}\p{N}|\p{N}\p{L}|[^\p{L}\p{N}'’]/u.test(w)) {
    const pieces = w.match(/\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lu}+|\p{N}+|[^\p{L}\p{N}]+/gu) ?? [w];
    if (pieces.length > 1) {
      return pieces
        .map((p) => (/^\p{N}+$/u.test(p) ? alnumDigits(p) : /^[\p{L}]/u.test(p) ? again(p) : (SYMBOL_PIECES[p] ?? '')))
        .filter(Boolean)
        .join(' ');
    }
  }
  if (/^\p{Lu}{2,}$/u.test(w)) return capsWord(w);
  if (/^[bcdfghjklmnpqrstvwxz]{2,5}$/.test(w) && !INTERJECTIONS.has(w)) return spell(w);
  return w;
}

/** "board.schema.json" → "board dot schema dot Jason"; ".env" → "dot env". */
function dotted(w: string, ctx: WordContext, depth: number): string {
  const lead = w.startsWith('.');
  const parts = w.split('.').filter(Boolean);
  if (!parts.length) return w;
  const said = parts.map((p, k) => {
    const ext = k === parts.length - 1 && (parts.length > 1 || lead) ? EXTENSIONS[p.toLowerCase()] : undefined;
    return ext ?? speakWord(p, ctx, depth + 1);
  });
  return `${lead ? 'dot ' : ''}${said.join(' dot ')}`;
}

/* ────────────────────────── the scanner's rules ────────────────────────── */

interface ScanContext extends WordContext {
  /** The token before this one, as written. */
  prev: string;
}

interface Hit {
  length: number;
  say: string;
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const WORD_END = String.raw`(?![\p{L}\p{N}])`;
const TRAIL = /[.,;:!?)\]}"'”’…]/;

/** Words after which "N.N" is a version ("Python 3.10" is "three point ten"). */
const VERSIONED = new Set(['python', 'node', 'electron', 'windows', 'cuda', 'version', 'ios', 'android', 'macos', 'ubuntu', 'chrome', 'firefox', 'java', 'haiku', 'opus', 'sonnet', 'claude', 'gpt', 'f5', 'tts', 'release', 'build', 'typescript', 'vite', 'vitest', 'torch', 'pytorch', 'numpy', 'minecraft', 'forge', 'fabric', 'unity', 'unreal', 'blender', 'photoshop', 'premiere', 'effects', 'obs', 'git', 'npm', 'pwsh', 'powershell', 'f5-tts']);

const UNITS: Record<string, readonly [string, string, boolean?]> = {
  ms: ['millisecond', 'milliseconds'], s: ['second', 'seconds'], sec: ['second', 'seconds'], secs: ['second', 'seconds'],
  min: ['minute', 'minutes'], mins: ['minute', 'minutes'], h: ['hour', 'hours'], hr: ['hour', 'hours'], hrs: ['hour', 'hours'],
  d: ['day', 'days', true],
  KB: ['kilobyte', 'kilobytes'], kB: ['kilobyte', 'kilobytes'], MB: ['megabyte', 'megabytes'], GB: ['gigabyte', 'gigabytes'],
  TB: ['terabyte', 'terabytes'], KiB: ['kilobyte', 'kilobytes'], MiB: ['megabyte', 'megabytes'], GiB: ['gigabyte', 'gigabytes'],
  TiB: ['terabyte', 'terabytes'],
  Kbps: ['kilobit per second', 'kilobits per second'], kbps: ['kilobit per second', 'kilobits per second'],
  Mbps: ['megabit per second', 'megabits per second'], Gbps: ['gigabit per second', 'gigabits per second'],
  Hz: ['hertz', 'hertz'], kHz: ['kilohertz', 'kilohertz'], MHz: ['megahertz', 'megahertz'], GHz: ['gigahertz', 'gigahertz'],
  px: ['pixel', 'pixels'], fps: ['frame per second', 'frames per second'], FPS: ['frame per second', 'frames per second'],
  W: ['watt', 'watts', true], kW: ['kilowatt', 'kilowatts'], V: ['volt', 'volts', true], mAh: ['milliamp hour', 'milliamp hours'],
  '°C': ['degree Celsius', 'degrees Celsius'], '°F': ['degree Fahrenheit', 'degrees Fahrenheit'], '°': ['degree', 'degrees'],
  km: ['kilometre', 'kilometres'], cm: ['centimetre', 'centimetres'], mm: ['millimetre', 'millimetres'], kg: ['kilogram', 'kilograms'],
  'km/h': ['kilometre per hour', 'kilometres per hour'], mph: ['mile per hour', 'miles per hour'],
  k: ['thousand', 'thousand', true], M: ['million', 'million', true], B: ['billion', 'billion', true], bn: ['billion', 'billion'],
  x: ['times', 'times', true], '×': ['times', 'times', true]
};
const UNIT_RE = Object.keys(UNITS).sort((a, b) => b.length - a.length).map(escapeRe).join('|');

const CURRENCY: Record<string, readonly [string, string, string, string]> = {
  $: ['dollar', 'dollars', 'cent', 'cents'],
  '£': ['pound', 'pounds', 'penny', 'pence'],
  '€': ['euro', 'euros', 'cent', 'cents']
};
const SCALE_WORDS: Record<string, string> = { k: 'thousand', K: 'thousand', thousand: 'thousand', m: 'million', M: 'million', mn: 'million', million: 'million', b: 'billion', B: 'billion', bn: 'billion', billion: 'billion' };

const FRACTIONS: Record<number, readonly [string, string]> = { 2: ['half', 'halves'], 3: ['third', 'thirds'], 4: ['quarter', 'quarters'] };

type Rule = { re: RegExp; say: (m: RegExpExecArray, ctx: ScanContext) => string | null };
const rule = (source: string, say: Rule['say']): Rule => ({ re: new RegExp(source, 'uy'), say });

const isOne = (raw: string): boolean => /^1(?:\.0+)?$/.test(raw);
const timeOfDay = (ap: string | undefined): string => (ap ? (ap.toLowerCase() === 'a' ? ' a.m.' : ' p.m.') : '');

function clockWords(h: number, m: number, ap: string | undefined): string {
  if (m === 0) {
    if (ap) return `${cardinal(h)}${timeOfDay(ap)}`;
    return h <= 12 ? `${cardinal(h)} o'clock` : `${cardinal(h)} hundred`;
  }
  const mins = m < 10 ? `oh ${ONES[m]}` : under100(m);
  return `${cardinal(h)} ${mins}${timeOfDay(ap)}`;
}

/** Rules tried where a token begins with a digit or a sign: the most specific first. */
const NUMBER_RULES: Rule[] = [
  // An ISO date: 2026-12-05.
  rule(String.raw`(\d{4})-(\d{2})-(\d{2})(?!\d)`, (m) => {
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `the ${ordinal(d)} of ${MONTHS[mo - 1]} ${yearWords(y)}`;
  }),
  // A date with slashes, month first: 12/05/2026.
  rule(String.raw`(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})(?![\d/])`, (m) => {
    const mo = Number(m[1]); const d = Number(m[2]); let y = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    if (m[3]!.length === 2) y += 2000;
    return `${MONTHS[mo - 1]} ${ordinal(d)}, ${yearWords(y)}`;
  }),
  // A time, a duration in hours, minutes and seconds.
  rule(String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s?([AaPp])\.?\s?[Mm]\.?(?![\p{L}]))?(?!\d)`, (m) => {
    const a = Number(m[1]); const b = Number(m[2]);
    if (b > 59) return null;
    if (m[3] !== undefined) {
      const c = Number(m[3]);
      if (c > 59) return null;
      const parts = [a ? `${cardinal(a)} ${a === 1 ? 'hour' : 'hours'}` : '', b ? `${cardinal(b)} ${b === 1 ? 'minute' : 'minutes'}` : '', `${cardinal(c)} ${c === 1 ? 'second' : 'seconds'}`];
      return parts.filter(Boolean).join(' ');
    }
    if (a > 23) return `${cardinal(a)} minutes ${cardinal(b)} seconds`;
    return clockWords(a, b, m[4]);
  }),
  // An hour with a.m. or p.m.: 9am, 6 p.m.
  rule(String.raw`(\d{1,2})\s?([AaPp])\.?\s?[Mm]\.?(?![\p{L}])`, (m) => {
    const h = Number(m[1]);
    return h >= 1 && h <= 12 ? `${cardinal(h)}${timeOfDay(m[2])}` : null;
  }),
  // An IP address, with its port.
  rule(String.raw`(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?(?![\d.])`, (m) => {
    const octets = [m[1], m[2], m[3], m[4]] as string[];
    if (octets.some((o) => Number(o) > 255)) return null;
    return octets.map(digitWords).join(' dot ') + (m[5] ? ` port ${cardinal(Number(m[5]))}` : '');
  }),
  // A version with two dots or more: 1.2.3.
  rule(String.raw`(\d+(?:\.\d+){2,})(?![\d.]|\p{L})`, (m) => m[1]!.split('.').map((p) => integerWords(p, { noYear: true })).join(' point ')),
  // A decade: the 1990s; the 90's, the 90s (two digits only after "the" or with an apostrophe:
  // "the build took 30s" is thirty seconds).
  rule(String.raw`(\d{2}|\d{4})(['’]?)s${WORD_END}`, (m, ctx) => {
    const n = Number(m[1]);
    if (n % 10 !== 0) return null;
    let words: string | null = null;
    if (m[1]!.length === 4 && n >= 1100 && n <= 2090) words = yearWords(n);
    else if (m[1]!.length === 2 && n >= 20 && (m[2] || /^(?:the|early|late|mid)$/i.test(ctx.prev))) words = under100(n);
    if (!words) return null;
    return words.replace(/y$/, 'ies').replace(/(ten|hundred|thousand)$/, '$1s');
  }),
  // Dimensions: 1920x1080.
  rule(String.raw`(\d+)\s?[x×]\s?(\d+)${WORD_END}`, (m) => {
    const side = (raw: string): string => (raw.length === 4 ? pairWords(Number(raw)) : integerWords(raw, { noYear: true }));
    return `${side(m[1]!)} by ${side(m[2]!)}`;
  }),
  // A number (or a range of them) with a unit: 250 ms, 3.5 GB, 5-10 ms, 5k, 2x.
  rule(String.raw`(-?)(${NUM})(?:\s?[-–]\s?(${NUM}))?(\s?)(${UNIT_RE})${WORD_END}`, (m) => {
    const unit = UNITS[m[5]!];
    if (!unit) return null;
    const [one, many, attachedOnly] = unit;
    if (attachedOnly && m[4]) return null;
    const first = numberWords(`${m[1]}${m[2]}`, { noYear: true });
    const value = m[3] ? `${first} to ${numberWords(m[3], { noYear: true })}` : first;
    return `${value} ${!m[3] && !m[1] && isOne(m[2]!) ? one : many}`;
  }),
  // A percentage.
  rule(String.raw`(-?)(${NUM})\s?%`, (m) => `${numberWords(`${m[1]}${m[2]}`, { noYear: true })} percent`),
  // A day and a month: 5 December, 5th December 2026.
  rule(String.raw`(\d{1,2})(?:st|nd|rd|th)?\s${MONTH_RE}\.?(?![\p{L}])(?:,?\s(\d{4})(?!\d))?`, (m) => {
    const d = Number(m[1]); const mo = monthIndex(m[2]!);
    if (d < 1 || d > 31 || mo < 0) return null;
    return `the ${ordinal(d)} of ${MONTHS[mo]}${m[3] ? ` ${yearWords(Number(m[3]))}` : ''}`;
  }),
  // An ordinal: 23rd.
  rule(String.raw`(\d+)(?:st|nd|rd|th)${WORD_END}`, (m) => (m[1]!.length <= 7 ? ordinal(Number(m[1])) : null)),
  // A range: 5-10, 2024-2026.
  rule(String.raw`(${NUM})\s?[-–]\s?(${NUM})${WORD_END}`, (m) => `${numberWords(m[1]!)} to ${numberWords(m[2]!)}`),
  // A fraction: 3/4, 3/40.
  rule(String.raw`(\d+)/(\d+)(?![\d/])`, (m) => {
    const a = Number(m[1]); const b = Number(m[2]);
    if (!b) return null;
    if (a >= 1 && a < b && b <= 10) {
      const [sing, plural] = FRACTIONS[b] ?? [ordinal(b), `${ordinal(b)}s`];
      return `${cardinal(a)} ${a === 1 ? sing : plural}`;
    }
    return `${cardinal(a)} out of ${cardinal(b)}`;
  }),
  // A number written against capitals: 3D, 2FA.
  rule(String.raw`(\d+)(\p{Lu}{1,3})${WORD_END}`, (m) => `${integerWords(m[1]!, { noYear: true })} ${spell(m[2]!)}`),
  // "#5".
  rule(String.raw`#(\d+)${WORD_END}`, (m) => `number ${cardinal(Number(m[1]))}`),
  // Money: $5.50, £20, $1.2M.
  rule(String.raw`([$£€])\s?(${NUM})(?:\s?(k|K|M|mn|bn|B|million|billion|thousand)(?![\p{L}]))?`, (m) => {
    const cur = CURRENCY[m[1]!]!;
    const amount = m[2]!.replace(/,/g, '');
    if (m[3]) return `${numberWords(amount, { noYear: true })} ${SCALE_WORDS[m[3]]} ${cur[1]}`;
    const [whole = '0', frac] = amount.split('.');
    const units = Number(whole);
    if (frac !== undefined && frac.length === 2) {
      const cents = Number(frac);
      if (units === 0) return `${cardinal(cents)} ${cents === 1 ? cur[2] : cur[3]}`;
      return `${cardinal(units)} ${units === 1 ? cur[0] : cur[1]}${cents ? ` ${cardinal(cents)}` : ''}`;
    }
    if (frac !== undefined) return `${decimalWords(amount)} ${cur[1]}`;
    return `${cardinal(units)} ${units === 1 ? cur[0] : cur[1]}`;
  }),
  // A plain number, a decimal or a negative: the last resort, and only where the token ends.
  rule(String.raw`(-?(?:${NUM}))(?![\p{L}\p{N}_]|[.,]\d|[-–]\p{L})`, (m, ctx) => {
    const prev = ctx.prev.replace(/[^\p{L}\p{N}-]/gu, '');
    return numberWords(m[1]!, { version: VERSIONED.has(prev.toLowerCase()), model: /^\p{Lu}{2,5}$/u.test(prev) });
  })
];

/** The host of a link, said with its dots: "github dot com". */
function hostWords(host: string, ctx: WordContext): string {
  return dotted(host.replace(/^www\./i, '').replace(/:\d+$/, ''), ctx, 0);
}

const stripTrail = (s: string): string => {
  let end = s.length;
  while (end > 1 && TRAIL.test(s[end - 1]!)) end--;
  return s.slice(0, end);
};

/** The last part of a path that names something: its file, or its folder. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** Rules where a token begins with a letter (or a path's own punctuation). */
const WORD_RULES: Rule[] = [
  // A link: its host is enough to say.
  rule(String.raw`https?:\/\/[^\s]+`, (m, ctx) => {
    const url = stripTrail(m[0]);
    m[0] = url;
    const host = /^https?:\/\/([^/?#\s]+)/i.exec(url)?.[1];
    return host ? hostWords(host, ctx) : null;
  }),
  rule(String.raw`www\.[^\s]+`, (m, ctx) => {
    const url = stripTrail(m[0]);
    m[0] = url;
    return hostWords(url.split(/[/?#]/)[0]!, ctx);
  }),
  // An email address.
  rule(String.raw`[\p{L}\p{N}._+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`, (m, ctx) => {
    const addr = stripTrail(m[0]);
    m[0] = addr;
    const [user, host] = addr.split('@') as [string, string];
    return `${speakWord(user, ctx)} at ${hostWords(host, ctx)}`;
  }),
  // A Windows path: C:/dev/SkynetOS/src/main/services/speech.ts → its file name.
  rule(String.raw`[A-Za-z]:[\\/][^\s]*`, (m, ctx) => {
    const path = stripTrail(m[0]);
    m[0] = path;
    const base = baseName(path.slice(2));
    return base ? speakWord(base, ctx) : null;
  }),
  // Any other path: /dev/null, ~/x, ./a/b, docs/11-JARVIS-VOICE.md. Not "and/or", not "src/main".
  rule(String.raw`(?:~|\.{1,2})?[\\/]?[\p{L}\p{N}._-]+(?:[\\/][\p{L}\p{N}._-]+)+[\\/]?`, (m, ctx) => {
    const path = stripTrail(m[0]);
    const seps = (path.match(/[\\/]/g) ?? []).length;
    const base = baseName(path);
    const rooted = /^(?:~|\.{1,2})?[\\/]/.test(path);
    if (!base || !(rooted || seps >= 2 || /\.[A-Za-z0-9]{1,11}$/.test(base))) return null;
    m[0] = path;
    return speakWord(base, ctx);
  }),
  // "No. 5".
  rule(String.raw`No\.\s?(\d+)${WORD_END}`, (m) => `number ${cardinal(Number(m[1]))}`),
  // A version: v1.2.3, v2.
  rule(String.raw`[vV](\d+(?:\.\d+)*)${WORD_END}`, (m) => `version ${m[1]!.split('.').map((p) => integerWords(p, { noYear: true })).join(' point ')}`),
  // A month and a day: December 5, Dec 5th, 2026.
  rule(String.raw`${MONTH_RE}\.?\s(\d{1,2})(?:st|nd|rd|th)?(?![\d\p{L}])(?:,?\s(\d{4})(?!\d))?`, (m) => {
    const mo = monthIndex(m[1]!); const d = Number(m[2]);
    if (mo < 0 || d < 1 || d > 31) return null;
    return `${MONTHS[mo]} ${ordinal(d)}${m[3] ? `, ${yearWords(Number(m[3]))}` : ''}`;
  })
];

function tryRules(rules: readonly Rule[], text: string, i: number, ctx: ScanContext): Hit | null {
  for (const r of rules) {
    r.re.lastIndex = i;
    const m = r.re.exec(text);
    if (!m || !m[0]) continue;
    const say = r.say(m, ctx);
    if (say === null) continue;
    return { length: m[0].length, say };
  }
  return null;
}

/**
 * The lexicon at a token's start. A match must end the token (or leave only closing punctuation
 * or a possessive): "JARVIS" inside "JARVIS-PRIME" is left for the word's own parts.
 */
function lexAt(lex: CompiledLexicon | null, text: string, i: number, coreEnd: number, runEnd: number): Hit | null {
  if (!lex) return null;
  const ends = (match: string): boolean => {
    const end = i + match.length;
    if (end === coreEnd) return true;
    // The key took the token's closing punctuation with it ("e.g.").
    if (end > coreEnd && end <= runEnd) return true;
    // Only a possessive may follow inside the token ("SkynetOS's").
    if (end < coreEnd) return /^['’]s$/u.test(text.slice(end, coreEnd));
    // Past the first word: a key of several words, which must end where a word ends.
    return /\s/.test(match) && (end === text.length || /[\s.,;:!?)\]}"'”’…]/.test(text[end]!));
  };
  let best: Hit | null = null;
  const consider = (re: RegExp | null, lookup: (s: string) => string | undefined): void => {
    if (!re) return;
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m || !m[0] || !ends(m[0])) return;
    const say = lookup(m[0]);
    if (say === undefined) return;
    if (!best || m[0].length > best.length) best = { length: m[0].length, say };
  };
  consider(lex.reExact, (s) => lex.exact.get(s));
  consider(lex.reFolded, (s) => lex.folded.get(s.toLowerCase()));
  return best;
}

/** Symbols said as words, or not at all. */
function symbolAt(text: string, i: number): Hit | null {
  const two = text.slice(i, i + 2);
  if (two === '->' || two === '=>') return { length: 2, say: 'to' };
  if (two === '<-') return { length: 2, say: 'from' };
  if (two === '--') return { length: 2, say: '—' };
  if (two === '==') return { length: 2, say: 'equals' };
  const c = text[i]!;
  const spaced = /\s/.test(text[i - 1] ?? ' ') && /\s/.test(text[i + 1] ?? ' ');
  switch (c) {
    case '&': return { length: 1, say: 'and' };
    case '+': return { length: 1, say: 'plus' };
    case '=': return { length: 1, say: 'equals' };
    case '@': return { length: 1, say: 'at' };
    case '%': return { length: 1, say: 'percent' };
    case '≈': return { length: 1, say: 'about' };
    case '~': return { length: 1, say: /^\s?\d/.test(text.slice(i + 1, i + 3)) ? 'about' : '' };
    case '→': case '⇒': return { length: 1, say: 'to' };
    case '←': return { length: 1, say: 'from' };
    case '×': return { length: 1, say: 'by' };
    case '°': return { length: 1, say: 'degrees' };
    case '§': return { length: 1, say: 'section' };
    case '≤': return { length: 1, say: 'at most' };
    case '≥': return { length: 1, say: 'at least' };
    case '<': return spaced ? { length: 1, say: 'less than' } : null;
    case '>': return spaced ? { length: 1, say: 'more than' } : null;
    case '•': case '|': return { length: 1, say: ',' };
    case '_': case '\\': case '/': return { length: 1, say: ' ' };
    case '*': case '^': case '`': case '[': case ']': case '{': case '}': case '#': return { length: 1, say: '' };
    default: return null;
  }
}

/* ────────────────────────── the pass ────────────────────────── */

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);

class Writer {
  private parts: string[] = [];
  private len = 0;
  private last = '';
  readonly spans: SpokenSpan[] = [];

  constructor(private readonly source: string) {}

  copy(from: number, to: number): void {
    this.append(this.source.slice(from, to));
  }

  put(from: number, to: number, said: string): void {
    const written = this.source.slice(from, to);
    if (said === written) { this.copy(from, to); return; }
    let s = said;
    // A word put against a word gets a space; a space put after a space does not.
    if (s && /^[\p{L}\p{N}]/u.test(s) && isWordChar(this.last)) s = ` ${s}`;
    if (s && /[\p{L}\p{N}.]$/u.test(s) && isWordChar(this.source[to])) s = `${s} `;
    if (s === ' ' && (this.last === ' ' || this.last === '' || /\s/.test(this.source[to] ?? ''))) s = '';
    this.spans.push({ from, to, spokenFrom: this.len, spokenTo: this.len + s.length });
    this.append(s);
  }

  private append(s: string): void {
    if (!s) return;
    this.parts.push(s);
    this.len += s.length;
    this.last = s[s.length - 1]!;
  }

  lastChar(): string { return this.last; }
  text(): string { return this.parts.join(''); }
}

/**
 * The line as it is to be said, and where each rewrite came from. Never throws; an empty or
 * non-text line comes back empty.
 */
export function pronounce(input: string, opts: PronounceOptions = {}): Pronounced {
  const source = typeof input === 'string' ? input : '';
  const user = opts.lexicon ?? null;
  const builtin = builtinLexicon();
  const out = new Writer(source);
  let prev = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) { out.copy(i, i + 1); i++; continue; }
    if (i === 0 || !isWordChar(source[i - 1])) {
      let runEnd = i;
      while (runEnd < source.length && !/\s/.test(source[runEnd]!)) runEnd++;
      let coreEnd = runEnd;
      while (coreEnd > i + 1 && TRAIL.test(source[coreEnd - 1]!)) coreEnd--;
      const ctx: ScanContext = { prev, user, builtin };
      const hit =
        lexAt(user, source, i, coreEnd, runEnd) ??
        (/[\d$£€#-]/.test(ch) ? tryRules(NUMBER_RULES, source, i, ctx) : null) ??
        (isWordChar(ch) || /[~./\\]/.test(ch) ? tryRules(WORD_RULES, source, i, ctx) : null) ??
        lexAt(builtin, source, i, coreEnd, runEnd);
      if (hit) {
        out.put(i, i + hit.length, hit.say);
        prev = source.slice(i, i + hit.length);
        i += hit.length;
        continue;
      }
      if (isWordChar(ch) && coreEnd > i) {
        const w = source.slice(i, coreEnd);
        out.put(i, coreEnd, speakWord(w, ctx));
        prev = w;
        i = coreEnd;
        continue;
      }
    }
    const sym = symbolAt(source, i);
    if (sym) {
      let len = sym.length;
      // A symbol said as nothing between two spaces takes one of them with it.
      if (!sym.say.trim() && out.lastChar() === ' ' && /\s/.test(source[i + len] ?? '')) len++;
      out.put(i, i + len, sym.say.trim() ? sym.say : sym.say === ' ' && out.lastChar() !== ' ' ? ' ' : '');
      i += len;
      continue;
    }
    out.copy(i, i + 1);
    i++;
  }
  return { source, text: out.text(), spans: out.spans };
}

/* ────────────────────────── back to the written line ────────────────────────── */

/** Where a position in the spoken text falls in the written line. Inside a rewrite: its start. */
export function originalOffset(p: Pronounced, spokenPos: number): number {
  let shift = 0;
  for (const s of p.spans) {
    if (spokenPos < s.spokenFrom) break;
    if (spokenPos < s.spokenTo || (s.spokenFrom === s.spokenTo && spokenPos === s.spokenFrom)) return s.from;
    shift = s.spokenTo - s.to;
  }
  return Math.max(0, Math.min(p.source.length, spokenPos - shift));
}

/**
 * Word onsets estimated (or reported) on the SPOKEN text, as onsets of the WRITTEN line's words,
 * which is what the caption shows. A written word said as several ("U3" → "U three") keeps its
 * first onset.
 */
export function mapWordMarks(p: Pronounced, marks: readonly SpeechWord[]): SpeechWord[] {
  const words = [...p.source.matchAll(/\S+/g)].map((m) => ({ position: m.index ?? 0, length: m[0].length }));
  const out: SpeechWord[] = [];
  const seen = new Set<number>();
  for (const mark of marks) {
    const o = originalOffset(p, mark.position);
    const w = words.find((x) => o >= x.position && o < x.position + x.length) ?? words.find((x) => x.position >= o);
    if (!w || seen.has(w.position)) continue;
    seen.add(w.position);
    out.push({ at: mark.at, position: w.position, length: w.length });
  }
  return out;
}
