// Minimal PNG codec with node:zlib only (zero dependency).
// decode: 8-bit gray, gray+alpha, RGB, RGBA and palette, no interlace, all 5 row filters.
// encode: 8-bit RGBA. The pixel compare needs exact RGBA values, so no color management.
import { deflateSync, inflateSync, crc32 } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Returns { width, height, data } with data = RGBA bytes (width * height * 4).
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8]; ctype = body[9]; interlace = body[12];
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
  }
  if (depth !== 8) throw new Error(`PNG bit depth ${depth} not supported (8 only)`);
  if (interlace) throw new Error('interlaced PNG not supported');
  const ch = CHANNELS[ctype];
  if (!ch) throw new Error(`PNG color type ${ctype} not supported`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data too short');
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= ch ? px[dst + x - ch] : 0;
      const b = y > 0 ? px[up + x] : 0;
      const c = x >= ch && y > 0 ? px[up + x - ch] : 0;
      let o;
      switch (f) {
        case 0: o = v; break;
        case 1: o = v + a; break;
        case 2: o = v + b; break;
        case 3: o = v + ((a + b) >> 1); break;
        case 4: o = v + paeth(a, b, c); break;
        default: throw new Error(`bad PNG filter ${f} on row ${y}`);
      }
      px[dst + x] = o & 255;
    }
  }
  if (ctype === 6) return { width, height, data: px };
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    if (ctype === 2) { out[o] = px[i * 3]; out[o + 1] = px[i * 3 + 1]; out[o + 2] = px[i * 3 + 2]; out[o + 3] = 255; }
    else if (ctype === 0) { out[o] = out[o + 1] = out[o + 2] = px[i]; out[o + 3] = 255; }
    else if (ctype === 4) { out[o] = out[o + 1] = out[o + 2] = px[i * 2]; out[o + 3] = px[i * 2 + 1]; }
    else { // palette
      const p = px[i];
      out[o] = palette[p * 3]; out[o + 1] = palette[p * 3 + 1]; out[o + 2] = palette[p * 3 + 2];
      out[o + 3] = trns && p < trns.length ? trns[p] : 255;
    }
  }
  return { width, height, data: out };
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

// Encode RGBA. filter: 0..4 for every row, or a function (y) -> filter (tests use it to cover all filters).
export function encodePng({ width, height, data }, { filter = 1, level = 6 } = {}) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = typeof filter === 'function' ? filter(y) : filter;
    const row = y * (stride + 1), src = y * stride, up = src - stride;
    raw[row] = f;
    for (let x = 0; x < stride; x++) {
      const v = data[src + x];
      const a = x >= 4 ? data[src + x - 4] : 0;
      const b = y > 0 ? data[up + x] : 0;
      const c = x >= 4 && y > 0 ? data[up + x - 4] : 0;
      const p = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
      raw[row + 1 + x] = (v - p) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}
