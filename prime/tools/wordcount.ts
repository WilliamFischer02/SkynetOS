import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * Word count for the StoryOS manuscripts, the way `codex/journal/wordcount.md` counts them.
 *
 * `npm run wordcount` reads `board/storyos/room.board.json`: every `file.document` node and every
 * `file.document` phantom, `%USERPROFILE%` expanded. `npm run wordcount -- <file.docx> ...` counts
 * the files named instead. Prints one markdown row per file. Reads only; starts no Word process;
 * no dependency beyond node:zlib.
 *
 * THE METHOD (pinned 2026-11-01, after the 2026-10-25 run's figures could not be reproduced
 * because its script was not kept):
 *   1. `word/document.xml` is inflated out of the .docx (a .docx is a zip; the central directory
 *      is walked by hand, deflate entries go through inflateRawSync, stored entries are copied).
 *   2. Tracked deletions (`<w:del>…</w:del>`) are dropped whole.
 *   3. Paragraph openers and closers, tabs, breaks and carriage returns (`<w:p>`, `</w:p>`,
 *      `<w:tab/>`, `<w:br/>`, `<w:cr/>`) become one space each.
 *   4. The text of every `<w:t>` run is concatenated with NOTHING between runs, because Word
 *      splits one word across runs whenever formatting or spell-check state changes mid-word.
 *   5. XML entities are decoded and the result is split on whitespace. Anything non-empty is a word.
 * Headers, footers, footnotes and endnotes are not counted. Word's own stored figure
 * (`docProps/app.xml` `<Words>`) is printed beside it for reference only: Word refreshes it on
 * some saves and not others. `dcterms:modified` and `cp:revision` from `docProps/core.xml` say
 * whether the file was saved since last week even when the count did not move.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function zipEntries(buf: Buffer): Map<string, ZipEntry> {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip: no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central directory entry at ${p}`);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    entries.set(name, { name, method, compressedSize, localHeaderOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function zipRead(buf: Buffer, entry: ZipEntry): Buffer {
  const p = entry.localHeaderOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`bad local header for ${entry.name}`);
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip method ${entry.method} for ${entry.name}`);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export interface DocxCount {
  words: number;
  paragraphs: number;
  wordsFigure: number | null;
  modified: string | null;
  revision: number | null;
}

export function countDocx(file: string): DocxCount {
  const buf = readFileSync(file);
  const entries = zipEntries(buf);
  const doc = entries.get('word/document.xml');
  if (!doc) throw new Error('no word/document.xml: not a .docx');
  let xml = zipRead(buf, doc).toString('utf8');
  const paragraphs = (xml.match(/<w:p[ >]/g) ?? []).length;
  xml = xml.replace(/<w:del\b[\s\S]*?<\/w:del>/g, ' ');
  xml = xml.replace(/<w:(?:p|tab|br|cr)\b[^>]*\/?>/g, ' ').replace(/<\/w:p>/g, ' ');
  const runs: string[] = [];
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) runs.push(m[1] ?? '');
  const words = decodeEntities(runs.join('')).split(/\s+/).filter(Boolean).length;

  const read = (name: string): string => {
    const e = entries.get(name);
    return e ? zipRead(buf, e).toString('utf8') : '';
  };
  const app = read('docProps/app.xml');
  const core = read('docProps/core.xml');
  const wf = /<Words>(\d+)<\/Words>/.exec(app);
  const mod = /<dcterms:modified[^>]*>([^<]*)<\/dcterms:modified>/.exec(core);
  const rev = /<cp:revision>(\d+)<\/cp:revision>/.exec(core);
  return {
    words,
    paragraphs,
    wordsFigure: wf ? Number(wf[1]) : null,
    modified: mod?.[1] ?? null,
    revision: rev ? Number(rev[1]) : null,
  };
}

function expandPath(p: string): string {
  return p.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name: string) => process.env[name] ?? whole);
}

interface Target {
  label: string;
  path: string;
}

function boardTargets(): Target[] {
  const file = join(process.cwd(), 'board', 'storyos', 'room.board.json');
  if (!existsSync(file)) {
    console.log('NO board/storyos/room.board.json HERE — RUN FROM THE SKYNETOS REPO ROOT, OR NAME FILES');
    process.exitCode = 1;
    return [];
  }
  const board = JSON.parse(readFileSync(file, 'utf8')) as {
    nodes?: Array<{ id: string; designator?: string; kind: string; name: string; path?: string }>;
    phantoms?: Array<{ id: string; kind: string; name: string; fields?: { path?: string } }>;
  };
  const out: Target[] = [];
  for (const n of board.nodes ?? []) {
    if (n.kind === 'file.document' && n.path) out.push({ label: `${n.designator ?? n.id} ${n.name}`, path: n.path });
  }
  for (const ph of board.phantoms ?? []) {
    if (ph.kind === 'file.document' && ph.fields?.path) out.push({ label: `phantom ${ph.id}`, path: ph.fields.path });
  }
  return out;
}

const fmt = (n: number): string => n.toLocaleString('en-US');

function main(): void {
  const args = process.argv.slice(2);
  const targets: Target[] = args.length ? args.map((a) => ({ label: a.split(/[\\/]/).pop() ?? a, path: a })) : boardTargets();
  if (!targets.length) return;
  console.log('| Target | Path | Words | Word’s figure | Paragraphs | dcterms:modified | Revision | File mtime |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const t of targets) {
    const path = expandPath(t.path);
    if (!existsSync(path)) {
      console.log(`| ${t.label} | \`${t.path}\` | does not exist | — | — | — | — | — |`);
      continue;
    }
    if (!/\.docx$/i.test(path)) {
      const st = statSync(path);
      const text = readFileSync(path, 'utf8');
      const words = text.split(/\s+/).filter(Boolean).length;
      console.log(`| ${t.label} | \`${t.path}\` | ${fmt(words)} (plain text) | — | — | — | — | ${st.mtime.toISOString()} |`);
      continue;
    }
    try {
      const c = countDocx(path);
      const st = statSync(path);
      console.log(
        `| ${t.label} | \`${t.path}\` | ${fmt(c.words)} | ${c.wordsFigure === null ? '—' : fmt(c.wordsFigure)} | ${fmt(c.paragraphs)} | ${c.modified ?? '—'} | ${c.revision ?? '—'} | ${st.mtime.toISOString()} |`,
      );
    } catch (err) {
      console.log(`| ${t.label} | \`${t.path}\` | ERROR ${(err as Error).message} | — | — | — | — | — |`);
      process.exitCode = 1;
    }
  }
}

main();
