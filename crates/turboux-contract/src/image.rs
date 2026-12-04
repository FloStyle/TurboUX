//! Thumbnails of the flow and tracker pages (`flow-image.mjs` and the decoder of
//! `golden-png.mjs` of the reference): PNG decode, area-average downscale and a baseline JPEG
//! encoder that gives the bytes of the reference encoder.
//!
//! The arithmetic follows the reference step by step (same `f64` operations in the same order,
//! `Math.round` rounding, truncation of a `Buffer` store), so the JPEG bytes are equal.

use std::f64::consts::{FRAC_1_SQRT_2, PI};

use crate::{Error, Result};

/// Largest picture that the decoder accepts: 64 megapixels.
pub const MAX_PIXELS: usize = 64 * 1024 * 1024;

/// An RGBA picture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rgba {
    /// Width in pixels.
    pub width: usize,
    /// Height in pixels.
    pub height: usize,
    /// `width * height * 4` bytes.
    pub data: Vec<u8>,
}

fn be32(b: &[u8], at: usize) -> Option<usize> {
    let x = b.get(at..at + 4)?;
    let v = u32::from_be_bytes([*x.first()?, *x.get(1)?, *x.get(2)?, *x.get(3)?]);
    usize::try_from(v).ok()
}

fn paeth(a: i32, b: i32, c: i32) -> i32 {
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Decodes an 8-bit PNG (gray, gray and alpha, RGB, RGBA, palette; not interlaced) to RGBA.
///
/// Fails with the messages of the reference on another form, and on a short or corrupt stream
/// or a picture above [`MAX_PIXELS`].
#[allow(clippy::many_single_char_names)]
pub fn decode_png(buf: &[u8]) -> Result<Rgba> {
    const SIG: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if buf.get(..8) != Some(&SIG[..]) {
        return Err(Error::fail("not a PNG"));
    }
    let mut off = 8usize;
    let (mut width, mut height, mut depth, mut ctype, mut interlace) =
        (0usize, 0usize, 0u8, 0u8, 0u8);
    let mut palette: &[u8] = &[];
    let mut trns: Option<&[u8]> = None;
    let mut idat: Vec<u8> = Vec::new();
    while off + 8 <= buf.len() {
        let Some(len) = be32(buf, off) else { break };
        let kind = buf.get(off + 4..off + 8).unwrap_or(&[]);
        let end = off.saturating_add(8).saturating_add(len).min(buf.len());
        let body = buf.get(off + 8..end).unwrap_or(&[]);
        off = off.saturating_add(12).saturating_add(len);
        match kind {
            b"IHDR" => {
                width = be32(body, 0).unwrap_or(0);
                height = be32(body, 4).unwrap_or(0);
                depth = body.get(8).copied().unwrap_or(0);
                ctype = body.get(9).copied().unwrap_or(0);
                interlace = body.get(12).copied().unwrap_or(0);
            }
            b"PLTE" => palette = body,
            b"tRNS" => trns = Some(body),
            b"IDAT" => {
                if idat.len() + body.len() > 4 * MAX_PIXELS + 1024 {
                    return Err(Error::fail("PNG data too large"));
                }
                idat.extend_from_slice(body);
            }
            b"IEND" => break,
            _ => {}
        }
    }
    if depth != 8 {
        return Err(Error::fail(format!(
            "PNG bit depth {depth} not supported (8 only)"
        )));
    }
    if interlace != 0 {
        return Err(Error::fail("interlaced PNG not supported"));
    }
    let ch = match ctype {
        0 | 3 => 1,
        2 => 3,
        4 => 2,
        6 => 4,
        _ => return Err(Error::fail(format!("PNG color type {ctype} not supported"))),
    };
    if width == 0 || height == 0 || width.saturating_mul(height) > MAX_PIXELS {
        return Err(Error::fail("PNG size not supported"));
    }
    let stride = width * ch;
    let need = (stride + 1) * height;
    let raw = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, need)
        .map_err(|e| Error::fail(format!("PNG data: {:?}", e.status)))?;
    if raw.len() < need {
        return Err(Error::fail("PNG data too short"));
    }
    let mut px = vec![0u8; stride * height];
    for y in 0..height {
        let f = raw.get(y * (stride + 1)).copied().unwrap_or(0);
        let src = y * (stride + 1) + 1;
        let dst = y * stride;
        for x in 0..stride {
            let v = i32::from(raw.get(src + x).copied().unwrap_or(0));
            let at = |i: Option<usize>| i.and_then(|i| px.get(i)).copied().map_or(0, i32::from);
            let a = at((x >= ch).then(|| dst + x - ch));
            let b = at((y > 0).then(|| dst - stride + x));
            let c = at((x >= ch && y > 0).then(|| dst - stride + x - ch));
            let o = match f {
                0 => v,
                1 => v + a,
                2 => v + b,
                3 => v + ((a + b) >> 1),
                4 => v + paeth(a, b, c),
                _ => return Err(Error::fail(format!("bad PNG filter {f} on row {y}"))),
            };
            if let Some(slot) = px.get_mut(dst + x) {
                *slot = (o & 255) as u8;
            }
        }
    }
    if ctype == 6 {
        return Ok(Rgba {
            width,
            height,
            data: px,
        });
    }
    let mut out = vec![0u8; width * height * 4];
    let g = |i: usize| px.get(i).copied().unwrap_or(0);
    for (i, o) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (r, gg, b, a) = match ctype {
            2 => (g(i * 3), g(i * 3 + 1), g(i * 3 + 2), 255),
            0 => (g(i), g(i), g(i), 255),
            4 => (g(i * 2), g(i * 2), g(i * 2), g(i * 2 + 1)),
            _ => {
                let p = usize::from(g(i));
                let c = |n: usize| palette.get(p * 3 + n).copied().unwrap_or(0);
                let a = trns.and_then(|t| t.get(p)).copied().unwrap_or(255);
                (c(0), c(1), c(2), a)
            }
        };
        *o = [r, gg, b, a];
    }
    Ok(Rgba {
        width,
        height,
        data: out,
    })
}

