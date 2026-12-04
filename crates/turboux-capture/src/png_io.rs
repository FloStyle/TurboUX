//! PNG decode to 8-bit RGBA and encode, with the `png` crate.
//!
//! The pixel compare needs exact RGBA values: no gamma and no color management is applied. A
//! picture larger than [`MAX_PIXELS`] is refused before its data is read.

use std::io::Cursor;

use crate::error::{CaptureError, CaptureResult};

/// Largest picture accepted: 16384 x 16384 pixels.
pub const MAX_PIXELS: u64 = 16384 * 16384;

/// An RGBA picture: `data.len() == width * height * 4`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Image {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// RGBA bytes, row by row.
    pub data: Vec<u8>,
}

/// Decodes a PNG file (gray, gray and alpha, RGB, RGBA, palette; 16-bit is cut to 8-bit) to
/// RGBA. Fails on a file that is not a PNG, is damaged, or is larger than [`MAX_PIXELS`].
pub fn decode(bytes: &[u8]) -> CaptureResult<Image> {
    if bytes.len() < 8
        || bytes.get(..8) != Some(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][..])
    {
        return Err(CaptureError::Png("not a PNG".to_owned()));
    }
    let mut dec = png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: 1 << 30 });
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec
        .read_info()
        .map_err(|e| CaptureError::Png(e.to_string()))?;
    let (w, h) = {
        let info = reader.info();
        (info.width, info.height)
    };
    if u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err(CaptureError::Png(format!("picture too large: {w} x {h}")));
    }
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| CaptureError::Png("picture too large".to_owned()))?;
    let mut buf = vec![0u8; size];
    let frame = reader
        .next_frame(&mut buf)
        .map_err(|e| CaptureError::Png(e.to_string()))?;
    let n = usize::try_from(u64::from(w) * u64::from(h))
        .map_err(|_| CaptureError::Png("size".to_owned()))?;
    let src = buf.get(..frame.buffer_size()).unwrap_or(&[]);
    let data = match frame.color_type {
        png::ColorType::Rgba => src.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity(n * 4);
            for px in src.chunks_exact(3) {
                out.extend_from_slice(px);
                out.push(255);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity(n * 4);
            for &g in src {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity(n * 4);
            for px in src.chunks_exact(2) {
                if let [g, a] = *px {
                    out.extend_from_slice(&[g, g, g, a]);
                }
            }
            out
        }
        png::ColorType::Indexed => {
            return Err(CaptureError::Png("palette was not expanded".to_owned()));
        }
    };
    if data.len() != n * 4 {
        return Err(CaptureError::Png("PNG data too short".to_owned()));
    }
    Ok(Image {
        width: w,
        height: h,
        data,
    })
}

/// Encodes RGBA as an 8-bit RGBA PNG. Fails when `data` does not match the size.
pub fn encode(img: &Image) -> CaptureResult<Vec<u8>> {
    let expected = u64::from(img.width) * u64::from(img.height) * 4;
    if img.data.len() as u64 != expected {
        return Err(CaptureError::Png(
            "RGBA data does not match the size".to_owned(),
        ));
    }
    let mut out = Vec::with_capacity(img.data.len() / 4 + 64);
    {
        let mut enc = png::Encoder::new(&mut out, img.width, img.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut w = enc
            .write_header()
            .map_err(|e| CaptureError::Png(e.to_string()))?;
        w.write_image_data(&img.data)
            .map_err(|e| CaptureError::Png(e.to_string()))?;
        w.finish().map_err(|e| CaptureError::Png(e.to_string()))?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(w: u32, h: u32) -> Image {
        let n = (w * h * 4) as usize;
        let data = (0..n)
            .map(|i| ((i * 37 + (i >> 5) * 11) & 255) as u8)
            .collect();
        Image {
            width: w,
            height: h,
            data,
        }
    }

    #[test]
    fn round_trip() {
        let img = sample(13, 7);
        assert_eq!(decode(&encode(&img).unwrap()).unwrap(), img);
    }

    #[test]
    fn rgb_decodes_to_opaque_rgba() {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, 2, 2);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[10, 20, 30, 40, 50, 60, 11, 21, 31, 42, 52, 62])
                .unwrap();
        }
        let img = decode(&out).unwrap();
        assert_eq!(
            img.data,
            vec![10, 20, 30, 255, 40, 50, 60, 255, 11, 21, 31, 255, 42, 52, 62, 255]
        );
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        assert!(decode(b"not a png at all").is_err());
        let mut bad = encode(&sample(4, 4)).unwrap();
        let k = bad.len() - 20;
        bad.truncate(k);
        assert!(decode(&bad).is_err());
        assert!(decode(&[]).is_err());
    }
}
