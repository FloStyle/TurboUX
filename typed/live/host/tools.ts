// The live tools in the shell of the application: the user name menu, the Inputs table, the
// export entries of a live screen, the UMG mapping report text. DOM builders with text nodes only.
// The React panels (layers, palette, sections, inspector) are mounted by host.ts.
import type { C, BindingsView } from '../views.ts';
import { button, el, type Scope } from './dom.ts';
import { cleanUserName, liveInitials, USER_MAX } from './logic.ts';

// ---------- user name ----------
export interface UserMenu { readonly element: HTMLDetailsElement; draw(name: string): void; setOpen(open: boolean): void; setHidden(hidden: boolean): void }
/** The name field of the top bar. onSave gets the cleaned name; an empty name keeps the focus in the field. */
export function createUserMenu(scope: Scope, onSave: (name: string) => void): UserMenu {
  const menu = el('details', 'app-menu user-menu'), summary = el('summary'), body = el('div', 'app-menu-body');
  const input = el('input'); input.maxLength = USER_MAX; input.placeholder = 'Your name'; input.setAttribute('aria-label', 'Your name'); input.setAttribute('autocomplete', 'nickname');
  const save = button('Save name', 'Keep this name in this browser', () => submit());
  const field = el('label', 'user-field', 'Name for comments, overrides and jobs'); field.append(input);
  body.append(field, save, el('small', '', 'Kept in this browser. Other users see your initials on the screen you are on.'));
  menu.append(summary, body); menu.hidden = true;
  function submit(): void {
    const value = cleanUserName(input.value);
    if (!value) { input.focus(); return; }
    menu.open = false;
    onSave(value);
  }
  scope.onElement(input, 'keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
  scope.add(() => menu.remove());
  return {
    element: menu,
    draw(name: string): void {
      summary.replaceChildren(el('span', 'user-chip', name ? liveInitials(name) : '?'), el('span', 'user-name', name || 'Your name'));
      summary.title = name ? 'Signed as ' + name + ' (change)' : 'Write your name: it is the author of your comments and changes';
      input.value = name;
    },
    setOpen(open: boolean): void { menu.open = open; if (open) input.focus({ preventScroll: true }); },
    setHidden(hidden: boolean): void { menu.hidden = hidden; },
  };
}

// ---------- inputs ----------
export interface InputsData { screen: string | null; state: string | null; intents: readonly C.Intent[]; reason: string }
/** The inputs of the current state: pad and key per intent. */
export function drawInputs(container: HTMLElement, data: InputsData, onClose: () => void): void {
  const head = el('h3', '', 'Inputs \u00b7 ' + (data.state ?? data.screen ?? ''));
  head.append(button('Close', 'Hide the Inputs table', onClose, 'live-inputs-close'));
  container.replaceChildren(head);
  if (!data.intents.length) { container.append(el('p', 'live-empty', data.reason || 'No intent is declared for this state.')); return; }
  const table = el('table', 'live-inputs-table'), headRow = el('tr');
  for (const label of ['Intent', 'Pad', 'Key']) headRow.append(el('th', '', label));
  table.append(headRow);
  for (const item of data.intents) {
    const row = el('tr');
    row.title = 'Source: ' + item.source;
    row.append(el('td', '', item.label || item.id), el('td', 'live-code', item.pad || '-'), el('td', 'live-code', item.key || '-'));
    table.append(row);
  }
  container.append(table);
}

// ---------- export menu ----------
export interface ExportActions { scene(): void; pack(): void; umg(): void; single(): void }
export interface ExportEntries { draw(active: boolean, screen: string | null): void }
// Entries of the capture tools that read authored controls: a live screen has none.
const CAPTURE_ONLY: readonly (readonly [string, string])[] = [
  ['scene-export', 'A live screen has no authored controls. Use Scene JSON under Live screen.'],
  ['umg-export', 'A live screen has no authored controls. Use UMG mapping report under Live screen.'],
  ['scene-import', 'A live screen changes through Edit mode override records, not through a scene import.'],
];
export function createExportEntries(scope: Scope, menuBody: Element | null, actions: ExportActions): ExportEntries {
  const box = el('div', 'live-export'); box.hidden = true;
  const note = el('small', 'live-export-note');
  box.append(
    el('strong', '', 'Live screen'),
    button('Scene JSON', 'Scene document of the selected screen, from its contract (interchange format)', () => actions.scene()),
    button('Pack (markdown)', 'The pack of the last contract of the selected screen', () => actions.pack()),
    button('UMG mapping report', 'Pack and game bindings of the selected screen, in one markdown file', () => actions.umg()),
    button('Single HTML file', 'Build the whole project as one HTML file (export job, as in the Share panel)', () => actions.single()),
    note,
  );
  menuBody?.prepend(box);
  const titles = new Map<string, string>();
  scope.add(() => { box.remove(); restore(); });
  function restore(): void {
    for (const [id, title] of titles) { const b = document.getElementById(id); if (b instanceof HTMLButtonElement) { b.disabled = false; b.title = title; } }
    titles.clear();
  }
  return {
    draw(active: boolean, screen: string | null): void {
      box.hidden = !active;
      if (!active) { restore(); note.textContent = ''; return; }
      for (const [id, reason] of CAPTURE_ONLY) {
        const b = document.getElementById(id);
        if (!(b instanceof HTMLButtonElement)) continue;
        if (!titles.has(id)) titles.set(id, b.title);
        b.disabled = true; b.title = reason;
      }
      note.textContent = 'The selected screen: ' + (screen ?? 'none') + '.';
    },
  };
}

/** The markdown of the UMG mapping report: bindings of the screen, then the contract pack. */
export function umgReport(screen: string, pack: string, bindings: BindingsView | null, absent: boolean): string {
  const cell = (v: unknown): string => String(v ?? '-').replace(/[|\r\n]/g, '/');
  let part: string;
  if (!bindings) part = absent ? '_This server has no bindings route yet: the bindings section waits for it._\n' : '_No bindings file in this project._\n';
  else {
    const own = bindings.screens[screen];
    const ownEntry = typeof own === 'string' ? { widget: own, class: null, note: null } : own ?? null;
    const resolved = bindings.resolved?.['elements'] ?? {};
    const rows = Object.entries(bindings.elements).filter(([key]) => key.startsWith(screen + '.'));
    const table = '| Element | Widget | Class | Asset | Verdict | Resolution |\n|---|---|---|---|---|---|\n'
      + rows.map(([key, value]) => '| ' + [key, value.widget, value.class, value.asset, value.verdict, resolved[key]?.['widget']?.status].map(cell).join(' | ') + ' |').join('\n') + '\n';
    part = (ownEntry ? 'Screen widget: `' + cell(ownEntry.widget) + '` class `' + cell(ownEntry.class) + '`' + (ownEntry.note ? ' (' + cell(ownEntry.note) + ')' : '') + '\n\n' : '')
      + (rows.length ? table : '_No element binding for this screen._\n');
  }
  return '# UMG mapping report: ' + screen + '\n\nProposal. The tool writes nothing in the game.\n\n## Bindings\n\n' + part + '\n## Pack\n\n' + pack;
}
