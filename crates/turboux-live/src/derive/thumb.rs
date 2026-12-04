//! Thumbnails of golden pictures (`GET /live/<id>/thumb/<state>.png?w=N`).
//!
//! Port of `thumbDataUri`, `downscale` and `encodeJpeg` of `tux/lib/flow-image.mjs` and of
//! `decodePng` of `tux/lib/golden-png.mjs`. The JPEG bytes are equal to the bytes of the
//! reference for the same picture and quality, and the disk cache uses the same key and file
//! name, so the Node server and this one can share a cache folder.
//!
//! Differences from the reference, on purpose:
//! - The PNG decoder is the `png` crate. It checks the chunk CRCs and the zlib checksum (the
//!   reference ignores them), so a damaged file is refused instead of drawn.
//! - Bit depths 1, 2, 4 and 16 and interlaced pictures are read (the reference refuses them).
//!   A low depth gray sample is scaled to 0..255 (`v * 255 / max`); a 16-bit sample keeps its
//!   high byte. A `tRNS` chunk applies to palette pictures only, as in the reference.
//! - A picture above 64 Mpixel or 512 MiB of samples is refused before any allocation.

use std::fmt::Write as _;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Largest picture that the decoder accepts, in pixels.
pub const MAX_PIXELS: u64 = 64 * 1024 * 1024;
/// Largest decoded sample buffer, in bytes.
pub const MAX_DECODED_BYTES: u64 = 512 * 1024 * 1024;
/// Largest thumbnail side, in pixels.
pub const MAX_THUMB_SIDE: u32 = 8192;

/// Errors of the thumbnail path.
#[derive(Debug, thiserror::Error)]
pub enum ThumbError {
    /// The bytes are not a PNG picture that this decoder reads.
    #[error("the golden picture is not a readable PNG: {0}")]
    Decode(String),
    /// The picture, the file or the requested size is above a limit.
    #[error("{what} exceeds {limit}")]
    TooLarge {
        /// What was too large.
        what: &'static str,
        /// The limit, with its unit.
        limit: String,
    },
    /// The requested thumbnail size is zero.
    #[error("the thumbnail size must be at least 1 x 1")]
    EmptySize,
    /// The encoder met a coefficient that the baseline tables cannot code (only at quality
    /// near 100 on extreme pictures; the reference throws there too).
    #[error("the picture cannot be coded as a baseline JPEG at this quality")]
    Encode,
    /// A file operation failed.
    #[error("{op} failed for {path}: {source}")]
    Io {
        /// The operation.
        op: &'static str,
        /// The file.
        path: PathBuf,
        /// The cause.
        #[source]
        source: std::io::Error,
    },
}

fn io_err(op: &'static str, path: &Path, source: std::io::Error) -> ThumbError {
    ThumbError::Io {
        op,
        path: path.to_path_buf(),
        source,
    }
}

/// An RGBA picture, 8 bits per sample, rows from the top.
struct Rgba {
    width: usize,
    height: usize,
    data: Vec<u8>,
}

// ---------------------------------------------------------------------------------------------
// PNG decode

fn sample(row: &[u8], k: usize, depth: u8) -> u16 {
    match depth {
        8 => row.get(k).copied().map_or(0, u16::from),
        16 => row.get(k * 2).copied().map_or(0, u16::from),
        d => {
            let bits = k * usize::from(d);
            let byte = row.get(bits / 8).copied().unwrap_or(0);
            let shift = 8 - u32::from(d) - u32::try_from(bits % 8).unwrap_or(0);
            let mask = (1u16 << d) - 1;
            (u16::from(byte) >> shift) & mask
        }
    }
}