/// Area average to `out_w` x `out_h` (`downscale`): a byte keeps the integer part of the mean,
/// as a store into a `Buffer` does.
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn downscale(src: &Rgba, out_w: usize, out_h: usize) -> Rgba {
    let mut out = vec![0u8; out_w * out_h * 4];
    let sx = src.width as f64 / out_w as f64;
    let sy = src.height as f64 / out_h as f64;
    for y in 0..out_h {
        let y0 = (y as f64 * sy).floor() as usize;
        let y1 = (y0 + 1).max(((y + 1) as f64 * sy).floor() as usize);
        for x in 0..out_w {
            let x0 = (x as f64 * sx).floor() as usize;
            let x1 = (x0 + 1).max(((x + 1) as f64 * sx).floor() as usize);
            let mut sum = [0u64; 4];
            let mut n = 0u64;
            for yy in y0..y1.min(src.height) {
                for xx in x0..x1.min(src.width) {
                    let i = (yy * src.width + xx) * 4;
                    if let Some(p) = src.data.get(i..i + 4) {
                        for (s, v) in sum.iter_mut().zip(p) {
                            *s += u64::from(*v);
                        }
                    }
                    n += 1;
                }
            }
            let o = (y * out_w + x) * 4;
            if n > 0 {
                if let Some(d) = out.get_mut(o..o + 4) {
                    for (d, s) in d.iter_mut().zip(sum) {
                        *d = (s / n) as u8;
                    }
                }
            }
        }
    }
    Rgba {
        width: out_w,
        height: out_h,
        data: out,
    }
}

const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const Q_LUMA: [u32; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
    92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const Q_CHROMA_HEAD: [u32; 32] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99,
];
// One DC and one AC table (ITU T.81 annex K, luminance) for all components, as the reference.
const DC_BITS: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALS: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

