// DOM building for the overlay UI with no HTML text: a small node description (h) is turned into
// elements with createElement, setAttribute and text nodes. Data never goes through innerHTML,
// so a name, a comment or a path in the page can never become markup.

export type Attr = string | number | boolean | null | undefined;
export interface VNode { t: string; a: { [k: string]: Attr }; c: Child[] }
export type Child = VNode | string | number | null | undefined | false;

/** Describe an element: tag, attributes (null, undefined or false: absent; true: empty), children. */
export function h(t: string, a?: { [k: string]: Attr } | null, ...c: (Child | Child[])[]): VNode {
  const kids: Child[] = [];
  for (const x of c) { if (Array.isArray(x)) kids.push(...x); else kids.push(x); }
  return { t, a: a || {}, c: kids };
}

function build(doc: Document, n: Child): Node | null {
  if (n === null || n === undefined || n === false) return null;
  if (typeof n === 'string' || typeof n === 'number') return doc.createTextNode(String(n));
  const el = doc.createElement(n.t);
  for (const k of Object.keys(n.a)) {
    const v = n.a[k];
    if (v === null || v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of n.c) { const x = build(doc, c); if (x) el.appendChild(x); }
  return el;
}
/** Replace the children of parent with the described nodes. */
export function render(parent: Element | ShadowRoot | DocumentFragment, nodes: Child[]): void {
  const doc = parent.ownerDocument || document;
  const frag = doc.createDocumentFragment();
  for (const n of nodes) { const x = build(doc, n); if (x) frag.appendChild(x); }
  while (parent.firstChild) parent.removeChild(parent.firstChild);
  parent.appendChild(frag);
}
/** A text signature of a description, to render only when something changed. */
export function sig(nodes: Child[]): string { return JSON.stringify(nodes); }

/** A layer that renders again only when its description changed. */
export class Layer {
  private last = '';
  constructor(readonly el: HTMLElement) {}
  set(nodes: Child[]): void {
    const s = sig(nodes);
    if (s === this.last) return;
    this.last = s;
    render(this.el, nodes);
  }
  clear(): void { this.set([]); }
  /** Forget the signature: the next set renders again. */
  invalidate(): void { this.last = '\u0000'; }
}