fn decode_png(bytes: &[u8]) -> Result<Rgba, ThumbError> {
    let dec_err = |e: png::DecodingError| ThumbError::Decode(e.to_string());
    let limits = png::Limits {
        bytes: usize::try_from(MAX_DECODED_BYTES).unwrap_or(usize::MAX),
    };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(bytes), limits);
    decoder.set_transformations(png::Transformations::IDENTITY);
    let header = decoder.read_header_info().map_err(dec_err)?;
    let pixels = u64::from(header.width) * u64::from(header.height);
    if pixels == 0 {
        return Err(ThumbError::Decode("the picture has no pixel".to_owned()));
    }
    if pixels > MAX_PIXELS || pixels * 4 > MAX_DECODED_BYTES {
        return Err(ThumbError::TooLarge {
            what: "the golden picture",
            limit: format!("{MAX_PIXELS} pixels"),
        });
    }
    let mut reader = decoder.read_info().map_err(dec_err)?;
    let size = reader
        .output_buffer_size()
        .filter(|n| (*n as u64) <= MAX_DECODED_BYTES)
        .ok_or_else(|| ThumbError::TooLarge {
            what: "the decoded picture",
            limit: format!("{MAX_DECODED_BYTES} bytes"),
        })?;
    let mut raw = vec![0u8; size];
    let frame = reader.next_frame(&mut raw).map_err(dec_err)?;
    let info = reader.info();
    let width = usize::try_from(frame.width).unwrap_or(0);
    let height = usize::try_from(frame.height).unwrap_or(0);
    let line = frame.line_size;
    let depth = frame.bit_depth as u8;
    let max = (1u32 << depth.min(8)) - 1;
    let scale = |v: u16| -> u8 {
        if depth >= 8 {
            u8::try_from(v).unwrap_or(u8::MAX)
        } else {
            u8::try_from(u32::from(v) * 255 / max).unwrap_or(u8::MAX)
        }
    };
    let palette = info.palette.as_deref().unwrap_or(&[]);
    let trns = info.trns.as_deref();
    let channels = frame.color_type.samples();
    let mut data = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        let row = raw.get(y * line..(y + 1) * line).unwrap_or(&[]);
        for x in 0..width {
            let s = |c: usize| sample(row, x * channels + c, depth);
            let px: [u8; 4] = match frame.color_type {
                png::ColorType::Rgba => [scale(s(0)), scale(s(1)), scale(s(2)), scale(s(3))],
                png::ColorType::Rgb => [scale(s(0)), scale(s(1)), scale(s(2)), 255],
                png::ColorType::Grayscale => {
                    let g = scale(s(0));
                    [g, g, g, 255]
                }
                png::ColorType::GrayscaleAlpha => {
                    let g = scale(s(0));
                    [g, g, g, scale(s(1))]
                }
                png::ColorType::Indexed => {
                    // The reference reads a missing palette entry as 0 and a missing tRNS entry
                    // as opaque.
                    let p = usize::from(s(0));
                    let at = |i: usize| palette.get(p * 3 + i).copied().unwrap_or(0);
                    let a = trns.and_then(|t| t.get(p)).copied().unwrap_or(255);
                    [at(0), at(1), at(2), a]
                }
            };
            data.extend_from_slice(&px);
        }
    }
    Ok(Rgba {
        width,
        height,
        data,
    })
}

// ---------------------------------------------------------------------------------------------
// Downscale

// Float steps as in the reference: the block bounds come from `Math.floor` of float products,
// so an uneven size gives the same blocks on both servers.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn downscale(src: &Rgba, out_w: usize, out_h: usize) -> Rgba {
    let mut out = Vec::with_capacity(out_w * out_h * 4);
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
                let start = (yy * src.width + x0) * 4;
                let end = (yy * src.width + x1.min(src.width)) * 4;
                if let Some(px) = src.data.get(start..end) {
                    for p in px.as_chunks::<4>().0 {
                        for (acc, v) in sum.iter_mut().zip(p) {
                            *acc += u64::from(*v);
                        }
                        n += 1;
                    }
                }
            }
            // An integer division equals the truncation of the float mean of the reference.
            for acc in sum {
                out.push(u8::try_from(acc.checked_div(n).unwrap_or(0)).unwrap_or(u8::MAX));
            }
        }
    }
    Rgba {
        width: out_w,
        height: out_h,
        data: out,
    }
}

// ---------------------------------------------------------------------------------------------
// JPEG encode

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
const Q_CHROMA: [u32; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];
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

