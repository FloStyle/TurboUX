// Cleaning of a component template on the DOM (live-contract.md 9.2), by ALLOW-LIST.
//
// The template is parsed by the HTML parser in an inert <template> element (no script runs, no
// resource loads), then this pass keeps only the elements and attributes listed here; anything
// else is removed. The build and the extract pass sanitize the text before (deny-list, in
// tux/lib/overrides.mjs); this pass does not rely on them.
//
// Kept elements (HTML): layout and text elements, lists, tables, img and picture/source, button,
// label, input, select, option, textarea, canvas, progress, meter. Kept elements (SVG): shapes,
// groups, text, gradients, patterns, clip paths, masks, symbols and use. Removed with their
// content: everything else, for example script, style, link, meta, base, iframe, frame, object,
// embed, form, template, slot, noscript, video, audio, foreignObject, animate, set and any
// custom element.
//
// Kept attributes: class, style (with no script URL, expression, @import or binding), title,
// alt, role, dir, lang, hidden, tabindex, width, height, aria-*, data-* (except the two that the
// bridge sets: data-tux-inserted, data-tux-sig), table spans, form-control state attributes,
// SVG geometry and presentation attributes, and URL attributes (src, srcset, href, xlink:href,
// poster) with a safe URL only. Removed: id and name (no duplicate ID, no DOM clobbering), every
// on* handler, srcdoc, action, formaction, and every other attribute.

const HTML_ELEMENTS = new Set(('div span p a b i u s em strong small mark sub sup br hr wbr img picture source ul ol li dl dt dd ' +
  'h1 h2 h3 h4 h5 h6 section article header footer nav aside main figure figcaption blockquote q cite abbr code pre kbd ' +
  'samp var time data label button input select option optgroup textarea fieldset legend table caption thead tbody tfoot ' +
  'tr td th col colgroup canvas progress meter details summary').split(' '));
const SVG_ELEMENTS = new Set(('svg g path rect circle ellipse line polyline polygon text tspan textpath defs lineargradient ' +
  'radialgradient stop use symbol clippath mask pattern title desc image marker').split(' '));
const GLOBAL_ATTRS = new Set('class style title alt role dir lang hidden tabindex width height draggable translate'.split(' '));
const ELEMENT_ATTRS: { readonly [tag: string]: ReadonlySet<string> } = {
  td: new Set(['colspan', 'rowspan', 'headers']), th: new Set(['colspan', 'rowspan', 'headers', 'scope', 'abbr']),
  col: new Set(['span']), colgroup: new Set(['span']), ol: new Set(['start', 'reversed', 'type']), li: new Set(['value']),
  img: new Set(['loading', 'decoding', 'sizes']), source: new Set(['type', 'media', 'sizes']),
  input: new Set(['type', 'value', 'checked', 'disabled', 'readonly', 'min', 'max', 'step', 'placeholder', 'maxlength', 'size']),
  button: new Set(['type', 'disabled', 'value']), select: new Set(['disabled', 'multiple', 'size']), option: new Set(['value', 'selected', 'disabled', 'label']),
  optgroup: new Set(['label', 'disabled']), textarea: new Set(['rows', 'cols', 'placeholder', 'disabled', 'readonly', 'maxlength']),
  progress: new Set(['value', 'max']), meter: new Set(['value', 'min', 'max', 'low', 'high', 'optimum']), time: new Set(['datetime']),
  data: new Set(['value']), details: new Set(['open']), canvas: new Set(), a: new Set(['target', 'rel']), label: new Set(),
};
const SVG_ATTRS = new Set(('viewbox xmlns xmlns:xlink preserveaspectratio d fill stroke stroke-width stroke-linecap stroke-linejoin ' +
  'stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity fill-opacity fill-rule clip-rule opacity transform ' +
  'x y x1 y1 x2 y2 cx cy r rx ry fx fy points offset stop-color stop-opacity gradientunits gradienttransform spreadmethod ' +
  'patternunits patterncontentunits patterntransform clip-path clippathunits mask maskunits maskcontentunits font-size ' +
  'font-family font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing dx dy rotate ' +
  'textlength lengthadjust vector-effect shape-rendering color visibility display overflow marker-start marker-mid ' +
  'marker-end markerwidth markerheight markerunits refx refy orient filter').split(' '));
