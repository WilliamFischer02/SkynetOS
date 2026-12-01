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
 * SECRETS, in three tests that build on one another (restated 2026-11-30, after a review opened
 * `~/.claude/.credentials.json`, GitHub CLI's `hosts.yml` and `.npmrc` in an editor by a hand):
 *
 *   isSecretName        a secret by its own NAME, wherever it lies (the FILE's name: never a folder
 *                       above it): an env file (`.env`, `.env.local`,
 *                       `.envrc`, `prod.env`), a private key or certificate store (`*.pem`, `*.key`,
 *                       `*.pfx`, `*.p12`, `*.ppk`, `*.jks`, `*.keystore`, `*.kdbx`, `id_rsa` and its
 *                       kin), a credential or secret store by name (`credentials`, `.credentials.json`,
 *                       `application_default_credentials.json`, `secrets.yml`, `*.secret`), and the
 *                       dotfiles tools keep tokens in (`.npmrc`, `.yarnrc`, `.netrc`, `_netrc`,
 *                       `.pypirc`, `.git-credentials`, `.pgpass`, `.htpasswd`, `.dockercfg`).
 *   isCredentialPath    that, or a secret by WHERE it lies: anything in an `.ssh`, `.gnupg`, `.aws`,
 *                       `.azure` or `.kube` folder (keys, and `known_hosts` and its neighbours), a
 *                       gcloud configuration folder, GitHub CLI's `hosts.yml`, Docker's `config.json`,
 *                       a repository's own `.git/config` and `.git/credentials`, anything named like
 *                       credentials under a `.claude` folder, a browser's profile store (Chromium's
 *                       `User Data`, Firefox's and Thunderbird's `Profiles`), Windows' own credential
 *                       and DPAPI folders, and THIS PROGRAM'S OWN DATA FOLDER, whole (below).
 *                       THIS is the test for "is it a secret": such a path is never opened, revealed,
 *                       pinned, shown as where an agent is, or named in a report.
 *   isSecretPath        that, or anything inside `.git/` or `node_modules/`: a file whose CONTENTS the
 *                       globe must never draw, trusted root or not (2026-09-26 audit; the same list
 *                       the terminal drop hook refuses). Those two folders are not secrets (their
 *                       files keep their pins, on the build moon), only never read for drawing.
 *
 * All three read nothing: a path is judged by how it is spelled. They err on the side
 * of calling a thing a secret (`id_rsa.pub`, a source file named `credentials.ts`).
 *
 * THIS PROGRAM'S OWN DATA FOLDER IS A CREDENTIAL STORE, WHOLE (2026-12-01, the coordinator's ruling on
 * review 4). `%APPDATA%/SkynetOS` (docs/09: one folder, shared by the installed copy and the dev copy)
 * holds `settings.json`, which carries private calendar addresses (docs/07 § ScheduleOS: credentials,
 * never logged); the paired devices' token hashes; the launch files with the hook tokens; the
 * databases; the map; and recordings and calibration of his hands, which go nowhere (docs/13). None
 * of it is a place on the map, none of it is read for the globe's centre, and no deed opens or
 * reveals it, whatever a file in it is called. By PATTERN: `AppData/Roaming/SkynetOS*`. And BY FACT,
 * because a pattern cannot know a copy that keeps its data elsewhere (a portable folder, a run with
 * its own data folder): main hands in the folder it is really using (`setCredentialStores`, called by
 * services/globe-atlas-store.ts when the map is given its guard). That one list is the only thing
 * here that is not the spelling; it is main's, set once, and a window's copy of this module has none.
 * What is NOT the data folder though it carries the name: the repository, the installed program, and
 * the engines' folder under `AppData/Local`.
 *
 * WIDENED 2026-11-30 (review 4: of fifty-six credential files a reviewer tried, the test knew one).
 * Added by NAME: env files spelled without their dot (`env`, `env.local`), `.dev.vars`,
 * `local.settings.json`; Claude Code's own state and MCP configurations (`.claude.json`, `.mcp.json`,
 * `claude_desktop_config.json`: a server's environment holds its tokens); this program's hook settings
 * (`*.hooks.json`); cloud credentials by their usual names (`client_secret_*.json`,
 * `service-account*.json`, `*adminsdk*.json`, `token.json`, `auth.json`, `*.tfvars`, `*.tfstate`,
 * `kubeconfig`, `rclone.conf`, `.vault-token`); more keys (`*.p8`, `*.ovpn`, `*.asc`, `*.gpg`,
 * `wg0.conf`, `deploy_key`, `apikey.txt`); tools that keep a password in their own file (`.my.cnf`,
 * `pip.ini`, FileZilla's and WinSCP's); a shell's history (`ConsoleHost_history.txt`,
 * `.bash_history`: what was pasted into a prompt is in it); lists of passwords and recovery codes.
 * Added by PLACE: `.oci`, the user-secrets folder, and single files of Maven, Gradle, NuGet, wrangler,
 * stripe, doctl, fly, firebase and GitHub Copilot. (This program's own `launch` folder, with the hook
 * tokens, was added then too; it is now part of the data folder, which is a store whole.)
 *
 * A NAME IS THE FILE'S OWN, never a folder above it: `env/lib/site.py` is a file in a Python virtual
 * environment and keeps its pin, where a file called `env` does not. (A path that ENDS in such a name
 * is called a secret whether it is a file or a folder: by its spelling the two cannot be told apart.)
 * Only a folder that is itself a credential store (`CREDENTIAL_DIR`) takes everything in it with it.
 *
 * DELIBERATELY NOT HERE: `~/.claude/settings.json` (settings he opens by hand; review 3 holds it as
 * a control that still opens, though an `env` block in it can hold a key), and ordinary configuration
 * that only sometimes holds a secret (`appsettings.*.json`, `web.config`, a project's own
 * `gradle.properties` or `nuget.config`).
 */
