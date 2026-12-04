// Screen spec (live-contract.md 9.5): the authored part of a contract, P/screens/<screen>/screen.json
// { version, revision, data, intents, focus, dependencies, reviewer }. freeze measures the intents
// of each state from the action bar (rules/navigation.json) and merges them with the authored ones.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { visibilityMap, hasClasses } from './geom-util.mjs';
import { normFamily, normRadius, tokenNameIndex } from './tokens.mjs';

export const SPEC_FILE = 'screen.json';
export const emptySpec = () => ({ version: 1, revision: 0, data: [], intents: [], focus: { onOpen: null, afterBack: null, note: '' }, dependencies: [], reviewer: null });

export function loadSpec(projectDir, screen) {
  const f = join(projectDir, 'screens', screen, SPEC_FILE);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'intent';
const isDirectChild = (parent, e) => e.path.startsWith(parent.path + '>') && e.path.indexOf('>', parent.path.length + 1) < 0;

// Prompts of the visible action bar of one geometry: [{ label, glyphs: [names] }].
export function barPrompts(geom, nav, index) {
  if (!nav || !nav.actionBar) return null;
  const vis = visibilityMap(geom);
  const bar = geom.elements.find(e => vis.get(e) && hasClasses(e, nav.actionBar.cls) && (nav.actionBar.topLevel === false || !e.path.includes('>')));
  if (!bar) return null;
  const items = geom.elements.filter(e => isDirectChild(bar, e) && vis.get(e) && (!nav.item || !nav.item.cls || hasClasses(e, nav.item.cls)));
  return items.map(it => {
    const glyphs = [];
    for (const x of geom.elements) {
      if (x.tag !== 'img' || !x.src || !x.path.startsWith(it.path + '>') || !vis.get(x)) continue;
      const rec = index && index.get(x.src);
      // A glyph file with several source keys (left and right of one key) is one glyph.
      if (rec && rec.names.size) glyphs.push([...rec.names].join('/'));
      else glyphs.push(x.src.split('/').pop());
    }
    return { label: (it.text || '').trim(), glyphs };
  }).filter(p => p.label || p.glyphs.length);
}

// Intents measured over the states of a screen. pad = gamepad glyphs ("Gamepad_" names), key = the
// other glyphs. A prompt seen in several states with different devices fills both fields.
export function measureIntents(golden, stateIds, nav, index) {
  const byId = new Map();
  for (const sid of stateIds) {
    const prompts = barPrompts(golden.geom(sid), nav, index);
    if (!prompts) continue;
    for (const p of prompts) {
      const id = slug(p.label || p.glyphs.join('-'));
      let x = byId.get(id);
      if (!x) byId.set(id, x = { id, label: p.label, pad: null, key: null, states: [], source: 'measured' });
      const pad = p.glyphs.filter(g => /^Gamepad_/.test(g)), key = p.glyphs.filter(g => !/^Gamepad_/.test(g));
      if (pad.length && !x.pad) x.pad = pad.join('+');
      if (key.length && !x.key) x.key = key.join('+');
      if (!x.states.includes(sid)) x.states.push(sid);
    }
  }
  return [...byId.values()];
}

// Authored intents win over measured ones with the same id; a measured intent that is gone is dropped.
export function mergeSpec(spec, measured) {
  const base = spec ? { ...emptySpec(), ...spec } : emptySpec();
  const authored = (base.intents || []).filter(i => i && i.source !== 'measured');
  const ids = new Set(authored.map(i => i.id));
  const intents = [...authored.map(i => ({ ...i, source: 'authored' })), ...measured.filter(m => !ids.has(m.id))];
  return { ...base, intents };
}

const STYLE_GROUP = { color: 'color', backgroundColor: 'color', fontSize: 'fontSize', borderRadius: 'radius', fontFamily: 'fontFamily' };
const norm = (prop, v) => (prop === 'borderRadius' ? normRadius(v) : prop === 'fontFamily' ? normFamily(v || '') : v);
const SKIP = v => v === undefined || v === null || v === '' || v === 'none' || v === 'rgba(0, 0, 0, 0)' || v === '0px' || v === '0';

// Token of each style value of each element, in the default state: { <id>: { <prop>: { value, token } } }.
// token null = a raw value that is not in the registry (off token).
export function elementTokens(contract, registry) {
  if (!registry) return null;
  const idx = tokenNameIndex(registry);
  const def = contract.states[0] && contract.states[0].id;
  const out = {};
  let on = 0, off = 0;
  for (const e of contract.elements) {
    const inst = (e.states[def] || Object.values(e.states)[0] || [])[0];
    if (!inst || !inst.style) continue;
    const row = {};
    for (const [prop, group] of Object.entries(STYLE_GROUP)) {
      const v = inst.style[prop];
      if (SKIP(v)) continue;
      const token = idx[group].get(norm(prop, v)) || null;
      row[prop] = { value: v, token };
      if (token) on++; else off++;
    }
    if (Object.keys(row).length) out[e.id] = row;
  }
  return { registryRevision: registry.revision ?? null, onToken: on, offToken: off, elements: out };
}

// Bindings section: the screen binding and the element bindings of this contract, with resolution.
export function contractBindings(contract, resolved, bindings) {
  if (!bindings) return null;
  const ids = new Set(contract.elements.map(e => e.id));
  const scr = bindings.screens && bindings.screens[contract.screen];
  const res = resolved || { screens: {}, elements: {} };
  const elements = {};
  for (const [id, b] of Object.entries(bindings.elements || {})) if (ids.has(id)) elements[id] = { binding: b, status: (res.elements[id] || {}).status || null };
  return {
    screen: scr ? { binding: scr, status: (res.screens[contract.screen] || {}).status || null } : null,
    elements, coverage: { bound: Object.keys(elements).length, ids: ids.size },
  };
}
