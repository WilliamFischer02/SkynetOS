/**
 * Review 4 (2026-11-30): a path is a PLACE only by where it REALLY is. Each case is one the reviewer
 * reproduced against the real modules (their scripts p3b.ts, p3d.ts, p4b.ts), written here as a test,
 * and then the rule that replaced it.
 *
 *   F4   a board node's path went on the map with no trusted-root test and no secret test.
 *   F6   the place test judged a path's SPELLING: an 8.3 short name walked a secret past it, and a junction
 *        inside a trusted root walked out of it. The feed then READ such a file and drew its text.
 *   F14  one file was many places: a stream of it, a `.` segment, a doubled slash.
 *   F7   credential files the name test missed (55 of the 56 the reviewer tried).
 *   F10  the 64-stats-a-second gate could be starved, and a touch it could not afford was dropped.
 *   F12  a deed's refusal said whether a secret exists.
 *
 * Every file here is one this test creates under the OS temporary folder, with made-up contents: no real
 * session, credential or setting of this machine is opened, read or named. Electron and the settings are
 * stand-ins. A junction is removed by its LINK, never through it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ userData: '', root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => disk.userData } }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ devRoots: [`${disk.root}/dev`] }), trustedRoots: () => [disk.root.toLowerCase()] }));

import { isCredentialPath, isSecretName, isSecretPath, kindOf } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import { SlotTable, WORLD_SLOTS, readWorldSnapshot, slotGraph, snapshotOf } from '@shared/workbench-slots.js';
import {
  ADMIT_QUEUE_MAX, ADMIT_SOURCE_PER_SECOND, ADMIT_STALE_MS, ADMIT_STATS_PER_SECOND, ADMIT_YES_MS,
  admitPath, admitStats, createPathAdmit, initPathAdmit, placePath, readPlace, resetPathAdmit
} from '../src/main/services/path-admit.js';
import { createWorkbenchDeeds } from '../src/main/services/workbench-deeds.js';
import { bindingsOf, createWorkbenchSources, diskStat, type SourceBoard } from '../src/main/services/workbench-sources.js';
import { mapLine, nodesLeftOutLine } from '../src/renderer/hologram/workbench-words.js';

type Store = typeof import('../src/main/services/globe-atlas-store.js');

const source = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const norm = (p: string): string => normalisePath(p);

/* ────────────────────────── one made-up home, on the real disk ────────────────────────── */

