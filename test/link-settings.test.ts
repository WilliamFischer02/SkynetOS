import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

/** The link's three settings (docs/15-LINK.md § Settings), through the real settings service on a scratch folder. */

const h = vi.hoisted(() => ({ dir: '' }));
h.dir = mkdtempSync(join(tmpdir(), 'skynet-link-settings-'));
vi.mock('electron', () => ({ app: { getPath: () => h.dir, isPackaged: false, getAppPath: () => process.cwd() } }));
afterAll(() => rmSync(h.dir, { recursive: true, force: true }));

const file = (): string => join(h.dir, 'settings.json');
const onDisk = (): Record<string, unknown> => JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;

describe('the link in settings.json', () => {
  it('a machine with no link block is on its own', async () => {
    const { getSettings } = await import('../src/main/services/settings.js');
    expect(getSettings().link).toEqual({ role: 'solo', primaryUrl: '', wslRunner: false });
  });

  it('a satellite needs the PC\'s address first, and says so without writing anything', async () => {
    const { getSettings, setLinkSettings } = await import('../src/main/services/settings.js');
    const refused = setLinkSettings({ role: 'satellite' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("SET THE PC'S ADDRESS FIRST");
    expect(getSettings().link.role).toBe('solo');
  });

  it('an address that is not the tailnet over https is refused in words, and the old one stands', async () => {
    const { getSettings, setLinkSettings } = await import('../src/main/services/settings.js');
    for (const bad of ['http://desktop.tail0000.ts.net', 'https://example.com', 'https://desktop.tail0000.ts.net:8443', 'desktop', 'https://u:p@desktop.tail0000.ts.net']) {
      const refused = setLinkSettings({ primaryUrl: bad });
      expect(refused.ok, bad).toBe(false);
      expect(refused.error, bad).toContain("NOT THE PC'S TAILNET ADDRESS");
    }
    expect(getSettings().link.primaryUrl).toBe('');
  });

  it('role and address together make a satellite, kept as the bare origin, and the rest of the file is left alone', async () => {
    const { getSettings, setLinkSettings } = await import('../src/main/services/settings.js');
    const before = getSettings();
    expect(setLinkSettings({ role: 'satellite', primaryUrl: ' https://Desktop.tail0000.ts.net/#console ' })).toEqual({ ok: true });
    expect(getSettings().link).toEqual({ role: 'satellite', primaryUrl: 'https://desktop.tail0000.ts.net', wslRunner: false });
    expect(onDisk()['link']).toEqual({ role: 'satellite', primaryUrl: 'https://desktop.tail0000.ts.net', wslRunner: false });
    expect(getSettings().remoteEnabled).toBe(before.remoteEnabled);
    expect(getSettings().voice).toEqual(before.voice);
  });

  it('one field changes one field', async () => {
    const { getSettings, setLinkSettings } = await import('../src/main/services/settings.js');
    expect(setLinkSettings({ wslRunner: true }).ok).toBe(true);
    expect(getSettings().link).toEqual({ role: 'satellite', primaryUrl: 'https://desktop.tail0000.ts.net', wslRunner: true });
    expect(setLinkSettings({ role: 'solo' }).ok).toBe(true);
    expect(getSettings().link).toEqual({ role: 'solo', primaryUrl: 'https://desktop.tail0000.ts.net', wslRunner: true });
    // Only `true` is on; anything else a caller sends is off.
    expect(setLinkSettings({ wslRunner: 'yes' }).ok).toBe(true);
    expect(getSettings().link.wslRunner).toBe(false);
  });

  it('a hand-edited file that says satellite with nowhere to dial is read as solo, not as a blank window', async () => {
    vi.resetModules();
    writeFileSync(file(), JSON.stringify({ link: { role: 'satellite', primaryUrl: 'http://192.168.1.20:47821', wslRunner: 1 } }), 'utf8');
    const { getSettings } = await import('../src/main/services/settings.js');
    expect(getSettings().link).toEqual({ role: 'solo', primaryUrl: '', wslRunner: false });
  });
});