// `Math.cos((2 * x + 1) * u * Math.PI / 16)` as V8 computes it, by bits: the cosine of the C
// library can differ by one unit in the last place, and that changes coefficients.
#[allow(clippy::unreadable_literal)] // Bit patterns, copied as V8 prints them.
const COS_BITS: [u64; 64] = [
    0x3ff0000000000000,
    0x3fef6297cff75cb0,
    0x3fed906bcf328d46,
    0x3fea9b66290ea1a3,
    0x3fe6a09e667f3bcd,
    0x3fe1c73b39ae68c9,
    0x3fd87de2a6aea964,
    0x3fc8f8b83c69a60d,
    0x3ff0000000000000,
    0x3fea9b66290ea1a3,
    0x3fd87de2a6aea964,
    0xbfc8f8b83c69a608,
    0xbfe6a09e667f3bcc,
    0xbfef6297cff75cb0,
    0xbfed906bcf328d47,
    0xbfe1c73b39ae68c8,
    0x3ff0000000000000,
    0x3fe1c73b39ae68c9,
    0xbfd87de2a6aea962,
    0xbfef6297cff75cb0,
    0xbfe6a09e667f3bce,
    0x3fc8f8b83c69a60c,
    0x3fed906bcf328d44,
    0x3fea9b66290ea1a6,
    0x3ff0000000000000,
    0x3fc8f8b83c69a60d,
    0xbfed906bcf328d46,
    0xbfe1c73b39ae68c8,
    0x3fe6a09e667f3bcb,
    0x3fea9b66290ea1a6,
    0xbfd87de2a6aea965,
    0xbfef6297cff75cb2,
    0x3ff0000000000000,
    0xbfc8f8b83c69a608,
    0xbfed906bcf328d47,
    0x3fe1c73b39ae68c5,
    0x3fe6a09e667f3bce,
    0xbfea9b66290ea1a2,
    0xbfd87de2a6aea971,
    0x3fef6297cff75cb0,
    0x3ff0000000000000,
    0xbfe1c73b39ae68c6,
    0xbfd87de2a6aea96d,
    0x3fef6297cff75cb0,
    0xbfe6a09e667f3bc5,
    0xbfc8f8b83c69a602,
    0x3fed906bcf328d46,
    0xbfea9b66290ea1a1,
    0x3ff0000000000000,
    0xbfea9b66290ea1a4,
    0x3fd87de2a6aea967,
    0x3fc8f8b83c69a61d,
    0xbfe6a09e667f3bc9,
    0x3fef6297cff75cb2,
    0xbfed906bcf328d43,
    0x3fe1c73b39ae68c2,
    0x3ff0000000000000,
    0xbfef6297cff75cb0,
    0x3fed906bcf328d44,
    0xbfea9b66290ea1a2,
    0x3fe6a09e667f3bc4,
    0xbfe1c73b39ae68c2,
    0x3fd87de2a6aea95f,
    0xbfc8f8b83c69a616,
];

