//! Minimal WebSocket client (RFC 6455) for the DevTools endpoint of a browser that this crate
//! started.
//!
//! Scope, and why it is enough: the endpoint is on loopback (`ws://127.0.0.1:<port>/...`), with
//! no TLS, no extension and no subprotocol. DevTools sends text frames; this client also reads
//! binary, fragmented, ping and close frames. A full library (`tokio-tungstenite`) would add
//! about ten crates (`http`, `httparse`, `sha1`, `rand`, `bytes`, `utf-8`, `data-encoding`, ...)
//! for features that this connection never uses.
//!
//! Limits: one message is at most [`MAX_MESSAGE`] bytes; the handshake answer is at most 16 KB.
//! The `Sec-WebSocket-Accept` value is not checked (no SHA-1 here): the peer is the child
//! process of this crate, reached on loopback, and a wrong peer fails at the first CDP answer.

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;

/// Largest message that the reader accepts (a 1920 x 1080 PNG in base64 is under 12 MB).
pub const MAX_MESSAGE: usize = 64 << 20;

/// A received message.
#[derive(Debug)]
pub enum Message {
    /// A text message (UTF-8 checked).
    Text(String),
    /// The peer closed the connection.
    Close,
}

/// The read side of a connection.
pub struct WsReader {
    inner: BufReader<OwnedReadHalf>,
    max: usize,
}

/// The write side of a connection.
pub struct WsWriter {
    inner: OwnedWriteHalf,
    mask_state: u32,
}

/// Opens `ws://host:port/path`. Fails on a bad URL, a refused connection or a handshake answer
/// that is not `101`.
pub async fn connect(url: &str) -> Result<(WsReader, WsWriter), String> {
    let rest = url
        .strip_prefix("ws://")
        .ok_or_else(|| format!("not a ws:// URL: {}", short(url)))?;
    let (host_port, path) = match rest.find('/') {
        Some(i) => rest.split_at(i),
        None => (rest, "/"),
    };
    if !(host_port.starts_with("127.0.0.1:") || host_port.starts_with("localhost:")) {
        return Err(format!(
            "DevTools endpoint is not on loopback: {}",
            short(host_port)
        ));
    }
    let stream = TcpStream::connect(host_port)
        .await
        .map_err(|e| format!("connect {host_port}: {e}"))?;
    stream.set_nodelay(true).ok();
    let (read, mut write) = stream.into_split();
    let mut key = [0u8; 16];
    let seed = seed();
    for (i, b) in key.iter_mut().enumerate() {
        *b = (seed.rotate_left(u32::try_from(i).unwrap_or(0) * 5) & 0xff) as u8;
    }
    let key = base64::engine::general_purpose::STANDARD.encode(key);
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    write
        .write_all(request.as_bytes())
        .await
        .map_err(|e| format!("handshake write: {e}"))?;
    let mut reader = BufReader::new(read);
    let mut head = Vec::with_capacity(256);
    loop {
        let b = reader
            .read_u8()
            .await
            .map_err(|e| format!("handshake read: {e}"))?;
        head.push(b);
        if head.ends_with(b"\r\n\r\n") {
            break;
        }
        if head.len() > 16 * 1024 {
            return Err("handshake answer longer than 16 KB".to_owned());
        }
    }
    let text = String::from_utf8_lossy(&head);
    let status = text.lines().next().unwrap_or("");
    if !status.starts_with("HTTP/1.1 101") {
        return Err(format!("handshake refused: {}", short(status)));
    }
    Ok((
        WsReader {
            inner: reader,
            max: MAX_MESSAGE,
        },
        WsWriter {
            inner: write,
            mask_state: seed | 1,
        },
    ))
}

fn seed() -> u32 {
    let n = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() ^ (d.as_secs() as u32))
        .unwrap_or(0x9e37_79b9);
    n ^ std::process::id().rotate_left(16)
}

fn short(s: &str) -> String {
    s.chars().take(120).collect()
}