/** After `env.`: the words an env file is named for. Never a language (`env.ts`, `env.d.ts`, `env.json` are code). */
const ENV_WORDS = 'local|dev|development|prod|production|stag|stage|staging|test|testing|qa|uat|ci|docker|example|sample|template|dist|defaults?|backup|bak|old|orig|save|txt';

const SECRET_NAME = new RegExp('^(?:' + [
  // env files: `.env`, `.env.local`, `.env-prod`, `.envrc`; and `prod.env`, `app.env.local`
  '\\.env(?:rc)?(?:[._-].*)?', '.+\\.env(?:\\..+)?',
  // ... and spelled without the dot, as a file's WHOLE name: `env`, `env.local`, `env.production.local`
  `env(?:\\.(?:${ENV_WORDS}))?(?:\\.local)?`, '\\.flaskenv', '\\.dev\\.vars(?:\\..+)?', 'local\\.settings\\.json',
  // keys and key stores, by extension
  '.+\\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx?|p8|pk8|pvk|snk|jceks|bks|agekey|ovpn|asc|gpg|pgp)',
  // SSH keys by their usual names; other keys by theirs
  'id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].+)?',
  'api[._-]?keys?(?:\\.(?:txt|json|ya?ml|csv|env))?', '(?:.*[._-])?(?:deploy|private|secret|signing)[._-]?keys?(?:\\.[^.]+)?', 'wg\\d+\\.conf',
  // credential and secret stores, by name: `credentials`, `.credentials.json`, `client_credentials.json`
  '(?:.*[._-])?credentials?(?:\\.[^.]+)*', '(?:.*[._-])?secrets?(?:\\.[^.]+)*', '.*\\.secret',
  // cloud and service credentials by the names their tools give them
  'client[._-]secrets?[._-].*\\.json', 'service[._-]?account.*\\.json', '.*adminsdk.*\\.json',
  'tokens?\\.(?:json|ya?ml|txt|pickle|dat)', '(?:access|refresh|auth|api|oauth|id|bearer)[._-]?tokens?(?:\\.[^.]+)?', '\\.vault-token', 'auth\\.json',
  '.+\\.tfvars(?:\\.json)?', '.+\\.tfstate(?:\\..+)?', '\\.terraformrc', 'terraform\\.rc', '(?:.+\\.)?kubeconfig(?:\\..+)?', 'rclone\\.conf', 'ngrok\\.ya?ml',
  // Claude Code's own state, and MCP configurations: a server's environment holds its tokens
  '\\.claude\\.json(?:\\..+)?', '\\.?mcp\\.json', 'claude_desktop_config\\.json',
  // this program's hook settings (they hold the hook tokens), by their name wherever their folder is
  '.+\\.hooks\\.json',
  // dotfiles that hold tokens
  '\\.npmrc', '\\.yarnrc(?:\\.ya?ml)?', '[._]netrc', '\\.pypirc', '\\.git-credentials', '\\.pgpass', 'pgpass\\.conf', '\\.htpasswd', '\\.dockercfg', '\\.boto', '\\.s3cfg',
  // tools that keep a password in their own configuration
  '\\.my(?:login)?\\.cnf', 'pip\\.(?:ini|conf)', 'sitemanager\\.xml', 'recentservers\\.xml', 'winscp\\.ini', 'wp-config(?:[._-].*)?\\.php',
  // what was typed: a shell's history holds whatever was pasted into it
  '\\.[a-z0-9_-]*history', '.*host_history\\.txt', '\\.lesshst', '\\.histfile',
  // lists of passwords and of recovery codes, and a wallet
  '(?:.*[._-])?passwords?\\.(?:txt|csv|json|ya?ml|xml|xlsx?|docx?|md)', '(?:.*[._-])?(?:recovery|backup)[._-]?codes?(?:\\.[^.]+)?', 'wallet\\.dat',
  // a browser's own stores, by the names nothing else uses
  'login data(?: for account)?(?:-journal)?', 'logins(?:-backup)?\\.json', 'key[34]\\.db', 'cookies\\.sqlite(?:-wal|-shm)?', 'signons\\.sqlite'
].join('|') + ')$', 'i');

