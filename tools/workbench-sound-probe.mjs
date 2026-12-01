/*
 * tools/workbench-sound-probe.mjs — the Workbench's sounds, rendered and measured with no loudspeaker.
 *
 * packages/shared/workbench-sound.ts says what the Workbench should sound like and
 * src/renderer/hologram/sound.ts makes it. Neither has been heard. This renders every sound OFFLINE
 * (an OfflineAudioContext, in an Electron window that is never shown), through the real map and the
 * real synth, and answers what a unit test cannot:
 *
 *   - per sound: how long it is, its peak and RMS level in dBFS as the window would play it, its
 *     spectral centroid, and how long after it is asked for the first of it is there;
 *   - that the limiter holds: every voice struck at once, the air and the tension at their loudest,
 *     and the same with every gain 8 and 64 times too large, never passes -12 dBFS;
 *   - that it gets out of JARVIS's way: a tap alone, under his voice, and after the wake word;
 *   - what the call costs, and what the compressor that was NOT used would have cost.
 *
 * It writes the sounds as WAV files, with a page to listen from, into private/workbench-sound/
 * (git-ignored; they are synthesised here, not recordings of anything):
 *
 *   as-played/   each sound as the window would play it at the default setting. Quiet on purpose.
 *   inspect/     the same, made loud enough to hear its shape (peak -12 dBFS). NOT how loud it is.
 *   index.html   the page: click and listen. report.json: every number.
 *
 *   npx electron tools/workbench-sound-probe.mjs [--out <folder>] [--tmp <folder>]
 *
 * NOTHING IS PLAYED. Nothing of SkynetOS is started, no window is shown, no microphone is opened and
 * nothing is fetched. The page makes no AudioContext but offline ones, which have no device; and the
 * window is muted besides (the --mute-audio switch and the page's own mute). What the output device
 * adds to the latency is therefore NOT measured here: that needs a device running.
 */

import { app, BrowserWindow, dialog } from 'electron';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : fallback; };
const TMP = flag('tmp', join(tmpdir(), 'skynetos-workbench-sound-probe'));
const OUT = flag('out', join(REPO, 'private', 'workbench-sound'));
const SR = 48000;

mkdirSync(TMP, { recursive: true });
const LOG = join(TMP, 'probe.log');
writeFileSync(LOG, `[sound-probe] ${new Date().toISOString()}\n`);
// To a file as well as stdout: Electron's stdout through a pipe is block buffered (see wizard-layout-probe.mjs).
const say = (line) => { console.log(line); try { appendFileSync(LOG, `${line}\n`); } catch { /* the console has it */ } };

// NEVER A WINDOW, not even Electron's own. An error in the main process is shown in a dialog box by
// default, and a dialog box is a window on his screen that waits for a click: every way this can fail
// is written to the log instead, and the process ends. (esbuild is imported inside `run` for the
// same reason: an import that fails up here fails before anything could catch it.) And it cannot
// wait for ever: four minutes, and it is over.
dialog.showErrorBox = (title, content) => { say(`[sound-probe] ${title}: ${content}`); };
const die = (err) => { say(`[sound-probe] FAILED ${err?.stack ?? err}`); app.exit(1); };
process.on('uncaughtException', die);
process.on('unhandledRejection', die);
setTimeout(() => die(new Error('NOT DONE AFTER FOUR MINUTES')), 240_000).unref();

