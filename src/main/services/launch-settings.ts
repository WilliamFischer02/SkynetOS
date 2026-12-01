import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The `--settings` file of one embedded launch, and its end (review 3, 2026-11-30).
 *
 * The file holds the two hook addresses of one session, and each address holds a token. It used to
 * be written into `userData/launch` and left there for ever: every launch since the console was
 * built, readable by any process of William's. Now:
 *
 *   - it is named for the PROCESS that wrote it (`<key>.<pid>.hooks.json`);
 *   - it is removed when its session ends (`removeHookSettings`, from the exit handler);
 *   - and at startup every one whose writer is no longer running is removed
 *     (`purgeHookSettings`): a copy that crashed or was killed cleaned up nothing. One written by
 *     a process that is still alive is left alone: a smoke run shares this folder with the copy
 *     William is using, and must not pull the hooks out from under its sessions.
 *
 * WHY IT IS NOT REMOVED RIGHT AFTER LAUNCH. That would be better, and it is not safe to do: Claude
 * Code's hooks reference (read 2026-11-30) says "Direct edits to hooks in settings files are
 * normally picked up automatically by the file watcher", so a settings file is watched while the
 * session runs, and it could not be verified, without starting a session, that a file handed over
 * with `--settings` is the exception. Removing a watched file may well remove its hooks, and the
 * console would then read WORKING for ever. So it stays for the life of its session and no longer.
 *
 * It does not make the token a secret. While a session runs, a process of his can read its file;
 * that is why no hook is a witness that it is safe to type (docs/07 § The console).
 *
 * Only this folder, only these names: nothing else in `launch` is touched (a popout's staged script
 * and pid file outlive SkynetOS and belong to services/terminal.ts). No Electron import.
 */

const OURS = /^(.+)\.(\d{1,10})\.hooks\.json$/;
/** The name before 2026-11-30, with no writer in it: always stale by the time this code runs. */
const OLD = /^.+\.hooks\.json$/;

export function hookSettingsPath(dir: string, key: string, pid: number): string {
  return join(dir, `${key}.${pid}.hooks.json`);
}

/** Write one launch's settings. Returns the path to pass to `--settings`. */
export function writeHookSettings(dir: string, key: string, pid: number, settings: unknown): string {
  mkdirSync(dir, { recursive: true });
  const file = hookSettingsPath(dir, key, pid);
  writeFileSync(file, JSON.stringify(settings, null, 2), 'utf8');
  return file;
}

/** Remove one launch's settings: its session has ended. True when it is gone. */
export function removeHookSettings(file: string): boolean {
  if (!OLD.test(file.replace(/\\/g, '/').split('/').pop() ?? '')) return false;
  try { rmSync(file, { force: true }); return true; } catch { return false; }
}

export interface PurgeResult {
  removed: string[];
  /** Written by a process that is still running: left alone. */
  kept: string[];
  /** Could not be removed (in use, no access): said, not hidden. */
  failed: string[];
}

/**
 * At startup: remove every hook settings file in `dir` whose writer has gone. `alive(pid)` says
 * whether a process is running; `self` is this process (a pid that is ours and already has a file
 * was a previous holder of the same number).
 */
export function purgeHookSettings(dir: string, alive: (pid: number) => boolean, self: number): PurgeResult {
  const result: PurgeResult = { removed: [], kept: [], failed: [] };
  let names: string[];
  try { names = readdirSync(dir); } catch { return result; }
  for (const name of names) {
    if (!OLD.test(name)) continue;
    const pid = Number(OURS.exec(name)?.[2] ?? Number.NaN);
    let running = false;
    if (Number.isInteger(pid) && pid > 0 && pid !== self) {
      try { running = alive(pid); } catch { running = false; }
    }
    if (running) { result.kept.push(name); continue; }
    try { rmSync(join(dir, name), { force: true }); result.removed.push(name); } catch { result.failed.push(name); }
  }
  return result;
}

/** Is a process with this id running? `kill(pid, 0)` asks without sending anything. */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}
