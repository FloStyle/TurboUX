import { mountShowcase } from './showcase-render.js';
import { layerState } from './hierarchy.js';
import { passiveTypes, paintPresentation } from './presentation.js';
import { bindMotion } from './motion.js';
import { paintMaterial } from './material.js';
import { enabled, dirty, visibleControls } from './model.js';
import { referenceAsset } from './package-data.js';

export function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function art(name = 'signal') {
  const element = node('span', 'art');
  element.dataset.art = name;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function copy(control, format) {
  const content = node('span', 'control-copy');
  const title = node('span', 'control-label', format(control.label));
  title.id = 'label-' + control.id;
  content.append(title);
  if (control.detail) {
    const detail = node('span', 'control-detail', format(control.detail));
    detail.id = 'detail-' + control.id;
    content.append(detail);
  }
  return content;
}

function brick(control, spec, format) {
  if(passiveTypes.includes(control.type)){const element=node('div','control passive-element',format(control.label));paintPresentation(element,control);if(control.type==='scene'&&control.sceneId){element.textContent='';mountShowcase(element,spec.scenes3d?.find(s=>s.id===control.sceneId));}bindMotion(element,control);return element;}
  if(control.type==='dropdown'){const row=node('label','control setting dropdown'),select=node('select');select.dataset.control=control.id;select.setAttribute('aria-labelledby','label-'+control.id);control.options.forEach((label,index)=>{const option=node('option','',format(label));option.value=String(index);select.append(option);});row.append(copy(control,format),select);paintPresentation(row,control);bindMotion(row,control);return row;}
  if (control.type === 'slider') {
    const row = node('label', 'control setting slider');
    const input = node('input');
    input.type = 'range';
    const { min, max, step } = spec.settings.get(control.setting);
    input.min = min;
    input.max = max;
    input.step = step;
    input.dataset.control = control.id;
    input.setAttribute('aria-labelledby', 'label-' + control.id);
    if (control.detail) input.setAttribute('aria-describedby', 'detail-' + control.id);
    const value = node('span', 'readout');
    value.dataset.value = control.id;
    value.setAttribute('aria-hidden', 'true');
    const range = node('span', 'range');
    range.append(input, value);
    row.append(copy(control, format), range);
    paintPresentation(row,control);
    bindMotion(row,control);
    return row;
  }

  const button = node('button', 'control ' + (control.type === 'toggle' ? 'setting toggle' : control.type));
  button.type = 'button';
  button.dataset.control = control.id;
  button.dataset.tone = control.tone ?? '';
  button.setAttribute('aria-labelledby', 'label-' + control.id);
  if (control.detail) button.setAttribute('aria-describedby', 'detail-' + control.id);
  if (control.type === 'card' && !control.material) button.append(control.art?art(control.art):node('span','card-placeholder-art','◇'));
  const body = node('span', 'control-body');
  body.append(copy(control, format));
  if (control.badge) body.append(node('span', 'control-badge', format(control.badge)));
  if (control.type === 'toggle') {
    button.setAttribute('role', 'switch');
    const value = node('span', 'readout switch');
    value.dataset.value = control.id;
    value.setAttribute('aria-hidden', 'true');
    body.append(value);
  }
  button.append(body);
  paintPresentation(button,control);
  paintMaterial(button,control);
  bindMotion(button,control);
  return button;
}

export function buildControlPreview(control,raw,mode){
 const settings=new Map(raw.settings.map(s=>[s.id,s]));const value=settings.get(control.setting)?.initial;
 const valueControl=mode==='wireframe'?{...control,material:undefined}:control,spec={settings,scenes3d:raw.scenes3d};const preview=control.type==='tabs'?tabs(valueControl,{tab:control.initial},spec,text=>text):brick(valueControl,spec,text=>text);preview.classList.add('authored-control-preview');preview.dataset.previewMode=mode;preview.dataset.palette=raw.theme?.palette??'ember';preview.inert=true;preview.setAttribute('aria-hidden','true');
 if(control.type==='toggle'){preview.setAttribute('aria-checked',String(Boolean(value)));const readout=preview.querySelector('.switch');if(readout)readout.textContent=value?'On':'Off';}
 if(control.type==='slider'){preview.querySelector('input').value=value??0;preview.querySelector('.readout').textContent=String(value??0);}
 if(control.type==='dropdown')preview.querySelector('select').value=String(value??0);
 return preview;
}

export function tabIcon(kind){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('tab-icon');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',{grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',circle:'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18',diamond:'M12 2l10 10-10 10L2 12z',list:'M3 5h18M3 12h18M3 19h18'}[kind]??'');path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','2');svg.append(path);return svg;}
function tabs(entry, frame, spec, format) {
  const wrapper = node('div', 'tab-set');paintPresentation(wrapper,entry);
  const strip = node('div', 'tabs');
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', format(entry.label));
  wrapper.append(strip);

  for (const tab of entry.tabs) {
    const selected = frame.tab === tab.id;
    const button = node('button', 'tab', format(tab.label));
    if(tab.icon)button.prepend(tabIcon(tab.icon));
    button.type = 'button';
    button.id = 'tab-' + tab.id;
    button.tabIndex = selected ? 0 : -1;
    button.dataset.control = tab.id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(selected));
    button.setAttribute('aria-controls', 'panel-' + tab.id);
    strip.append(button);

    const panel = node('div', 'controls tab-panel');
    panel.id = 'panel-' + tab.id;
    panel.hidden = !selected;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    if (selected) panel.append(...tab.controls.filter(c=>!c.box&&!c.box?.hidden).map(control => brick(control, spec, format)));
    wrapper.append(panel);
  }
  return wrapper;
}

