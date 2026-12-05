// Helpers of the browser scripts of the live panels (interact, keys, shoot, leaks): open a harness
// view, set a React-controlled field, query by role and name, wait for a condition.
import { launch } from '../../tux/lib/cdp.mjs';

export const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// Page side helpers. React reads a field through its own value tracker: a script must call the native
// value setter, then send a bubbling event, as a user would.
export const PAGE_HELPERS = `window.__h = {
 set(el, value) {
  if (typeof el === 'string') el = document.querySelector(el);
  if (!el) throw new Error('no field');
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  return el;
 },
 name(el) {
  const l = el.getAttribute('aria-label'); if (l) return l.trim();
  const by = el.getAttribute('aria-labelledby'); if (by) return by.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim();
  if (el.labels && el.labels.length) return [...el.labels].map(x => x.textContent).join(' ').trim();
  const wrap = el.closest('label'); if (wrap) return wrap.textContent.trim();
  return (el.textContent || el.getAttribute('title') || el.getAttribute('alt') || '').trim();
 },
 role(el) {
  const r = el.getAttribute('role'); if (r) return r;
  const t = el.tagName.toLowerCase();
  return { button: 'button', a: el.hasAttribute('href') ? 'link' : '', select: 'combobox', textarea: 'textbox', summary: 'button', output: 'status', table: 'table', h2: 'heading' }[t] ?? (t === 'input' ? ({ checkbox: 'checkbox', range: 'slider', search: 'searchbox', file: 'button' }[el.type] ?? 'textbox') : '');
 },
 all(role, name) { return [...document.querySelectorAll('.lv *')].filter(e => this.role(e) === role && (name == null || (name instanceof RegExp ? name.test(this.name(e)) : this.name(e) === name))); },
 one(role, name) { const l = this.all(role, name); if (!l.length) throw new Error('no ' + role + ' named ' + name); return l[0]; },
 click(role, name) { this.one(role, name).click(); },
 btn(text, root = document) { return [...root.querySelectorAll('.lv-btn')].find(b => b.textContent === text); },
};`;

export async function browser(port) { return launch({ width: 420, height: 1400, port }); }
/** A page of the harness, with the helpers and the author name of the tests. */
export async function openView(b, base, q, { w = 360, h = 1400, author = 'panel-test' } = {}) {
 const page = await b.newPage({ width: w, height: h });
 await page.addInitScript(PAGE_HELPERS + (author ? `;try { localStorage.setItem('turboux.author', ${JSON.stringify(author)}); } catch {}` : ''));
 await page.goto(base + '/?' + q, { ready: 'window.__ready === true', timeout: 20000 });
 await sleep(900);
 return page;
}
export const ev = (page, js) => page.eval(`(async () => { ${js} })()`);
export async function until(page, js, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(page, js)) return true; await sleep(120); } return false; }
