// Test script for the PNG Squeeze entry (test-only, not part of the entry).
// Generates five synthetic 1280x720 stored PNGs (photo-like gradient, flat
// UI, bitmap text, noise, transparent capture), runs main.ts on them, and
// verifies each output decodes pixel-identical to its input. Usage:
//   node test.mjs
// Exit code 0 when every output is pixel-exact, else 1.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(fileURLToPath(new URL('.', import.meta.url)));
const W = 1280;
const H = 720;

// Deterministic PRNG (mulberry32) so the test images never change.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
const ascii = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}
// Stored PNG: colour type 6, every row unfiltered, zlib in stored blocks.
function storedPng(rgba) {
  const stride = W * 4;
  const raw = new Uint8Array(H * (stride + 1));
  for (let y = 0; y < H; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const z = new Uint8Array(2 + raw.length + 5 * blocks + 4);
  z[0] = 0x78; z[1] = 0x01;
  let at = 2;
  for (let k = 0; k < blocks; k++) {
    const from = k * 65535;
    const len = Math.min(65535, raw.length - from);
    z[at] = k === blocks - 1 ? 1 : 0;
    z[at + 1] = len & 0xff; z[at + 2] = len >>> 8;
    z[at + 3] = ~len & 0xff; z[at + 4] = (~len >>> 8) & 0xff;
    z.set(raw.subarray(from, from + len), at + 5);
    at += 5 + len;
  }
  new DataView(z.buffer).setUint32(at, adler32(raw));
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, W); v.setUint32(4, H);
  ihdr[8] = 8; ihdr[9] = 6;
  const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))]);
}

// Minimal PNG decoder (colour types 0/2/3/4/6, filters 0-4) for verification.
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header = { width: dv.getUint32(0), height: dv.getUint32(4), colourType: data[9] };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    else throw new Error(`unsupported chunk ${type}`);
  }
  const bpp = CHANNELS[header.colourType];
  const stride = header.width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(header.height * stride);
  for (let y = 0; y < header.height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    else if (ft === 2) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    else if (ft === 3) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    else if (ft === 4) for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      samples[o + i] = raw[src + i] + paeth(a, b, c);
    } else throw new Error(`bad filter ${ft}`);
  }
  const n = header.width * header.height;
  const rgba = new Uint8Array(n * 4);
  const ct = header.colourType;
  if (ct === 6) rgba.set(samples);
  else if (ct === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (ct === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = palette[e * 3]; rgba[d + 1] = palette[e * 3 + 1]; rgba[d + 2] = palette[e * 3 + 2];
      rgba[d + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
  }
  return rgba;
}

// --- Synthetic test images (deterministic) ---
function gradientPhoto() {
  const r = rng(11);
  const img = new Uint8Array(W * H * 4);
  const blobs = Array.from({ length: 24 }, () => [r() * W, r() * H, 60 + r() * 260, r() * 256, r() * 256, r() * 256]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = (y * W + x) * 4;
      let rr = (x / W) * 200 + 20;
      let gg = (y / H) * 180 + 30;
      let bb = 128 + 90 * Math.sin(x / 97) * Math.cos(y / 113);
      for (const [cx, cy, rad, cr, cg, cb] of blobs) {
        const dist = Math.hypot(x - cx, y - cy) / rad;
        if (dist < 1) {
          const wgt = (1 - dist) * 0.5;
          rr += (cr - rr) * wgt; gg += (cg - gg) * wgt; bb += (cb - bb) * wgt;
        }
      }
      img[d] = Math.max(0, Math.min(255, rr | 0));
      img[d + 1] = Math.max(0, Math.min(255, gg | 0));
      img[d + 2] = Math.max(0, Math.min(255, bb | 0));
      img[d + 3] = 255;
    }
  }
  return img;
}
function flatUI() {
  const r = rng(22);
  const img = new Uint8Array(W * H * 4);
  const palette = [[245, 245, 245], [255, 255, 255], [33, 37, 41], [13, 110, 253], [220, 53, 69], [25, 135, 84], [255, 193, 7], [108, 117, 125]];
  img.fill(245);
  for (let i = 0; i < W * H; i++) img[i * 4 + 3] = 255;
  for (let k = 0; k < 60; k++) {
    const [cr, cg, cb] = palette[k % palette.length];
    const x0 = (r() * (W - 200)) | 0;
    const y0 = (r() * (H - 120)) | 0;
    const wdt = 40 + ((r() * 200) | 0);
    const hgt = 20 + ((r() * 100) | 0);
    for (let y = y0; y < Math.min(H, y0 + hgt); y++) {
      for (let x = x0; x < Math.min(W, x0 + wdt); x++) {
        const d = (y * W + x) * 4;
        img[d] = cr; img[d + 1] = cg; img[d + 2] = cb;
      }
    }
  }
  return img;
}
function bitmapText() {
  // 8x8 bitmap font for 'A'..'Z' rows: text lines on a white document.
  const r = rng(33);
  const img = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { img[i * 4] = 255; img[i * 4 + 1] = 255; img[i * 4 + 2] = 255; img[i * 4 + 3] = 255; }
  const glyph = (ch, gx, gy) => {
    // Pseudo-glyph: deterministic 8x8 pattern from the char code.
    const g = rng(ch * 7919 + 13);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        if (g() > 0.45) {
          const x = gx + col * 2;
          const y = gy + row * 2;
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
            const d = ((y + dy) * W + x + dx) * 4;
            img[d] = 20; img[d + 1] = 20; img[d + 2] = 20;
          }
        }
      }
    }
  };
  const lines = ['THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG', 'PACK MY BOX WITH FIVE DOZEN LIQUOR JUGS', '0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  lines.forEach((line, li) => {
    [...line].forEach((ch, ci) => glyph(ch.charCodeAt(0), 40 + ci * 18, 60 + li * 40));
  });
  // Grey text lines below, like a document body.
  for (let k = 0; k < 400; k++) {
    const y0 = 220 + ((r() * 420) | 0);
    const x0 = 40 + ((r() * 900) | 0);
    const len = 60 + ((r() * 200) | 0);
    for (let x = x0; x < Math.min(W - 40, x0 + len); x++) {
      const d = (y0 * W + x) * 4;
      img[d] = 120; img[d + 1] = 120; img[d + 2] = 120;
    }
  }
  return img;
}
function noiseImage() {
  const r = rng(44);
  const img = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H * 4; i += 4) {
    img[i] = (r() * 256) | 0;
    img[i + 1] = (r() * 256) | 0;
    img[i + 2] = (r() * 256) | 0;
    img[i + 3] = 255;
  }
  return img;
}
function transparentCapture() {
  const r = rng(55);
  const img = new Uint8Array(W * H * 4);
  // Transparent background with an opaque rounded window and soft shadow.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = (y * W + x) * 4;
      const inWin = x > 120 && x < 1160 && y > 80 && y < 640;
      const edge = Math.min(x - 120, 1160 - x, y - 80, 640 - y);
      if (inWin) {
        img[d] = 250; img[d + 1] = 250; img[d + 2] = 250; img[d + 3] = 255;
      } else if (edge > -24 && edge <= 0) {
        // Soft shadow: partial alpha, colour varies (the hard case).
        const a = Math.max(0, Math.min(255, 120 + edge * 5 + ((r() * 20) | 0)));
        img[d] = 30; img[d + 1] = 30; img[d + 2] = 30; img[d + 3] = a;
      } else {
        img[d] = (r() * 256) | 0; img[d + 1] = (r() * 256) | 0; img[d + 2] = (r() * 256) | 0; img[d + 3] = 0;
      }
    }
  }
  return img;
}