app.setPath('userData', join(TMP, 'userdata'));
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const dB = (x) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(1)}` : '-inf');
const ms = (x) => (x === null || x === undefined ? 'n/a' : x.toFixed(x < 10 ? 2 : 1));

function floats(b64) {
  const bytes = Buffer.from(b64, 'base64');
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

/** Interleaved stereo floats as a 24-bit PCM WAV. */
function wav(interleaved, gain = 1) {
  const n = interleaved.length;
  const buf = Buffer.alloc(44 + n * 3);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 3, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2 * 3, 28); buf.writeUInt16LE(2 * 3, 32); buf.writeUInt16LE(24, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 3, 40);
  for (let i = 0; i < n; i++) buf.writeIntLE(Math.round(Math.max(-1, Math.min(1, interleaved[i] * gain)) * 8388607), 44 + i * 3, 3);
  return buf;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function page(language, sounds, speech, wake, ceiling, latency) {
  const drives = new Map(language.rows.map((r) => [r.sound, r]));
  const row = (s) => {
    const lang = drives.get(s.cue);
    const recipe = language.recipes[s.cue];
    return `<tr>
      <th>${esc(s.name)}<small>${esc(s.mode)}${recipe ? ` · ${recipe.cls} · ${recipe.db} dB` : ''}</small></th>
      <td class="what">${esc(s.what)}${lang ? `<small>DRIVEN BY ${esc(lang.drives)}.</small>` : ''}</td>
      <td><audio controls preload="none" src="as-played/${s.name}.wav"></audio></td>
      <td><audio controls preload="none" src="inspect/${s.name}.wav"></audio></td>
      <td class="n">${ms(s.ms)}</td><td class="n">${dB(s.peakDb)}</td><td class="n">${dB(s.rmsDb)}</td><td class="n">${Math.round(s.centroidHz)}</td><td class="n">${s.onset ? ms(s.onset.tenthMs) : '—'}</td>
    </tr>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Workbench sound previews</title>
<style>
  :root { --p0: #04090F; --p1: #0B1E36; --p2: #12466E; --p3: #1F80B8; --p4: #48C8F0; --p5: #B8F4FF; --p6: #FFFFFF; }
  html, body { margin: 0; background: var(--p0); color: var(--p5); font: 13px/1.5 "Departure Mono", ui-monospace, Consolas, monospace; }
  main { max-width: 1280px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 22px; color: var(--p6); margin: 0 0 4px; letter-spacing: 1px; }
  h2 { font-size: 13px; color: var(--p4); margin: 36px 0 8px; letter-spacing: 2px; border-bottom: 1px solid var(--p2); padding-bottom: 4px; }
  p, li { max-width: 86ch; color: var(--p5); }
  .note { border: 1px solid var(--p3); padding: 10px 14px; background: var(--p1); max-width: 86ch; }
  .note b { color: var(--p6); }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; vertical-align: top; padding: 8px 10px 8px 0; border-bottom: 1px solid var(--p1); }
  thead th { color: var(--p4); font-weight: normal; letter-spacing: 1px; white-space: nowrap; border-bottom: 1px solid var(--p2); }
  tbody th { color: var(--p6); font-weight: normal; white-space: nowrap; }
  small { display: block; color: var(--p3); letter-spacing: 0.5px; }
  td.what { min-width: 28ch; }
  td.n { text-align: right; white-space: nowrap; color: var(--p4); }
  audio { width: 220px; height: 30px; }
  .wide { overflow-x: auto; }
  code { color: var(--p6); }
</style></head><body><main>
<h1>WORKBENCH SOUND</h1>
<p>Synthesised by <code>tools/workbench-sound-probe.mjs</code> on ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC, through the real map and the real synth, offline. Nothing here is a recording, and nobody has heard any of it yet: every level, length and pitch is a start.</p>
<p class="note"><b>HOW TO LISTEN.</b> Set your volume where JARVIS's voice is comfortable, then play the <b>AS PLAYED</b> column: that is each sound exactly as the window would play it at the default setting (<code>subtle</code>, level ${language.defaultLevel}). They are quiet on purpose. The <b>TO INSPECT</b> column is the same sound made loud enough to hear its shape (its peak raised to -12 dBFS); it is <b>not</b> how loud it will be. Start with <code>a-visit</code>, at the bottom: the family in order, on the real camera.</p>

