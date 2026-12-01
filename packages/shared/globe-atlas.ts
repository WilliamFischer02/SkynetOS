/**
 * Where a path lives on the hologram's globe, forever.
 *
 * William, 2026-09-26: "all files, folders, and actions are assigned a permanent position
 * somewhere on the globe". Permanent means a pure function of the path, so the same file lands on
 * the same spot on every machine and after every restart, with no store needed to agree with
 * itself. (main/services/globe-atlas-store.ts still remembers the first answer, so that a later
 * change to THIS function can never move a pin William has learned.)
 *
 * The globe is a grid: 36 latitude bands between −80° and +80° (the poles are left empty, where a
 * gridded sphere pinches) by 72 longitude cells of 5°. The CELL comes from the parent folder's
 * hash, the position INSIDE the cell from the file's own, so the files of one folder cluster and a
 * folder reads as a small constellation rather than a scatter.
 */
import type { HoloKind } from './holo-scene.js';
import { normalisePath } from './usage.js';

export const LAT_BANDS = 36;
export const LON_CELLS = 72;
/** Highest latitude a pin may take, in degrees. */
export const MAX_LAT = 80;

const BAND_DEG = (2 * MAX_LAT) / LAT_BANDS;
const CELL_DEG = 360 / LON_CELLS;
/** Pins stay this far inside their cell's edges, so neighbours in adjacent cells never touch. */
const INSET = 0.12;

/** FNV-1a, 32-bit. Deterministic across runtimes; not for security. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The parent of a normalised path, or '' for a root. */
export function parentOf(path: string): string {
  const p = normalisePath(path);
  const i = p.lastIndexOf('/');
  return i <= 0 ? '' : p.slice(0, i);
}

export interface GlobeCoord { lat: number; lon: number }

export function coordFor(path: string): GlobeCoord {
  const p = normalisePath(path);
  const parent = parentOf(p);
  const cell = hash32(parent || p) % (LAT_BANDS * LON_CELLS);
  const band = Math.floor(cell / LON_CELLS);
  const col = cell % LON_CELLS;
  const j = hash32(`${p}#pin`);
  const jx = INSET + ((j & 0xffff) / 0xffff) * (1 - 2 * INSET);
  const jy = INSET + (((j >>> 16) & 0xffff) / 0xffff) * (1 - 2 * INSET);
  const lat = -MAX_LAT + (band + jy) * BAND_DEG;
  const lon = -180 + (col + jx) * CELL_DEG;
  return { lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000 };
}

/** The cell index a path's pin sits in. Two siblings share it. */
export function cellOf(path: string): number {
  const p = normalisePath(path);
  return hash32(parentOf(p) || p) % (LAT_BANDS * LON_CELLS);
}

const KIND_BY_EXT: Record<string, HoloKind> = {
  md: 'doc', txt: 'doc', docx: 'doc', doc: 'doc', pdf: 'doc', rtf: 'doc',
  ts: 'code', tsx: 'code', js: 'code', mjs: 'code', cjs: 'code', py: 'code', ps1: 'code', cpp: 'code',
  h: 'code', hpp: 'code', c: 'code', cs: 'code', java: 'code', json: 'code', yaml: 'code', yml: 'code',
  toml: 'code', css: 'code', html: 'code',
  obj: 'model', stl: 'model', gltf: 'model', glb: 'model', fbx: 'model', blend: 'model',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image',
  exe: 'exe', bat: 'exe', cmd: 'exe', lnk: 'exe', msi: 'exe'
};