// --- Run ---
const cases = [
  ['t001-gradient', 'photo-like gradients', gradientPhoto()],
  ['t002-flat-ui', 'flat UI areas', flatUI()],
  ['t003-text', 'bitmap text + document', bitmapText()],
  ['t004-noise', 'full noise (worst case)', noiseImage()],
  ['t005-alpha', 'transparent capture + soft shadow', transparentCapture()],
];
const inDir = join(DIR, '.test-in');
const outDir = join(DIR, '.test-out');
rmSync(inDir, { recursive: true, force: true });
rmSync(outDir, { recursive: true, force: true });
for (const [id, , img] of cases) {
  mkdirSync(join(inDir, id), { recursive: true });
  writeFileSync(join(inDir, id, 'image.png'), storedPng(img));
}
const t0 = Date.now();
execFileSync(process.execPath, [join(DIR, 'main.ts')], {
  env: { ...process.env, MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: outDir },
  stdio: 'inherit',
});
const ms = Date.now() - t0;
let allExact = true;
console.log('\ncase                    input       output      ratio  exact');
for (const [id, label, img] of cases) {
  const outPath = join(outDir, id, 'image.png');
  const inBytes = statSync(join(inDir, id, 'image.png')).size;
  const outBytes = existsSync(outPath) ? statSync(outPath).size : -1;
  let exact = false;
  if (outBytes > 0) {
    const decoded = decodePng(new Uint8Array(readFileSync(outPath)));
    exact = decoded.length === img.length && decoded.every((v, i) => v === img[i]);
  }
  allExact &&= exact;
  console.log(`${id} ${label.padEnd(32)} ${String(inBytes).padStart(9)} ${String(outBytes).padStart(9)} ${(outBytes / inBytes).toFixed(3).padStart(6)}  ${exact}`);
}
console.log(`\n5/5 pixel-exact: ${allExact} — runtime ${(ms / 1000).toFixed(1)}s for 5 images`);
rmSync(inDir, { recursive: true, force: true });
rmSync(outDir, { recursive: true, force: true });
if (!allExact) process.exit(1);