<h2>THE SOUNDS</h2>
<div class="wide"><table>
<thead><tr><th>SOUND</th><th>WHAT IT IS</th><th>AS PLAYED</th><th>TO INSPECT</th><th>MS</th><th>PEAK dBFS</th><th>RMS dBFS</th><th>CENTROID Hz</th><th>ONSET MS</th></tr></thead>
<tbody>
${sounds.map(row).join('\n')}
</tbody></table></div>
<p>MS is the part within 40 dB of the sound's own peak. PEAK and RMS are of the AS PLAYED file. ONSET is from the moment the sound is asked for to the first sample at a tenth of its peak, before the device (below).</p>

<h2>WITH JARVIS IN THE ROOM</h2>
<p><audio controls preload="none" src="as-played/under-speech.wav"></audio> <audio controls preload="none" src="inspect/under-speech.wav"></audio></p>
<p>Three taps and a sweep of the grid. The window is told JARVIS is speaking (levels at 0.6) from 0.5 s to 1.6 s; there is no voice in the file. The tap alone peaks at ${dB(speech.aloneDb)} dBFS; the tap under his voice at ${dB(speech.underDb)} (<b>${dB(speech.duckDb)} dB</b>); the sweep under his voice is ${dB(speech.sweepDb)} (nothing); the tap after he stops is back at ${dB(speech.afterDb)}. (No two taps are the same sample for sample: the click in a tap is a band of running noise, and its peak moves a decibel or two from one to the next.)</p>
<p>After the wake word nothing may sound for 1.5 s. Rendered: a tap struck 150 ms before the wake peaks at ${dB(wake.beforeDb)} dBFS; 60 to 100 ms after the wake what is left of it is at ${dB(wake.cutDb)}; two taps and a sweep through the hold come out at ${dB(wake.holdDb)}; a tap after the hold is at ${dB(wake.afterDb)}.</p>

<h2>NOTHING CAN BE LOUD</h2>
<div class="wide"><table>
<thead><tr><th>STRUCK AT ONCE, MASTER AT 1 (FULL, LEVEL 1)</th><th>ASKED FOR, dBFS</th><th>CAME OUT, dBFS</th><th>SAMPLES OVER ${dB(ceiling[0].ceilingDb)}</th></tr></thead>
<tbody>${ceiling.map((c) => `<tr><th>${esc(c.label)}</th><td class="n">${dB(c.askedDb)}</td><td class="n">${dB(c.peakDb)}</td><td class="n">${c.samplesOver}</td></tr>`).join('\n')}</tbody></table></div>
<p>ASKED FOR is the same strike rendered with the limiter taken out. In every row no sample came out louder than it was asked for, and none that was asked for under the knee (-18 dBFS) was changed.</p>
<p>The ceiling is ${dB(ceiling[0].ceilingDb)} dBFS before the master; at the default (<code>subtle</code>, ${language.defaultLevel}) it is ${dB(ceiling[0].ceilingDb + 20 * Math.log10(language.subtleTrim * language.defaultLevel))} dBFS.</p>

