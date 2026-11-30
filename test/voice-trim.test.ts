import { describe, expect, it } from 'vitest';
import { trimWavStart } from '../packages/shared/voice-capture.js';

/** A pre-rolled transcript with no wake phrase in it is heard again without the ring (docs/07; review 2026-11-12). */

function wav(samples: number, sampleRate = 16_000): Uint8Array {
  const out = new Uint8Array(44 + samples * 2);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  v.setUint32(4, out.byteLength - 8, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // data
  v.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, i, true);
  return out;
}

describe('trimWavStart', () => {
  it('drops the first ms of samples and rewrites both sizes', () => {
    const cut = trimWavStart(wav(16_000), 250); // one second, cut a quarter
    expect(cut.byteLength).toBe(44 + 12_000 * 2);
    const v = new DataView(cut.buffer);
    expect(v.getUint32(4, true)).toBe(cut.byteLength - 8);
    expect(v.getUint32(40, true)).toBe(12_000 * 2);
    expect(v.getInt16(44, true)).toBe(4000); // the first sample kept is the 4,000th
    expect(v.getUint32(24, true)).toBe(16_000);
  });

  it('reads the sample rate from the header', () => {
    const cut = trimWavStart(wav(48_000, 48_000), 500);
    expect(cut.byteLength).toBe(44 + 24_000 * 2);
  });

  it('returns the WAV as it was for nothing to cut, a cut past the end, or a non-WAV', () => {
    const w = wav(1000);
    expect(trimWavStart(w, 0)).toBe(w);
    expect(trimWavStart(w, 5000)).toBe(w);
    expect(trimWavStart(new Uint8Array(10), 100).byteLength).toBe(10);
    const junk = new Uint8Array(100);
    expect(trimWavStart(junk, 100)).toBe(junk);
  });
});