/** Folders that are credential stores whole: whatever lies in one is a secret. */
const CREDENTIAL_DIR = new RegExp('(?:^|/)(?:' + [
  '\\.ssh', '\\.gnupg', '\\.aws', '\\.azure', '\\.kube', '\\.oci', '\\.password-store',
  // THIS PROGRAM'S OWN DATA FOLDER, whole: settings (private calendar addresses), paired devices, the launch files with
  // the hook tokens, the databases, the map, recordings of his hands. Whatever the file in it is called.
  'appdata/roaming/skynetos[^/]*',
  // command-line tools that keep their login in a folder of their own
  '\\.wrangler/config', '\\.config/(?:stripe|doctl|op)', 'appdata/roaming/microsoft/usersecrets',
  // gcloud's configuration folder, on Windows and elsewhere
  'appdata/roaming/gcloud', '\\.config/gcloud',
  // browsers: Chromium's family keeps everything under `User Data`; Firefox and Thunderbird under `Profiles`
  'appdata/(?:local|roaming)/[^/]+(?:/[^/]+)?/user data', 'appdata/(?:local|roaming)/(?:mozilla/firefox|thunderbird)/profiles', 'appdata/roaming/opera software',
  '\\.mozilla/firefox', '\\.config/(?:google-chrome|chromium|microsoft-edge|bravesoftware)[^/]*', 'library/application support/(?:google/chrome|firefox|microsoft edge|bravesoftware)[^/]*',
  // Windows' own credential and DPAPI stores
  'appdata/(?:local|roaming)/microsoft/(?:credentials|protect|vault)'
].join('|') + ')(?:/|$)');