<h2>LATENCY</h2>
<ul>
<li>The call: <code>event()</code> ${(latency.eventMs.p50 * 1000).toFixed(0)} µs at p50, ${(latency.eventMs.p95 * 1000).toFixed(0)} µs at p95; a frame of <code>quantities()</code> ${(latency.frameMs.p50 * 1000).toFixed(1)} µs at p50, ${(latency.frameMs.p95 * 1000).toFixed(1)} µs at p95.</li>
<li>The graph: the first sample of a sound is ${ms(latency.chainFirstSampleMs)} ms after it is asked for. The limiter adds nothing. (Chromium's own compressor would have added ${ms(latency.compressorDelayMs)} ms and made everything ${dB(latency.compressorMakeupDb)} dB louder.)</li>
<li>The audio thread picks a sound up at its next block of 128 samples: at most ${ms(latency.quantumMs)} ms at 48 kHz.</li>
<li>The device: <b>not measured</b>. What the browser buffers and what the output device adds can only be read from an AudioContext that is running, and this probe starts none. In the window, <code>stats()</code> reads both live (<code>baseLatencyMs</code>, <code>outputLatencyMs</code>).</li>
</ul>
</main></body></html>
`;
}

async function run() {
  say(`[sound-probe] temporary files: ${TMP}`);
  say(`[sound-probe] output: ${OUT}`);
  const { build } = await import('esbuild');
  await build({
    entryPoints: [join(REPO, 'tools', 'workbench-sound-probe.page.mjs')], bundle: true, format: 'iife', globalName: 'SoundProbe', logLevel: 'warning',
    alias: { '@shared': join(REPO, 'packages/shared') }, outfile: join(TMP, 'SoundProbe.js')
  });
  writeFileSync(join(TMP, 'index.html'), '<!doctype html><meta charset="utf-8"><body><script src="SoundProbe.js"></script>');

  const win = new BrowserWindow({ show: false, width: 320, height: 200, frame: false, webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false } });
  win.webContents.setAudioMuted(true);
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2 && !message.includes('Security Warning')) say(`[page] ${message}`); });
  await win.loadFile(join(TMP, 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  let failed = 0;

  const language = await js('SoundProbe.language()');
  const sounds = await js('SoundProbe.sounds()');
  const speech = await js('SoundProbe.underSpeech()');
  const wake = await js('SoundProbe.afterWake()');
  const ceiling = await js('SoundProbe.ceiling()');
  const latency = await js('SoundProbe.latency()');
  win.destroy();

  mkdirSync(join(OUT, 'as-played'), { recursive: true });
  mkdirSync(join(OUT, 'inspect'), { recursive: true });
  const save = (name, audio, peakDb) => {
    const data = floats(audio);
    writeFileSync(join(OUT, 'as-played', `${name}.wav`), wav(data));
    // To inspect: the peak at -12 dBFS, and never more than 48 dB of lift (a silent file stays silent).
    const lift = Number.isFinite(peakDb) ? Math.min(48, -12 - peakDb) : 0;
    writeFileSync(join(OUT, 'inspect', `${name}.wav`), wav(data, Math.pow(10, lift / 20)));
  };

  say(`[sound] as played at the default setting (subtle, level ${language.defaultLevel}); full only where marked. 48 kHz.`);
  say(`[sound] ${'name'.padEnd(24)} ${'mode'.padEnd(7)} ${'ms'.padStart(7)} ${'peak'.padStart(7)} ${'rms'.padStart(7)} ${'centroid'.padStart(9)} ${'onset'.padStart(6)}  voices started at (ms)`);
  for (const s of sounds) {
    save(s.name, s.audio, s.peakDb);
    say(`[sound] ${s.name.padEnd(24)} ${s.mode.padEnd(7)} ${ms(s.ms).padStart(7)} ${dB(s.peakDb).padStart(7)} ${dB(s.rmsDb).padStart(7)} ${String(Math.round(s.centroidHz)).padStart(6)} Hz ${(s.onset ? ms(s.onset.tenthMs) : '—').padStart(6)}  ${s.starts.length > 14 ? `${s.starts.reduce((n, x) => n + x.voices, 0)} voices` : s.starts.map((x) => `${Math.round(x.ms)}${x.voices > 1 ? `x${x.voices}` : ''}`).join(' ')}`);
    if (s.unheard) { failed++; say(`[sound] ${s.name}: ${s.unheard} voices were asked for and not played`); }
    if (!Number.isFinite(s.peakDb)) { failed++; say(`[sound] ${s.name}: SILENT`); }
  }

  save('under-speech', speech.audio, speech.aloneDb);
  say(`[speech] a tap alone ${dB(speech.aloneDb)} dBFS; under his voice (levels 0.6) ${dB(speech.underDb)} (${dB(speech.duckDb)} dB); a sweep of the grid under his voice ${dB(speech.sweepDb)}; a tap after he stops ${dB(speech.afterDb)}. Voices started at ${speech.starts.join(', ')} ms.`);
  if (!(speech.duckDb <= -5 && speech.duckDb >= -13)) { failed++; say('[speech] FAILED: the duck is not between 6 and 12 dB (give or take the click)'); }
  if (speech.sweepDb > -100) { failed++; say('[speech] FAILED: the grid ticked under his voice'); }
  // (No two taps are the same sample for sample: the click is a band of running noise. Within 3 dB is the same tap.)
  if (Math.abs(speech.afterDb - speech.aloneDb) > 3) { failed++; say('[speech] FAILED: it did not come back'); }
  say(`[wake] a tap 150 ms before the wake ${dB(wake.beforeDb)} dBFS; 60 to 100 ms after the wake ${dB(wake.cutDb)}; two taps and a sweep through the 1.5 s hold ${dB(wake.holdDb)}; a tap after it ${dB(wake.afterDb)}.`);
  if (wake.holdDb > -90) { failed++; say('[wake] FAILED: something sounded in the hold'); }

  let over = 0;
  for (const c of ceiling) {
    say(`[ceiling] ${c.label.padEnd(68)} asked ${dB(c.askedDb).padStart(6)} dBFS, came out ${dB(c.peakDb).padStart(6)} dBFS; samples over ${dB(c.ceilingDb)}: ${c.samplesOver}; louder than asked: ${c.samplesLouderThanAsked}; changed under the knee: ${c.samplesBentUnderTheKnee}`);
    // Never over the ceiling, never louder than what was asked for, and untouched where it had no business.
    if (c.samplesOver > 0 || c.peakDb > c.ceilingDb + 1e-6 || c.samplesLouderThanAsked > 0 || c.samplesBentUnderTheKnee > 0) over++;
  }
  failed += over;
  say(`[ceiling] ${over ? 'FAILED: see above' : `PASS: nothing leaves the limiter above ${dB(ceiling[0].ceilingDb)} dBFS; at the default setting that is ${dB(ceiling[0].ceilingDb + 20 * Math.log10(language.subtleTrim * language.defaultLevel))} dBFS`}`);

  say(`[latency] the call: event() ${(latency.eventMs.p50 * 1000).toFixed(1)} / ${(latency.eventMs.p95 * 1000).toFixed(1)} us, a frame of quantities() ${(latency.frameMs.p50 * 1000).toFixed(2)} / ${(latency.frameMs.p95 * 1000).toFixed(2)} us (p50 / p95, timed 200 at a time; the page's clock resolves ${ms(latency.clockResolutionMs)} ms; ${latency.eventsStarted} voices started)`);
  say(`[latency] the graph: first sample ${ms(latency.chainFirstSampleMs)} ms after the call. A DynamicsCompressorNode would add ${ms(latency.compressorDelayMs)} ms and ${dB(latency.compressorMakeupDb)} dB of make-up gain.`);
  say(`[latency] the audio thread: the next block of 128 samples, at most ${ms(latency.quantumMs)} ms at 48 kHz.`);
  say('[latency] NOT measured: what the browser buffers for the device and what the device adds. Both need an AudioContext that is running, and this probe starts none; in the window, stats() reads them live.');

  writeFileSync(join(OUT, 'index.html'), page(language, sounds, speech, wake, ceiling, latency));
  const strip = (s) => { const { audio: _audio, ...rest } = s; return rest; };
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ at: new Date().toISOString(), sampleRate: SR, language, sounds: sounds.map(strip), speech: strip(speech), wake, ceiling, latency }, null, 2));
  say(`[sound-probe] ${sounds.length + 1} sounds written twice (as-played, inspect) with index.html and report.json to ${OUT}`);
  return failed ? 1 : 0;
}

app.whenReady().then(run).then((code) => app.exit(code)).catch(die);
