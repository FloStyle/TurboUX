// Small pictures for the flow and tracker pages: downscale a golden PNG and encode it as a
// baseline JPEG. Both pages must stay single files of a few MB; an RGBA PNG of a game menu at
// 384 x 216 is about 5 times bigger than a JPEG of the same picture, and Node has no JPEG encoder.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './golden-png.mjs';

// Area average. A golden picture is 1920 x 1080 and the pages use exact divisors, so each
// output pixel is the mean of a whole block; other sizes still work with uneven blocks.
export function downscale({ width, height, data }, outW, outH) {
  const out = Buffer.alloc(outW * outH * 4);
  const sx = width / outW, sy = height / outH;
  for (let y = 0; y < outH; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < outW; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < height; yy++) {
        let i = (yy * width + x0) * 4;
        for (let xx = x0; xx < x1 && xx < width; xx++, i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n++; }
      }
      const o = (y * outW + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return { width: outW, height: outH, data: out };
}

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const Q_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...Array(32).fill(99)];
// One DC and one AC Huffman table (ITU T.81 annex K, luminance) for all three components:
// the AC table holds every run/size symbol, so it is valid for chroma too, and one table less
// means less code to get wrong.
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALS = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
  0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
  0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];

function huffCodes(bits, vals) {
  const codes = new Map();
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) codes.set(vals[k++], [code++, len]);
    code <<= 1;
  }
  return codes;
}
const DC_CODES = huffCodes(DC_BITS, DC_VALS);
const AC_CODES = huffCodes(AC_BITS, AC_VALS);

function scaledTable(base, quality) {
  const q = Math.max(1, Math.min(100, quality));
  const s = q < 50 ? 5000 / q : 200 - q * 2;
  return base.map(v => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
}

const COS = (() => {
  const t = new Float64Array(64);
  for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) t[x * 8 + u] = Math.cos((2 * x + 1) * u * Math.PI / 16);
  return t;
})();

// Separable DCT-II on a level-shifted 8 x 8 block, then quantization in zigzag order.
const TMP = new Float64Array(64), ZZ = new Int32Array(64);
function dctQuant(block, qt, out) {
  const tmp = TMP;
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
    let s = 0;
    for (let x = 0; x < 8; x++) s += block[y * 8 + x] * COS[x * 8 + u];
    tmp[y * 8 + u] = s * (u === 0 ? Math.SQRT1_2 : 1) / 2;
  }
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
    let s = 0;
    for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * COS[y * 8 + v];
    const c = s * (v === 0 ? Math.SQRT1_2 : 1) / 2;
    const zi = v * 8 + u;
    out[zi] = Math.round(c / qt[zi]);
  }
  const z = ZZ;
  for (let i = 0; i < 64; i++) z[i] = out[ZIGZAG[i]];
  return z;
}

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.n = 0; }
  put(code, len) {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1);
      if (++this.n === 8) { this.bytes.push(this.acc); if (this.acc === 0xff) this.bytes.push(0); this.acc = 0; this.n = 0; }
    }
  }
  flush() { while (this.n) this.put(1, 1); }
}

function category(v) { let a = Math.abs(v), s = 0; while (a) { s++; a >>= 1; } return s; }

function encodeBlock(w, z, prevDc) {
  const diff = z[0] - prevDc, s = category(diff);
  const [dc, dl] = DC_CODES.get(s); w.put(dc, dl);
  if (s) w.put(diff < 0 ? diff + (1 << s) - 1 : diff, s);
  let run = 0;
  for (let i = 1; i < 64; i++) {
    const v = z[i];
    if (v === 0) { run++; continue; }
    while (run > 15) { const [c, l] = AC_CODES.get(0xf0); w.put(c, l); run -= 16; }
    const vs = category(v), [c, l] = AC_CODES.get((run << 4) | vs);
    w.put(c, l); w.put(v < 0 ? v + (1 << vs) - 1 : v, vs);
    run = 0;
  }
  if (run) { const [c, l] = AC_CODES.get(0x00); w.put(c, l); }
  return z[0];
}

function segment(marker, body) {
  const head = Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]);
  return Buffer.concat([head, Buffer.from(body)]);
}

// Baseline JPEG, YCbCr 4:2:0. Alpha is composited on black, because the pages show the
// picture on a plain background and a golden stage picture is opaque anyway.
export function encodeJpeg({ width, height, data }, { quality = 72 } = {}) {
  const qy = scaledTable(Q_LUMA, quality), qc = scaledTable(Q_CHROMA, quality);
  const px = (x, y) => {
    const i = (Math.min(height - 1, y) * width + Math.min(width - 1, x)) * 4, a = data[i + 3] / 255;
    return [data[i] * a, data[i + 1] * a, data[i + 2] * a];
  };
  const w = new BitWriter();
  let dcY = 0, dcB = 0, dcR = 0;
  const blk = new Float64Array(64), cb = new Float64Array(64), cr = new Float64Array(64), coef = new Float64Array(64);
  for (let my = 0; my < height; my += 16) for (let mx = 0; mx < width; mx += 16) {
    for (const [ox, oy] of [[0, 0], [8, 0], [0, 8], [8, 8]]) {
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const [r, g, b] = px(mx + ox + x, my + oy + y);
        blk[y * 8 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
      }
      dcY = encodeBlock(w, dctQuant(blk, qy, coef), dcY);
    }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const p = px(mx + x * 2 + dx, my + y * 2 + dy); r += p[0]; g += p[1]; b += p[2]; }
      r /= 4; g /= 4; b /= 4;
      cb[y * 8 + x] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      cr[y * 8 + x] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
    dcB = encodeBlock(w, dctQuant(cb, qc, coef), dcB);
    dcR = encodeBlock(w, dctQuant(cr, qc, coef), dcR);
  }
  w.flush();
  const dqt = [0, ...ZIGZAG.map(i => qy[i]), 1, ...ZIGZAG.map(i => qc[i])];
  const sof = [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const dht = [0x00, ...DC_BITS, ...DC_VALS, 0x10, ...AC_BITS, ...AC_VALS];
  const sos = [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    segment(0xdb, dqt), segment(0xc0, sof), segment(0xc4, dht), segment(0xda, sos),
    Buffer.from(w.bytes), Buffer.from([0xff, 0xd9]),
  ]);
}

// PNG file -> JPEG data URI of the given size. The cache folder keeps the result per source
// hash, so a second run of a page skips the PNG decode (about 0.2 s per 1920 x 1080 picture).
export function thumbDataUri(pngFile, { width = 384, height = 216, quality = 72, cacheDir } = {}) {
  const src = readFileSync(pngFile);
  const key = createHash('sha1').update(src).update(`${width}x${height}q${quality}`).digest('hex').slice(0, 20);
  const cached = cacheDir && join(cacheDir, key + '.jpg');
  let jpg = cached && existsSync(cached) ? readFileSync(cached) : null;
  if (!jpg) {
    jpg = encodeJpeg(downscale(decodePng(src), width, height), { quality });
    if (cached) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(cached, jpg); }
  }
  return 'data:image/jpeg;base64,' + jpg.toString('base64');
}