/** Single files that are credential stores by where they lie. */
const CREDENTIAL_FILE = new RegExp('(?:^|/)(?:' + [
  // GitHub CLI: `%APPDATA%/GitHub CLI/hosts.yml`, `~/.config/gh/hosts.yml`
  '(?:github cli|gh)/hosts\\.ya?ml',
  '\\.docker/config\\.json',
  // a repository's own configuration can carry a token in a remote's URL
  '\\.git/(?:config|credentials)',
  // anything named like credentials under a `.claude` folder
  '\\.claude/(?:.*/)?[^/]*credential[^/]*',
  // tools whose own settings file holds a password or a token, where the same NAME in a project is ordinary
  '\\.m2/settings(?:-security)?\\.xml', '\\.gradle/gradle\\.properties', '(?:\\.nuget/nuget|appdata/roaming/nuget|\\.config/nuget)/nuget\\.config',
  '\\.fly/config\\.ya?ml', '\\.config/configstore/firebase-tools\\.json', 'github-copilot/(?:hosts|apps)\\.json'
  // (This program's own token files were named here one by one. Its whole data folder is a store now: `CREDENTIAL_DIR`.)
].join('|') + ')$');

/**
 * CREDENTIAL STORES BY FACT: folders main says are stores whole, which no pattern can know. Today one:
 * the data folder this copy of the program is really using. Normalised; never a drive, never a share's
 * root, never anything that is not a full local path (a store is not the whole disk by a slip).
 */
let storesByFact: string[] = [];

/** Main, once (services/globe-atlas-store.ts): the folders that are credential stores whole, by fact. Replaces what was set. */
export function setCredentialStores(roots: readonly unknown[]): void {
  const out: string[] = [];
  for (const root of Array.isArray(roots) ? roots : []) {
    if (typeof root !== 'string' || !root) continue;
    const folder = asWindowsOpensIt(normalisePath(root));
    // A full path on a local drive or a share, with at least one folder in it.
    if (!/^(?:[a-z]:|\/\/[^/]+\/[^/]+)\/[^/]/.test(folder) || folder.split('/').includes('..')) continue;
    if (!out.includes(folder)) out.push(folder);
  }
  storesByFact = out;
}

/** The stores set by fact, as they are held. */
export function credentialStores(): readonly string[] {
  return storesByFact.slice();
}

/** A secret by its own NAME (a key, an env file, a credential store), wherever it lies. */
export function isSecretName(path: string): boolean {
  return SECRET_NAME.test(normalisePath(path).split('/').pop() ?? '');
}

/**
 * A secret by what it IS: by its name, or by where it lies (see the table above). Never opened, never
 * revealed, never pinned, never shown as where an agent is, never named in a report.
 */
export function isCredentialPath(path: string): boolean {
  const p = asWindowsOpensIt(normalisePath(path));
  if (!p) return false;
  if (SECRET_NAME.test(p.split('/').pop() ?? '') || CREDENTIAL_DIR.test(p) || CREDENTIAL_FILE.test(p)) return true;
  for (const store of storesByFact) if (p === store || p.startsWith(`${store}/`)) return true;
  return false;
}

/**
 * A normalised path as Windows would open it, for the tests above only: an alternate data stream of a
 * file is that file (`.env::$DATA`, `id_rsa:x`), and dots and spaces at the end of a name are not part
 * of it (`.env.` and `.env ` open `.env`). A `.` segment is nothing. `..` is left as it is: nothing
 * here resolves a path, and whoever opens one refuses `..` first (services/workbench-deeds.ts).
 */
function asWindowsOpensIt(p: string): string {
  const drive = /^[a-z]:/.exec(p)?.[0] ?? '';
  const out: string[] = [];
  for (const raw of p.slice(drive.length).split('/')) {
    if (raw === '..') { out.push(raw); continue; }
    const name = (raw.split(':')[0] ?? '').replace(/[. ]+$/, '');
    // An empty segment is kept only where it means something: the two slashes that begin a share's path.
    if (name || out.length < 2) out.push(name);
  }
  return drive + out.join('/');
}

