// Fixture: a tiny single-file page with the traps of a real legacy mockup.
// It is generated (not stored as .html) so that git line-end settings cannot
// change its bytes: CRLF and LF lines, UTF-8 text, long and short data URIs,
// a <script> inside an HTML comment, an external script, static and dynamic asset paths.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const bytes = (n, seed) => { const b = Buffer.alloc(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
export const LONG_PNG = bytes(600, 7);       // gives a data URI longer than 512 chars
export const LONG_OTF = bytes(900, 11);
const SHORT_PNG = bytes(30, 3);

export function pageText({ moduleB = 'function b(){ return 2; }', extraScript = '', withStyle2 = true } = {}) {
  const crlf = '\r\n';
  return '<!doctype html>' + crlf +
    '<html><head><meta charset="utf-8"><title>Fixture caf\u00c3\u00a9</title>' + crlf +
    '<!-- a comment with <script>not a block</script> inside -->' + crlf +
    '<style>' + crlf + '@font-face{font-family:F;src:url(fonts/f.ttf) format("truetype")}' + crlf +
    `.icon{background:url(data:image/png;base64,${LONG_PNG.toString('base64')})}` + crlf +
    `.tiny{background:url(data:image/png;base64,${SHORT_PNG.toString('base64')})}` + crlf +
    '.bg{background:url("img/bg.png")}' + crlf + '</style>' + crlf +
    '<script src="vendor/lib.js"></script>' + crlf +
    '</head><body>' + crlf +
    '<div id="S"><img src="img/static.png" alt=""></div>' + crlf +
    '<script>' + crlf + '// ===================== DATA LAYER (read 2026-01-01) =====================' + crlf +
    `const FONT='data:font/otf;base64,${LONG_OTF.toString('base64')}';` + '\n' +
    "const PATH='img/dyn/'; function art(i){ return `${PATH}card${i}.png`; }" + '\n' +
    'function render(){ document.getElementById("S").innerHTML = `<img src="${art(1)}"><video src="video/clip.mp4"></video>`; }' + crlf +
    '</script>' + crlf +
    (withStyle2 ? '<style id="late">/* ===== LATE STYLE ===== */ .x{color:red}</style>' + crlf : '') +
    '<script>' + crlf + '// ===================== MODULE B =====================' + crlf + moduleB + crlf +
    "if(location.protocol=='file:')document.body.insertAdjacentHTML('afterbegin','<div>use a server</div>');" + crlf +
    '</script>' + crlf + extraScript +
    '<script>render();</script>' + '\n' +
    '</body></html>' + crlf;
}

// Write the page and its asset folders into dir. Returns the page path.
export function writeFixture(dir, opts) {
  mkdirSync(join(dir, 'img', 'dyn'), { recursive: true });
  mkdirSync(join(dir, 'fonts'), { recursive: true });
  mkdirSync(join(dir, 'video'), { recursive: true });
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'img', 'bg.png'), bytes(64, 1));
  writeFileSync(join(dir, 'img', 'static.png'), bytes(64, 2));
  writeFileSync(join(dir, 'img', 'dyn', 'card1.png'), bytes(64, 3));
  writeFileSync(join(dir, 'fonts', 'f.ttf'), bytes(128, 4));
  writeFileSync(join(dir, 'video', 'clip.mp4'), bytes(4096, 5));
  writeFileSync(join(dir, 'vendor', 'lib.js'), 'window.LIB = 1;\n');
  writeFileSync(join(dir, 'img', 'Thumbs.db'), 'junk');
  const page = join(dir, 'page.html');
  writeFileSync(page, Buffer.from(pageText(opts), 'latin1'));
  return page;
}
