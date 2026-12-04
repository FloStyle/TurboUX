// tux asset shim for single-file builds. Plain browser JavaScript, no dependency.
//
// The page refers to assets with project-relative paths ("img/a.png"), often built
// at run time (template strings, path constants). In a single file there is no
// folder next to the page, so this shim maps each such path to a Blob URL made
// from an embedded table. It runs first in <head>, before every page script.
//
// Input, set by the build just before this code in the same <script>:
//   window.__TUX_ASSETS__    { "img/a.png": ["image/png", "<base64>"] | ["=", "<other key>"] }
//   window.__TUX_SHIM_CONF__ { dirs: ["img", ...] }
// Output: window.__TUX_SHIM__ = { resolve(url), original(url), missing: [...], stats() }
(function () {
  'use strict';
  var W = window;
  var TABLE = W.__TUX_ASSETS__ || {};
  var CONF = W.__TUX_SHIM_CONF__ || {};
  var DIRS = (CONF.dirs || []).map(function (d) { return d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
  if (!DIRS.length) return;
  var dirRe = new RegExp('^(?:' + DIRS.join('|') + ')/');
  // A path inside a text (HTML or CSS): it starts after a quote, "(", "=", "," or a space.
  var textRe = new RegExp('(^|["\'(=,\\s])((?:\\./)?(?:' + DIRS.join('|') + ')/[^"\'()\\s<>,]+)', 'g');
  var quickRe = new RegExp('(?:' + DIRS.join('|') + ')/');
  var docBase = location.href.replace(/[?#].*$/, '').replace(/[^\/]*$/, '');
  var cache = Object.create(null);
  var back = Object.create(null);
  var missing = [];
  var missingSet = Object.create(null);
  var n = { calls: 0, resolved: 0, blobs: 0, blobBytes: 0, rewrites: 0, observed: 0 };

  // URL -> project-relative asset path, or null when it is not an asset URL.
  function toPath(u) {
    if (u == null) return null;
    var s = String(u).trim();
    if (!s || /^(blob:|data:|javascript:|about:|#)/i.test(s)) return null;
    if (s.indexOf(docBase) === 0) s = s.slice(docBase.length);
    else if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return null;
    s = s.replace(/[?#].*$/, '');
    while (s.slice(0, 2) === './') s = s.slice(2);
    if (s.charAt(0) === '/') s = s.replace(/^\/+/, '');
    try { s = decodeURIComponent(s); } catch (e) { /* keep the raw path */ }
    return dirRe.test(s) ? s : null;
  }

  function entry(p, depth) {
    var e = TABLE[p];
    if (e && e[0] === '=' && (depth || 0) < 4) return entry(e[1], (depth || 0) + 1);
    return e;
  }

  function blobFor(p) {
    if (cache[p]) return cache[p];
    var e = entry(p);
    if (!e) return null;
    var bin = atob(e[1]);
    var len = bin.length, bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: e[0] }));
    cache[p] = url; back[url] = p;
    n.blobs++; n.blobBytes += len;
    return url;
  }

  function noteMissing(p) {
    if (missingSet[p]) return;
    missingSet[p] = 1; missing.push(p);
    if (W.console && console.warn) console.warn('[tux-shim] asset not embedded: ' + p);
  }

  // Any URL in, a usable URL out. Unknown asset paths are recorded and returned as is.
  function resolve(u) {
    n.calls++;
    var p = toPath(u);
    if (!p) return u;
    var b = blobFor(p);
    if (!b) { noteMissing(p); return u; }
    n.resolved++;
    return b;
  }

  // Rewrite the asset paths inside an HTML or CSS text.
  function rewrite(text) {
    if (typeof text !== 'string' || !quickRe.test(text)) return text;
    textRe.lastIndex = 0;
    var out = text.replace(textRe, function (all, pre, path) {
      var r = resolve(path);
      return r === path ? all : pre + r;
    });
    if (out !== text) n.rewrites++;
    return out;
  }

  function wrapSetter(proto, name, fn) {
    if (!proto) return;
    var d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || !d.set || !d.configurable) return;
    Object.defineProperty(proto, name, {
      configurable: true, enumerable: d.enumerable, get: d.get,
      set: function (v) { d.set.call(this, fn(v, this)); }
    });
  }
  function wrapMethod(obj, name, make) {
    if (!obj || typeof obj[name] !== 'function') return;
    var orig = obj[name];
    obj[name] = make(orig);
  }

  // 1. URL properties of elements (new Image(), video.src, three.js ImageLoader, ...).
  var urlProps = [
    [W.HTMLImageElement, 'src'], [W.HTMLMediaElement, 'src'], [W.HTMLSourceElement, 'src'],
    [W.HTMLVideoElement, 'poster'], [W.HTMLScriptElement, 'src'], [W.HTMLLinkElement, 'href'],
    [W.HTMLEmbedElement, 'src'], [W.HTMLIFrameElement, 'src'], [W.HTMLInputElement, 'src'], [W.HTMLTrackElement, 'src']
  ];
  urlProps.forEach(function (x) { if (x[0]) wrapSetter(x[0].prototype, x[1], resolve); });

  // 2. Attributes.
  var urlAttrs = { src: 1, poster: 1, href: 1, 'xlink:href': 1, data: 1 };
  function fixAttr(name, value) {
    var k = String(name).toLowerCase();
    if (urlAttrs[k]) return resolve(value);
    if (k === 'style' || k === 'srcset') return rewrite(String(value));
    return value;
  }
  wrapMethod(Element.prototype, 'setAttribute', function (orig) {
    return function (name, value) { return orig.call(this, name, fixAttr(name, value)); };
  });
  wrapMethod(Element.prototype, 'setAttributeNS', function (orig) {
    return function (ns, name, value) { return orig.call(this, ns, name, fixAttr(name, value)); };
  });

  // 3. HTML text: innerHTML, outerHTML, insertAdjacentHTML, document.write, fragments.
  wrapSetter(Element.prototype, 'innerHTML', rewrite);
  wrapSetter(Element.prototype, 'outerHTML', rewrite);
  if (W.ShadowRoot) wrapSetter(ShadowRoot.prototype, 'innerHTML', rewrite);
  wrapMethod(Element.prototype, 'insertAdjacentHTML', function (orig) {
    return function (pos, html) { return orig.call(this, pos, rewrite(html)); };
  });
  ['write', 'writeln'].forEach(function (m) {
    wrapMethod(Document.prototype, m, function (orig) {
      return function () { return orig.apply(this, Array.prototype.map.call(arguments, rewrite)); };
    });
  });
  if (W.Range) wrapMethod(Range.prototype, 'createContextualFragment', function (orig) {
    return function (html) { return orig.call(this, rewrite(html)); };
  });
  if (W.DOMParser) wrapMethod(DOMParser.prototype, 'parseFromString', function (orig) {
    return function (s, type) { return orig.call(this, rewrite(s), type); };
  });
  // <style> text set from script.
  wrapSetter(Node.prototype, 'textContent', function (v, el) { return el && el.nodeName === 'STYLE' ? rewrite(v) : v; });

  // 4. Inline styles and style sheets.
  var SD = W.CSSStyleDeclaration && CSSStyleDeclaration.prototype;
  if (SD) {
    wrapSetter(SD, 'cssText', rewrite);
    wrapMethod(SD, 'setProperty', function (orig) {
      return function (name, value, prio) { return orig.call(this, name, rewrite(value), prio); };
    });
    ['background', 'backgroundImage', 'background-image', 'borderImage', 'border-image', 'borderImageSource',
      'border-image-source', 'listStyle', 'list-style', 'listStyleImage', 'list-style-image', 'mask', 'maskImage',
      'mask-image', 'webkitMask', 'webkitMaskImage', '-webkit-mask', '-webkit-mask-image', 'content', 'cursor', 'src']
      .forEach(function (p) { wrapSetter(SD, p, rewrite); });
  }
  if (W.CSSStyleSheet) {
    var SS = CSSStyleSheet.prototype;
    wrapMethod(SS, 'insertRule', function (orig) { return function (r, i) { return orig.call(this, rewrite(r), i); }; });
    wrapMethod(SS, 'replaceSync', function (orig) { return function (t) { return orig.call(this, rewrite(t)); }; });
    wrapMethod(SS, 'replace', function (orig) { return function (t) { return orig.call(this, rewrite(t)); }; });
  }
  if (W.FontFace) {
    var FF = W.FontFace;
    W.FontFace = function (family, source, desc) {
      return new FF(family, typeof source === 'string' ? rewrite(source) : source, desc);
    };
    W.FontFace.prototype = FF.prototype;
  }

  // 5. Network APIs: fetch and XMLHttpRequest (three.js FileLoader uses fetch).
  if (W.fetch) {
    var F = W.fetch;
    W.fetch = function (input, init) {
      if (typeof input === 'string' || (W.URL && input instanceof URL)) input = resolve(String(input));
      else if (input && input.url && toPath(input.url)) {
        var r = resolve(input.url);
        if (r !== input.url) input = new Request(r, input);
      }
      return F.call(this, input, init);
    };
  }
  if (W.XMLHttpRequest) wrapMethod(XMLHttpRequest.prototype, 'open', function (orig) {
    return function (method, url) {
      var a = Array.prototype.slice.call(arguments);
      a[1] = resolve(url);
      return orig.apply(this, a);
    };
  });

  // 6. Safety net: anything that reached the DOM another way (parser, cloneNode,
  // an API not hooked above). Mutation callbacks run before the next paint.
  function fixNode(el) {
    if (!el || el.nodeType !== 1) return;
    for (var k in urlAttrs) {
      var v = el.getAttribute(k);
      if (v && toPath(v)) { var r = resolve(v); if (r !== v) { el.setAttribute(k, r); n.observed++; } }
    }
    var s = el.getAttribute('style');
    if (s && quickRe.test(s)) { var rs = rewrite(s); if (rs !== s) { el.setAttribute('style', rs); n.observed++; } }
    if (el.nodeName === 'STYLE' && quickRe.test(el.textContent)) { el.textContent = el.textContent; n.observed++; }
  }
  function fixTree(root) {
    fixNode(root);
    if (root.querySelectorAll) {
      var all = root.querySelectorAll('[src],[poster],[href],[style],[data],style');
      for (var i = 0; i < all.length; i++) fixNode(all[i]);
    }
  }
  if (W.MutationObserver) {
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === 'attributes') fixNode(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) fixTree(m.addedNodes[j]);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'poster', 'href', 'style', 'data'] });
  }

  W.__TUX_SHIM__ = {
    resolve: resolve,
    rewrite: rewrite,
    // Blob URL -> project path, so tools can compare a single-file build with a served one.
    original: function (u) { return back[u] || (typeof u === 'string' ? u.replace(/blob:[^"')\s]+/g, function (b) { return back[b] || b; }) : u); },
    missing: missing,
    stats: function () {
      return { assets: Object.keys(TABLE).length, calls: n.calls, resolved: n.resolved, blobs: n.blobs,
        blobBytes: n.blobBytes, rewrites: n.rewrites, observedFixes: n.observed, missing: missing.length };
    }
  };
})();