/// Huffman code of each symbol: `(code, length)`, length 0 for a symbol of no code.
fn huff_codes(bits: &[u8; 16], vals: &[u8]) -> [(u16, u8); 256] {
    let mut codes = [(0u16, 0u8); 256];
    let mut code: u16 = 0;
    let mut k = 0usize;
    for (len, count) in (1u8..=16).zip(bits) {
        for _ in 0..*count {
            if let Some(v) = vals.get(k) {
                if let Some(slot) = codes.get_mut(usize::from(*v)) {
                    *slot = (code, len);
                }
            }
            code = code.wrapping_add(1);
            k += 1;
        }
        code = code.wrapping_shl(1);
    }
    codes
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn scaled_table(base: &[u32; 64], quality: u8) -> [f64; 64] {
    let q = f64::from(quality.clamp(1, 100));
    let s = if q < 50.0 {
        5000.0 / q
    } else {
        200.0 - q * 2.0
    };
    base.map(|v| {
        ((f64::from(v) * s + 50.0) / 100.0)
            .floor()
            .clamp(1.0, 255.0)
    })
}

/// `Math.round` of JavaScript: a half goes up.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

#[allow(clippy::cast_possible_truncation)]
fn dct_quant(block: &[f64; 64], qt: &[f64; 64], cos: &[f64; 64]) -> [i32; 64] {
    let mut tmp = [0f64; 64];
    for y in 0..8 {
        for u in 0..8 {
            let mut s = 0.0;
            for x in 0..8 {
                s += block.get(y * 8 + x).copied().unwrap_or(0.0)
                    * cos.get(x * 8 + u).copied().unwrap_or(0.0);
            }
            let k = if u == 0 {
                std::f64::consts::FRAC_1_SQRT_2
            } else {
                1.0
            };
            if let Some(t) = tmp.get_mut(y * 8 + u) {
                *t = s * k / 2.0;
            }
        }
    }
    let mut out = [0i32; 64];
    for u in 0..8 {
        for v in 0..8 {
            let mut s = 0.0;
            for y in 0..8 {
                s += tmp.get(y * 8 + u).copied().unwrap_or(0.0)
                    * cos.get(y * 8 + v).copied().unwrap_or(0.0);
            }
            let k = if v == 0 {
                std::f64::consts::FRAC_1_SQRT_2
            } else {
                1.0
            };
            let c = s * k / 2.0;
            let zi = v * 8 + u;
            if let Some(o) = out.get_mut(zi) {
                *o = js_round(c / qt.get(zi).copied().unwrap_or(1.0)) as i32;
            }
        }
    }
    let mut z = [0i32; 64];
    for (slot, from) in z.iter_mut().zip(ZIGZAG) {
        *slot = out.get(from).copied().unwrap_or(0);
    }
    z
}

struct BitWriter {
    bytes: Vec<u8>,
    acc: u32,
    n: u32,
}

impl BitWriter {
    fn put(&mut self, code: u32, len: u32) {
        for i in (0..len).rev() {
            self.acc = ((self.acc << 1) | ((code >> i) & 1)) & 0xff;
            self.n += 1;
            if self.n == 8 {
                let b = u8::try_from(self.acc).unwrap_or(0);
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

fn category(v: i32) -> u32 {
    32 - v.unsigned_abs().leading_zeros()
}

/// The magnitude bits of a value of category `s` (JPEG one's complement for a negative value).
fn magnitude(v: i32, s: u32) -> u32 {
    if v < 0 {
        (v + (1i32 << s) - 1).cast_unsigned()
    } else {
        v.cast_unsigned()
    }
}

struct Tables {
    dc: [(u16, u8); 256],
    ac: [(u16, u8); 256],
}

fn put_symbol(w: &mut BitWriter, table: &[(u16, u8); 256], symbol: u32) -> Result<(), ThumbError> {
    match usize::try_from(symbol).ok().and_then(|i| table.get(i)) {
        Some(&(code, len)) if len > 0 => {
            w.put(u32::from(code), u32::from(len));
            Ok(())
        }
        _ => Err(ThumbError::Encode),
    }
}

fn encode_block(
    w: &mut BitWriter,
    t: &Tables,
    z: &[i32; 64],
    prev_dc: i32,
) -> Result<i32, ThumbError> {
    let dc = z.first().copied().unwrap_or(0);
    let diff = dc - prev_dc;
    let s = category(diff);
    put_symbol(w, &t.dc, s)?;
    if s != 0 {
        w.put(magnitude(diff, s), s);
    }
    let mut run = 0u32;
    for &v in z.iter().skip(1) {
        if v == 0 {
            run += 1;
            continue;
        }
        while run > 15 {
            put_symbol(w, &t.ac, 0xf0)?;
            run -= 16;
        }
        let vs = category(v);
        put_symbol(w, &t.ac, (run << 4) | vs)?;
        w.put(magnitude(v, vs), vs);
        run = 0;
    }
    if run != 0 {
        put_symbol(w, &t.ac, 0x00)?;
    }
    Ok(dc)
}

fn segment(out: &mut Vec<u8>, marker: u8, body: &[u8]) {
    let len = u16::try_from(body.len() + 2)
        .unwrap_or(u16::MAX)
        .to_be_bytes();
    out.extend_from_slice(&[0xff, marker]);
    out.extend_from_slice(&len);
    out.extend_from_slice(body);
}

/// Baseline JPEG, YCbCr 4:2:0, alpha composited on black (`encodeJpeg` of the reference).
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::many_single_char_names,
    clippy::too_many_lines
)]
fn encode_jpeg(img: &Rgba, quality: u8) -> Result<Vec<u8>, ThumbError> {
    let (width, height) = (img.width, img.height);
    if width == 0 || height == 0 {
        return Err(ThumbError::EmptySize);
    }
    let qy = scaled_table(&Q_LUMA, quality);
    let qc = scaled_table(&Q_CHROMA, quality);
    let cos = COS_BITS.map(f64::from_bits);
    let tables = Tables {
        dc: huff_codes(&DC_BITS, &DC_VALS),
        ac: huff_codes(&AC_BITS, &AC_VALS),
    };
    let px = |x: usize, y: usize| -> [f64; 3] {
        let i = ((height - 1).min(y) * width + (width - 1).min(x)) * 4;
        let d = |k: usize| f64::from(img.data.get(i + k).copied().unwrap_or(0));
        let a = d(3) / 255.0;
        [d(0) * a, d(1) * a, d(2) * a]
    };
    let mut w = BitWriter {
        bytes: Vec::with_capacity(width * height / 2),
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
                for (k, slot) in blk.iter_mut().enumerate() {
                    let [r, g, b] = px(mx + ox + k % 8, my + oy + k / 8);
                    *slot = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
                }
                dc_y = encode_block(&mut w, &tables, &dct_quant(&blk, &qy, &cos), dc_y)?;
            }
            for k in 0..64 {
                let (x, y) = (k % 8, k / 8);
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
                if let Some(s) = cb.get_mut(k) {
                    *s = -0.168_736 * r - 0.331_264 * g + 0.5 * b;
                }
                if let Some(s) = cr.get_mut(k) {
                    *s = 0.5 * r - 0.418_688 * g - 0.081_312 * b;
                }
            }
            dc_b = encode_block(&mut w, &tables, &dct_quant(&cb, &qc, &cos), dc_b)?;
            dc_r = encode_block(&mut w, &tables, &dct_quant(&cr, &qc, &cos), dc_r)?;
        }
    }
    w.flush();
    let byte = |v: f64| v as u8;
    let mut dqt = Vec::with_capacity(130);
    dqt.push(0);
    dqt.extend(
        ZIGZAG
            .iter()
            .map(|&i| byte(qy.get(i).copied().unwrap_or(1.0))),
    );
    dqt.push(1);
    dqt.extend(
        ZIGZAG
            .iter()
            .map(|&i| byte(qc.get(i).copied().unwrap_or(1.0))),
    );
    let (h, wd) = (height, width);
    let sof = [
        8,
        ((h >> 8) & 0xff) as u8,
        (h & 0xff) as u8,
        ((wd >> 8) & 0xff) as u8,
        (wd & 0xff) as u8,
        3,
        1,
        0x22,
        0,
        2,
        0x11,
        1,
        3,
        0x11,
        1,
    ];
    let mut dht = Vec::with_capacity(2 + 32 + DC_VALS.len() + AC_VALS.len());
    dht.push(0x00);
    dht.extend_from_slice(&DC_BITS);
    dht.extend_from_slice(&DC_VALS);
    dht.push(0x10);
    dht.extend_from_slice(&AC_BITS);
    dht.extend_from_slice(&AC_VALS);
    let sos = [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0];
    let mut out = Vec::with_capacity(w.bytes.len() + 700);
    out.extend_from_slice(&[0xff, 0xd8]);
    segment(
        &mut out,
        0xe0,
        &[0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
    );
    segment(&mut out, 0xdb, &dqt);
    segment(&mut out, 0xc0, &sof);
    segment(&mut out, 0xc4, &dht);
    segment(&mut out, 0xda, &sos);
    out.extend_from_slice(&w.bytes);
    out.extend_from_slice(&[0xff, 0xd9]);
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// SHA-1 of the cache key

/// SHA-1 (FIPS 180-4). Only the cache key of the reference uses it: it names a file, it does not
/// protect anything.
#[allow(clippy::many_single_char_names)] // The names of the standard.
pub(crate) fn sha1(parts: &[&[u8]]) -> [u8; 20] {
    let mut h: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let total: usize = parts.iter().map(|p| p.len()).sum();
    let mut msg: Vec<u8> = Vec::with_capacity(total + 72);
    for p in parts {
        msg.extend_from_slice(p);
    }
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&((total as u64).wrapping_mul(8)).to_be_bytes());
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (slot, b) in w.iter_mut().zip(chunk.as_chunks::<4>().0) {
            *slot = u32::from_be_bytes(*b);
        }
        for i in 16..80 {
            let at = |k: usize| w.get(k).copied().unwrap_or(0);
            let v = (at(i - 3) ^ at(i - 8) ^ at(i - 14) ^ at(i - 16)).rotate_left(1);
            if let Some(s) = w.get_mut(i) {
                *s = v;
            }
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let t = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        for (slot, v) in h.iter_mut().zip([a, b, c, d, e]) {
            *slot = slot.wrapping_add(v);
        }
    }
    let mut out = [0u8; 20];
    for (dst, v) in out.as_chunks_mut::<4>().0.iter_mut().zip(h) {
        dst.copy_from_slice(&v.to_be_bytes());
    }
    out
}

/// Cache file name of the reference: the first 20 hex digits of
/// `sha1(png bytes + "<w>x<h>q<quality>")`, then `.jpg`.
fn cache_name(png: &[u8], width: u32, height: u32, quality: u8) -> String {
    let suffix = format!("{width}x{height}q{quality}");
    let digest = sha1(&[png, suffix.as_bytes()]);
    let mut name = String::with_capacity(24);
    for b in digest.iter().take(10) {
        let _ = write!(name, "{b:02x}");
    }
    name.push_str(".jpg");
    name
}

// ---------------------------------------------------------------------------------------------
// Public API

fn check_size(width: u32, height: u32) -> Result<(), ThumbError> {
    if width == 0 || height == 0 {
        return Err(ThumbError::EmptySize);
    }
    if width > MAX_THUMB_SIDE || height > MAX_THUMB_SIDE {
        return Err(ThumbError::TooLarge {
            what: "the thumbnail size",
            limit: format!("{MAX_THUMB_SIDE} pixels per side"),
        });
    }
    Ok(())
}

/// Decodes a PNG, downscales it by area average to `width` x `height` and encodes a baseline
/// JPEG at `quality` (1 to 100; other values are clamped). The bytes equal those of the
/// reference (`encodeJpeg(downscale(decodePng(png)))`).
///
/// Fails with [`ThumbError::Decode`] for bytes that are not a readable PNG (bad signature, CRC,
/// truncated data), [`ThumbError::TooLarge`] above 64 Mpixel, 512 MiB of samples or 8192 pixels
/// per thumbnail side (checked before any large allocation), [`ThumbError::EmptySize`] for a
/// zero size and [`ThumbError::Encode`] when the baseline tables cannot code a coefficient.
pub fn jpeg_thumbnail(
    png: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<Vec<u8>, ThumbError> {
    check_size(width, height)?;
    let img = decode_png(png)?;
    let small = downscale(
        &img,
        usize::try_from(width).unwrap_or(1),
        usize::try_from(height).unwrap_or(1),
    );
    encode_jpeg(&small, quality)
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// True for bytes that look like a whole JPEG file (start and end markers).
fn plausible_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9])
}

/// [`jpeg_thumbnail`] of a file, with the disk cache of the reference `thumbDataUri`: the
/// result is kept in `cache_dir/<key>.jpg` (same key and name as the reference, so both
/// servers share the folder). A cache file that is not a whole JPEG is computed again. A new
/// cache file is written to a temporary file and renamed, so a reader never sees half a file.
/// The cache is a speed-up only: a failed cache write still returns the picture.
///
/// Fails like [`jpeg_thumbnail`], with [`ThumbError::TooLarge`] when the file is larger than
/// `max_png_bytes`, and with [`ThumbError::Io`] when the PNG cannot be read.
pub fn cached_jpeg_thumbnail(
    png_file: &Path,
    cache_dir: &Path,
    width: u32,
    height: u32,
    quality: u8,
    max_png_bytes: u64,
) -> Result<Vec<u8>, ThumbError> {
    check_size(width, height)?;
    let file = std::fs::File::open(png_file).map_err(|e| io_err("open", png_file, e))?;
    let len = file
        .metadata()
        .map_err(|e| io_err("inspect", png_file, e))?
        .len();
    let too_large = || ThumbError::TooLarge {
        what: "the golden picture file",
        limit: format!("{max_png_bytes} bytes"),
    };
    if len > max_png_bytes {
        return Err(too_large());
    }
    // The size can change between the stat and the read: read at most the limit plus one byte.
    let mut src = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
    file.take(max_png_bytes.saturating_add(1))
        .read_to_end(&mut src)
        .map_err(|e| io_err("read", png_file, e))?;
    if src.len() as u64 > max_png_bytes {
        return Err(too_large());
    }
    let cached = cache_dir.join(cache_name(&src, width, height, quality));
    if let Ok(bytes) = std::fs::read(&cached) {
        if plausible_jpeg(&bytes) {
            return Ok(bytes);
        }
    }
    let jpg = jpeg_thumbnail(&src, width, height, quality)?;
    let _ = write_cache(cache_dir, &cached, &jpg);
    Ok(jpg)
}

fn write_cache(cache_dir: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(cache_dir)?;
    let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = cache_dir.join(format!(".thumb.tmp-{}-{n}", std::process::id()));
    let result = (|| {
        let mut f = std::fs::File::create_new(&temp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&temp, target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_rgba(w: u32, h: u32, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut e = png::Encoder::new(&mut out, w, h);
            e.set_color(png::ColorType::Rgba);
            e.set_depth(png::BitDepth::Eight);
            let mut wr = e.write_header().unwrap();
            wr.write_image_data(data).unwrap();
        }
        out
    }

    fn formula(w: usize, h: usize, alpha: bool) -> Rgba {
        let mut data = Vec::with_capacity(w * h * 4);
        for y in 0..h {
            for x in 0..w {
                for c in 0..4 {
                    let v = if c == 3 {
                        if alpha {
                            ((x ^ y) * 5) & 255
                        } else {
                            255
                        }
                    } else {
                        (x * 7 + y * 13 + c * 61 + ((x * y) >> 2)) & 255
                    };
                    data.push(u8::try_from(v).unwrap());
                }
            }
        }
        Rgba {
            width: w,
            height: h,
            data,
        }
    }

    /// sha256 of the JPEG bytes of the reference (`digests.mjs`: `encodeJpeg(downscale(img))`
    /// of `tux/lib/flow-image.mjs` on the same formula pictures).
    const REFERENCE: [(&str, &str); 39] = [
        (
            "640x360 96",
            "58d0f7391196efc7da07d786c750dd94d50dd0a9183f21d99decf7e7ec39705f",
        ),
        (
            "640x360 192",
            "3ae92e45d236d884315ca6c5dae6c8e795b0284d451fbb397a6f21454f143a4d",
        ),
        (
            "640x360 256",
            "9f3d44ef952c3e80a3c094c17d84328ebd7b24080b3f306186a8feedcb83d222",
        ),
        (
            "640x360 320",
            "cf2d2a699cf770837fd1752f63c5f2d96873c90ed06cad0bcf9db7f4529c1bdc",
        ),
        (
            "640x360 384",
            "e942617a2ffdbad51221e824fac8a5ab6f106ed92bb6f0df2f81ee274f4fb697",
        ),
        (
            "640x360 480",
            "749590dcf3f46b6d639c4b478105b449987c54fa657279f599161655b05ea318",
        ),
        (
            "640x360 640",
            "315ea66e747c3712aa6f3f4b0fc8e3d72770bdba0dee9ec0a7dfd47a13eb7355",
        ),
        (
            "640x360 960",
            "edac137a82bfe747d3f2476f5d10e11f7df9afb10a8cdf19e4d292da694a55c5",
        ),
        (
            "333x217a 96",
            "f4f1e00627b2f2caa1e4fb194aace502c7cea62ad6d52ffd6eac20c6a0084ca2",
        ),
        (
            "333x217a 192",
            "b4c4a8c40e3bb5e15ae29017cfcb8a4bcc07f1ddd928b6b41dfaec4848e69ef6",
        ),
        (
            "333x217a 256",
            "168ee8883d97ece2d2851075f2ebf79e68019a5881667393aba62a042ec5dbed",
        ),
        (
            "333x217a 320",
            "833d12c0d6ef6eb429b929b9b3b768575b95609995ad19e921f217ad45ed73a7",
        ),
        (
            "333x217a 384",
            "ecb46b33ddaa38f8e3e17576229b7656033888134f7860940e567a5962a369e7",
        ),
        (
            "333x217a 480",
            "875bbc323d05c383254f11cec21460f5bfcb83cbe4c15b5b7d7fd07f76ab99b0",
        ),
        (
            "333x217a 640",
            "f52e49cdcb09a23fd076714141d0297b4b7c3f9ac81e3098482fd89f58bacc43",
        ),
        (
            "333x217a 960",
            "8bd8cb02a59877fb09cdfca023593a1d1b3060a56c8bfe05e6239640cf9e0885",
        ),
        (
            "1x1 96",
            "847dfe6e88baef70b290da0fe369bf5f7669e2e3141186702f69d9413b44befc",
        ),
        (
            "1x1 192",
            "b91774fc28c88b141f0103f8c3b4e03cb553009b500eb6e931b9cf27a8c53290",
        ),
        (
            "1x1 256",
            "d6521dc95404fcf6e1a0157c621e1c6c2dd1a6d404b42aa70991b542cbac862f",
        ),
        (
            "1x1 320",
            "ef43d991e49acb333257cd6c3b3ebf6d1954ec6c1bee860765b864086343a817",
        ),
        (
            "1x1 384",
            "17787ec074bf0c6afbb2a0d82fef9c55a0adfc60459dc4363de7225b4cfedc90",
        ),
        (
            "1x1 480",
            "e4cd05b3eaeeb2b83c25a472c1313f01aed29850cab0a7d0e0abb7c92c44563d",
        ),
        (
            "1x1 640",
            "5e55b7af38623adfa31d68f8fc72873a41963716767db09ac6eb7e6ab9242b88",
        ),
        (
            "1x1 960",
            "c1b8c2588a76df3d8b314257577233c29933d71740ab8bab3879142cde00b407",
        ),
        (
            "97x61a 96",
            "aa4914b59cae677946aeec009eecc02852c6914683742b3b5648142f5af3bd4b",
        ),
        (
            "97x61a 192",
            "8ff85cda1e99b5669a90a97db4d66fa2a9453bc7ec59690da863edcd30fa2166",
        ),
        (
            "97x61a 256",
            "d2dbf4784f2eeeaf5a9e0d1e6fdedd388252477e93ec90e2a65046fd280106ea",
        ),
        (
            "97x61a 320",
            "6ad5ced44b88cf290b5ec482bbe9732c0ae12cd9af951dad0fb80e32264f645a",
        ),
        (
            "97x61a 384",
            "810dd8733811d6531fb4e29fa2b310c898240c87658bc0bd217ba26e16022d46",
        ),
        (
            "97x61a 480",
            "65c908ac1d8495a93ac49447668ab4477297b648b8ee5863e8da51026a4082c3",
        ),
        (
            "97x61a 640",
            "ae33539bffaf78ba501edc0814b687c8c976f2d57b2bcf53b40f1fa55ad9edd1",
        ),
        (
            "97x61a 960",
            "bfd898e19f8fee68f06d8faca3bbf15b48ebbf97ab4b5d401d9279991b79d7ee",
        ),
        (
            "q1",
            "8e020d3ddd4a6b7f94523112f489cba348cf20c2d8d0a55a14e50d4b8990d60d",
        ),
        (
            "q10",
            "2e43722054e6b6f1ddb4a666317d20f5c6267af3f34647d0962887488a842bed",
        ),
        (
            "q49",
            "5728b09c479eaade6f7ca1b23af0abf0ae319f2b19723c51d45f636a4f73c816",
        ),
        (
            "q50",
            "936d78d694c1fa4d9fb3d915cdc0fb3ab5b98275a352cc8f3fc5a1d88b1c4629",
        ),
        (
            "q72",
            "afab6ccc6a1be8b4285984f74aecfc3fd50032683bc893fa18062b121831ffb0",
        ),
        (
            "q90",
            "b9adaf9c5b7b71a68486c835f992fc3755b7a9e6467e8f2647c6fb5c7028819f",
        ),
        (
            "q100",
            "06de228097fe1fa22dea3e5f545d087a491aef83ce5390f4766425c84bdae98e",
        ),
    ];

    #[test]
    fn jpeg_bytes_equal_the_reference() {
        use sha2::Digest;
        let mut seen = 0;
        for (w, h, a) in [
            (640, 360, false),
            (333, 217, true),
            (1, 1, false),
            (97, 61, true),
        ] {
            let img = formula(w, h, a);
            for tw in [96usize, 192, 256, 320, 384, 480, 640, 960] {
                let th = (tw * 9 / 16).max(1);
                let jpg = encode_jpeg(&downscale(&img, tw, th), 72).unwrap();
                let name = format!("{w}x{h}{} {tw}", if a { "a" } else { "" });
                let want = REFERENCE.iter().find(|(n, _)| *n == name).unwrap().1;
                let got = sha2::Sha256::digest(&jpg)
                    .iter()
                    .fold(String::new(), |mut s, b| {
                        let _ = write!(s, "{b:02x}");
                        s
                    });
                assert_eq!(got, want, "{name}");
                seen += 1;
            }
        }
        let q = formula(37, 23, true);
        for qq in [1u8, 10, 49, 50, 72, 90, 100] {
            let got = sha2::Sha256::digest(encode_jpeg(&q, qq).unwrap())
                .iter()
                .fold(String::new(), |mut s, b| {
                    let _ = write!(s, "{b:02x}");
                    s
                });
            assert_eq!(
                got,
                REFERENCE
                    .iter()
                    .find(|(n, _)| *n == format!("q{qq}"))
                    .unwrap()
                    .1
            );
            seen += 1;
        }
        assert_eq!(seen, REFERENCE.len());
    }

    #[test]
    fn sha1_matches_known_vectors() {
        let hex = |d: [u8; 20]| {
            d.iter().fold(String::new(), |mut s, b| {
                let _ = write!(s, "{b:02x}");
                s
            })
        };
        assert_eq!(
            hex(sha1(&[b"abc"])),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            hex(sha1(&[b""])),
            "da39a3ee5e6b4b0d3255bfef95601890afd80709"
        );
        let long = vec![b'a'; 1000];
        assert_eq!(
            hex(sha1(&[&long[..500], &long[500..]])),
            hex(sha1(&[&long]))
        );
    }

    #[test]
    fn hostile_inputs_give_errors() {
        let good = png_rgba(4, 4, &[7u8; 64]);
        assert!(jpeg_thumbnail(&good, 2, 2, 72).is_ok());
        // A file cut after its pixel data (no IEND) is drawn, as by the reference.
        for n in [0, 1, 8, 20, 33, good.len() - 20] {
            assert!(
                jpeg_thumbnail(&good[..n], 2, 2, 72).is_err(),
                "truncated at {n}"
            );
        }
        let mut crc = good.clone();
        crc[29] ^= 0xff; // last byte of the IHDR CRC
        assert!(jpeg_thumbnail(&crc, 2, 2, 72).is_err());
        let mut huge = good.clone();
        huge[16..20].copy_from_slice(&100_000u32.to_be_bytes());
        huge[20..24].copy_from_slice(&100_000u32.to_be_bytes());
        assert!(jpeg_thumbnail(&huge, 2, 2, 72).is_err());
        assert!(matches!(
            jpeg_thumbnail(&good, 0, 2, 72),
            Err(ThumbError::EmptySize)
        ));
        assert!(jpeg_thumbnail(&good, 9000, 2, 72).is_err());
        assert!(jpeg_thumbnail(b"<svg onload=alert(1)>", 2, 2, 72).is_err());
        assert!(jpeg_thumbnail(&[], 2, 2, 72).is_err());
    }

    #[test]
    fn low_and_high_depths_decode() {
        for (ct, depth, samples) in [
            (png::ColorType::Grayscale, png::BitDepth::One, 1usize),
            (png::ColorType::Grayscale, png::BitDepth::Four, 1),
            (png::ColorType::Rgb, png::BitDepth::Sixteen, 3),
            (png::ColorType::Rgba, png::BitDepth::Sixteen, 4),
        ] {
            let (w, h) = (17u32, 9u32);
            let bits = samples * depth as usize;
            let line = (w as usize * bits).div_ceil(8);
            let data: Vec<u8> = (0..line * h as usize)
                .map(|i| u8::try_from(i * 37 % 256).unwrap())
                .collect();
            let mut out = Vec::new();
            {
                let mut e = png::Encoder::new(&mut out, w, h);
                e.set_color(ct);
                e.set_depth(depth);
                let mut wr = e.write_header().unwrap();
                wr.write_image_data(&data).unwrap();
            }
            let img = decode_png(&out).unwrap();
            assert_eq!(img.data.len(), 17 * 9 * 4);
            assert!(jpeg_thumbnail(&out, 8, 4, 72).is_ok());
        }
    }
}