/** The extension of a path, lower-case, without the dot; '' when there is none. */
export function extensionOf(path: string): string {
  const name = normalisePath(path).split('/').pop() ?? '';
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

/**
 * What kind of thing a path is, by extension. A path that ends in a slash, or that the caller
 * knows to be a directory, is a folder; a bare name without an extension is `other` unless the
 * caller says it is a directory, because `Makefile` and `LICENSE` are files.
 */
export function kindOf(path: string, opts: { directory?: boolean } = {}): HoloKind {
  if (opts.directory || /[\\/]$/.test(path)) return 'folder';
  const ext = extensionOf(path);
  return KIND_BY_EXT[ext] ?? 'other';
}

/**
 * A file whose CONTENTS the globe must never draw, trusted root or not (2026-09-26 audit; the same
 * list the terminal drop hook refuses): env files, private keys and certificates, credential and
 * secret stores, and anything inside `.git/` or `node_modules/`. The pin and the name still show.
 */
const SECRET_NAME = /^(\.env(\..+)?|.+\.(pem|key|p12|pfx|jks|kdbx)|id_(rsa|dsa|ecdsa|ed25519)(\..+)?|credentials(\..+)?|secrets?(\..+)?|.*\.secret)$/i;

export function isSecretPath(path: string): boolean {
  const p = normalisePath(path);
  if (/(^|\/)(\.git|node_modules)\//.test(p)) return true;
  const name = p.split('/').pop() ?? '';
  return SECRET_NAME.test(name);
}

/** A secret by its own NAME (a key, an env file, a credential store), wherever it lies. */
export function isSecretName(path: string): boolean {
  return SECRET_NAME.test(normalisePath(path).split('/').pop() ?? '');
}

/*
 * ── The glyph: HoloKind, one level finer (2026-11-30, docs/14-WORKBENCH.md § The world) ─────────────
 *
 * `HoloKind` says what a file is to the CENTRE of the globe: which panel draws it (a document is
 * paper, code is a terminal, a model is a wireframe). Eight values, and the hologram's switches are
 * exhaustive over them. On the Workbench's wall four thousand files are side by side, and "code" is
 * most of them, so each kind is divided once more into the GLYPH a file is drawn with: source code by
 * language family, a typeset page apart from plain prose, data apart from settings, and the kinds
 * `kindOf` has always called `other` (sound, an archive, a font, a notebook, a log, a secret).
 *
 * It is the same taxonomy, not a second one: every glyph names the HoloKind it divides
 * (`GLYPH_KIND`), and for every path `kindOf` has an opinion about, the glyph's kind IS that opinion
 * (test/workbench-icons.test.ts holds the two tables to it). `kindOf` itself is unchanged, so the
 * centre panel draws what it always drew.
 */
export type HoloGlyph =
  | 'drive' | 'repo' | 'folder'
  | 'code-web' | 'code-script' | 'code-systems' | 'code-managed' | 'code-shell'
  | 'markup' | 'doc' | 'paper'
  | 'data' | 'config'
  | 'image' | 'audio' | 'video' | 'model'
  | 'archive' | 'exe' | 'font' | 'notebook' | 'log' | 'secret' | 'other';

/** Every glyph, in the order the icon atlas holds them (workbench-icons.ts). Append; never reorder. */
export const HOLO_GLYPHS: readonly HoloGlyph[] = [
  'drive', 'repo', 'folder',
  'code-web', 'code-script', 'code-systems', 'code-managed', 'code-shell',
  'markup', 'doc', 'paper',
  'data', 'config',
  'image', 'audio', 'video', 'model',
  'archive', 'exe', 'font', 'notebook', 'log', 'secret', 'other'
];

/** The HoloKind each glyph divides. */
export const GLYPH_KIND: Record<HoloGlyph, HoloKind> = {
  drive: 'folder', repo: 'folder', folder: 'folder',
  'code-web': 'code', 'code-script': 'code', 'code-systems': 'code', 'code-managed': 'code', 'code-shell': 'code',
  markup: 'code', doc: 'doc', paper: 'doc',
  data: 'code', config: 'code',
  image: 'image', audio: 'other', video: 'video', model: 'model',
  archive: 'other', exe: 'exe', font: 'other', notebook: 'other', log: 'other', secret: 'other', other: 'other'
};

/** What each glyph is called on the wall and on the contact sheet. */
export const GLYPH_NAME: Record<HoloGlyph, string> = {
  drive: 'DRIVE', repo: 'REPO', folder: 'FOLDER',
  'code-web': 'JS/TS', 'code-script': 'SCRIPT', 'code-systems': 'SYSTEMS', 'code-managed': 'MANAGED', 'code-shell': 'SHELL',
  markup: 'MARKUP', doc: 'TEXT', paper: 'PAPER',
  data: 'DATA', config: 'CONFIG',
  image: 'IMAGE', audio: 'AUDIO', video: 'VIDEO', model: 'MODEL',
  archive: 'ARCHIVE', exe: 'PROGRAM', font: 'FONT', notebook: 'NOTEBOOK', log: 'LOG', secret: 'SECRET', other: 'OTHER'
};

const glyphTable = (rows: Partial<Record<HoloGlyph, string>>): Record<string, HoloGlyph> => {
  const out: Record<string, HoloGlyph> = {};
  for (const [glyph, list] of Object.entries(rows) as [HoloGlyph, string][]) for (const ext of list.split(' ')) if (ext) out[ext] = glyph;
  return out;
};

/** By extension. Source code is divided by language family: what runs it, not what it is for. */
export const GLYPH_BY_EXT: Readonly<Record<string, HoloGlyph>> = glyphTable({
  'code-web': 'ts tsx js jsx mjs cjs mts cts vue svelte astro coffee',
  'code-script': 'py pyw pyi rb lua pl pm php r jl tcl ex exs clj gd',
  'code-systems': 'c h cpp hpp cc cxx hh hxx rs go zig asm s ino glsl hlsl wgsl vert frag comp m mm',
  'code-managed': 'java kt kts cs fs vb scala groovy gradle swift dart',
  'code-shell': 'ps1 psm1 psd1 sh bash zsh fish awk nu',
  markup: 'html htm xhtml xml css scss sass less xsl xaml',
  doc: 'md markdown txt rst adoc org tex',
  paper: 'pdf docx doc odt rtf epub pptx ppt odp',
  data: 'json jsonl json5 ndjson geojson csv tsv xlsx xls ods sql db sqlite sqlite3 parquet avro npy npz h5 hdf5 pkl proto graphql gql',
  config: 'yaml yml toml ini cfg conf config properties lock plist reg inf manifest editorconfig',
  image: 'png jpg jpeg gif webp bmp svg ico tif tiff psd xcf kra ase aseprite heic avif dds tga exr hdr',
  audio: 'mp3 wav flac ogg oga m4a aac wma opus aiff aif mid midi',
  video: 'mp4 m4v mov mkv webm avi wmv flv mpg mpeg 3gp ogv',
  model: 'obj stl gltf glb fbx blend dae 3ds ply step stp iges igs 3mf usd usdz usda abc',
  archive: 'zip 7z rar tar gz tgz bz2 xz zst cab iso img dmg jar war apk nupkg whl gem deb rpm pak',
  exe: 'exe bat cmd lnk msi com scr dll appx msix',
  font: 'ttf otf woff woff2 eot ttc fon',
  notebook: 'ipynb rmd qmd',
  log: 'log trace etl evtx'
});

/** Files known by their whole name, lower case: they have no extension to go by. */
const GLYPH_BY_NAME: Readonly<Record<string, HoloGlyph>> = {
  makefile: 'code-shell', dockerfile: 'config', jenkinsfile: 'config', procfile: 'config', gemfile: 'config', rakefile: 'code-script',
  license: 'doc', licence: 'doc', readme: 'doc', changelog: 'doc', notice: 'doc', authors: 'doc', copying: 'doc', todo: 'doc'
};

/**
 * The glyph for a path. A bare drive (`C:/`) is a drive; a folder the caller knows to be a repo's
 * root is a repo; a folder is a folder; a secret by name is a secret whatever its extension; then
 * the extension, then the whole name; a dotfile (`.gitignore`) is configuration. Like `kindOf`, a
 * bare name without an extension is not assumed to be a folder: `LICENSE` is a file.
 */
export function glyphOf(path: string, opts: { directory?: boolean; repo?: boolean } = {}): HoloGlyph {
  const p = normalisePath(path);
  if (/^[a-z]:$/.test(p) || /^\/\/[^/]+\/[^/]+$/.test(p)) return 'drive';
  if (opts.repo) return 'repo';
  if (opts.directory || /[\\/]$/.test(path)) return 'folder';
  if (isSecretName(p)) return 'secret';
  const byExt = GLYPH_BY_EXT[extensionOf(p)];
  if (byExt) return byExt;
  const name = p.split('/').pop() ?? '';
  const byName = GLYPH_BY_NAME[name];
  if (byName) return byName;
  return name.startsWith('.') && name.length > 1 ? 'config' : 'other';
}

/**
 * The moons (William, 2026-11-11): small spheres orbiting the globe that hold the files that do
 * not belong on the main terrain, so a render, a dependency tree or a download never crowds the
 * code and documents he works in. By path, first rule wins:
 *
 *   build      dependencies and build output: a `node_modules`, `dist`, `out`, `build`, `release`,
 *              `.vite`, `.next`, `.turbo`, `__pycache__` or `coverage` folder anywhere on the path;
 *   downloads  the user's Downloads, or a drive-root DOWNLOADS or TORRENTS folder;
 *   stream     the streaming rig: OBS (`obs-studio`, `OBS Overlays`, `obs-websocket` …), Streamer.bot,
 *              StreamFX, Streamlabs, Twitch, or a folder named exactly `Stream`;
 *   media      the user's Videos, Music and Pictures (OneDrive's too), and a media drive's project
 *              roots: `01_PROJECTS`, `RAW FOOTAGE`, `FILM ASSETS`, `PROJECT EXPORTS`.
 *
 * Only folder names count, never a file's own name, so `docs/obs-notes.md` stays on the globe; a
 * last segment without an extension is taken as a folder. A moon item keeps its `coordFor`
 * latitude and longitude, read on its moon instead of the globe. Pure, like the pin: the same path
 * is on the same moon on every machine. `undefined` is the globe.
 */
export type MoonId = 'media' | 'stream' | 'downloads' | 'build';
export const MOON_IDS: readonly MoonId[] = ['media', 'stream', 'downloads', 'build'];

const BUILD_DIR = /^(node_modules|dist|out|build|release|\.vite|\.next|\.nuxt|\.turbo|\.parcel-cache|__pycache__|\.pytest_cache|coverage)$/;
const STREAM_DIR = /^(stream|streamfx|streamerbot|streamer\.bot|streamlabs|streamlabs[ ._-].*|twitch|obs|obs-studio|obs[ _-].*)$/;
const DOWNLOADS = /^([a-z]:\/users\/[^/]+\/downloads|[a-z]:\/(downloads|torrents))(\/|$)/;
const MEDIA = /^([a-z]:\/users\/[^/]+\/(onedrive\/)?(videos|music|pictures)|[a-z]:\/(01_projects|raw footage|film assets|project exports))(\/|$)/;

export function isMoonId(id: unknown): id is MoonId {
  return typeof id === 'string' && (MOON_IDS as readonly string[]).includes(id);
}

export function moonOf(path: string): MoonId | undefined {
  const p = normalisePath(path);
  const segments = p.split('/');
  // Folder segments only: the drive is never one, and the file's own name only when it has no extension.
  const dirs = segments.slice(1, extensionOf(p) ? -1 : undefined);
  if (dirs.some((s) => BUILD_DIR.test(s))) return 'build';
  if (DOWNLOADS.test(p)) return 'downloads';
  if (dirs.some((s) => STREAM_DIR.test(s))) return 'stream';
  if (MEDIA.test(p)) return 'media';
  return undefined;
}
