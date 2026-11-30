import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The VoiceStudio spike (docs/12-ASSISTANT.md § Part A): measure a local VoiceStudio backend on
 * 127.0.0.1:3900 against the gate, with William's `jarvis` profile as the reference voice.
 *
 *   npm run voicestudio:probe                     discovery, engines, profile, timings on the default engine
 *   npm run voicestudio:probe -- --engine <id>    the same on one engine from the /engines list
 *   npm run voicestudio:probe -- --engines a,b    several
 *
 * What it does: GET /.well-known/voicestudio-speech and /engines; finds or creates a profile named
 * `jarvis-spike` from the clip our own speech server scores best for `jarvis` (GET :47832/profile/jarvis,
 * falling back to a fixed clip); then, per engine, three runs each of POST /generate (whole WAV) and
 * the /ws/tts stream (time to the first PCM frame, and the server's own ttfa_ms) for the two lines
 * docs/11 timed on F5. WAVs land in prime/scratch/voicestudio/ for the blind listen. Reads only the
 * profile folder and talks only to loopback. Nothing is uploaded anywhere else and nothing is deleted.
 */

const BASE = process.env.VOICESTUDIO_URL ?? 'http://127.0.0.1:3900';
const WS = BASE.replace(/^http/, 'ws') + '/ws/tts';
const F5 = 'http://127.0.0.1:47832';
const PROFILE_NAME = 'jarvis-spike';
const OUT = join(process.cwd(), 'prime', 'scratch', 'voicestudio');
const LINES: Array<[string, string]> = [
  ['six', 'Right away, sir. Opening Firefox now.'],
  ['two-sentence', 'The board is green and nothing is on fire. The Stalker build failed again on the same mixin target as Tuesday.'],
];
const RUNS = 3;
const GATE_TTFA_MS = 1000;
const F5_SIX_MS = 1142;      // docs/11 § Where the time goes
const F5_TWO_MS = 1160;

type Json = Record<string, unknown>;
const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');

async function get(path: string): Promise<Json | null> {
  try {
    const r = await fetch(BASE + path);
    if (!r.ok) { console.log(`  ${path} -> HTTP ${r.status}`); return null; }
    return (await r.json()) as Json;
  } catch (e) { console.log(`  ${path} -> ${(e as Error).message}`); return null; }
}

async function reference(): Promise<{ file: string; text: string }> {
  const root = join(process.env.LOCALAPPDATA ?? '', 'SkynetOS', 'voice-profiles', 'jarvis');
  try {
    const r = await fetch(`${F5}/profile/jarvis`);
    const j = (await r.json()) as { reference?: { file: string; text: string } };
    if (j.reference?.file) return { file: join(root, j.reference.file), text: j.reference.text };
  } catch { /* F5 server down: fall through */ }
  return { file: join(root, 'line-import-315.wav'), text: "I'm very busy. If you continue to persist with this line of action, I'll have no choice but to activate my security protocol sequence." };
}

async function profileId(): Promise<string | null> {
  const list = await get('/profiles');
  const rows = (Array.isArray(list) ? list : (list?.profiles as unknown[]) ?? []) as Array<{ id?: string; name?: string }>;
  const found = rows.find((p) => p.name === PROFILE_NAME);
  if (found?.id) { console.log(`  profile ${PROFILE_NAME} = ${found.id} (existing)`); return found.id; }
  const ref = await reference();
  if (!existsSync(ref.file)) { console.log(`  reference clip missing: ${ref.file}`); return null; }
  const form = new FormData();
  form.set('name', PROFILE_NAME);
  form.set('ref_audio', new Blob([readFileSync(ref.file)], { type: 'audio/wav' }), 'jarvis-reference.wav');
  form.set('ref_text', ref.text);
  form.set('kind', 'clone');
  form.set('language', 'en');
  const r = await fetch(BASE + '/profiles', { method: 'POST', body: form });
  const j = (await r.json().catch(() => ({}))) as { id?: string; profile?: { id?: string }; detail?: unknown };
  const id = j.id ?? j.profile?.id ?? null;
  console.log(id ? `  profile ${PROFILE_NAME} = ${id} (created from ${ref.file.split(/[\\/]/).pop()})` : `  profile create failed: HTTP ${r.status} ${JSON.stringify(j.detail ?? j).slice(0, 200)}`);
  return id;
}

async function generate(pid: string, engine: string | null, text: string, tag: string): Promise<number> {
  const form = new FormData();
  form.set('text', text);
  form.set('profile_id', pid);
  form.set('effect_preset', 'raw');
  if (engine) form.set('engine', engine);
  const t0 = performance.now();
  const r = await fetch(BASE + '/generate', { method: 'POST', body: form });
  const ms = performance.now() - t0;
  const type = r.headers.get('content-type') ?? '';
  if (!r.ok) { console.log(`    /generate HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`); return NaN; }
  if (type.includes('audio')) writeFileSync(join(OUT, `${tag}.wav`), Buffer.from(await r.arrayBuffer()));
  else {
    const j = (await r.json().catch(() => ({}))) as Json;
    const url = (j.audio_url ?? j.url ?? j.path) as string | undefined;
    if (url) { const a = await fetch(url.startsWith('http') ? url : BASE + url); if (a.ok) writeFileSync(join(OUT, `${tag}.wav`), Buffer.from(await a.arrayBuffer())); }
    else writeFileSync(join(OUT, `${tag}.json`), JSON.stringify(j, null, 1));
  }
  return ms;
}

function wavFromPcm16(pcm: Buffer, rate = 24000): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function stream(pid: string, engine: string | null, text: string, tag: string): Promise<{ ttfa: number; total: number; server: Json | null }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS);
    ws.binaryType = 'arraybuffer';
    const chunks: Buffer[] = [];
    let t0 = 0; let ttfa = NaN;
    const finish = (server: Json | null) => { ws.close(); if (chunks.length) writeFileSync(join(OUT, `${tag}.stream.wav`), wavFromPcm16(Buffer.concat(chunks))); resolve({ ttfa, total: performance.now() - t0, server }); };
    const timer = setTimeout(() => finish({ type: 'timeout' }), 60_000);
    ws.onopen = () => { t0 = performance.now(); ws.send(JSON.stringify({ text, voice: pid, ...(engine ? { engine } : {}) })); };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const j = JSON.parse(ev.data) as Json;
        if (j.type === 'done' || j.type === 'error') { clearTimeout(timer); finish(j); }
      } else { if (Number.isNaN(ttfa)) ttfa = performance.now() - t0; chunks.push(Buffer.from(ev.data as ArrayBuffer)); }
    };
    ws.onerror = () => { clearTimeout(timer); finish({ type: 'ws-error' }); };
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const one = args[args.indexOf('--engine') + 1];
  const many = args[args.indexOf('--engines') + 1];
  const engines: Array<string | null> = args.includes('--engines') && many ? many.split(',') : args.includes('--engine') && one ? [one] : [null];
  mkdirSync(OUT, { recursive: true });

  console.log(`VoiceStudio probe -> ${BASE}`);
  const caps = await get('/.well-known/voicestudio-speech');
  if (!caps) { console.log('No VoiceStudio backend on 3900. Install it (Downloads\\VoiceStudio-0.5.7-win-x64.exe), open it once, then run this again.'); process.exitCode = 1; return; }
  console.log('  capabilities:', Object.keys((caps.endpoints as Json) ?? caps).join(', '));
  const eng = await get('/engines');
  const tts = ((eng?.tts ?? eng?.engines ?? eng) as unknown) as Array<{ id?: string; name?: string; loaded?: boolean; active?: boolean }> | Json;
  if (Array.isArray(tts)) console.log('  tts engines:', tts.map((e) => `${e.id ?? e.name}${e.active ? '*' : ''}`).join(', '));
  else console.log('  /engines keys:', Object.keys(tts as Json).join(', '));

  const pid = await profileId();
  if (!pid) { process.exitCode = 1; return; }

  const rows: string[] = ['| Engine | Line | /generate whole WAV, median of 3 | /ws/tts first audio, median | server ttfa_ms | F5 today | Gate |', '|---|---|---|---|---|---|---|'];
  for (const engine of engines) {
    for (const [name, text] of LINES) {
      const gen: number[] = []; const first: number[] = []; let server: Json | null = null;
      for (let i = 0; i < RUNS; i++) {
        const tag = `${engine ?? 'default'}-${name}-${i + 1}`;
        gen.push(await generate(pid, engine, text, tag));
        const s = await stream(pid, engine, text, tag); first.push(s.ttfa); server = s.server;
        console.log(`  ${engine ?? 'default'} ${name} run ${i + 1}: generate ${fmt(gen[i]!)} ms, stream first audio ${fmt(first[i]!)} ms, server ${JSON.stringify(server).slice(0, 120)}`);
      }
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
      const f5 = name === 'six' ? F5_SIX_MS : F5_TWO_MS;
      const best = Math.min(med(first), med(gen));
      rows.push(`| ${engine ?? 'default'} | ${name} | ${fmt(med(gen))} ms | ${fmt(med(first))} ms | ${server?.ttfa_ms ?? '—'} | ${fmt(f5)} ms | ${best <= GATE_TTFA_MS ? 'PASS' : 'fail'} (≤ ${GATE_TTFA_MS}) |`);
    }
  }
  console.log('\n' + rows.join('\n'));
  console.log(`\nWAVs for the blind listen: ${OUT}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
