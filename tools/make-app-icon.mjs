#!/usr/bin/env node
/**
 * npm run icon:app
 *
 * The console's home-screen icon, for an iPhone, an iPad or any device that "installs" the page
 * (docs/12-CONSOLE.md § On an iPhone or iPad). It is the tray's JARVIS orb (assets/tray/tray-32.png,
 * from `npm run icon:tray`), enlarged by a whole number so every art pixel stays a square, centred
 * on the hologram window's near-black. No transparency: iOS paints a transparent icon on black and
 * masks the corners itself.
 *
 * Writes into src/renderer/public/, which Vite copies beside index.html, so the remote server
 * (src/main/services/remote-server.ts) serves them as plain files: app-icon-180.png (Apple's
 * touch icon), app-icon-192.png and app-icon-512.png (the web manifest's). Checked in.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(repo, 'src', 'renderer', 'public');
const orb = PNG.sync.read(readFileSync(join(repo, 'assets', 'tray', 'tray-32.png')));
const BACK = [0x04, 0x09, 0x0f];
const RING = [0x12, 0x46, 0x6e];

function render(size) {
  // The largest whole multiple that leaves at least an eighth of the icon as margin on each side.
  const scale = Math.max(1, Math.floor((size * 0.74) / orb.width));
  const drawn = orb.width * scale;
  const off = Math.floor((size - drawn) / 2);
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < size * size; i += 1) {
    png.data[i * 4] = BACK[0]; png.data[i * 4 + 1] = BACK[1]; png.data[i * 4 + 2] = BACK[2]; png.data[i * 4 + 3] = 255;
  }
  // A one-art-pixel frame in the console's line colour, inside the area iOS rounds off.
  const inset = Math.floor(size * 0.06);
  for (let y = inset; y < size - inset; y += 1) {
    for (let x = inset; x < size - inset; x += 1) {
      const edge = x < inset + scale || x >= size - inset - scale || y < inset + scale || y >= size - inset - scale;
      if (!edge) continue;
      const i = (y * size + x) * 4;
      png.data[i] = RING[0]; png.data[i + 1] = RING[1]; png.data[i + 2] = RING[2];
    }
  }
  for (let y = 0; y < orb.height; y += 1) {
    for (let x = 0; x < orb.width; x += 1) {
      const s = (y * orb.width + x) * 4;
      if (orb.data[s + 3] === 0) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const i = ((off + y * scale + dy) * size + off + x * scale + dx) * 4;
          png.data[i] = orb.data[s]; png.data[i + 1] = orb.data[s + 1]; png.data[i + 2] = orb.data[s + 2]; png.data[i + 3] = 255;
        }
      }
    }
  }
  return PNG.sync.write(png);
}

mkdirSync(outDir, { recursive: true });
for (const size of [180, 192, 512]) {
  writeFileSync(join(outDir, `app-icon-${size}.png`), render(size));
  console.log(`wrote src/renderer/public/app-icon-${size}.png`);
}
