// tux asset shim for single-file builds. No dependency.
//
// The page refers to assets with project-relative paths ("img/a.png"), often built at run time
// (template strings, path constants). In a single file there is no folder next to the page, so
// this shim maps each such path to a Blob URL made from an embedded table. It runs first in
// <head>, before every page script.
//
// Input, set by the build just before this code in the same <script>:
//   window.__TUX_ASSETS__    { "img/a.png": ["image/png", "<base64>"] | ["=", "<other key>"] }
//   window.__TUX_SHIM_CONF__ { dirs: ["img", ...] }
// Output: window.__TUX_SHIM__ = { resolve(url), rewrite(text), original(url), missing: [...], stats() }

import './api';
import { get, isObj } from './guards';

type Fn = (...args: unknown[]) => unknown;
type Entry = [string, string];

(function main(): void {
  const W = window as unknown as { [k: string]: unknown } & Window;
  const G = window as unknown as { [k: string]: unknown };
  const TABLE: { [k: string]: unknown } = isObj(W.__TUX_ASSETS__) ? W.__TUX_ASSETS__ : {};
  const CONF = isObj(W.__TUX_SHIM_CONF__) ? W.__TUX_SHIM_CONF__ : {};
  const dirsRaw = get(CONF, 'dirs');
  const DIRS = (Array.isArray(dirsRaw) ? dirsRaw : []).filter((d): d is string => typeof d === 'string' && d.length > 0 && d.length <= 200)
    .map(d => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!DIRS.length) return;
  const dirRe = new RegExp('^(?:' + DIRS.join('|') + ')/');
  // A path inside a text (HTML or CSS): it starts after a quote, "(", "=", "," or a space.
  const textRe = new RegExp('(^|["\'(=,\\s])((?:\\./)?(?:' + DIRS.join('|') + ')/[^"\'()\\s<>,]+)', 'g');
  const quickRe = new RegExp('(?:' + DIRS.join('|') + ')/');
  const docBase = location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  const cache = new Map<string, string>();
  const back = new Map<string, string>();
  const missing: string[] = [];
  const missingSet = new Set<string>();
  const n = { calls: 0, resolved: 0, blobs: 0, blobBytes: 0, rewrites: 0, observed: 0 };

  // URL -> project-relative asset path, or null when it is not an asset URL.
  function toPath(u: unknown): string | null {
    if (u === null || u === undefined) return null;
    let s = String(u).trim();
    if (!s || /^(blob:|data:|javascript:|about:|#)/i.test(s)) return null;
    if (s.indexOf(docBase) === 0) s = s.slice(docBase.length);
    else if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return null;
    s = s.replace(/[?#].*$/, '');
    while (s.slice(0, 2) === './') s = s.slice(2);
    if (s.charAt(0) === '/') s = s.replace(/^\/+/, '');
    try { s = decodeURIComponent(s); } catch { /* keep the raw path */ }
    return dirRe.test(s) ? s : null;
  }

  function entry(p: string, depth = 0): Entry | null {
    const e = Object.prototype.hasOwnProperty.call(TABLE, p) ? TABLE[p] : undefined;
    if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'string') return null;
    if (e[0] === '=') return depth < 4 ? entry(e[1], depth + 1) : null;
    return [e[0], e[1]];
  }

  function blobFor(p: string): string | null {
    const have = cache.get(p);
    if (have) return have;
    const e = entry(p);
    if (!e) return null;
    const bin = atob(e[1]);
    const len = bin.length, bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: e[0] }));
    cache.set(p, url); back.set(url, p);
    n.blobs++; n.blobBytes += len;
    return url;
  }

  function noteMissing(p: string): void {
    if (missingSet.has(p)) return;
    missingSet.add(p); missing.push(p);
    const c = W['console'] as Console | undefined;
    if (c && c.warn) c.warn('[tux-shim] asset not embedded: ' + p);
  }

  // Any URL in, a usable URL out. Unknown asset paths are recorded and returned as is.
  function resolve(u: unknown): unknown {
    n.calls++;
    const p = toPath(u);
    if (!p) return u;
    const b = blobFor(p);
    if (!b) { noteMissing(p); return u; }
    n.resolved++;
    return b;
  }

  // Rewrite the asset paths inside an HTML or CSS text.
  function rewrite(text: unknown): unknown {
    if (typeof text !== 'string' || !quickRe.test(text)) return text;
    textRe.lastIndex = 0;
    const out = text.replace(textRe, (all: string, pre: string, path: string) => {
      const r = resolve(path);
      return r === path ? all : pre + String(r);
    });
    if (out !== text) n.rewrites++;
    return out;
  }

  function wrapSetter(proto: object | undefined, name: string, fn: (v: unknown, self: unknown) => unknown): void {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || !d.set || !d.configurable) return;
    const set = d.set;
    const desc: PropertyDescriptor = { configurable: true, enumerable: !!d.enumerable, set(this: unknown, v: unknown) { set.call(this, fn(v, this)); } };
    if (d.get) desc.get = d.get;
    Object.defineProperty(proto, name, desc);
  }
  function wrapMethod(obj: object | undefined, name: string, make: (orig: Fn) => Fn): void {
    if (!obj) return;
    const o = obj as { [k: string]: unknown };
    const orig = o[name];
    if (typeof orig !== 'function') return;
    o[name] = make(orig as Fn);
  }
  const proto = (k: string): object | undefined => {
    const c = W[k];
    return typeof c === 'function' && c.prototype ? c.prototype as object : undefined;
  };

  // 1. URL properties of elements (new Image(), video.src, three.js ImageLoader, ...).
  const urlProps: [string, string][] = [
    ['HTMLImageElement', 'src'], ['HTMLMediaElement', 'src'], ['HTMLSourceElement', 'src'],
    ['HTMLVideoElement', 'poster'], ['HTMLScriptElement', 'src'], ['HTMLLinkElement', 'href'],
    ['HTMLEmbedElement', 'src'], ['HTMLIFrameElement', 'src'], ['HTMLInputElement', 'src'], ['HTMLTrackElement', 'src'],
  ];
  for (const [ctor, prop] of urlProps) wrapSetter(proto(ctor), prop, resolve);

  // 2. Attributes.
  const urlAttrs = ['src', 'poster', 'href', 'xlink:href', 'data'];
  function fixAttr(name: unknown, value: unknown): unknown {
    const k = String(name).toLowerCase();
    if (urlAttrs.indexOf(k) >= 0) return resolve(value);
    if (k === 'style' || k === 'srcset') return rewrite(String(value));
    return value;
  }
  wrapMethod(proto('Element'), 'setAttribute', orig => function (this: unknown, name: unknown, value: unknown) { return orig.call(this, name, fixAttr(name, value)); });
  wrapMethod(proto('Element'), 'setAttributeNS', orig => function (this: unknown, ns: unknown, name: unknown, value: unknown) { return orig.call(this, ns, name, fixAttr(name, value)); });

  // 3. HTML text: innerHTML, outerHTML, insertAdjacentHTML, document.write, fragments.
  wrapSetter(proto('Element'), 'innerHTML', rewrite);
  wrapSetter(proto('Element'), 'outerHTML', rewrite);
  wrapSetter(proto('ShadowRoot'), 'innerHTML', rewrite);
  wrapMethod(proto('Element'), 'insertAdjacentHTML', orig => function (this: unknown, pos: unknown, html: unknown) { return orig.call(this, pos, rewrite(html)); });
  for (const m of ['write', 'writeln']) wrapMethod(proto('Document'), m, orig => function (this: unknown, ...args: unknown[]) { return orig.apply(this, args.map(rewrite)); });
  wrapMethod(proto('Range'), 'createContextualFragment', orig => function (this: unknown, html: unknown) { return orig.call(this, rewrite(html)); });
  wrapMethod(proto('DOMParser'), 'parseFromString', orig => function (this: unknown, s: unknown, type: unknown) { return orig.call(this, rewrite(s), type); });
  // <style> text set from script.
  wrapSetter(proto('Node'), 'textContent', (v, el) => typeof el === 'object' && el !== null && (el as { nodeName?: unknown }).nodeName === 'STYLE' ? rewrite(v) : v);

  // 4. Inline styles and style sheets.
  const SD = proto('CSSStyleDeclaration');
  if (SD) {
    wrapSetter(SD, 'cssText', rewrite);
    wrapMethod(SD, 'setProperty', orig => function (this: unknown, name: unknown, value: unknown, prio: unknown) { return orig.call(this, name, rewrite(value), prio); });
    for (const p of ['background', 'backgroundImage', 'background-image', 'borderImage', 'border-image', 'borderImageSource',
      'border-image-source', 'listStyle', 'list-style', 'listStyleImage', 'list-style-image', 'mask', 'maskImage',
      'mask-image', 'webkitMask', 'webkitMaskImage', '-webkit-mask', '-webkit-mask-image', 'content', 'cursor', 'src']) wrapSetter(SD, p, rewrite);
  }
  const SS = proto('CSSStyleSheet');
  if (SS) {
    wrapMethod(SS, 'insertRule', orig => function (this: unknown, r: unknown, i: unknown) { return orig.call(this, rewrite(r), i); });
    wrapMethod(SS, 'replaceSync', orig => function (this: unknown, t: unknown) { return orig.call(this, rewrite(t)); });
    wrapMethod(SS, 'replace', orig => function (this: unknown, t: unknown) { return orig.call(this, rewrite(t)); });
  }
  const FF = W['FontFace'];
  if (typeof FF === 'function') {
    const Ctor = FF as unknown as new (family: unknown, source: unknown, desc: unknown) => object;
    const Wrapped = function (family: unknown, source: unknown, desc: unknown): object {
      return new Ctor(family, typeof source === 'string' ? rewrite(source) : source, desc);
    };
    Wrapped.prototype = Ctor.prototype;
    G['FontFace'] = Wrapped;
  }

  // 5. Network APIs: fetch and XMLHttpRequest (three.js FileLoader uses fetch).
  const F = W['fetch'];
  if (typeof F === 'function') {
    const URLCtor = W['URL'];
    const RequestCtor = W['Request'];
    G['fetch'] = function (this: unknown, input: unknown, init: unknown): unknown {
      let inp = input;
      if (typeof inp === 'string' || (typeof URLCtor === 'function' && inp instanceof (URLCtor as typeof URL))) inp = resolve(String(inp));
      else if (isObj(inp) || (typeof inp === 'object' && inp !== null)) {
        const url = (inp as { url?: unknown }).url;
        if (typeof url === 'string' && toPath(url)) {
          const r = resolve(url);
          if (r !== url && typeof RequestCtor === 'function') inp = new (RequestCtor as typeof Request)(String(r), inp as Request);
        }
      }
      return (F as Fn).call(this, inp, init);
    };
  }
  wrapMethod(proto('XMLHttpRequest'), 'open', orig => function (this: unknown, ...a: unknown[]) {
    a[1] = resolve(a[1]);
    return orig.apply(this, a);
  });

  // 6. Safety net: anything that reached the DOM another way (parser, cloneNode, an API not
  // hooked above). Mutation callbacks run before the next paint.
  function fixNode(el: Node): void {
    if (!el || el.nodeType !== 1) return;
    const e = el as Element;
    for (const k of urlAttrs) {
      const v = e.getAttribute(k);
      if (v && toPath(v)) { const r = resolve(v); if (r !== v) { e.setAttribute(k, String(r)); n.observed++; } }
    }
    const s = e.getAttribute('style');
    if (s && quickRe.test(s)) { const rs = rewrite(s); if (rs !== s) { e.setAttribute('style', String(rs)); n.observed++; } }
    if (e.nodeName === 'STYLE' && quickRe.test(e.textContent || '')) { e.textContent = e.textContent; n.observed++; }
  }
  function fixTree(root: Node): void {
    fixNode(root);
    const q = (root as Partial<ParentNode>).querySelectorAll;
    if (typeof q === 'function') for (const el of Array.from((root as ParentNode).querySelectorAll('[src],[poster],[href],[style],[data],style'))) fixNode(el);
  }
  const MO = W['MutationObserver'];
  if (typeof MO === 'function') {
    new (MO as typeof MutationObserver)(list => {
      for (const m of list) {
        if (m.type === 'attributes') fixNode(m.target);
        else for (const a of Array.from(m.addedNodes)) fixTree(a);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'poster', 'href', 'style', 'data'] });
  }

  W.__TUX_SHIM__ = {
    resolve,
    rewrite,
    // Blob URL -> project path, so tools can compare a single-file build with a served one.
    original: (u: unknown) => back.get(String(u)) || (typeof u === 'string' ? u.replace(/blob:[^"')\s]+/g, b => back.get(b) || b) : u),
    missing,
    stats: () => ({ assets: Object.keys(TABLE).length, calls: n.calls, resolved: n.resolved, blobs: n.blobs,
      blobBytes: n.blobBytes, rewrites: n.rewrites, observedFixes: n.observed, missing: missing.length }),
  };
})();
