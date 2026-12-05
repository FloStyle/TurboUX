import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { decodePng, encodePng } from '../../tux/lib/golden-png.mjs';

function sample(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 5) * 11) & 255;
  return { width, height, data };
}

test('PNG round trip with each of the 5 row filters', () => {
  const img = sample(13, 7);
  for (let f = 0; f <= 4; f++) {
    const back = decodePng(encodePng(img, { filter: f }));
    assert.equal(back.width, 13);
    assert.equal(back.height, 7);
    assert.ok(back.data.equals(img.data), `filter ${f}`);
  }
  // Mixed filters per row: the decoder must use the previous decoded row.
  const mixed = decodePng(encodePng(img, { filter: y => y % 5 }));
  assert.ok(mixed.data.equals(img.data));
});

function chunk(type, body) {
  const h = Buffer.alloc(8); h.writeUInt32BE(body.length, 0); h.write(type, 4, 'latin1');
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([h.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([h, body, c]);
}

test('PNG decode of an 8-bit RGB file (color type 2) gives opaque RGBA', () => {
  const w = 2, h = 2;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  // Row 0 filter 0, row 1 filter 2 (Up): second row = first row + delta.
  const raw = Buffer.from([0, 10, 20, 30, 40, 50, 60, 2, 1, 1, 1, 2, 2, 2]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const img = decodePng(png);
  assert.deepEqual([...img.data], [10, 20, 30, 255, 40, 50, 60, 255, 11, 21, 31, 255, 42, 52, 62, 255]);
});

test('PNG decode refuses what it cannot read', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /not a PNG/);
});