function referenceView(reference, onReference) {
  const layer = node('div', 'reference-layer');
  layer.dataset.reference = 'loading';
  const media = node('div', 'reference-media');
  media.style.setProperty('--image-ratio', reference.width / reference.height);
  media.style.aspectRatio = reference.width + ' / ' + reference.height;
  const image = node('img');
  image.alt = reference.alt;
  media.append(image);

  for (const spot of reference.hotspots) {
    const hotspot = node('span', 'hotspot');
    hotspot.dataset.hotspot = spot.control;
    hotspot.setAttribute('aria-hidden', 'true');
    hotspot.style.left = spot.x * 100 + '%';
    hotspot.style.top = spot.y * 100 + '%';
    hotspot.style.width = spot.w * 100 + '%';
    hotspot.style.height = spot.h * 100 + '%';
    media.append(hotspot);
  }

  const change = status => {
    layer.dataset.reference = status;
    onReference();
  };
  image.addEventListener('load', () => change(
    image.naturalWidth === reference.width && image.naturalHeight === reference.height ? 'ready' : 'dimensions'
  ));
  image.addEventListener('error', () => change('unavailable'));
  const source = referenceAsset(reference.image);
  if (source) image.src = source;
  else layer.dataset.reference = 'unavailable';
  const focus = node('p', 'reference-focus');
  focus.setAttribute('aria-hidden', 'true');
  layer.append(media, focus);
  return layer;
}

function scenarioView(scenario, format) {
  const box = node('section', 'scenario');
  box.dataset.kind = scenario.kind;
  box.setAttribute('role', 'status');
  if (scenario.kind === 'loading') box.append(node('span', 'loading-mark'));
  box.append(node('h3', '', format(scenario.title)), node('p', '', format(scenario.message)));
  return box;
}

function detailPanel(layout, format) {
  const panel = node('aside', 'context-detail');
  panel.append(node('p', 'game-eyebrow', format(layout.detailTitle ?? 'Details')),
    art(layout.art), node('h3', 'detail-title'), node('p', 'detail-description'));
  return panel;
}

export function buildSurface(screen, frame, spec, format, onReference) {
  const layout = screen.layout ?? { type: screen.kind === 'modal' ? 'dialog' : 'list' };
  const surface = node('section', 'surface kind-' + screen.kind);
  surface.tabIndex = -1;
  surface.dataset.surface = screen.id;
  surface.classList.toggle('captured-artboard',Boolean(screen.reference && screen.kind !== 'modal' && !screen.states?.some(item=>item.id===frame.scenario)));
  surface.dataset.layout = layout.type;
  surface.style.setProperty('--columns', layout.columns ?? (screen.kind === 'modal' ? 1 : 3));

  const safe = node('div', 'game-safe');
  const header = node('header', 'game-header');
  if (layout.eyebrow) header.append(node('p', 'game-eyebrow', format(layout.eyebrow)));
  const title = node('h2', '', format(screen.title));
  title.id = 'title-' + screen.id;
  surface.setAttribute('aria-labelledby', title.id);
  const description = node('p', 'game-description', format(frame.context ?? screen.description));
  description.id = 'description-' + screen.id;
  header.append(title, description);
  safe.append(header);
  if (screen.kind === 'modal') {
    surface.setAttribute('role', 'dialog');
    surface.setAttribute('aria-describedby', description.id);
  }

  const scenario = screen.states?.find(item => item.id === frame.scenario);
  if (scenario) {
    safe.append(scenarioView(scenario, format));
  } else {
    const body = node('div', 'game-body');
    const controls = node('div', 'controls');
    for (const control of screen.controls.filter(item => !layerState(screen,item).hidden && !item.box && (!screen.reference || screen.kind === 'modal'))) {
      controls.append(control.type === 'tabs' ? tabs(control, frame, spec, format) : brick(control, spec, format));
    }
    body.append(controls);
    if (layout.type === 'detail' || layout.type === 'grid') body.append(detailPanel(layout, format));
    else if (layout.art) {
      const image = node('div', 'hero-art');
      image.append(art(layout.art));
      body.append(image);
    }
    safe.append(body);
  }

  const footer = node('footer', 'game-footer');
  footer.append(node('p', 'feedback'), node('div', 'game-prompts'));
  safe.append(footer);
  surface.append(safe);
  const renderControls=screen.controls.flatMap(c=>c.type==='tabs'?[c,...(c.tabs.find(t=>t.id===frame.tab)?.controls??[]).filter(child=>child.box)]:[c]);
  const positioned = renderControls.filter(control => !layerState(screen,control).hidden && control.box && !control.box.hidden);
  if (positioned.length && !scenario) {
    surface.classList.add('has-positioned');surface.classList.toggle('fully-positioned',renderControls.every(control=>Boolean(control.box)));surface.style.setProperty('--design-unit','calc(100cqw / '+spec.viewport.width+')');
    for (const control of positioned) {
      const item = control.type==='tabs'?tabs(control,frame,spec,format):brick(control, spec, format), box = control.box;
      item.classList.add('positioned-control');
      Object.assign(item.style, { left: box.x / spec.viewport.width * 100 + '%', top: box.y / spec.viewport.height * 100 + '%', width: box.width / spec.viewport.width * 100 + '%', height: box.height / spec.viewport.height * 100 + '%', zIndex: String((box.order ?? 0) + 10001) });
      surface.append(item);
    }
  }
  if (screen.reference && !scenario && screen.kind !== 'modal') {
    surface.append(referenceView(screen.reference, onReference));
  }
  if(screen.backdropScene){const back=node('div','showcase-backdrop');surface.append(back);mountShowcase(back,spec.scenes3d?.find(s=>s.id===screen.backdropScene));}
  return surface;
}

