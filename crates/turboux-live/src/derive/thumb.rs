//! Thumbnails of golden pictures (`GET /live/<id>/thumb/<state>.png?w=N`).
//!
//! The area downscale, the baseline JPEG encoder and the cache key are those of the tool
//! (`turboux_contract::image`: `downscale`, `encode_jpeg`, `cache_key`), which give the bytes
//! of the reference `thumbDataUri`. The disk cache uses the key and the file name of the
//! reference, so the Node server and this one can share a cache folder.
//!
//! What stays here, and why: the service reads golden pictures on request, so it bounds the
//! file it reads, checks a cache file before it serves it, writes the cache atomically (two
//! requests can encode the same picture at once), and decodes with a stricter decoder than the
//! tool (whose decoder follows the loose reference one). Differences from the reference, on
//! purpose:
//! - The PNG decoder is the `png` crate. It checks the chunk CRCs and the zlib checksum (the
//!   reference ignores them), so a damaged file is refused instead of drawn.
//! - Bit depths 1, 2, 4 and 16 and interlaced pictures are read (the reference refuses them).
//!   A low depth gray sample is scaled to 0..255 (`v * 255 / max`); a 16-bit sample keeps its
//!   high byte. A `tRNS` chunk applies to palette pictures only, as in the reference.
//! - A picture above 64 Mpixel or 512 MiB of samples is refused before any allocation.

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

use turboux_contract::image::{cache_key, downscale, encode_jpeg, Rgba};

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
    encode_jpeg(&small, u32::from(quality)).map_err(|_| ThumbError::Encode)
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
    let key = cache_key(
        &src,
        usize::try_from(width).unwrap_or(1),
        usize::try_from(height).unwrap_or(1),
        u32::from(quality),
    );
    let cached = cache_dir.join(format!("{key}.jpg"));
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
    use std::fmt::Write as _;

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
        for qq in [1u32, 10, 49, 50, 72, 90, 100] {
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