/// Symbol -> (code, length).
fn huff_codes(bits: &[u8; 16], vals: &[u8]) -> [(u32, u32); 256] {
    let mut codes = [(0u32, 0u32); 256];
    let (mut code, mut k) = (0u32, 0usize);
    for (len, n) in (1u32..).zip(bits.iter()) {
        for _ in 0..*n {
            if let Some(&v) = vals.get(k) {
                if let Some(slot) = codes.get_mut(usize::from(v)) {
                    *slot = (code, len);
                }
            }
            code += 1;
            k += 1;
        }
        code <<= 1;
    }
    codes
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn scaled(base: &[u32; 64], quality: u32) -> [u32; 64] {
    let q = f64::from(quality.clamp(1, 100));
    let s = if q < 50.0 {
        5000.0 / q
    } else {
        200.0 - q * 2.0
    };
    let mut out = [0u32; 64];
    for (o, v) in out.iter_mut().zip(base) {
        *o = ((f64::from(*v) * s + 50.0) / 100.0)
            .floor()
            .clamp(1.0, 255.0) as u32;
    }
    out
}

struct Bits {
    bytes: Vec<u8>,
    acc: u32,
    n: u32,
}

impl Bits {
    fn put(&mut self, code: u32, len: u32) {
        for i in (0..len).rev() {
            self.acc = (self.acc << 1) | ((code >> i) & 1);
            self.n += 1;
            if self.n == 8 {
                let b = (self.acc & 0xff) as u8;
                self.bytes.push(b);
                if b == 0xff {
                    self.bytes.push(0);
                }
                self.acc = 0;
                self.n = 0;
            }
        }
    }
    fn flush(&mut self) {
        while self.n != 0 {
            self.put(1, 1);
        }
    }
}

struct Encoder {
    cos: [f64; 64],
    dc: [(u32, u32); 256],
    ac: [(u32, u32); 256],
}

/// `Math.round` to an integer coefficient.
#[allow(clippy::cast_possible_truncation)]
fn round_i32(x: f64) -> i32 {
    crate::js::js_round(x) as i32
}

impl Encoder {
    #[allow(clippy::cast_precision_loss)]
    fn new() -> Self {
        let mut cos = [0f64; 64];
        for (i, c) in cos.iter_mut().enumerate() {
            let (x, u) = (i / 8, i % 8);
            *c = (((2 * x + 1) * u) as f64 * PI / 16.0).cos();
        }
        Encoder {
            cos,
            dc: huff_codes(&DC_BITS, &DC_VALS),
            ac: huff_codes(&AC_BITS, &AC_VALS),
        }
    }

    // Fixed 8 x 8 blocks: every index below is in 0..64 by the loop bounds.
    #[allow(clippy::indexing_slicing)]
    fn dct_quant(&self, block: &[f64; 64], qt: &[u32; 64]) -> [i32; 64] {
        let mut tmp = [0f64; 64];
        let mut out = [0i32; 64];
        for y in 0..8 {
            for u in 0..8 {
                let mut s = 0.0;
                for x in 0..8 {
                    s += block[y * 8 + x] * self.cos[x * 8 + u];
                }
                tmp[y * 8 + u] = s * (if u == 0 { FRAC_1_SQRT_2 } else { 1.0 }) / 2.0;
            }
        }
        for u in 0..8 {
            for v in 0..8 {
                let mut s = 0.0;
                for y in 0..8 {
                    s += tmp[y * 8 + u] * self.cos[y * 8 + v];
                }
                let c = s * (if v == 0 { FRAC_1_SQRT_2 } else { 1.0 }) / 2.0;
                let zi = v * 8 + u;
                out[zi] = round_i32(c / f64::from(qt[zi]));
            }
        }
        let mut z = [0i32; 64];
        for (zv, &i) in z.iter_mut().zip(ZIGZAG.iter()) {
            *zv = out[i];
        }
        z
    }

    #[allow(clippy::cast_sign_loss)]
    fn block(&self, w: &mut Bits, z: &[i32; 64], prev: i32) -> i32 {
        let category = |v: i32| 32 - v.unsigned_abs().leading_zeros();
        let code = |table: &[(u32, u32); 256], sym: u32| {
            table.get(sym as usize).copied().unwrap_or((0, 0))
        };
        let first = z.first().copied().unwrap_or(0);
        let diff = first - prev;
        let s = category(diff);
        let (c, l) = code(&self.dc, s);
        w.put(c, l);
        if s > 0 {
            w.put(
                if diff < 0 {
                    (diff + (1 << s) - 1) as u32
                } else {
                    diff as u32
                },
                s,
            );
        }
        let mut run = 0u32;
        for &v in z.iter().skip(1) {
            if v == 0 {
                run += 1;
                continue;
            }
            while run > 15 {
                let (c, l) = code(&self.ac, 0xf0);
                w.put(c, l);
                run -= 16;
            }
            let vs = category(v);
            let (c, l) = code(&self.ac, (run << 4) | vs);
            w.put(c, l);
            w.put(
                if v < 0 {
                    (v + (1 << vs) - 1) as u32
                } else {
                    v as u32
                },
                vs,
            );
            run = 0;
        }
        if run > 0 {
            let (c, l) = code(&self.ac, 0);
            w.put(c, l);
        }
        first
    }
}

fn segment(out: &mut Vec<u8>, marker: u8, body: &[u8]) {
    let n = body.len() + 2;
    out.extend_from_slice(&[0xff, marker, ((n >> 8) & 0xff) as u8, (n & 0xff) as u8]);
    out.extend_from_slice(body);
}

/// Baseline JPEG, YCbCr 4:2:0, alpha composited on black (`encodeJpeg`). Fails on an empty
/// picture or a side above 65535.
#[allow(clippy::too_many_lines, clippy::cast_possible_truncation)]
pub fn encode_jpeg(img: &Rgba, quality: u32) -> Result<Vec<u8>> {
    let (width, height) = (img.width, img.height);
    if width == 0 || height == 0 || width > 65_535 || height > 65_535 {
        return Err(Error::fail("JPEG size not supported"));
    }
    let enc = Encoder::new();
    let qy = scaled(&Q_LUMA, quality);
    let mut qc_base = [99u32; 64];
    for (d, s) in qc_base.iter_mut().zip(Q_CHROMA_HEAD) {
        *d = s;
    }
    let qc = scaled(&qc_base, quality);
    let px = |x: usize, y: usize| -> [f64; 3] {
        let i = (y.min(height - 1) * width + x.min(width - 1)) * 4;
        let g = |k: usize| f64::from(img.data.get(i + k).copied().unwrap_or(0));
        let a = g(3) / 255.0;
        [g(0) * a, g(1) * a, g(2) * a]
    };
    let mut w = Bits {
        bytes: Vec::with_capacity(width * height / 4),
        acc: 0,
        n: 0,
    };
    let (mut dc_y, mut dc_b, mut dc_r) = (0, 0, 0);
    let mut blk = [0f64; 64];
    let mut cb = [0f64; 64];
    let mut cr = [0f64; 64];
    for my in (0..height).step_by(16) {
        for mx in (0..width).step_by(16) {
            for (ox, oy) in [(0, 0), (8, 0), (0, 8), (8, 8)] {
                for (i, slot) in blk.iter_mut().enumerate() {
                    let (y, x) = (i / 8, i % 8);
                    let [r, g, b] = px(mx + ox + x, my + oy + y);
                    *slot = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
                }
                dc_y = enc.block(&mut w, &enc.dct_quant(&blk, &qy), dc_y);
            }
            for i in 0..64 {
                let (y, x) = (i / 8, i % 8);
                let (mut r, mut g, mut b) = (0.0, 0.0, 0.0);
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let p = px(mx + x * 2 + dx, my + y * 2 + dy);
                    r += p[0];
                    g += p[1];
                    b += p[2];
                }
                r /= 4.0;
                g /= 4.0;
                b /= 4.0;
                if let (Some(c1), Some(c2)) = (cb.get_mut(i), cr.get_mut(i)) {
                    *c1 = -0.168_736 * r - 0.331_264 * g + 0.5 * b;
                    *c2 = 0.5 * r - 0.418_688 * g - 0.081_312 * b;
                }
            }
            dc_b = enc.block(&mut w, &enc.dct_quant(&cb, &qc), dc_b);
            dc_r = enc.block(&mut w, &enc.dct_quant(&cr, &qc), dc_r);
        }
    }
    w.flush();
    let mut out = Vec::with_capacity(w.bytes.len() + 700);
    out.extend_from_slice(&[0xff, 0xd8]);
    segment(
        &mut out,
        0xe0,
        &[0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
    );
    let mut dqt = Vec::with_capacity(130);
    dqt.push(0);
    dqt.extend(
        ZIGZAG
            .iter()
            .map(|&i| qy.get(i).copied().unwrap_or(1) as u8),
    );
    dqt.push(1);
    dqt.extend(
        ZIGZAG
            .iter()
            .map(|&i| qc.get(i).copied().unwrap_or(1) as u8),
    );
    segment(&mut out, 0xdb, &dqt);
    let (h, wd) = (height as u16, width as u16);
    let [h1, h0] = h.to_be_bytes();
    let [w1, w0] = wd.to_be_bytes();
    segment(
        &mut out,
        0xc0,
        &[8, h1, h0, w1, w0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
    );
    let mut dht = vec![0x00];
    dht.extend_from_slice(&DC_BITS);
    dht.extend_from_slice(&DC_VALS);
    dht.push(0x10);
    dht.extend_from_slice(&AC_BITS);
    dht.extend_from_slice(&AC_VALS);
    segment(&mut out, 0xc4, &dht);
    segment(&mut out, 0xda, &[3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]);
    out.extend_from_slice(&w.bytes);
    out.extend_from_slice(&[0xff, 0xd9]);
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// SHA-1 of the thumbnail cache key (the key of the reference cache; not a security use).

/// Incremental SHA-1 (FIPS 180-4).
pub struct Sha1 {
    h: [u32; 5],
    buf: Vec<u8>,
    len: u64,
}

impl Default for Sha1 {
    fn default() -> Self {
        Sha1 {
            h: [
                0x6745_2301,
                0xEFCD_AB89,
                0x98BA_DCFE,
                0x1032_5476,
                0xC3D2_E1F0,
            ],
            buf: Vec::with_capacity(64),
            len: 0,
        }
    }
}

impl Sha1 {
    /// Adds bytes.
    pub fn update(&mut self, data: &[u8]) {
        self.len = self.len.wrapping_add(data.len() as u64);
        self.buf.extend_from_slice(data);
        let full = self.buf.len() / 64 * 64;
        let blocks: Vec<u8> = self.buf.drain(..full).collect();
        for b in blocks.as_chunks::<64>().0 {
            self.block(b);
        }
    }

    /// The digest as 40 lower case hex digits.
    pub fn hex(mut self) -> String {
        let bits = self.len.wrapping_mul(8);
        let mut tail = std::mem::take(&mut self.buf);
        tail.push(0x80);
        while tail.len() % 64 != 56 {
            tail.push(0);
        }
        tail.extend_from_slice(&bits.to_be_bytes());
        for b in tail.as_chunks::<64>().0 {
            self.block(b);
        }
        self.h.iter().map(|v| format!("{v:08x}")).collect()
    }

    fn block(&mut self, b: &[u8]) {
        let mut w = [0u32; 80];
        for (i, c) in b.as_chunks::<4>().0.iter().take(16).enumerate() {
            if let (Some(slot), [a, bb, cc, d]) = (w.get_mut(i), c) {
                *slot = u32::from_be_bytes([*a, *bb, *cc, *d]);
            }
        }
        for i in 16..80 {
            let g = |k: usize| w.get(i - k).copied().unwrap_or(0);
            let v = (g(3) ^ g(8) ^ g(14) ^ g(16)).rotate_left(1);
            if let Some(slot) = w.get_mut(i) {
                *slot = v;
            }
        }
        let [mut a, mut bb, mut c, mut d, mut e] = self.h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((bb & c) | (!bb & d), 0x5A82_7999),
                20..=39 => (bb ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((bb & c) | (bb & d) | (c & d), 0x8F1B_BCDC),
                _ => (bb ^ c ^ d, 0xCA62_C1D6),
            };
            let t = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = bb.rotate_left(30);
            bb = a;
            a = t;
        }
        for (h, v) in self.h.iter_mut().zip([a, bb, c, d, e]) {
            *h = h.wrapping_add(v);
        }
    }
}

/// Cache key of a thumbnail, as `thumbDataUri`: 20 hex digits of `sha1(png + "WxHqQ")`.
pub fn cache_key(png: &[u8], width: usize, height: usize, quality: u32) -> String {
    let mut s = Sha1::default();
    s.update(png);
    s.update(format!("{width}x{height}q{quality}").as_bytes());
    s.hex().chars().take(20).collect()
}

/// The JPEG thumbnail of a PNG (384 x 216, quality 72 by default), from the cache folder when
/// present, else encoded and stored there (best effort: a failed cache write still returns
/// the picture).
pub fn thumbnail(
    png: &[u8],
    width: usize,
    height: usize,
    quality: u32,
    cache_dir: Option<&std::path::Path>,
) -> Result<Vec<u8>> {
    let key = cache_key(png, width, height, quality);
    let file = cache_dir.map(|d| d.join(format!("{key}.jpg")));
    if let Some(f) = &file {
        if let Ok(bytes) = std::fs::read(f) {
            return Ok(bytes);
        }
    }
    let jpg = encode_jpeg(&downscale(&decode_png(png)?, width, height), quality)?;
    if let (Some(f), Some(d)) = (&file, cache_dir) {
        let _ = std::fs::create_dir_all(d);
        let _ = std::fs::write(f, &jpg);
    }
    Ok(jpg)
}

/// `data:image/jpeg;base64,...` of [`thumbnail`] at 384 x 216, quality 72.
pub fn thumb_data_uri(png: &[u8], cache_dir: Option<&std::path::Path>) -> Result<String> {
    let jpg = thumbnail(png, 384, 216, 72, cache_dir)?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        crate::project::base64(&jpg)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_known_values() {
        let h = |d: &[u8]| {
            let mut s = Sha1::default();
            s.update(d);
            s.hex()
        };
        assert_eq!(h(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(h(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        let long = vec![b'a'; 1000];
        let mut s = Sha1::default();
        s.update(&long[..3]);
        s.update(&long[3..]);
        assert_eq!(s.hex(), h(&long));
    }

    #[test]
    fn hostile_pngs_fail_cleanly() {
        assert!(decode_png(b"").is_err());
        assert!(decode_png(b"\x89PNG\r\n\x1a\nxxxx").is_err());
        let mut huge = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        huge.extend_from_slice(&[
            0x7f, 0xff, 0xff, 0xff, 0x7f, 0xff, 0xff, 0xff, 8, 6, 0, 0, 0,
        ]);
        assert!(decode_png(&huge).is_err());
        assert!(encode_jpeg(
            &Rgba {
                width: 0,
                height: 0,
                data: vec![]
            },
            72
        )
        .is_err());
    }

    #[test]
    fn jpeg_of_flat_picture() {
        let img = Rgba {
            width: 20,
            height: 12,
            data: [10u8, 200, 30, 255].repeat(240),
        };
        let jpg = encode_jpeg(&downscale(&img, 10, 6), 72).unwrap();
        assert_eq!(&jpg[..2], &[0xff, 0xd8]);
        assert_eq!(&jpg[jpg.len() - 2..], &[0xff, 0xd9]);
    }
}
