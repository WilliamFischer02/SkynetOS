/*
 * tools/workbench-font-bake.mjs — Departure Mono's own pixels, as data, for the Workbench's labels.
 *
 * The Workbench's labels are a bitmap font at whole multiples (docs/14 § The world; docs/02 rule 8).
 * Departure Mono (assets/fonts/, SIL OFL 1.1) IS a bitmap design: every glyph is drawn on a grid of
 * 7 x 14 at 11 px. But a 2D canvas on Windows does not give those pixels back: at 11 px DirectWrite
 * smears every one-pixel stem across three columns (measured: alpha 93, 242, 185), and a threshold
 * then thickens stems and closes the middles of M and W. So the pixels are read where no filter can
 * reach them: each glyph is drawn 12 times too large, and the MIDDLE of every design pixel is
 * sampled, a block of 12 x 12 whose centre is six pixels from any edge.
 *
 * Writes the table into packages/shared/workbench-icons.ts between the `font:begin` and `font:end`
 * markers (with `--write`; without it, prints it). Run once, when the font file changes:
 *
 *   npx electron tools/workbench-font-bake.mjs --write
 *
 * No window is shown. It exits 1 if any sample is not clearly lit or clearly clear, or if the
 * face's advance is not exactly 7.
 */
import { app, BrowserWindow } from 'electron';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), 'skynetos-workbench-font');
const TARGET = join(REPO, 'packages/shared/workbench-icons.ts');
const WRITE = process.argv.includes('--write');
/** The design grid: columns, rows, and the row the baseline is under (rows 0..BASE are above it). */
const COLS = 7, ROWS = 14, BASE = 10, K = 12;

mkdirSync(OUT, { recursive: true });
app.setPath('userData', join(OUT, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');

async function run() {
  copyFileSync(join(REPO, 'assets/fonts/DepartureMono-Regular.otf'), join(OUT, 'DepartureMono-Regular.otf'));
  writeFileSync(join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><style>@font-face{font-family:"Departure Mono";src:url("DepartureMono-Regular.otf")}</style><body>');
  const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { contextIsolation: false, sandbox: false } });
  await win.loadFile(join(OUT, 'index.html'));
  const result = await win.webContents.executeJavaScript(`(async () => {
    const COLS = ${COLS}, ROWS = ${ROWS}, BASE = ${BASE}, K = ${K};
    const font = (11 * K) + 'px "Departure Mono"';
    const loaded = await document.fonts.load(font);
    const c = document.createElement('canvas');
    c.width = (COLS + 2) * K; c.height = (ROWS + 2) * K;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.font = font; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#fff';
    const advance = ctx.measureText('M').width / K;
    const glyphs = [];
    let unsure = 0, outside = 0;
    for (let code = 32; code <= 126; code++) {
      ctx.clearRect(0, 0, c.width, c.height);
      // One design pixel of margin all round, so ink outside the 7 x 14 cell is seen and counted.
      ctx.fillText(String.fromCharCode(code), K, (BASE + 2) * K);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const at = (col, row) => d[(((row + 1) * K + (K >> 1)) * c.width + (col + 1) * K + (K >> 1)) * 4 + 3];
      const rows = [];
      for (let row = -1; row <= ROWS; row++) {
        let bits = 0;
        for (let col = -1; col <= COLS; col++) {
          const a = at(col, row);
          if (a > 40 && a < 215) unsure++;
          const lit = a >= 128;
          if (row < 0 || row >= ROWS || col < 0 || col >= COLS) { if (lit) outside++; continue; }
          if (lit) bits |= 1 << (COLS - 1 - col);
        }
        if (row >= 0 && row < ROWS) rows.push(bits);
      }
      glyphs.push(rows);
    }
    return { loaded: loaded.length, advance, unsure, outside, glyphs };
  })()`, true);
  win.destroy();

  const say = (line) => console.log(line);
  say(`[font] Departure Mono ${result.loaded ? 'loaded' : 'NOT LOADED'}; advance ${result.advance} of 11 px; ${result.glyphs.length} glyphs on a ${COLS} x ${ROWS} grid; samples neither lit nor clear: ${result.unsure}; lit outside the cell: ${result.outside}`);
  const show = (code) => result.glyphs[code - 32].map((bits) => bits.toString(2).padStart(COLS, '0').replace(/0/g, '.').replace(/1/g, '#')).join('\n');
  for (const ch of 'HMWg@') say(`[font] ${ch}\n${show(ch.charCodeAt(0))}`);
  if (!result.loaded || result.advance !== COLS || result.unsure || result.outside) { say('[font] FAILED: the table is not exact; nothing written'); return 1; }

  const hex = result.glyphs.map((rows) => rows.map((bits) => bits.toString(16).padStart(2, '0')).join(''));
  const lines = [];
  for (let i = 0; i < hex.length; i += 4) lines.push(`  ${hex.slice(i, i + 4).map((h) => `'${h}'`).join(', ')}${i + 4 < hex.length ? ',' : ''}`);
  const block = `// font:begin (written by tools/workbench-font-bake.mjs from assets/fonts/DepartureMono-Regular.otf; do not edit by hand)
/** Departure Mono at 11 px: columns and rows of a glyph's cell, and the last row above the baseline. */
export const FONT_COLS = ${COLS};
export const FONT_ROWS = ${ROWS};
export const FONT_BASE = ${BASE};
/** ASCII 32 to 126, one string a glyph: two hex digits a row, top row first, the leftmost pixel the highest of seven bits. */
export const FONT_BITS: readonly string[] = [
${lines.join('\n')}
];
// font:end`;
  if (!WRITE) { say(block); return 0; }
  const source = readFileSync(TARGET, 'utf8');
  const from = source.indexOf('// font:begin'), to = source.indexOf('// font:end');
  if (from < 0 || to < from) { say(`[font] FAILED: ${TARGET} has no font:begin / font:end markers`); return 1; }
  writeFileSync(TARGET, `${source.slice(0, from)}${block}${source.slice(to + '// font:end'.length)}`, 'utf8');
  say(`[font] wrote ${hex.length} glyphs into ${TARGET}`);
  return 0;
}

app.whenReady().then(run).then((code) => { process.exitCode = code; }).catch((err) => { console.log(`[font] FAILED ${err.stack ?? err}`); process.exitCode = 1; }).finally(() => app.quit());