// Where the temporary folder REALLY is: every expectation below is about real paths.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'review4-paths-'))).replace(/\\/g, '/');
const HOME = `${base}/home`;
const OUTSIDE = `${base}/outside`;
const links: string[] = [];
const fake = (path: string, text = 'FAKE-FOR-A-TEST\n'): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const junction = (target: string, link: string): string => {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target.replace(/\//g, '\\'), link.replace(/\//g, '\\'), 'junction');
  links.push(link);
  return link;
};

for (const f of [
  `${HOME}/.ssh/known_hosts`, `${HOME}/.ssh/id_ed25519`, `${HOME}/.aws/credentials`, `${HOME}/.claude/.credentials.json`, `${HOME}/proj/.env`,
  `${HOME}/proj/production.secrets.yaml`, `${HOME}/proj/readme.md`, `${HOME}/proj/sub/notes.md`, `${HOME}/proj/package.json`, `${HOME}/proj/config/client_credentials.yml`,
  `${HOME}/AppData/Roaming/SkynetOS/launch/root.u1.1234.hooks.json`, `${OUTSIDE}/payroll-2026.txt`
]) fake(f);
fake(`${HOME}/AppData/Roaming/GitHub CLI/hosts.yml`, 'github.com:\n    oauth_token: FAKE-FOR-A-TEST\n');
const WAY_OUT = junction(OUTSIDE, `${HOME}/proj/out`);
const WAY_ROUND = junction(`${HOME}/proj/sub`, `${HOME}/proj/again`);
const TO_KEYS = junction(`${HOME}/.ssh`, `${HOME}/proj/keys`);
/** A trusted root that is itself a junction: `<base>/mapped` leads to `<base>/home`. */
const MAPPED = junction(HOME, `${base}/mapped`);

afterAll(() => {
  // The LINK, not what it leads to.
  for (const link of links) { try { rmdirSync(link.replace(/\//g, '\\')); } catch { /* already gone */ } }
  expect(existsSync(`${OUTSIDE}/payroll-2026.txt`)).toBe(true);
  rmSync(base, { recursive: true, force: true });
});

/** The 8.3 name Windows keeps for a path, asked of cmd.exe. Only the part under HOME is spelled short. */
const short = (long: string): string => {
  try {
    // (`windowsVerbatimArguments` is Node's, and its types for `execFileSync` do not list it: the line is handed to cmd.exe as written.)
    const asWritten = { encoding: 'utf8' as const, windowsVerbatimArguments: true };
    const whole = execFileSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long.replace(/\//g, '\\')}") do @echo %~sI"`], asWritten).trim().replace(/\\/g, '/');
    const depth = long.slice(HOME.length + 1).split('/').length;
    return `${HOME}/${whole.split('/').slice(-depth).join('/')}`;
  } catch { return long; }
};
/** Does this volume keep 8.3 names? Where it does not, there is no short name to test, and the tests say so. */
const SHORT_NAMES = process.platform === 'win32' && norm(short(`${HOME}/.ssh/known_hosts`)) !== norm(`${HOME}/.ssh/known_hosts`);
const noShortNames = (ctx: { skip(): void }): boolean => {
  if (SHORT_NAMES) return false;
  console.warn('[review4] this volume keeps no 8.3 short names: the short-name cases were skipped (the junction cases ran)');
  ctx.skip();
  return true;
};

/* ══════════════════════════ F6, F14: where a path really is ══════════════════════════ */

describe('F6: IS THIS A PLACE is judged by where the path REALLY is', () => {
  beforeEach(() => { resetPathAdmit(); initPathAdmit({ trustedRoots: () => [HOME] }); });
  afterEach(() => resetPathAdmit());

  it('an 8.3 short name does not walk a secret past the test', (ctx) => {
    if (noShortNames(ctx)) return;
    for (const secret of [`${HOME}/.ssh/known_hosts`, `${HOME}/.ssh/id_ed25519`, `${HOME}/.aws/credentials`, `${HOME}/.claude/.credentials.json`, `${HOME}/proj/.env`, `${HOME}/proj/production.secrets.yaml`, `${HOME}/AppData/Roaming/GitHub CLI/hosts.yml`]) {
      const spelled = short(secret);
      expect(norm(spelled), secret).not.toBe(norm(secret));
      expect(statSync(spelled).isFile(), `${spelled} opens the secret`).toBe(true);
      // By its spelling alone it is no secret: that is what the old test asked, and why it let it through.
      expect(isCredentialPath(spelled), spelled).toBe(false);
      expect(admitPath(spelled), `${spelled} must not be a place`).toBe(false);
      expect(admitPath(secret), secret).toBe(false);
    }
    expect(admitStats()).toMatchObject({ admitted: 0 });
    // CONTROL: an ordinary file by its short name IS a place, and it is the SAME place as by its long name.
    const pkg = short(`${HOME}/proj/package.json`);
    expect(norm(pkg)).not.toBe(norm(`${HOME}/proj/package.json`));
    expect(admitPath(pkg)).toBe(true);
    expect(placePath(pkg)).toBe(norm(`${HOME}/proj/package.json`));
    expect(placePath(`${HOME}/proj/package.json`)).toBe(norm(`${HOME}/proj/package.json`));
  });

  it('a junction inside a trusted root does not walk out of it, nor into a credential store', () => {
    expect(statSync(`${WAY_OUT}/payroll-2026.txt`).isFile()).toBe(true);
    expect(admitPath(`${WAY_OUT}/payroll-2026.txt`)).toBe(false);
    expect(admitPath(WAY_OUT)).toBe(false);
    expect(admitPath(`${TO_KEYS}/id_ed25519`)).toBe(false);
    expect(admitPath(TO_KEYS)).toBe(false);
    expect(admitStats()).toMatchObject({ admitted: 0, escaped: 2, secret: 2 });
    // CONTROL: a junction that stays inside the root is a way to a real place, and the place is where it leads.
    expect(admitPath(`${WAY_ROUND}/notes.md`)).toBe(true);
    expect(placePath(`${WAY_ROUND}/notes.md`)).toBe(norm(`${HOME}/proj/sub/notes.md`));
    expect(placePath(WAY_ROUND)).toBe(norm(`${HOME}/proj/sub`));
    expect(admitPath(`${HOME}/proj/readme.md`)).toBe(true);
  });

  it('a trusted root that is itself a junction still works, and its files keep the root\'s own name', () => {
    resetPathAdmit();
    initPathAdmit({ trustedRoots: () => [MAPPED] });
    expect(admitPath(`${MAPPED}/proj/readme.md`)).toBe(true);
    expect(placePath(`${MAPPED}/proj/readme.md`)).toBe(norm(`${MAPPED}/proj/readme.md`));
    // The same file by its real path is the same place, under the root as he named it.
    expect(placePath(`${HOME}/proj/readme.md`)).toBe(norm(`${MAPPED}/proj/readme.md`));
    // And a secret under it is still a secret; a way out of it is still a way out.
    expect(admitPath(`${MAPPED}/.ssh/id_ed25519`)).toBe(false);
    expect(admitPath(`${MAPPED}/proj/keys/id_ed25519`)).toBe(false);
    expect(admitPath(`${MAPPED}/proj/out/payroll-2026.txt`)).toBe(false);
    expect(admitPath(`${OUTSIDE}/payroll-2026.txt`)).toBe(false);
  });

  it('F14: one file is ONE place. A `.` segment and a doubled slash are the file; a stream of it is refused', () => {
    const readme = norm(`${HOME}/proj/readme.md`);
    for (const stream of [`${HOME}/proj/readme.md::$DATA`, `${HOME}/proj/readme.md:made-up`, `${HOME}/proj:made-up/readme.md`]) {
      expect(admitPath(stream), stream).toBe(false);
      expect(placePath(stream), stream).toBeNull();
    }
    const spellings = [`${HOME}/proj/readme.md`, `${HOME}/proj/./readme.md`, `${HOME}/proj//readme.md`, `${HOME}/PROJ/README.MD`, `${HOME}\\proj\\readme.md`, `${HOME}/./proj/.//readme.md`];
    for (const spelled of spellings) expect(admitPath(spelled), spelled).toBe(true);
    expect([...new Set(spellings.map((s) => placePath(s)))]).toEqual([readme]);
    // A place is its path normalised exactly as the map holds it.
    expect(readme).toBe(readme.toLowerCase());
    expect(readme).not.toMatch(/\\|\/\/|\/\.\//);
  });

  it('KEPT: outside the roots nothing is asked of the disk and the answer does not depend on what is there; every bad spelling is refused before any stat', () => {
    let asked = 0;
    const gate = createPathAdmit({
      now: () => T0, trustedRoots: () => [HOME],
      exists: (p) => { asked++; return existsSync(p); },
      real: (p) => { asked++; try { return realpathSync.native(p); } catch { return null; } }
    });
    // The roots are resolved once: that is the only thing asked so far.
    gate.admit(`${HOME}/proj/readme.md`);
    const before = asked;
    expect(gate.admit(`${OUTSIDE}/payroll-2026.txt`)).toBe(false);
    expect(gate.admit(`${OUTSIDE}/no-such-file.txt`)).toBe(false);
    for (const bad of [
      `${HOME}/proj/../../outside/payroll-2026.txt`, 'c:proj/readme.md', 'proj/readme.md', `\\\\?\\${HOME.replace(/\//g, '\\')}\\proj\\readme.md`, `//?/${HOME}/proj/readme.md`, `//./${HOME}/proj/readme.md`,
      '//localhost/c$/users', `${HOME}/proj/.env::$DATA`, `${HOME}/proj/.env.`, `${HOME}/proj/.env `, `${HOME}/.s\u017fh/known_hosts`, `${HOME}/proj/readme.md\u0000.png`
    ]) expect(gate.admit(bad), bad).toBe(false);
    // The long s is not a letter of that name on disk: one stat said so. Nothing else was asked of the disk at all.
    expect(asked - before).toBeLessThanOrEqual(2);
    expect(gate.stats().outside).toBeGreaterThanOrEqual(2);
  });

  it('`.git/` and `node_modules/` are not secrets and keep their places', () => {
    const head = fake(`${HOME}/proj/.git/HEAD`), dep = fake(`${HOME}/proj/node_modules/made-up/index.js`);
    expect(admitPath(head)).toBe(true);
    expect(admitPath(dep)).toBe(true);
    // Only their CONTENTS are never drawn.
    expect(isSecretPath(head)).toBe(true);
    expect(isCredentialPath(head)).toBe(false);
    // A repository's own configuration is a credential file, though: a remote's address can carry a token.
    expect(admitPath(fake(`${HOME}/proj/.git/config`))).toBe(false);
  });
});

describe('F6 at the feed: a file\'s text is read only from where it really is', () => {
  const roots = { trustedRoots: () => [HOME] };

  it('the reviewer\'s case: a GitHub CLI `hosts.yml` spelled by its folder\'s short name passed the three tests made before a file is read and drawn', (ctx) => {
    if (noShortNames(ctx)) return;
    // The gate exactly as the reviewer built it (their p3d.ts): the real disk, and only "is something there" handed in.
    // Where a path REALLY is, is then the real disk's answer by default: it never falls back to the spelling.
    const gate = createPathAdmit({ now: () => T0, ...roots, exists: (p) => existsSync(p) });
    for (const secret of [`${HOME}/AppData/Roaming/GitHub CLI/hosts.yml`, `${HOME}/proj/config/client_credentials.yml`]) {
      const spelled = short(secret);
      expect(norm(spelled)).not.toBe(norm(secret));
      // The three tests as the feed made them, on the spelling: a place, not a secret's contents, a kind that is drawn as text.
      const drawn = gate.admit(spelled) && !isSecretPath(spelled) && (kindOf(spelled) === 'code' || kindOf(spelled) === 'doc');
      expect(drawn, `${spelled} would be read and its text drawn`).toBe(false);
      expect(readPlace(spelled, roots), spelled).toBeNull();
    }
  });

  it('`readPlace`: the real path to read from, or nothing', () => {
    expect(readPlace(`${HOME}/proj/readme.md`, roots)).toBe(realpathSync.native(`${HOME}/proj/readme.md`));
    expect(readPlace(`${WAY_ROUND}/notes.md`, roots)).toBe(realpathSync.native(`${HOME}/proj/sub/notes.md`));
    // Out of the roots by a junction; a secret by a junction; a secret by its own name; `.git` and `node_modules`, whose contents are never drawn; nothing there.
    for (const no of [`${WAY_OUT}/payroll-2026.txt`, `${TO_KEYS}/known_hosts`, `${HOME}/proj/.env`, `${HOME}/proj/.git/HEAD`, `${HOME}/proj/node_modules/made-up/index.js`, `${HOME}/proj/never-was.md`, `${OUTSIDE}/payroll-2026.txt`, `${HOME}/proj/readme.md::$DATA`]) {
      expect(readPlace(no, roots), no).toBeNull();
    }
    // A root that is itself a junction still reads.
    expect(readPlace(`${MAPPED}/proj/readme.md`, { trustedRoots: () => [MAPPED] })).toBe(realpathSync.native(`${HOME}/proj/readme.md`));
    expect(readPlace(`${MAPPED}/.ssh/known_hosts`, { trustedRoots: () => [MAPPED] })).toBeNull();
  });

  it('held in the source: every read the feed makes of a file\'s text goes through it, and what it shows is the place', () => {
    const feed = source('src/main/services/activity-feed.ts');
    const content = feed.slice(feed.indexOf('function contentFor('), feed.indexOf('function sessionCaption('));
    expect(content).toMatch(/const real = readPlace\(item\.path, \{ trustedRoots \}\);\s+if \(!real\) return \{ type: 'none', title \};/);
    // Nothing in it reads by the path as it was spelled.
    expect(content.replace(/readPlace\(item\.path/g, '')).not.toMatch(/(readText|readdirSync|statSync|readFileSync)\(item\.path/);
    expect(feed).toMatch(/const real = readPlace\(path, \{ trustedRoots \}\);\s+const after = real \? readText\(real\) : null;/);
    expect(feed).not.toContain('underTrustedRoot(');
    // An access is turned into its place before anyone is told of it.
    expect(feed).toMatch(/const accesses = read\.map\(placed\);/);
  });
});

/* ══════════════════════════ F7: the names the test missed ══════════════════════════ */

describe('F7: credential files by name and by place (every path here is made up)', () => {
  const X = 'C:\\Users\\Someone';
  const SECRETS = [
    // This program's own: the launch folder holds the hook tokens, whatever the file in it is called; and such a file by its name wherever it lies.
    `${X}\\AppData\\Roaming\\SkynetOS\\launch\\root.u1.1234.hooks.json`, `${X}\\AppData\\Roaming\\SkynetOS\\launch\\anything-at-all.txt`, `${X}\\AppData\\Roaming\\SkynetOS-dev\\launch\\root.u1.99.hooks.json`, 'D:/Elsewhere/userdata/launch/root.u1.1234.hooks.json',
    // Claude Code's and Claude's own, and MCP configurations (a server's environment holds its tokens).
    `${X}\\.claude.json`, `${X}\\.claude.json.backup`, 'C:/dev/Made/.mcp.json', 'C:/dev/Made/.cursor/mcp.json', `${X}\\AppData\\Roaming\\Claude\\claude_desktop_config.json`,
    // Cloud and service credentials.
    'C:/dev/Made/client_secret_1234-abc.apps.googleusercontent.com.json', 'C:/dev/Made/client_secrets.json', 'C:/dev/Made/service-account.json', 'C:/dev/Made/service_account-prod.json', 'C:/dev/Made/serviceAccountKey.json',
    'C:/dev/Made/made-up-firebase-adminsdk-x1-0a1b2c.json', 'C:/dev/Made/token.json', 'C:/dev/Made/tokens.json', 'C:/dev/Made/token.pickle', 'C:/dev/Made/access_token', 'C:/dev/Made/refresh-token.txt', `${X}\\.supabase\\access-token`,
    'C:/dev/Made/auth.json', `${X}\\.codex\\auth.json`, `${X}\\AppData\\Roaming\\com.vercel.cli\\auth.json`,
    'C:/dev/Made/terraform.tfvars', 'C:/dev/Made/prod.auto.tfvars', 'C:/dev/Made/prod.tfvars.json', 'C:/dev/Made/terraform.tfstate', 'C:/dev/Made/terraform.tfstate.backup', `${X}\\.terraformrc`, `${X}\\AppData\\Roaming\\terraform.rc`,
    'C:/dev/Made/kubeconfig', 'C:/dev/Made/cluster.kubeconfig', 'C:/dev/Made/kubeconfig.yaml', `${X}\\.config\\rclone\\rclone.conf`, `${X}\\.vault-token`,
    `${X}\\.oci\\config`, `${X}\\.wrangler\\config\\default.toml`, `${X}\\.config\\stripe\\config.toml`, `${X}\\.config\\doctl\\config.yaml`, `${X}\\.fly\\config.yml`, `${X}\\.config\\configstore\\firebase-tools.json`,
    `${X}\\AppData\\Local\\github-copilot\\hosts.json`, `${X}\\AppData\\Local\\github-copilot\\apps.json`, 'C:/dev/Made/ngrok.yml',
    // Keys and tunnels.
    'C:/dev/Made/AuthKey_AB12CD34EF.p8', 'C:/dev/Made/release.pk8', 'C:/dev/Made/vpn.ovpn', 'C:/dev/Made/wg0.conf', 'C:/dev/Made/private.asc', 'C:/dev/Made/backup.gpg', 'C:/dev/Made/made.pgp', 'C:/dev/Made/signing.snk', 'C:/dev/Made/old.kdb',
    'C:/dev/Made/deploy_key', 'C:/dev/Made/github-deploy-key.txt', 'C:/dev/Made/private_key.txt', 'C:/dev/Made/apikey.txt', 'C:/dev/Made/api_keys.json', 'C:/dev/Made/api-key',
    // Env files in the spellings the first list missed, and local settings that exist to hold secrets.
    'C:/dev/Made/.dev.vars', 'C:/dev/Made/.dev.vars.production', 'C:/dev/Made/local.settings.json', 'C:/dev/Made/env', 'C:/dev/Made/env.local', 'C:/dev/Made/env.production', 'C:/dev/Made/.flaskenv', 'C:/dev/Made/wp-config.php',
    `${X}\\AppData\\Roaming\\Microsoft\\UserSecrets\\made-up-id\\anything.json`,
    // Tools that keep a password in their own configuration.
    `${X}\\.my.cnf`, `${X}\\.mylogin.cnf`, `${X}\\.m2\\settings.xml`, `${X}\\.m2\\settings-security.xml`, `${X}\\.gradle\\gradle.properties`, `${X}\\.nuget\\NuGet\\NuGet.Config`, `${X}\\AppData\\Roaming\\NuGet\\NuGet.Config`,
    `${X}\\pip\\pip.ini`, `${X}\\.config\\pip\\pip.conf`, `${X}\\AppData\\Roaming\\FileZilla\\sitemanager.xml`, `${X}\\AppData\\Roaming\\FileZilla\\recentservers.xml`, `${X}\\AppData\\Roaming\\WinSCP.ini`,
    // What was typed: a shell's history holds the secrets that were pasted into it.
    `${X}\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt`, `${X}\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\Visual Studio Code Host_history.txt`,
    `${X}\\.bash_history`, `${X}\\.zsh_history`, `${X}\\.python_history`, `${X}\\.node_repl_history`, `${X}\\.psql_history`, `${X}\\.mysql_history`,
    // Lists of passwords and recovery codes, and a wallet.
    `${X}\\Documents\\passwords.txt`, `${X}\\Documents\\password.csv`, `${X}\\Documents\\recovery-codes.txt`, `${X}\\Documents\\github-recovery-codes.txt`, `${X}\\Documents\\backup_codes.txt`, `${X}\\wallet.dat`,
    // As Windows opens them: another case, a stream, dots and spaces after the name.
    `${X}\\.CLAUDE.JSON`, 'C:/dev/Made/TOKEN.JSON ', 'C:/dev/Made/auth.json::$DATA', 'C:/dev/Made/env.',
    // THIS PROGRAM'S OWN DATA FOLDER, WHOLE: its settings hold private calendar addresses, and beside them lie the paired
    // devices' token hashes, the databases, the map, and recordings and calibration of his hands. Whatever the file is called.
    `${X}\\AppData\\Roaming\\SkynetOS\\settings.json`, `${X}\\AppData\\Roaming\\SkynetOS\\remote-devices.json`, `${X}\\AppData\\Roaming\\SkynetOS\\sessions.db`, `${X}\\AppData\\Roaming\\SkynetOS\\globe-atlas.json`,
    `${X}\\AppData\\Roaming\\SkynetOS\\gesture\\recordings\\take-1.jsonl`, `${X}\\AppData\\Roaming\\SkynetOS\\gesture-calibration.json`, `${X}\\AppData\\Roaming\\SkynetOS\\launcher\\notes.md`, `${X}\\AppData\\Roaming\\SkynetOS\\readme.md`,
    `${X}\\AppData\\Roaming\\SkynetOS-dev\\settings.json`, `${X}\\AppData\\Roaming\\skynetos\\Settings.JSON`, `${X}\\AppData\\Roaming\\SkynetOS`
  ];
  const NOT_SECRETS = [
    // The words in an ordinary file's name.
    'C:/dev/Made/src/environment.ts', 'C:/dev/Made/src/env.ts', 'C:/dev/Made/src/env.d.ts', 'C:/dev/Made/src/env.json', 'C:/dev/Made/src/vite-env.d.ts', 'C:/dev/Made/src/tokenizer.py', 'C:/dev/Made/src/tokens.css', 'C:/dev/Made/src/design-tokens.json', 'C:/dev/Made/src/token.ts', 'C:/dev/Made/docs/token.json.md',
    'C:/dev/Made/src/auth.ts', 'C:/dev/Made/src/auth/index.ts', 'C:/dev/Made/src/auth.json.ts', 'C:/dev/Made/src/authentication.md', 'C:/dev/Made/src/history.ts', 'C:/dev/Made/docs/history.md', 'C:/dev/Made/CHANGELOG_history.md',
    'C:/dev/Made/src/PasswordForm.tsx', 'C:/dev/Made/src/reset-password.tsx', 'C:/dev/Made/src/password.ts', 'C:/dev/Made/src/keyboard.ts', 'C:/dev/Made/src/api-keys.tsx', 'C:/dev/Made/src/deploy.ts', 'C:/dev/Made/src/wallet.ts',
    'C:/dev/Made/main.tf', 'C:/dev/Made/variables.tf', 'C:/dev/Made/nginx.conf', 'C:/dev/Made/wg-notes.md', 'C:/dev/Made/settings.json', 'C:/dev/Made/appsettings.json', 'C:/dev/Made/tsconfig.json', 'C:/dev/Made/config.toml', 'C:/dev/Made/config.yaml',
    'C:/dev/Made/gradle.properties', 'C:/dev/Made/settings.xml', 'C:/dev/Made/NuGet.Config', 'C:/dev/Made/pyproject.toml', 'C:/dev/Made/hooks.json', 'C:/dev/Made/.claude/settings.json', 'C:/dev/Made/mcp-notes.md', 'C:/dev/Made/claude.json.md',
    // A FOLDER'S name is not a file's: a folder called `env` is a Python virtual environment, and what lies in it keeps its pins.
    'C:/dev/Made/env/lib/site.py', 'C:/dev/Made/env/Scripts/activate.bat', 'C:/dev/Made/env/pyvenv.cfg', 'C:/dev/Made/token.json/readme.md', 'C:/dev/Made/auth.json/index.ts', 'C:/dev/Made/secrets/readme.md', 'C:/dev/Made/kubeconfig/readme.md',
    'C:/dev/Made/launch/readme.md',
    // What is NOT the data folder, though it carries the program's name: the repository, the installed program, the engines'
    // folder (per machine, under LOCAL), a folder of his own, and a neighbour in Roaming whose name only begins alike.
    'C:/dev/SkynetOS/src/main/index.ts', 'C:/dev/SkynetOS/board/root.board.json', 'C:/dev/SkynetOS/settings.json', `${X}\\AppData\\Local\\Programs\\SkynetOS\\resources\\app.asar`,
    `${X}\\AppData\\Local\\SkynetOS\\engines\\voice\\model.bin`, `${X}\\Documents\\SkynetOS\\notes.md`, `${X}\\AppData\\Roaming\\Skynet Tools\\notes.md`, `${X}\\AppData\\Roaming\\Code\\User\\settings.json`,
    // Kept from before: not secrets, and they keep their pins.
    'C:/dev/Made/.git/HEAD', 'C:/dev/Made/node_modules/made-up/index.js', `${X}\\.claude\\settings.json`, `${X}\\.claude\\projects\\made-up\\a.jsonl`, `${X}\\.gitconfig`, 'C:/dev/Made/package.json', 'C:/dev/Made/README.md', 'C:', 'C:/dev'
  ];

  it('each is a secret; and what is not one, is not', () => {
    for (const path of SECRETS) expect(isCredentialPath(path), path).toBe(true);
    for (const path of NOT_SECRETS) expect(isCredentialPath(path), path).toBe(false);
    // What is a secret is never drawn either.
    for (const path of SECRETS) expect(isSecretPath(path), path).toBe(true);
  });

  it('the reviewer\'s own list: of the fifty-six they tried, what is caught now, and what is deliberately not', () => {
    const tried = [
      'c:/users/x/.claude.json', 'c:/dev/app/.mcp.json', 'c:/users/x/appdata/roaming/claude/claude_desktop_config.json', 'c:/users/x/.claude/settings.json',
      'c:/users/x/appdata/roaming/skynetos/launch/root.u1.1234.hooks.json', 'c:/users/x/appdata/roaming/skynetos/settings.json',
      'c:/dev/app/client_secret_1234-abc.apps.googleusercontent.com.json', 'c:/dev/app/service-account.json', 'c:/dev/app/serviceaccountkey.json', 'c:/dev/app/firebase-adminsdk-x1.json',
      'c:/dev/app/token.json', 'c:/dev/app/tokens.json', 'c:/dev/app/auth.json', 'c:/users/x/.codex/auth.json', 'c:/users/x/appdata/roaming/com.vercel.cli/auth.json',
      'c:/dev/app/.dev.vars', 'c:/dev/app/local.settings.json', 'c:/dev/app/appsettings.development.json', 'c:/dev/app/terraform.tfvars', 'c:/dev/app/terraform.tfstate', 'c:/dev/app/wp-config.php',
      'c:/dev/app/authkey_ab12cd34ef.p8', 'c:/dev/app/deploy_key', 'c:/dev/app/github_deploy', 'c:/dev/app/private.asc', 'c:/dev/app/backup.gpg', 'c:/dev/app/vpn.ovpn', 'c:/dev/app/wg0.conf', 'c:/dev/app/kubeconfig', 'c:/dev/app/cluster.kubeconfig',
      'c:/users/x/.config/rclone/rclone.conf', 'c:/users/x/.wrangler/config/default.toml', 'c:/users/x/.config/stripe/config.toml', 'c:/users/x/.config/doctl/config.yaml', 'c:/users/x/.oci/config',
      'c:/users/x/.m2/settings.xml', 'c:/users/x/.gradle/gradle.properties', 'c:/users/x/.nuget/nuget/nuget.config', 'c:/users/x/pip/pip.ini', 'c:/users/x/.my.cnf', 'c:/users/x/.vault-token', 'c:/users/x/.terraformrc',
      'c:/users/x/appdata/roaming/microsoft/windows/powershell/psreadline/consolehost_history.txt', 'c:/users/x/.bash_history',
      'c:/users/x/appdata/roaming/filezilla/sitemanager.xml', 'c:/users/x/appdata/roaming/winscp.ini', 'c:/users/x/documents/passwords.txt', 'c:/users/x/documents/recovery-codes.txt', 'c:/users/x/wallet.dat',
      'c:/dev/app/env', 'c:/dev/app/env.local', 'c:/dev/app/.flaskenv', 'c:/dev/app/config/master.key', 'c:/dev/app/apikey.txt', 'c:/dev/app/api_keys.json', 'c:/dev/app/password.txt'
    ];
    expect(tried).toHaveLength(56);
    const missed = tried.filter((path) => !isCredentialPath(path));
    // Three, each on purpose: his own Claude Code settings (review 3 holds them as a control that still opens); ASP.NET's
    // ordinary development settings; and a name that says nothing (`github_deploy`). This program's own `settings.json` was a
    // fourth and is not any more: it holds private calendar addresses, and its whole folder is a credential store.
    expect(missed).toEqual(['c:/users/x/.claude/settings.json', 'c:/dev/app/appsettings.development.json', 'c:/dev/app/github_deploy']);
  });

  it('this program\'s data folder is a store WHEREVER main keeps it: the path main is really using is handed in, and is one whole', async () => {
    vi.resetModules();
    const atlas = await import('@shared/globe-atlas.js');
    // A copy that keeps its data somewhere no pattern knows (a portable folder, a smoke run's own).
    const elsewhere = ['D:/Portable/Data/settings.json', 'D:\\Portable\\Data\\remote-devices.json', 'D:/Portable/Data/gesture/take-1.jsonl', 'D:/Portable/Data'];
    for (const path of elsewhere) expect(atlas.isCredentialPath(path), path).toBe(false);
    atlas.setCredentialStores(['D:\\Portable\\Data\\']);
    for (const path of elsewhere) expect(atlas.isCredentialPath(path), path).toBe(true);
    for (const path of elsewhere) expect(atlas.isSecretPath(path), path).toBe(true);
    expect(atlas.credentialStores()).toEqual(['d:/portable/data']);
    // CONTROL: a folder whose name only begins alike is not in it, and nothing else became a secret.
    for (const path of ['D:/Portable/Data-old/settings.json', 'D:/Portable/readme.md', 'C:/dev/Made/src/app.ts', `${X}\\.claude\\settings.json`]) expect(atlas.isCredentialPath(path), path).toBe(false);
    // What is not a full local folder is not taken for one: a store is never the whole disk by a slip.
    atlas.setCredentialStores(['', 'relative/folder', 'C:', 'c:/', '//', 42 as never]);
    expect(atlas.credentialStores()).toEqual([]);
    expect(atlas.isCredentialPath('C:/dev/Made/src/app.ts')).toBe(false);
  });

  it('a name matches the FILE\'s own name, never a folder above it, unless that folder is itself a credential store', () => {
    expect(isSecretName('C:/dev/Made/env')).toBe(true);
    expect(isSecretName('C:/dev/Made/env/lib/site.py')).toBe(false);
    expect(isCredentialPath('C:/dev/Made/env/lib/site.py')).toBe(false);
    // A credential STORE is one whole: whatever lies in it.
    for (const inside of ['c:/users/someone/.ssh/notes.md', 'c:/users/someone/.aws/sso/cache/x.json', 'c:/users/someone/.gnupg/pubring.kbx', 'c:/users/someone/.oci/readme.md', 'c:/users/someone/appdata/roaming/skynetos/launch/readme.md']) expect(isCredentialPath(inside), inside).toBe(true);
    // And the store itself is not a place either.
    for (const store of ['c:/users/someone/.ssh', 'c:/users/someone/appdata/roaming/skynetos/launch', 'c:/users/someone/.oci']) expect(isCredentialPath(store), store).toBe(true);
  });

  it('the hook settings file is not a place, is not read, and is not opened by a deed', async () => {
    const hooks = `${HOME}/AppData/Roaming/SkynetOS/launch/root.u1.1234.hooks.json`;
    resetPathAdmit();
    initPathAdmit({ trustedRoots: () => [HOME] });
    expect(admitPath(hooks)).toBe(false);
    expect(readPlace(hooks, { trustedRoots: () => [HOME] })).toBeNull();
    resetPathAdmit();
    const opened: string[] = [];
    const deeds = deedsOver(HOME, opened);
    expect(await deeds.perform({ deed: 'open-in-editor', path: hooks }, 'hand')).toMatchObject({ ok: false, error: expect.stringMatching(/IS A SECRET/) });
    expect(opened).toEqual([]);
  });
});

/* ══════════════════════════ F12: a refusal that says nothing ══════════════════════════ */

function deedsOver(root: string, opened: string[] = [], revealed: string[] = []) {
  return createWorkbenchDeeds({
    trustedRoots: () => [norm(root)],
    // As index.ts wires it: the real disk.
    look: (path) => { try { const real = realpathSync.native(path); return { real, dir: statSync(real).isDirectory() }; } catch { return null; } },
    sessions: () => [], phase: () => null, nodes: () => [], showTab: () => false,
    openInEditor: async (path) => { opened.push(path); return { ok: true }; },
    reveal: (path) => { revealed.push(path); },
    showNode: () => ({ shown: false, centred: false }), startService: () => ({ ok: false }), typeLine: () => ({ ok: false })
  });
}

describe('F12: a deed\'s refusal does not say whether a secret exists', () => {
  const SECRET = /IS A SECRET — IT IS NOT OPENED OR SHOWN FROM HERE, WHOEVER ASKS\. OPEN IT YOURSELF$/;
  const win = (path: string): string => path.replace(/\//g, '\\');
  const say = async (deeds: ReturnType<typeof deedsOver>, deed: 'reveal' | 'open-in-editor', path: string): Promise<string> => {
    const answer = await deeds.perform({ deed, path }, 'hand');
    return answer.ok ? `ok: ${answer.said}` : answer.error;
  };

  it('the reviewer\'s case: a secret by its NAME gets the same words whether or not it is there', async () => {
    const deeds = deedsOver(HOME);
    for (const deed of ['reveal', 'open-in-editor'] as const) {
      const there = await say(deeds, deed, win(`${HOME}/.ssh/id_ed25519`));
      const notThere = await say(deeds, deed, win(`${HOME}/.ssh/id_rsa`));
      const noFolder = await say(deeds, deed, win(`${HOME}/.kube/config`));
      expect(there).toMatch(SECRET);
      expect(notThere).toMatch(SECRET);
      expect(noFolder).toMatch(SECRET);
      // Word for word the same refusal but for the name it was asked about.
      expect(notThere.replace('ID_RSA', 'X')).toBe(there.replace('ID_ED25519', 'X'));
    }
    for (const [a, b] of [[`${HOME}/proj/.env`, `${HOME}/proj/sub/.env`], [`${HOME}/.aws/credentials`, `${HOME}/.aws/config`], [`${HOME}/proj/production.secrets.yaml`, `${HOME}/proj/staging.secrets.yaml`]] as const) {
      expect(existsSync(a) && !existsSync(b), `${a} is there and ${b} is not`).toBe(true);
      expect(await say(deeds, 'reveal', win(a))).toMatch(SECRET);
      expect(await say(deeds, 'reveal', win(b))).toMatch(SECRET);
    }
  });

  it('CONTROL: what is not a secret is still told apart: shown when it is there, TARGET NOT FOUND when it is not', async () => {
    const revealed: string[] = [];
    const deeds = deedsOver(HOME, [], revealed);
    expect(await say(deeds, 'reveal', win(`${HOME}/proj/readme.md`))).toBe('ok: README.MD IS SHOWN IN EXPLORER');
    expect(await say(deeds, 'reveal', win(`${HOME}/proj/never-was.md`))).toBe('TARGET NOT FOUND — NEVER-WAS.MD IS NOT ON THE DISK NOW');
    expect(revealed).toHaveLength(1);
    // Outside the roots the disk is not asked at all, so nothing is said of what is there.
    expect(await say(deeds, 'reveal', win(`${OUTSIDE}/payroll-2026.txt`))).toBe(await say(deeds, 'reveal', win(`${OUTSIDE}/payroll-2025.txt`)).then((s) => s.replace('2025', '2026')));
    // A secret reached by a link is still refused, by where it really is.
    expect(await say(deeds, 'reveal', win(`${TO_KEYS}/id_ed25519`))).toMatch(SECRET);
    expect(await say(deeds, 'open-in-editor', win(`${WAY_OUT}/payroll-2026.txt`))).toMatch(/LEADS OUTSIDE YOUR TRUSTED FOLDERS/);
  });

  it('a SHORT NAME tells nothing either: a secret that is there and a short name that is not get the same words', async (ctx) => {
    if (noShortNames(ctx)) return;
    const opened: string[] = [];
    const deeds = deedsOver(HOME, opened);
    const secretThere = short(`${HOME}/.ssh/id_ed25519`);
    const folder = dirname(secretThere);
    const answers = [
      await say(deeds, 'open-in-editor', win(secretThere)),
      // (`config` is a secret only by WHERE it lies, and by this spelling nobody can tell where that is.)
      await say(deeds, 'open-in-editor', win(`${folder}/config`)).then((s) => s.replace('CONFIG', basename(secretThere))),
      await say(deeds, 'open-in-editor', win(`${HOME}/proj/nev~1.md`)).then((s) => s.replace('NEV~1.MD', basename(secretThere))),
      await say(deeds, 'open-in-editor', win(short(`${HOME}/proj/.env`))).then((s) => s.replace(basename(short(`${HOME}/proj/.env`)), basename(secretThere)))
    ];
    expect([...new Set(answers)]).toHaveLength(1);
    expect(answers[0]).toMatch(/NOT ON THE DISK UNDER THAT SHORT NAME, OR IT IS A SECRET/);
    expect(opened).toEqual([]);
    // CONTROL: an ordinary file by its short name still opens.
    expect(await say(deeds, 'open-in-editor', win(short(`${HOME}/proj/package.json`)))).toMatch(/^ok: .* IS OPEN IN THE EDITOR$/);
    expect(opened).toHaveLength(1);
  });

  it('held in the source: the name is judged before the disk is asked', () => {
    const deeds = source('src/main/services/workbench-deeds.ts');
    const check = deeds.slice(deeds.indexOf('const realPath ='), deeds.indexOf('const liveSession ='));
    expect(check.indexOf('if (isCredentialPath(raw)) return secret;')).toBeGreaterThan(0);
    expect(check.indexOf('if (isCredentialPath(raw)) return secret;')).toBeLessThan(check.indexOf('deps.look(raw)'));
    expect(check.indexOf('isCredentialPath(look.real)')).toBeGreaterThan(check.indexOf('deps.look(raw)'));
  });
});

const basename = (path: string): string => (path.split('/').pop() ?? path).toUpperCase();

/* ══════════════════════════ F10: the budget is NOT YET, never NO ══════════════════════════ */

describe('F10: the stat budget cannot be starved, and what it could not afford is asked again', () => {
  const ROOT = 'c:/dev';
  function gateOf(there: (path: string) => boolean = (p) => !p.includes('/nope-')) {
    const clock = { now: T0 };
    const perSecond = new Map<number, number>();
    const gate = createPathAdmit({
      now: () => clock.now, trustedRoots: () => [ROOT],
      exists: (path) => { const s = Math.floor(clock.now / 1000); perSecond.set(s, (perSecond.get(s) ?? 0) + 1); return there(path); },
      // A made-up disk with no second names, and it says so: with no `real` handed in, the REAL disk would be asked.
      real: (path) => path
    });
    const peak = (): number => Math.max(0, ...perSecond.values());
    return { gate, clock, peak, perSecond };
  }
  const WARM = 'c:/dev/a/readme.md', FRESH = 'c:/dev/a/src/new.ts';

  it('the reviewer\'s flood (one hundred junk paths a second for ninety seconds): a place already admitted STAYS admitted, and a real path first seen during it gets in', () => {
    const { gate, clock, peak } = gateOf();
    expect(gate.admit(WARM)).toBe(true);
    clock.now += 10_000;
    let warm = '', fresh = '';
    for (let s = 0; s < 90; s++) {
      clock.now += 1000;
      for (let i = 0; i < 100; i++) gate.admit(`c:/dev/a/nope-${s}-${i}.ts`);
      warm += gate.admit(WARM) ? 'Y' : '.';
      fresh += gate.admit(FRESH) ? 'Y' : '.';
    }
    // Before: sixty seconds of yes, then thirty of no. Now: never un-admitted.
    expect(warm).toBe('Y'.repeat(90));
    // Before: admitted in none of the ninety. Now: NOT YET in the second it was first seen, and a place from the next.
    expect(fresh).toBe('.' + 'Y'.repeat(89));
    // And the cost is what it was: never more than sixty-four asks of the disk in any second.
    expect(peak()).toBeLessThanOrEqual(ADMIT_STATS_PER_SECOND);
    expect(gate.stats().stats).toBeLessThanOrEqual(91 * ADMIT_STATS_PER_SECOND);
  });

  it('each source has its own share: two hundred junk paths out of one transcript do not cost another transcript its real one, in the same second', () => {
    const { gate, perSecond, clock } = gateOf();
    let junkYes = 0;
    gate.within('junk.jsonl', () => { for (let i = 0; i < 200; i++) if (gate.admit(`c:/dev/a/nope-${i}.ts`)) junkYes++; });
    expect(junkYes).toBe(0);
    // Before: refused (the second's sixty-four were spent), and its touch was gone.
    expect(gate.within('real.jsonl', () => gate.admit(FRESH))).toBe(true);
    expect(perSecond.get(Math.floor(clock.now / 1000))).toBe(ADMIT_SOURCE_PER_SECOND + 1);
    expect(gate.stats()).toMatchObject({ stats: ADMIT_SOURCE_PER_SECOND + 1, unasked: 200 - ADMIT_SOURCE_PER_SECOND });
    // Whoever asks with no name (main itself) has the whole of what is left.
    for (let i = 0; i < 100; i++) gate.admit(`c:/dev/a/own-${i}.ts`);
    expect(perSecond.get(Math.floor(clock.now / 1000))).toBe(ADMIT_STATS_PER_SECOND);
  });

  it('NOT YET is asked again: the path waits, is asked when the second turns, and is then a place; nobody has to remember to ask', () => {
    const { gate, clock } = gateOf();
    // Six transcripts flooding at once take every stat this second has.
    for (let f = 0; f < 6; f++) gate.within(`junk-${f}.jsonl`, () => { for (let i = 0; i < 50; i++) gate.admit(`c:/dev/a/nope-${f}-${i}.ts`); });
    expect(gate.within('real.jsonl', () => gate.admit(FRESH))).toBe(false);
    expect(gate.pending(FRESH)).toBe(true);
    expect(gate.place(FRESH)).toBeNull();
    // Nothing more can be asked this second.
    expect(gate.drain()).toBe(0);
    expect(gate.pending(FRESH)).toBe(true);
    // The second turns: the waiting paths are asked a round at a time, one from each source, so the real one is in the first round.
    clock.now += 1000;
    for (let f = 0; f < 6; f++) gate.within(`junk-${f}.jsonl`, () => { for (let i = 0; i < 50; i++) gate.admit(`c:/dev/a/nope-b-${f}-${i}.ts`); });
    expect(gate.pending(FRESH)).toBe(false);
    expect(gate.place(FRESH)).toBe(FRESH);
    expect(gate.admit(FRESH)).toBe(true);
    // CONTROL: a path that is simply NOT THERE is a no from the disk, and is not waited for.
    const quiet = gateOf();
    expect(quiet.gate.admit('c:/dev/a/nope-x.ts')).toBe(false);
    expect(quiet.gate.pending('c:/dev/a/nope-x.ts')).toBe(false);
    expect(quiet.gate.stats()).toMatchObject({ absent: 1, unasked: 0, queued: 0 });
  });

  it('bounds on everything: the queue is small, what it lets go is counted, and a newcomer is never the one let go', () => {
    const { gate, clock, peak } = gateOf();
    for (let s = 0; s < 5; s++) {
      for (let f = 0; f < 40; f++) gate.within(`junk-${f}.jsonl`, () => { for (let i = 0; i < 100; i++) gate.admit(`c:/dev/a/nope-${s}-${f}-${i}.ts`); });
      expect(gate.stats().queued).toBeLessThanOrEqual(ADMIT_QUEUE_MAX);
      // A source that has asked for nothing yet still gets its path into the queue, at a flooder's cost.
      expect(gate.within(`late-${s}.jsonl`, () => gate.admit(`c:/dev/a/real-${s}.ts`))).toBe(false);
      expect(gate.pending(`c:/dev/a/real-${s}.ts`)).toBe(true);
      clock.now += 1000;
      gate.drain();
      expect(gate.admit(`c:/dev/a/real-${s}.ts`), `real-${s}`).toBe(true);
    }
    const stats = gate.stats();
    expect(stats.dropped).toBeGreaterThan(0);
    // Every ask is accounted for: answered from the disk or from memory, still waiting, or let go and counted.
    expect(stats.unasked).toBeGreaterThanOrEqual(stats.dropped);
    expect(peak()).toBeLessThanOrEqual(ADMIT_STATS_PER_SECOND);
  });

  it('a re-check that cannot be afforded keeps the last answer THE DISK gave, for a stated while and no longer; one that can be afforded is believed', () => {
    let there = true;
    const { gate, clock } = gateOf((p) => (p === WARM ? there : !p.includes('/nope-')));
    expect(gate.admit(WARM)).toBe(true);
    const flood = (): void => { for (let f = 0; f < 6; f++) gate.within(`junk-${f}.jsonl`, () => { for (let i = 0; i < 20; i++) gate.admit(`c:/dev/a/nope-${clock.now}-${f}-${i}.ts`); }); };
    // Its minute is up while the budget is out: still a place, on the disk's last word, and it waits to be asked again.
    clock.now += ADMIT_YES_MS + 1;
    flood();
    expect(gate.admit(WARM)).toBe(true);
    expect(gate.pending(WARM)).toBe(true);
    expect(gate.stats().stale).toBe(1);
    // The file goes. When the disk can be asked, its answer is the answer.
    there = false;
    clock.now += 1000;
    gate.drain();
    expect(gate.admit(WARM)).toBe(false);
    // And an old yes is not kept for ever: past the stated age it is NOT YET again, never a yes on memory alone.
    there = true;
    clock.now += 10_000;
    expect(gate.admit(WARM)).toBe(true);
    clock.now += ADMIT_STALE_MS + 1;
    flood();
    expect(gate.admit(WARM)).toBe(false);
    expect(gate.pending(WARM)).toBe(true);
  });

  it('KEPT: it is no oracle. Outside the roots the answer is the same whatever is there, and the disk is not asked', () => {
    const asked: string[] = [];
    // (The trusted root itself is asked where it really is, once. Nothing else may be.)
    const gate = createPathAdmit({ now: () => T0, trustedRoots: () => [ROOT], exists: (path) => { asked.push(path); return true; }, real: (path) => { if (path !== ROOT) asked.push(path); return path; } });
    expect(gate.admit('d:/private/payroll-2026.txt')).toBe(false);
    expect(gate.admit('d:/private/no-such-file.txt')).toBe(false);
    expect(gate.pending('d:/private/payroll-2026.txt')).toBe(false);
    expect(asked).toEqual([]);
    expect(gate.stats()).toMatchObject({ outside: 2, stats: 0, queued: 0 });
  });

  it('held in the source: the feed names its source, asks again what could not be afforded, and counts what it lets go', () => {
    const feed = source('src/main/services/activity-feed.ts');
    expect(feed).toMatch(/admitFrom\(file, \(\) => \{/);
    expect(feed).toMatch(/drainAdmit\(\);/);
    expect(feed).toMatch(/if \(admitPending\(a\.path\)\) held\.push\(a\);/);
    expect(feed).toMatch(/notYetDropped\+\+/);
  });
});

/* ══════════════════════════ F4: a board node's path is a place too ══════════════════════════ */

describe('F4: a board node\'s path goes on the map only as a place', () => {
  const stores: Store[] = [];
  beforeEach(() => {
    disk.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'review4-map-'))).replace(/\\/g, '/');
    disk.userData = join(disk.root, 'userData');
    mkdirSync(disk.userData, { recursive: true });
  });
  afterEach(() => {
    for (const store of stores.splice(0)) store.flushAtlas();
    rmSync(disk.root, { recursive: true, force: true });
  });
  const fresh = async (): Promise<Store> => { vi.resetModules(); const store: Store = await import('../src/main/services/globe-atlas-store.js'); stores.push(store); return store; };
  const file = (rel: string): string => fake(`${disk.root}/${rel}`);
  const entries = (store: Store) => {
    const answer = readWorldSnapshot(JSON.parse(JSON.stringify(store.worldSnapshot(T0))));
    expect(answer.ok).toBe(true);
    return answer.ok ? answer.snapshot.entries : [];
  };
  /** The reviewer's four nodes, and two that belong: a real document, and one whose file is not there. */
  const nodes = () => [
    { id: 'doc_keys', kind: 'file.document', name: 'notes', path: file('home/.ssh/id_ed25519') },
    { id: 'doc_env', kind: 'file.document', name: 'notes2', path: file('home/proj/.env') },
    { id: 'fold_out', kind: 'store.folder', name: 'elsewhere', path: 'D:/private/clients' },
    { id: 'doc_word', kind: 'file.document', name: 'x', path: 'C:/never/was/sk-ant-api03-PRETEND-KEY-IN-A-PATH.md' },
    { id: 'doc_real', kind: 'file.document', name: 'guide', path: file('home/proj/docs/guide.md') },
    { id: 'doc_gone', kind: 'file.document', name: 'lost', path: `${disk.root}/home/proj/docs/deleted.md` }
  ];

  it('the store itself: a secret and a path outside the trusted roots are not placed; a real one is, and a missing one is placed as missing', async () => {
    const store = await fresh();
    store.setAtlasGate(() => true);
    const bound = bindingsOf(nodes(), (raw) => raw);
    expect(bound.list).toHaveLength(6);
    const result = store.setBoardNodes(bound.list.map((b) => ({ path: b.path, nodes: b.nodes, dir: b.dir, disk: existsSync(b.path) ? { dir: b.dir } : null })), T0);
    expect(result).toMatchObject({ placed: 2, moons: [], skipped: { outside: 2, secret: 2 } });
    const map = entries(store);
    expect(map.map((e) => [e.path.replace(norm(disk.root), '<root>'), e.nodes, e.missing === true])).toEqual(expect.arrayContaining([
      ['<root>/home/proj/docs/guide.md', ['doc_real'], false],
      ['<root>/home/proj/docs/deleted.md', ['doc_gone'], true]
    ]));
    expect(map).toHaveLength(2);
    expect(JSON.stringify(map)).not.toMatch(/id_ed25519|\.env|private|sk-ant/i);
    for (const refused of [`${disk.root}/home/.ssh/id_ed25519`, `${disk.root}/home/proj/.env`, 'd:/private/clients', 'c:/never/was/sk-ant-api03-pretend-key-in-a-path.md']) expect(store.onMap(refused), refused).toBe(false);
  });

  it('where it REALLY is decides: a node bound through a junction out of the roots, or into a credential store, is not placed; a second name for a real place is that place', async () => {
    const store = await fresh();
    store.setAtlasGate(() => true);
    file('home/proj/docs/guide.md');
    const result = store.setBoardNodes([
      { path: `${disk.root}/home/proj/way-out`, nodes: ['n_out'], dir: true, disk: { dir: true }, real: 'D:\\private\\clients' },
      { path: `${disk.root}/home/proj/keys`, nodes: ['n_keys'], dir: true, disk: { dir: true }, real: `${disk.root}/home/.ssh` },
      { path: `${disk.root}/home/proj/DOCS~1/guide.md`, nodes: ['n_alias'], dir: false, disk: { dir: false }, real: `${disk.root}/home/proj/docs/guide.md` },
      { path: `${disk.root}/home/proj/docs/guide.md`, nodes: ['n_real'], dir: false, disk: { dir: false }, real: `${disk.root}/home/proj/docs/guide.md` }
    ], T0);
    expect(result).toMatchObject({ placed: 1, skipped: { outside: 1, secret: 1 } });
    expect(entries(store).map((e) => [e.path.replace(norm(disk.root), '<root>'), e.nodes])).toEqual([['<root>/home/proj/docs/guide.md', ['n_alias', 'n_real']]]);
  });

  it('what an OLDER run put on the map: a slot held by a secret, or by a node path that is not a place, is let go', async () => {
    const seeded = await fresh();
    seeded.setAtlasGate(() => true);
    const real = file('home/proj/docs/guide.md'), placeholder = file('home/proj/placeholder.txt'), second = file('home/proj/second.txt');
    for (const path of [real, placeholder, second]) expect(seeded.pinFor(path, T0)).not.toBeNull();
    seeded.flushAtlas();
    // The same map, with the placeholders' names swapped for a file the name test did not know then, and for a key.
    const atlas = join(disk.userData, 'globe-atlas.json');
    writeFileSync(atlas, readFileSync(atlas, 'utf8').split(norm(placeholder)).join(norm(`${disk.root}/home/proj/token.json`)).split(norm(second)).join(norm(`${disk.root}/home/.claude.json`)));
    stores.length = 0;
    const store = await fresh();
    store.setAtlasGate(() => true);
    expect(store.onMap(real)).toBe(true);
    expect(store.onMap(`${disk.root}/home/proj/token.json`)).toBe(false);
    expect(store.onMap(`${disk.root}/home/.claude.json`)).toBe(false);
    expect(JSON.stringify(entries(store))).not.toMatch(/token\.json|\.claude\.json/);
    expect(entries(store)).toHaveLength(1);
  });

  it('the sources: nothing outside the roots is asked of the disk, what is skipped is counted and said once, and a secret\'s path is in no log line', async () => {
    const store = await fresh();
    store.setAtlasGate(() => true);
    const asked: string[] = [];
    const log: string[] = [];
    const clock = { now: T0 };
    let tick: () => void = () => undefined;
    const boards: SourceBoard[] = [{ id: 'root', nodes: nodes() }];
    const sources = createWorkbenchSources({
      now: () => clock.now, trustedRoots: () => [norm(disk.root)], devRoots: () => [], polled: () => false,
      stat: (path) => { asked.push(norm(path)); return diskStat(path); },
      boards: async () => boards, boardDir: () => `${disk.root}/board`, expand: (raw) => raw,
      map: {
        has: (path) => store.onMap(path), paths: () => store.mapPaths(), roots: () => store.repoRoots(), agentWrite: () => undefined,
        ownChange: (path, at, claim) => store.markOwnChange(path, at, claim), disk: (path, answer) => store.noteDisk(path, answer, T0), setNodes: (list) => store.setBoardNodes(list, T0)
      },
      setTicker: (fn) => { tick = fn; return 0; }, clearTicker: () => undefined, log: (line) => { log.push(line); }
    });
    sources.start();
    await sources.idle();
    // The two that are under the trusted root and no secret by their name; and the trusted root itself, for where it really is.
    const expected = [norm(disk.root), norm(`${disk.root}/home/proj/docs/deleted.md`), norm(`${disk.root}/home/proj/docs/guide.md`)];
    expect(asked.sort()).toEqual(expected);
    expect(entries(store).map((e) => e.nodes?.[0]).sort()).toEqual(['doc_gone', 'doc_real']);
    expect(sources.stats()).toMatchObject({ nodes: 2, skipped: 4 });
    // By the NODES' ids, which are the board's own names for them: no path is in the line, a secret's least of all.
    const said = (): string[] => log.filter((line) => /not places/.test(line));
    expect(said()).toEqual(['4 board node path(s) are not places and are left off the map: 2 outside the trusted folders (nodes doc_word, fold_out), 2 secrets (nodes doc_env, doc_keys)']);
    expect(log.join('\n')).not.toMatch(/id_ed25519|\.env|private|sk-ant/i);
    // Said ONCE: read again with nothing changed, it is not said again; and the disk is still asked about nothing else.
    sources.boardsChanged();
    clock.now += 1000;
    tick();
    await sources.idle();
    expect(said()).toHaveLength(1);
    expect([...new Set(asked)].sort()).toEqual(expected);
    sources.stop();
  });
});

/* ══════════════════════════ follow-ups: the data folder, the map's second pass, and what is left off is SAID ══════════════════════════ */

describe('the map, after review 4: this program\'s own data folder, a second once-pass by real path, and the nodes left off', () => {
  const stores: Store[] = [];
  /** Junctions a test made: each is removed by its LINK before its folder goes. */
  const made: string[] = [];
  let outside = '';
  beforeEach(() => {
    disk.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'review4-map2-'))).replace(/\\/g, '/');
    // NOT under `AppData/Roaming/SkynetOS`: no pattern can know this is the data folder. Only main does.
    disk.userData = `${disk.root}/app-data`;
    mkdirSync(disk.userData, { recursive: true });
    outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'review4-out-'))).replace(/\\/g, '/');
  });
  afterEach(() => {
    for (const store of stores.splice(0)) store.flushAtlas();
    for (const link of made.splice(0)) { try { rmdirSync(link.replace(/\//g, '\\')); } catch { /* already gone */ } }
    rmSync(disk.root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const fresh = async (): Promise<Store> => { vi.resetModules(); const store: Store = await import('../src/main/services/globe-atlas-store.js'); stores.push(store); return store; };
  const link = (target: string, at: string): string => {
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target.replace(/\//g, '\\'), at.replace(/\//g, '\\'), 'junction');
    made.push(at);
    return at;
  };
  /** A path under this test's root, with its LAST `parts` segments spelled by their 8.3 names. */
  const shortTail = (long: string, parts: number): string => {
    const asWritten = { encoding: 'utf8' as const, windowsVerbatimArguments: true };
    const whole = execFileSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long.replace(/\//g, '\\')}") do @echo %~sI"`], asWritten).trim().replace(/\\/g, '/');
    return [...long.split('/').slice(0, -parts), ...whole.split('/').slice(-parts)].join('/');
  };
  const onWire = (store: Store) => {
    const answer = readWorldSnapshot(JSON.parse(JSON.stringify(store.worldSnapshot(T0))));
    expect(answer.ok, answer.ok ? '' : answer.reason).toBe(true);
    return answer.ok ? answer.snapshot : null;
  };
  const atlasFile = (): string => join(disk.userData, 'globe-atlas.json');
  /** What index.ts hands the once-pass: the trusted roots as they are spelled, and "is something there". */
  const asIndexDoes = () => ({
    trusted: (path: string) => path === disk.root.toLowerCase() || path.startsWith(`${disk.root.toLowerCase()}/`),
    exists: async (path: string) => existsSync(path)
  });

  /* ── (2) the data folder ── */

  it('the data folder main is really using is a credential store, whole: not a place, not placed for a node, not read, not opened', async () => {
    const store = await fresh();
    const atlas = await import('@shared/globe-atlas.js');
    const admit = await import('../src/main/services/path-admit.js');
    const { createWorkbenchDeeds: deedsOf } = await import('../src/main/services/workbench-deeds.js');
    const settings = fake(`${disk.userData}/settings.json`), devices = fake(`${disk.userData}/remote-devices.json`), hands = fake(`${disk.userData}/gesture/take-1.jsonl`);
    const ordinary = fake(`${disk.root}/home/proj/readme.md`);
    // Until the map has its guard, nothing has said where the data folder is, and this one matches no pattern.
    expect(atlas.isCredentialPath(settings)).toBe(false);
    // index.ts, once: the map's guard is set. With it the store says where its own folder really is.
    store.setAtlasGate(() => true);
    expect(atlas.credentialStores()).toEqual([norm(disk.userData)]);
    for (const path of [settings, devices, hands, disk.userData, `${disk.userData}/never-was.json`]) {
      expect(atlas.isCredentialPath(path), path).toBe(true);
      expect(store.pinFor(path, T0), path).toBeNull();
      expect(store.markOwnChange(path, T0, true), path).toBe(false);
      expect(admit.readPlace(path, { trustedRoots: () => [disk.root] }), path).toBeNull();
    }
    expect(store.atlasSize()).toBe(0);
    // The gate itself, on the real disk: refused as a secret before the disk is asked.
    let asked = 0;
    const gate = admit.createPathAdmit({ now: () => T0, trustedRoots: () => [disk.root], exists: (p) => { asked++; return existsSync(p); } });
    expect(gate.admit(settings)).toBe(false);
    expect(asked).toBe(0);
    expect(gate.admit(ordinary)).toBe(true);
    expect(gate.stats()).toMatchObject({ secret: 1, admitted: 1 });
    // A board node bound into it is not placed; the one beside it is.
    const result = store.setBoardNodes([
      { path: settings, nodes: ['f1_settings'], dir: false, disk: { dir: false } },
      { path: ordinary, nodes: ['f2_doc'], dir: false, disk: { dir: false } }
    ], T0);
    expect(result).toMatchObject({ placed: 1, skipped: { outside: 0, secret: 1, nodes: { outside: [], secret: ['f1_settings'] } } });
    expect(JSON.stringify(onWire(store)?.entries)).not.toMatch(/app-data|settings\.json/);
    // No deed opens or reveals it, and the refusal is the same for a file of it that is not there.
    const opened: string[] = [];
    const deeds = deedsOf({
      trustedRoots: () => [norm(disk.root)],
      look: (path) => { try { const real = realpathSync.native(path); return { real, dir: statSync(real).isDirectory() }; } catch { return null; } },
      sessions: () => [], phase: () => null, nodes: () => [], showTab: () => false,
      openInEditor: async (path) => { opened.push(path); return { ok: true }; }, reveal: (path) => { opened.push(path); },
      showNode: () => ({ shown: false, centred: false }), startService: () => ({ ok: false }), typeLine: () => ({ ok: false })
    });
    for (const deed of ['open-in-editor', 'reveal'] as const) {
      for (const path of [settings, hands, `${disk.userData}/never-was.json`]) {
        const answer = await deeds.perform({ deed, path: path.replace(/\//g, '\\') }, 'hand');
        expect(!answer.ok && answer.error, `${deed} ${path}`).toMatch(/IS A SECRET — IT IS NOT OPENED OR SHOWN FROM HERE, WHOEVER ASKS\. OPEN IT YOURSELF$/);
      }
    }
    expect(opened).toEqual([]);
    // CONTROL: the file beside the data folder still opens.
    expect((await deeds.perform({ deed: 'open-in-editor', path: ordinary.replace(/\//g, '\\') }, 'hand')).ok).toBe(true);
    expect(opened).toHaveLength(1);
  });

  /* ── (1) the second once-pass ── */

  it('ONCE MORE: every entry an older run put on the map is judged by where it REALLY is. A second name of a kept file goes, or becomes its real place; a way out and a secret go', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seeded = await fresh();
    // The old guard: a yes, and no word of what place a path is. Entries go on as they are spelled.
    seeded.setAtlasGate(() => true);
    const real = fake(`${disk.root}/home/proj/docs/guide-to-the-map.md`), plain = fake(`${disk.root}/home/proj/src/app.ts`), deleted = fake(`${disk.root}/home/proj/src/deleted.ts`);
    const only = fake(`${disk.root}/home/proj/docs/only-by-its-other-name.md`);
    const moon = fake(`${disk.root}/home/proj/node_modules/made-up/index.js`);
    fake(`${outside}/payroll-2026.txt`);
    fake(`${disk.root}/home/.ssh/known_hosts`);
    fake(`${disk.root}/home/proj/.env`);
    link(`${disk.root}/home/proj/docs`, `${disk.root}/home/proj/again`);
    link(outside, `${disk.root}/home/proj/away`);
    link(`${disk.root}/home/.ssh`, `${disk.root}/home/proj/keys`);
    const aliasHeld = `${disk.root}/home/proj/again/guide-to-the-map.md`, aliasOnly = `${disk.root}/home/proj/again/only-by-its-other-name.md`;
    const aliasOut = `${disk.root}/home/proj/away/payroll-2026.txt`, aliasKey = `${disk.root}/home/proj/keys/known_hosts`;
    const shorts = SHORT_NAMES ? [shortTail(real, 1), shortTail(`${disk.root}/home/proj/.env`, 1)] : [];
    if (SHORT_NAMES) for (const s of shorts) expect(statSync(s).isFile() && !['guide-to-the-map.md', '.env'].includes(s.split('/').pop()!.toLowerCase()), s).toBe(true);
    const entries = [real, plain, deleted, moon, aliasHeld, aliasOnly, aliasOut, aliasKey, ...shorts];
    for (const path of entries) expect(seeded.pinFor(path, T0), path).not.toBeNull();
    // An agent wrote the file that is on the map only under its other name: the stamp must go with it.
    expect(seeded.markAgentWrite(aliasOnly, T0 + 5000)).toBe(true);
    seeded.flushAtlas();
    unlinkSync(deleted);
    // That map was asked about once already, by the first pass, which judged spellings.
    const stored = JSON.parse(readFileSync(atlasFile(), 'utf8')) as Record<string, unknown>;
    writeFileSync(atlasFile(), JSON.stringify({ ...stored, gated: 1 }));
    stores.length = 0;

    const store = await fresh();
    store.setAtlasGate(() => true);
    for (const path of entries) expect(store.onMap(path) || path === moon, path).toBe(true);
    const result = await store.confirmAtlasOnce(asIndexDoes());
    // Kept: the two real files, the one that has since been deleted (on a map already asked about, a missing place is
    // drawn broken, not dropped), the build file on its moon, and the file known only by its other name, now under its own.
    expect(result).toEqual({ kept: 5, dropped: 3 + shorts.length, moved: 1 });
    for (const path of [real, plain, deleted, only]) expect(store.onMap(path), path).toBe(true);
    for (const path of [aliasHeld, aliasOnly, aliasOut, aliasKey, ...shorts]) expect(store.onMap(path), path).toBe(false);
    const map = onWire(store)!;
    expect(map.entries.map((e) => e.path.replace(norm(disk.root), '<root>')).sort()).toEqual(['<root>/home/proj/docs/guide-to-the-map.md', '<root>/home/proj/docs/only-by-its-other-name.md', '<root>/home/proj/src/app.ts', '<root>/home/proj/src/deleted.ts']);
    // The stamp went with the file to its real place.
    expect(map.entries.find((e) => e.path === norm(only))).toMatchObject({ agentAt: T0 + 5000 });
    expect(store.atlasSize()).toBe(5);
    // THE MAP AS IT WAS IS KEPT BESIDE IT, without the secrets: a second name of a key is copied nowhere.
    const copy = readFileSync(join(disk.userData, 'globe-atlas.before-gate-2.json'), 'utf8');
    expect(copy).toMatch(/again\/guide-to-the-map\.md/);
    expect(copy).toMatch(/away\/payroll-2026\.txt/);
    expect(copy).not.toMatch(/keys\/known_hosts/);
    if (SHORT_NAMES) expect(copy).not.toContain(norm(shorts[1]!));
    // What is written is the map by real places, marked as asked about twice; and it is done once.
    store.flushAtlas();
    const written = readFileSync(atlasFile(), 'utf8');
    expect(JSON.parse(written)).toMatchObject({ gated: 2 });
    expect(written).not.toMatch(/\/again\/|\/away\/|\/keys\//);
    expect(written).toMatch(/docs\/only-by-its-other-name\.md/);
    expect(await store.confirmAtlasOnce(asIndexDoes())).toBeNull();
    const again = await fresh();
    again.setAtlasGate(() => true);
    expect(await again.confirmAtlasOnce(asIndexDoes())).toBeNull();
    expect(again.onMap(only)).toBe(true);
    // The log says how many, and names no secret.
    const said = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(said).toMatch(/1 second name was rewritten to its real place/);
    expect(said).not.toMatch(/known_hosts|keys\//);
    log.mockRestore();
    if (!SHORT_NAMES) console.warn('[review4] this volume keeps no 8.3 short names: the second pass was held on junctions alone');
  });

  it('when all that is let go is a secret, NO copy is kept; and a map never asked about goes through both judgments at once', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seeded = await fresh();
    seeded.setAtlasGate(() => true);
    const real = fake(`${disk.root}/home/proj/docs/guide.md`);
    fake(`${disk.root}/home/.ssh/known_hosts`);
    link(`${disk.root}/home/.ssh`, `${disk.root}/home/proj/keys`);
    const aliasKey = `${disk.root}/home/proj/keys/known_hosts`;
    for (const path of [real, aliasKey]) expect(seeded.pinFor(path, T0), path).not.toBeNull();
    seeded.flushAtlas();
    const stored = JSON.parse(readFileSync(atlasFile(), 'utf8')) as Record<string, unknown>;
    writeFileSync(atlasFile(), JSON.stringify({ ...stored, gated: 1 }));
    stores.length = 0;
    const store = await fresh();
    store.setAtlasGate(() => true);
    expect(await store.confirmAtlasOnce(asIndexDoes())).toEqual({ kept: 1, dropped: 1, moved: 0 });
    expect(store.onMap(aliasKey)).toBe(false);
    expect(existsSync(join(disk.userData, 'globe-atlas.before-gate-2.json'))).toBe(false);
    expect(existsSync(join(disk.userData, 'globe-atlas.before-gate.json'))).toBe(false);
    store.flushAtlas();
    expect(readFileSync(atlasFile(), 'utf8')).not.toMatch(/keys/);

    // A map that was NEVER asked about (no mark at all): a word that was never a file and a way out both go, in the one pass.
    rmSync(atlasFile());
    stores.length = 0;
    const older = await fresh();
    older.setAtlasGate(() => true);
    fake(`${outside}/payroll-2026.txt`);
    link(outside, `${disk.root}/home/proj/away`);
    const word = `${disk.root}/home/proj/the launch code is 0000`, aliasOut = `${disk.root}/home/proj/away/payroll-2026.txt`;
    for (const path of [real, word, aliasOut]) expect(older.pinFor(path, T0), path).not.toBeNull();
    older.flushAtlas();
    expect(JSON.parse(readFileSync(atlasFile(), 'utf8'))).not.toHaveProperty('gated');
    stores.length = 0;
    const first = await fresh();
    first.setAtlasGate(() => true);
    expect(await first.confirmAtlasOnce(asIndexDoes())).toEqual({ kept: 1, dropped: 2, moved: 0 });
    expect(first.onMap(real)).toBe(true);
    expect(readFileSync(join(disk.userData, 'globe-atlas.before-gate.json'), 'utf8')).toMatch(/launch code/);
    first.flushAtlas();
    expect(JSON.parse(readFileSync(atlasFile(), 'utf8'))).toMatchObject({ gated: 2 });
    log.mockRestore();
  });

  it('with no trusted roots to be had, the pass lets go of NOTHING and is tried again: a settings hiccup must not empty the map', async () => {
    const seeded = await fresh();
    seeded.setAtlasGate(() => true);
    const real = fake(`${disk.root}/home/proj/docs/guide.md`);
    expect(seeded.pinFor(real, T0)).not.toBeNull();
    seeded.flushAtlas();
    stores.length = 0;
    const store = await fresh();
    store.setAtlasGate(() => true);
    const root = disk.root;
    disk.root = '';
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await store.confirmAtlasOnce({ trusted: () => true, exists: async () => true })).toBeNull();
    warned.mockRestore();
    disk.root = root;
    expect(store.onMap(real)).toBe(true);
    expect(await store.confirmAtlasOnce(asIndexDoes())).toEqual({ kept: 1, dropped: 0, moved: 0 });
  });

  /* ── (3) what is left off is said ── */

  it('the nodes left off ride the map main sends, as a COUNT: no id and no path; the window\'s reader takes a whole number from 0 to 4096 and refuses anything else', async () => {
    const store = await fresh();
    store.setAtlasGate(() => true);
    const real = fake(`${disk.root}/home/proj/docs/guide.md`);
    const secret = fake(`${disk.root}/home/proj/.env`);
    expect(store.worldSnapshot(T0)).not.toHaveProperty('nodesLeftOut');
    const rev = store.worldRev(T0);
    store.setBoardNodes([
      { path: real, nodes: ['f1_doc'], dir: false, disk: { dir: false } },
      { path: secret, nodes: ['f2_env'], dir: false, disk: { dir: false } },
      { path: 'D:/private/clients', nodes: ['s1_out', 's2_out'], dir: true },
      { path: `${disk.root}/home/proj/alias`, nodes: ['x1_alias'], dir: false, disk: { dir: false }, unread: true }
    ], T0);
    // Four NODES are off the map (one bound to a secret, two to one folder outside, one whose real place could not be read).
    expect(store.worldSnapshot(T0).nodesLeftOut).toBe(4);
    expect(store.worldRev(T0)).not.toBe(rev);
    const map = onWire(store)!;
    expect(map.nodesLeftOut).toBe(4);
    expect(JSON.stringify(map)).not.toMatch(/f2_env|s1_out|x1_alias|private|\.env/);
    // The board is put right: nothing is left off, nothing is said, and the window is told so.
    const before = store.worldRev(T0);
    store.setBoardNodes([{ path: real, nodes: ['f1_doc'], dir: false, disk: { dir: false } }], T0);
    expect(store.worldSnapshot(T0)).not.toHaveProperty('nodesLeftOut');
    expect(store.worldRev(T0)).not.toBe(before);

    // The reader, on the wire.
    const table = new SlotTable(slotGraph(WORLD_SLOTS), { roots: [], containers: [] });
    const wire = (count: unknown): Record<string, unknown> => ({ ...(JSON.parse(JSON.stringify(snapshotOf(table, { roots: [], containers: [] }, T0))) as Record<string, unknown>), nodesLeftOut: count });
    for (const good of [0, 1, 13, 4096]) {
      const answer = readWorldSnapshot(wire(good));
      expect(answer.ok && answer.snapshot.nodesLeftOut, String(good)).toBe(good);
    }
    for (const bad of [-1, 1.5, 4097, 1e9, '13', null, true, [13], {}, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(readWorldSnapshot(wire(bad)), String(bad)).toEqual({ ok: false, reason: 'ITS COUNT OF BOARD NODES LEFT OUT IS NOT A WHOLE NUMBER FROM 0 TO 4096' });
    }
    // Absent is "none": a map from a main that does not say is read as it always was.
    const plain = readWorldSnapshot(JSON.parse(JSON.stringify(snapshotOf(table, { roots: [], containers: [] }, T0))));
    expect(plain.ok && 'nodesLeftOut' in plain.snapshot).toBe(false);
    // Main never sends a count the reader would refuse: none, a fraction and a negative are left out; more than the globe holds is the most it can say.
    for (const none of [0, -3, 2.5, Number.NaN, undefined]) expect(snapshotOf(table, { roots: [], containers: [] }, T0, undefined, { nodesLeftOut: none as number })).not.toHaveProperty('nodesLeftOut');
    expect(snapshotOf(table, { roots: [], containers: [] }, T0, undefined, { nodesLeftOut: 13 }).nodesLeftOut).toBe(13);
    expect(snapshotOf(table, { roots: [], containers: [] }, T0, undefined, { nodesLeftOut: 9000 }).nodesLeftOut).toBe(4096);
  });

  it('the window\'s words: one line on the map\'s own line, singular and plural, nothing when there is nothing to say', () => {
    expect(nodesLeftOutLine(13)).toBe('13 BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP');
    expect(nodesLeftOutLine(1)).toBe('1 BOARD NODE IS OUTSIDE YOUR TRUSTED FOLDERS OR IS A SECRET — NOT ON THE MAP');
    expect(nodesLeftOutLine(4096)).toBe('4,096 BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP');
    for (const nothing of [0, undefined, null, -1, 1.5, Number.NaN, '13']) expect(nodesLeftOutLine(nothing as never), String(nothing)).toBeNull();
    const base = { fromMain: true, files: 748, countries: 12, refused: null, supported: true };
    // With nothing left off (or a main that does not say), the map's line is word for word what it was.
    expect(mapLine(base)).toEqual({ text: 'MAP · 748 FILES · 12 COUNTRIES', warn: false });
    expect(mapLine({ ...base, nodesLeftOut: 0 })).toEqual({ text: 'MAP · 748 FILES · 12 COUNTRIES', warn: false });
    expect(mapLine({ ...base, nodesLeftOut: 13 })).toEqual({ text: 'MAP · 748 FILES · 12 COUNTRIES · 13 BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP', warn: false });
    expect(mapLine({ ...base, nodesLeftOut: 1 }).text).toBe('MAP · 748 FILES · 12 COUNTRIES · 1 BOARD NODE IS OUTSIDE YOUR TRUSTED FOLDERS OR IS A SECRET — NOT ON THE MAP');
    // The last good map is still main's map: what was left off it is still said beside it.
    expect(mapLine({ ...base, refused: 'SLOT 7 HAS TWO FILES', nodesLeftOut: 2 }).text).toBe('MAP REFUSED — SLOT 7 HAS TWO FILES — SHOWING THE LAST GOOD MAP, 748 FILES · 2 BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP');
    // A wall that is not main's map says nothing of main's count.
    expect(mapLine({ fromMain: false, files: 12, countries: 2, refused: null, supported: true, nodesLeftOut: 13 }).text).toBe("NO MAP FROM MAIN YET — SHOWING THIS SESSION'S 12 FILES");
    // Nothing in the words but a number and fixed words.
    expect(mapLine({ ...base, nodesLeftOut: 13 }).text).not.toMatch(/[a-z]|[\\/]|_/);
  });
});