impl WsReader {
    /// Reads the next data message. Answers nothing to a ping (the writer is elsewhere): DevTools
    /// does not send pings. Fails on a socket error, a protocol error, a message over the
    /// limit, or text that is not UTF-8.
    pub async fn next(&mut self) -> Result<Message, String> {
        let mut buf: Vec<u8> = Vec::new();
        let mut in_message = false;
        loop {
            let b0 = self.read_u8().await?;
            let b1 = self.read_u8().await?;
            let fin = b0 & 0x80 != 0;
            let opcode = b0 & 0x0f;
            let masked = b1 & 0x80 != 0;
            let len = match b1 & 0x7f {
                126 => u64::from(self.read_u16().await?),
                127 => self.read_u64().await?,
                n => u64::from(n),
            };
            let mut mask = [0u8; 4];
            if masked {
                for m in &mut mask {
                    *m = self.read_u8().await?;
                }
            }
            let len = usize::try_from(len).map_err(|_| "frame length too large".to_owned())?;
            match opcode {
                0x8 => return Ok(Message::Close),
                0x9 | 0xA => {
                    // Control frames carry at most 125 bytes: read and drop.
                    if len > 125 {
                        return Err("control frame longer than 125 bytes".to_owned());
                    }
                    self.skip(len).await?;
                    continue;
                }
                0x0 if !in_message => return Err("continuation frame with no message".to_owned()),
                0x0..=0x2 => {}
                _ => return Err(format!("unknown frame opcode {opcode}")),
            }
            if buf.len().saturating_add(len) > self.max {
                return Err(format!(
                    "message longer than {} MB from the browser",
                    self.max >> 20
                ));
            }
            in_message = true;
            let start = buf.len();
            buf.resize(start + len, 0);
            if let Some(dst) = buf.get_mut(start..) {
                self.inner
                    .read_exact(dst)
                    .await
                    .map_err(|e| format!("read: {e}"))?;
                if masked {
                    for (i, b) in dst.iter_mut().enumerate() {
                        *b ^= mask.get(i % 4).copied().unwrap_or(0);
                    }
                }
            }
            if fin {
                return String::from_utf8(buf)
                    .map(Message::Text)
                    .map_err(|_| "message is not UTF-8".to_owned());
            }
        }
    }

    async fn read_u8(&mut self) -> Result<u8, String> {
        self.inner.read_u8().await.map_err(|e| format!("read: {e}"))
    }
    async fn read_u16(&mut self) -> Result<u16, String> {
        self.inner
            .read_u16()
            .await
            .map_err(|e| format!("read: {e}"))
    }
    async fn read_u64(&mut self) -> Result<u64, String> {
        self.inner
            .read_u64()
            .await
            .map_err(|e| format!("read: {e}"))
    }
    async fn skip(&mut self, mut n: usize) -> Result<(), String> {
        let mut tmp = [0u8; 128];
        while n > 0 {
            let k = n.min(tmp.len());
            let dst = tmp.get_mut(..k).ok_or("skip")?;
            self.inner
                .read_exact(dst)
                .await
                .map_err(|e| format!("read: {e}"))?;
            n -= k;
        }
        Ok(())
    }
}

impl WsWriter {
    /// Sends one text message as one masked frame (a client must mask, RFC 6455 5.3).
    pub async fn send_text(&mut self, text: &str) -> Result<(), String> {
        self.send_frame(0x1, text.as_bytes()).await
    }

    /// Sends a close frame. Errors are ignored by callers: the socket may be gone already.
    pub async fn close(&mut self) -> Result<(), String> {
        self.send_frame(0x8, &[]).await
    }

    async fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), String> {
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(0x80 | opcode);
        let len = payload.len();
        if len < 126 {
            frame.push(0x80 | len as u8);
        } else if let Ok(n) = u16::try_from(len) {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&n.to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        // The mask only defeats proxy cache poisoning (RFC 6455 10.3); loopback has no proxy, so
        // a simple generator is enough.
        self.mask_state ^= self.mask_state << 13;
        self.mask_state ^= self.mask_state >> 17;
        self.mask_state ^= self.mask_state << 5;
        let mask = self.mask_state.to_be_bytes();
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
        self.inner
            .write_all(&frame)
            .await
            .map_err(|e| format!("write: {e}"))
    }
}
