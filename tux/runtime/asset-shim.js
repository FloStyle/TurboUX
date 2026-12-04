// Generated from typed/runtime by tools/package-runtime.mjs. Edit the TypeScript source.
"use strict";
(() => {
  // typed/runtime/guards.ts
  function isObj(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function get(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : void 0;
  }

  // typed/runtime/asset-shim.ts
  (function main() {
    const W = window;
    const G = window;
    const TABLE = isObj(W.__TUX_ASSETS__) ? W.__TUX_ASSETS__ : {};
    const CONF = isObj(W.__TUX_SHIM_CONF__) ? W.__TUX_SHIM_CONF__ : {};
    const dirsRaw = get(CONF, "dirs");
    const DIRS = (Array.isArray(dirsRaw) ? dirsRaw : []).filter((d) => typeof d === "string" && d.length > 0 && d.length <= 200).map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!DIRS.length) return;
    const dirRe = new RegExp("^(?:" + DIRS.join("|") + ")/");
    const textRe = new RegExp(`(^|["'(=,\\s])((?:\\./)?(?:` + DIRS.join("|") + `)/[^"'()\\s<>,]+)`, "g");
    const quickRe = new RegExp("(?:" + DIRS.join("|") + ")/");
    const docBase = location.href.replace(/[?#].*$/, "").replace(/[^/]*$/, "");
    const cache = /* @__PURE__ */ new Map();
    const back = /* @__PURE__ */ new Map();
    const missing = [];
    const missingSet = /* @__PURE__ */ new Set();
    const n = { calls: 0, resolved: 0, blobs: 0, blobBytes: 0, rewrites: 0, observed: 0 };
    function toPath(u) {
      if (u === null || u === void 0) return null;
      let s = String(u).trim();
      if (!s || /^(blob:|data:|javascript:|about:|#)/i.test(s)) return null;
      if (s.indexOf(docBase) === 0) s = s.slice(docBase.length);
      else if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return null;
      s = s.replace(/[?#].*$/, "");
      while (s.slice(0, 2) === "./") s = s.slice(2);
      if (s.charAt(0) === "/") s = s.replace(/^\/+/, "");
      try {
        s = decodeURIComponent(s);
      } catch {
      }
      return dirRe.test(s) ? s : null;
    }
    function entry(p, depth = 0) {
      const e = Object.prototype.hasOwnProperty.call(TABLE, p) ? TABLE[p] : void 0;
      if (!Array.isArray(e) || typeof e[0] !== "string" || typeof e[1] !== "string") return null;
      if (e[0] === "=") return depth < 4 ? entry(e[1], depth + 1) : null;
      return [e[0], e[1]];
    }
    function blobFor(p) {
      const have = cache.get(p);
      if (have) return have;
      const e = entry(p);
      if (!e) return null;
      const bin = atob(e[1]);
      const len = bin.length, bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: e[0] }));
      cache.set(p, url);
      back.set(url, p);
      n.blobs++;
      n.blobBytes += len;
      return url;
    }
    function noteMissing(p) {
      if (missingSet.has(p)) return;
      missingSet.add(p);
      missing.push(p);
      const c = W["console"];
      if (c && c.warn) c.warn("[tux-shim] asset not embedded: " + p);
    }
    function resolve(u) {
      n.calls++;
      const p = toPath(u);
      if (!p) return u;
      const b = blobFor(p);
      if (!b) {
        noteMissing(p);
        return u;
      }
      n.resolved++;
      return b;
    }
    function rewrite(text) {
      if (typeof text !== "string" || !quickRe.test(text)) return text;
      textRe.lastIndex = 0;
      const out = text.replace(textRe, (all, pre, path) => {
        const r = resolve(path);
        return r === path ? all : pre + String(r);
      });
      if (out !== text) n.rewrites++;
      return out;
    }
    function wrapSetter(proto2, name, fn) {
      if (!proto2) return;
      const d = Object.getOwnPropertyDescriptor(proto2, name);
      if (!d || !d.set || !d.configurable) return;
      const set = d.set;
      const desc = { configurable: true, enumerable: !!d.enumerable, set(v) {
        set.call(this, fn(v, this));
      } };
      if (d.get) desc.get = d.get;
      Object.defineProperty(proto2, name, desc);
    }
    function wrapMethod(obj, name, make) {
      if (!obj) return;
      const o = obj;
      const orig = o[name];
      if (typeof orig !== "function") return;
      o[name] = make(orig);
    }
    const proto = (k) => {
      const c = W[k];
      return typeof c === "function" && c.prototype ? c.prototype : void 0;
    };
    const urlProps = [
      ["HTMLImageElement", "src"],
      ["HTMLMediaElement", "src"],
      ["HTMLSourceElement", "src"],
      ["HTMLVideoElement", "poster"],
      ["HTMLScriptElement", "src"],
      ["HTMLLinkElement", "href"],
      ["HTMLEmbedElement", "src"],
      ["HTMLIFrameElement", "src"],
      ["HTMLInputElement", "src"],
      ["HTMLTrackElement", "src"]
    ];
    for (const [ctor, prop] of urlProps) wrapSetter(proto(ctor), prop, resolve);
    const urlAttrs = ["src", "poster", "href", "xlink:href", "data"];
    function fixAttr(name, value) {
      const k = String(name).toLowerCase();
      if (urlAttrs.indexOf(k) >= 0) return resolve(value);
      if (k === "style" || k === "srcset") return rewrite(String(value));
      return value;
    }
    wrapMethod(proto("Element"), "setAttribute", (orig) => function(name, value) {
      return orig.call(this, name, fixAttr(name, value));
    });
    wrapMethod(proto("Element"), "setAttributeNS", (orig) => function(ns, name, value) {
      return orig.call(this, ns, name, fixAttr(name, value));
    });
    wrapSetter(proto("Element"), "innerHTML", rewrite);
    wrapSetter(proto("Element"), "outerHTML", rewrite);
    wrapSetter(proto("ShadowRoot"), "innerHTML", rewrite);
    wrapMethod(proto("Element"), "insertAdjacentHTML", (orig) => function(pos, html) {
      return orig.call(this, pos, rewrite(html));
    });
    for (const m of ["write", "writeln"]) wrapMethod(proto("Document"), m, (orig) => function(...args) {
      return orig.apply(this, args.map(rewrite));
    });
    wrapMethod(proto("Range"), "createContextualFragment", (orig) => function(html) {
      return orig.call(this, rewrite(html));
    });
    wrapMethod(proto("DOMParser"), "parseFromString", (orig) => function(s, type) {
      return orig.call(this, rewrite(s), type);
    });
    wrapSetter(proto("Node"), "textContent", (v, el) => typeof el === "object" && el !== null && el.nodeName === "STYLE" ? rewrite(v) : v);
    const SD = proto("CSSStyleDeclaration");
    if (SD) {
      wrapSetter(SD, "cssText", rewrite);
      wrapMethod(SD, "setProperty", (orig) => function(name, value, prio) {
        return orig.call(this, name, rewrite(value), prio);
      });
      for (const p of [
        "background",
        "backgroundImage",
        "background-image",
        "borderImage",
        "border-image",
        "borderImageSource",
        "border-image-source",
        "listStyle",
        "list-style",
        "listStyleImage",
        "list-style-image",
        "mask",
        "maskImage",
        "mask-image",
        "webkitMask",
        "webkitMaskImage",
        "-webkit-mask",
        "-webkit-mask-image",
        "content",
        "cursor",
        "src"
      ]) wrapSetter(SD, p, rewrite);
    }
    const SS = proto("CSSStyleSheet");
    if (SS) {
      wrapMethod(SS, "insertRule", (orig) => function(r, i) {
        return orig.call(this, rewrite(r), i);
      });
      wrapMethod(SS, "replaceSync", (orig) => function(t) {
        return orig.call(this, rewrite(t));
      });
      wrapMethod(SS, "replace", (orig) => function(t) {
        return orig.call(this, rewrite(t));
      });
    }
    const FF = W["FontFace"];
    if (typeof FF === "function") {
      const Ctor = FF;
      const Wrapped = function(family, source, desc) {
        return new Ctor(family, typeof source === "string" ? rewrite(source) : source, desc);
      };
      Wrapped.prototype = Ctor.prototype;
      G["FontFace"] = Wrapped;
    }
    const F = W["fetch"];
    if (typeof F === "function") {
      const URLCtor = W["URL"];
      const RequestCtor = W["Request"];
      G["fetch"] = function(input, init) {
        let inp = input;
        if (typeof inp === "string" || typeof URLCtor === "function" && inp instanceof URLCtor) inp = resolve(String(inp));
        else if (isObj(inp) || typeof inp === "object" && inp !== null) {
          const url = inp.url;
          if (typeof url === "string" && toPath(url)) {
            const r = resolve(url);
            if (r !== url && typeof RequestCtor === "function") inp = new RequestCtor(String(r), inp);
          }
        }
        return F.call(this, inp, init);
      };
    }
    wrapMethod(proto("XMLHttpRequest"), "open", (orig) => function(...a) {
      a[1] = resolve(a[1]);
      return orig.apply(this, a);
    });
    function fixNode(el) {
      if (!el || el.nodeType !== 1) return;
      const e = el;
      for (const k of urlAttrs) {
        const v = e.getAttribute(k);
        if (v && toPath(v)) {
          const r = resolve(v);
          if (r !== v) {
            e.setAttribute(k, String(r));
            n.observed++;
          }
        }
      }
      const s = e.getAttribute("style");
      if (s && quickRe.test(s)) {
        const rs = rewrite(s);
        if (rs !== s) {
          e.setAttribute("style", String(rs));
          n.observed++;
        }
      }
      if (e.nodeName === "STYLE" && quickRe.test(e.textContent || "")) {
        e.textContent = e.textContent;
        n.observed++;
      }
    }
    function fixTree(root) {
      fixNode(root);
      const q = root.querySelectorAll;
      if (typeof q === "function") for (const el of Array.from(root.querySelectorAll("[src],[poster],[href],[style],[data],style"))) fixNode(el);
    }
    const MO = W["MutationObserver"];
    if (typeof MO === "function") {
      new MO((list) => {
        for (const m of list) {
          if (m.type === "attributes") fixNode(m.target);
          else for (const a of Array.from(m.addedNodes)) fixTree(a);
        }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "poster", "href", "style", "data"] });
    }
    W.__TUX_SHIM__ = {
      resolve,
      rewrite,
      // Blob URL -> project path, so tools can compare a single-file build with a served one.
      original: (u) => back.get(String(u)) || (typeof u === "string" ? u.replace(/blob:[^"')\s]+/g, (b) => back.get(b) || b) : u),
      missing,
      stats: () => ({
        assets: Object.keys(TABLE).length,
        calls: n.calls,
        resolved: n.resolved,
        blobs: n.blobs,
        blobBytes: n.blobBytes,
        rewrites: n.rewrites,
        observedFixes: n.observed,
        missing: missing.length
      })
    };
  })();
})();