const URL_ATTRS = new Set(['src', 'srcset', 'href', 'xlink:href', 'poster']);
const BRIDGE_ATTRS = new Set(['data-tux-inserted', 'data-tux-sig']);

function compact(v: string): string { return v.replace(/[\x00-\x20\x7f]+/g, '').toLowerCase(); }
// A reference inside the document (SVG use, clip-path, mask): "#id" or url(#id) only.
const LOCAL_REF = /^(?:#[\w.-]+|url\(#[\w.-]+\)|none)$/;
/** True when a URL can be kept: relative, http(s), blob, a fragment, or an image data URL. */
export function safeUrl(v: string, tag: string, name: string): boolean {
  const s = compact(v);
  if (tag === 'use' || (name === 'href' && SVG_ELEMENTS.has(tag) && tag !== 'image')) return LOCAL_REF.test(v.trim());
  const m = /^([a-z][a-z0-9+.-]*):/.exec(s);
  if (!m) return true;
  const scheme = m[1];
  if (scheme === 'http' || scheme === 'https' || scheme === 'blob') return true;
  return scheme === 'data' && /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml)[;,]/.test(s) && tag !== 'a';
}
/** True when a srcset list has safe URLs only. */
function safeSrcset(v: string, tag: string): boolean {
  return v.split(',').every(part => safeUrl(part.trim().split(/\s+/)[0] || '', tag, 'src'));
}
/** True when a style text cannot run code or import a sheet. */
export function safeStyle(v: string): boolean {
  const s = compact(v);
  return !/javascript:|vbscript:|livescript:|expression\(|@import|-moz-binding|behavior:|data:text\/html/.test(s);
}

function keepAttr(el: Element, tag: string, svg: boolean, name: string, value: string): boolean {
  if (name.indexOf('on') === 0 || BRIDGE_ATTRS.has(name)) return false;
  if (URL_ATTRS.has(name)) return name === 'srcset' ? safeSrcset(value, tag) : safeUrl(value, tag, name);
  if (name === 'style') return safeStyle(value);
  if ((name === 'clip-path' || name === 'mask' || name === 'filter' || name === 'fill' || name === 'stroke' || name.indexOf('marker-') === 0) && /url\(/i.test(value)) return LOCAL_REF.test(value.trim().replace(/\s+/g, ''));
  if (GLOBAL_ATTRS.has(name) || name.indexOf('aria-') === 0 || name.indexOf('data-') === 0) return true;
  if (svg) return SVG_ATTRS.has(name);
  const own = ELEMENT_ATTRS[tag];
  return !!own && own.has(name) && el.namespaceURI === 'http://www.w3.org/1999/xhtml';
}

/** Remove from root every node and attribute that the allow-list does not name. Never throws. */
export function cleanTree(root: DocumentFragment | Element): void {
  const stack: Node[] = [];
  for (let c = root.firstChild; c; c = c.nextSibling) stack.push(c);
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (node.nodeType === 3) continue;
    if (node.nodeType !== 1) { node.parentNode?.removeChild(node); continue; }
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    const allowed = svg ? SVG_ELEMENTS.has(tag) : el.namespaceURI === 'http://www.w3.org/1999/xhtml' && HTML_ELEMENTS.has(tag);
    if (!allowed) { el.parentNode?.removeChild(el); continue; }
    for (let i = el.attributes.length - 1; i >= 0; i--) {
      const a = el.attributes[i];
      if (!a) continue;
      if (!keepAttr(el, tag, svg, a.name.toLowerCase(), a.value)) el.removeAttribute(a.name);
    }
    for (let c = el.firstChild; c; c = c.nextSibling) stack.push(c);
  }
}
