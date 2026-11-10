import { glassPreset } from './material.js';
// Provisional browser bricks. Claude's incoming catalogue can supply native mappings later.
export const componentRegistry = [
  { id: 'glass-card', name: 'Glass card', category: 'Cards', slots: ['overlay'], native: null },
  { id: 'button', name: 'Button', category: 'Actions', slots: [], native: null },
  { id: 'card', name: 'Card', category: 'Actions', slots: [], native: null },
  { id: 'toggle', name: 'Toggle', category: 'Settings', slots: [], native: null },
  { id: 'slider', name: 'Slider', category: 'Settings', slots: [], native: null }
];

export function appendBrick(raw, screenId, type, label) {
  if (!componentRegistry.some(item => item.id === type)) throw new Error('Unsupported provisional brick.');
  const screen = raw.screens.find(item => item.id === screenId);
  if (!screen) throw new Error('Choose a screen first.');
  const existing = JSON.stringify(raw);
  let serial = 1; while (existing.includes('"authored.' + type + '-' + serial + '"')) serial++;
  const id = 'authored.' + type + '-' + serial;
  const control = { id, type: type === 'glass-card' ? 'card' : type, label: label || (type === 'glass-card' ? 'Hero card' : 'New ' + type) };
  if (type === 'glass-card') control.material = glassPreset();
  if (type === 'toggle' || type === 'slider') {
    let number = 1; while (raw.settings.some(item => item.id === 'authored.setting-' + number)) number++;
    control.setting = 'authored.setting-' + number;
    raw.settings.push(type === 'toggle' ? { id: control.setting, type: 'boolean', initial: false } : { id: control.setting, type: 'integer', initial: 50, min: 0, max: 100, step: 5 });
  } else { control.disabled = true; control.detail = 'Proposed control. Connect an action port to assign a destination.'; }
  screen.controls.push(control);
  screen.initialFocus ??= id;
  screen.evidence = { status: 'proposed', method: 'source-review', note: 'User-authored controls; original screenshot pixels remain unchanged.' };
  return id;
}