export function promptButton(prompt) {
  const button = node('button', 'prompt');
  button.type = 'button';
  button.dataset.intent = prompt.type;
  button.append(node('kbd', '', prompt.glyph), node('span', '', prompt.label));
  if (prompt.detail) button.title = prompt.detail;
  return button;
}

export function syncSurface(surface, screen, frame, state, prompts, format) {
  const entries = new Map(visibleControls(screen, frame).map(control => [control.id, control]));
  const focused = entries.get(frame.focus);
  for (const element of surface.querySelectorAll('[data-control]')) {
    const control = entries.get(element.dataset.control);
    if(!control){element.disabled=true;continue;}
    element.disabled = !enabled(state, control);
    element.toggleAttribute('data-focused', control.id === frame.focus);
    element.closest('.slider')?.toggleAttribute('data-focused', control.id === frame.focus);
    if (control.type === 'toggle') element.setAttribute('aria-checked', String(state.draft.get(control.setting)));
    if (['slider','dropdown'].includes(control.type)) {
      const value = String(state.draft.get(control.setting));
      if (element.value !== value) element.value = value;
    }
  }
  for (const element of surface.querySelectorAll('[data-value]')) {
    const control = entries.get(element.dataset.value);
    const value = state.draft.get(control.setting);
    element.textContent = control.type === 'toggle' ? (value ? 'On' : 'Off') : String(value);
  }
  for (const hotspot of surface.querySelectorAll('[data-hotspot]')) {
    const control = entries.get(hotspot.dataset.hotspot);
    hotspot.hidden = !control;
    hotspot.classList.toggle('locked', Boolean(control && !enabled(state, control)));
    hotspot.classList.toggle('target', hotspot.dataset.hotspot === frame.focus);
  }
  const referenceFocus = surface.querySelector('.reference-focus');
  if (referenceFocus) {
    referenceFocus.hidden = !focused;
    referenceFocus.textContent = focused ? 'Replay focus · ' + focused.label : '';
  }

  const detail = surface.querySelector('.context-detail');
  if (detail) {
    detail.querySelector('.detail-title').textContent = focused ? format(focused.label) : '';
    detail.querySelector('.detail-description').textContent = format(focused?.detail ?? screen.description);
    detail.querySelector('.art').dataset.art = focused?.art ?? screen.layout?.art ?? 'signal';
  }

  const feedback = surface.querySelector('.feedback');
  feedback.textContent = dirty(state) && surface.dataset.layout === 'detail' ? 'Unapplied changes' : '';
  const bar = surface.querySelector('.game-prompts');
  const signature = prompts.map(prompt => prompt.type).join(' ');
  if (bar.dataset.signature !== signature) {
    bar.dataset.signature = signature;
    bar.replaceChildren(...prompts.map(promptButton));
  } else {
    prompts.forEach((prompt, index) => {
      const button = bar.children[index];
      button.querySelector('kbd').textContent = prompt.glyph;
      button.querySelector('span').textContent = prompt.label;
      button.title = prompt.detail ?? '';
    });
  }
}

export function focusSurface(surface, frame) {
  if (!surface) return;
  const target = [...surface.querySelectorAll('[data-control]')].find(element =>
    element.dataset.control === frame.focus && !element.disabled);
  (target ?? surface).focus({ preventScroll: true });
  const reference = surface.querySelector('.reference-layer[data-reference="ready"]');
  if (target && !reference?.getClientRects().length) {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