/** A file whose CONTENTS the globe must never draw: a secret, or anything inside `.git/` or `node_modules/`. */
export function isSecretPath(path: string): boolean {
  const p = normalisePath(path);
  if (/(^|\/)(\.git|node_modules)\//.test(p)) return true;
  return isCredentialPath(p);
}

/*
 * ── What PLACE a path is (2026-11-30, review 4) ─────────────────────────────────────────────────────
 *
 * The tests above judge a path by how it is SPELLED, and Windows answers to more than one spelling: an
 * 8.3 short name (`ssh~1/id_ed2~1` opens `.ssh/id_ed25519`), a junction, a `.` segment, a doubled
 * slash, a stream. So whoever holds the disk (main: services/path-admit.ts, workbench-sources.ts)
 * takes a path's REAL path and judges THAT. The rules for what a real path then IS are here, pure, so
 * every asker shares them: tidy the spelling, test it against the trusted roots as he named them and
 * as the disk has them, and name the place. Nothing here reads a disk.
 */

/**
 * A normalised path with nothing in it that is only spelling: no empty segment, no `.` segment.
 * NULL for what is never a place: not a full local path or a share, a `..`, a stream (a colon past
 * the drive's own: `file::$DATA`, `file:name`), or a device spelling (`//?/`, `//./`).
 */
export function tidyPath(path: string): string | null {
  const share = path.startsWith('//');
  if (share && /^\/\/[?.](?:\/|$)/.test(path)) return null;
  const parts = (share ? path.slice(2) : path).split('/');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (i === 0 && !share) {
      if (!/^[a-z]:$/.test(part)) return null;
      out.push(part);
      continue;
    }
    if (part === '' || part === '.') continue;
    if (part === '..' || part.includes(':')) return null;
    out.push(part);
  }
  if (!out.length) return null;
  return (share ? '//' : '') + out.join('/');
}

const underRoot = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * The trusted roots as he NAMED them, and, for each that is itself a link (a junction, a mapped
 * folder), where it REALLY is. A real path is judged against both: it is a place when it lies under a
 * root as named, or under where one really is, and then it keeps the root's own name (`placeUnder`).
 */
export interface SeenRoots {
  spelled: string[];
  /** Longest first. */
  real: { real: string; spelled: string }[];
}

/** The roots, tidied, with what `realOf` says of each (null: not known, or the disk was not asked). No disk here. */
export function seenRoots(roots: readonly string[], realOf: (root: string) => string | null): SeenRoots {
  const spelled = roots.map((root) => tidyPath(normalisePath(root))).filter((root): root is string => root !== null);
  const real: SeenRoots['real'] = [];
  for (const root of spelled) {
    let raw: string | null = null;
    try { raw = realOf(root); } catch { raw = null; }
    const where = typeof raw === 'string' && raw ? tidyPath(normalisePath(raw)) : null;
    if (where && where !== root) real.push({ real: where, spelled: root });
  }
  real.sort((a, b) => b.real.length - a.real.length);
  return { spelled, real };
}

/** Is this path under a trusted root, as he named it or as the disk has it? Nothing is asked of the disk about a path that is not. */
export function underSeenRoots(path: string, roots: SeenRoots): boolean {
  return roots.spelled.some((root) => underRoot(path, root)) || roots.real.some((root) => underRoot(path, root.real));
}

/**
 * THE PLACE A REAL PATH IS: itself, under a root as he named it; under a root that is a link, the
 * root's own name and the rest (the name the rest of the program knows that root by). Null: outside them all.
 */
export function placeUnder(real: string, roots: SeenRoots): string | null {
  if (roots.spelled.some((root) => underRoot(real, root))) return real;
  for (const root of roots.real) if (underRoot(real, root.real)) return root.spelled + real.slice(root.real.length);
  return null;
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
