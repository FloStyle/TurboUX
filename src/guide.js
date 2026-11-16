import { node } from './view.js';

import { guideSections, packageText } from './package-data.js';

const sections = guideSections;

const documents = new Map(sections.flatMap(([, entries]) => entries.map(([id, label, path, copy]) =>
  [id, { id, label, path, copy, url: new URL(path, document.baseURI) }]
)));
const knownLinks = new Map([...documents.values()].map(document => [document.url.href, document.id]));

function inline(parent, text, current) {
  const pattern = /(\x60[^\x60]+\x60|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  for (const token of text.split(pattern)) {
    if (token.startsWith('\x60') && token.endsWith('\x60')) {
      parent.append(node('code', '', token.slice(1, -1)));
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parent.append(node('strong', '', token.slice(2, -2)));
    } else {
      const match = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (!match) {
        parent.append(token);
        continue;
      }
      let target;
      try {
        target = knownLinks.get(new URL(match[2], current.url).href);
      } catch {
        // An invalid destination is still readable as text.
      }
      if (target) {
        const link = node('a', '', match[1]);
        link.href = '#guide-' + target;
        link.dataset.document = target;
        parent.append(link);
      } else {
        parent.append(match[1]);
      }
    }
  }
  return parent;
}

function proseLines(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end !== -1) lines.splice(0, end + 1);
  }
  return lines;
}

function codeBlock(text, label, copy) {
  const container = node('div', 'guide-code');
  const header = node('div', 'guide-code-head');
  const button = node('button', '', 'Copy snippet');
  button.type = 'button';
  button.addEventListener('click', () => copy(text, button));
  header.append(node('span', '', label), button);
  const pre = node('pre');
  pre.tabIndex = 0;
  pre.append(node('code', '', text));
  container.append(header, pre);
  return container;
}

const fence = /^(~{3,}|\x60{3,})([a-z0-9-]*)\s*$/i;
const heading = /^(#{1,4}) (.+)$/;
const listItem = /^([-*]|\d+\.) (.+)$/;
const cells = line => line.trim().slice(1, -1).split('|').map(cell => cell.trim());

function isTable(lines, index) {
  return /^\|.+\|$/.test(lines[index] ?? '') &&
    /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(lines[index + 1] ?? '');
}

function tableBlock(rows, current) {
  const region = node('div', 'guide-table');
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', 'Document table');
  const table = node('table');
  const head = table.createTHead().insertRow();
  for (const value of rows[0]) {
    const cell = inline(node('th'), value, current);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows.slice(1)) {
    const tr = body.insertRow();
    for (const value of row) inline(tr.insertCell(), value, current);
  }
  region.append(table);
  return region;
}

function markdownBlocks(lines, current, copy) {
  const fragment = document.createDocumentFragment();
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const code = fence.exec(line);
    const title = heading.exec(line);
    const item = listItem.exec(line);
    if (code) {
      const block = [];
      while (index < lines.length && lines[index].trim() !== code[1]) block.push(lines[index++]);
      if (index < lines.length) index++;
      fragment.append(codeBlock(block.join('\n'), code[2] || 'Snippet', copy));
    } else if (title) {
      const level = Math.min(title[1].length + 1, 5);
      fragment.append(inline(node('h' + level), title[2], current));
    } else if (isTable(lines, index - 1)) {
      const rows = [cells(line)];
      index++;
      while (/^\|.+\|$/.test(lines[index] ?? '')) rows.push(cells(lines[index++]));
      fragment.append(tableBlock(rows, current));
    } else if (item) {
      const ordered = item[1].endsWith('.');
      const list = node(ordered ? 'ol' : 'ul');
      if (ordered) list.start = Number.parseInt(item[1], 10);
      list.append(inline(node('li'), item[2], current));
      let next = listItem.exec(lines[index] ?? '');
      while (next && next[1].endsWith('.') === ordered) {
        list.append(inline(node('li'), next[2], current));
        next = listItem.exec(lines[++index] ?? '');
      }
      fragment.append(list);
    } else if (line.startsWith('>')) {
      const quote = [line.replace(/^> ?/, '')];
      while (lines[index]?.startsWith('>')) quote.push(lines[index++].replace(/^> ?/, ''));
      const block = node('blockquote');
      for (const paragraph of quote.join('\n').split(/\n\s*\n/)) {
        block.append(inline(node('p'), paragraph.replace(/\n/g, ' '), current));
      }
      fragment.append(block);
    } else {
      const paragraph = [line];
      while (lines[index]?.trim() && !fence.test(lines[index]) && !heading.test(lines[index]) &&
        !listItem.test(lines[index]) && !lines[index].startsWith('>') && !isTable(lines, index)) {
        paragraph.push(lines[index++]);
      }
      fragment.append(inline(node('p'), paragraph.join(' '), current));
    }
  }
  return fragment;
}

export function createGuide(root) {
  const $ = id => root.querySelector('#' + id);
  const nav = $('guide-index');
  const topic = $('guide-topic');
  const title = $('guide-title');
  const sourceLabel = $('guide-source');
  const content = $('guide-content');
  const status = $('guide-status');
  const copyDocument = $('guide-copy');
  const manual = $('guide-manual');
  const clipboard = $('guide-clipboard');
  const errorPanel = $('guide-error');
  let selected;
  let request = 0;
  let payload;
  let copyOrigin;

  for (const [label, entries] of sections) {
    const group = node('section', 'guide-group');
    group.append(node('h3', '', label));
    const options = node('optgroup');
    options.label = label;
    for (const [id, name] of entries) {
      const button = node('button', '', name);
      button.type = 'button';
      button.dataset.document = id;
      group.append(button);
      const option = node('option', '', name);
      option.value = id;
      options.append(option);
    }
    nav.append(group);
    topic.append(options);
  }

  async function copy(text, trigger) {
    const owner = request;
    manual.hidden = true;
    try {
      await navigator.clipboard.writeText(text);
      if (owner === request) {
        const label = trigger === copyDocument ? documents.get(selected).copy ?? 'Copy Markdown' : 'Copy snippet';
        trigger.textContent = 'Copied';
        status.textContent = 'Copied to clipboard.';
        setTimeout(() => {
          if (owner === request) trigger.textContent = label;
        }, 1400);
      }
    } catch {
      if (owner !== request || root.hidden) return;
      copyOrigin = trigger;
      manual.hidden = false;
      clipboard.value = text;
      clipboard.focus();
      clipboard.select();
      status.textContent = 'Clipboard access is unavailable. Copy the selected text.';
    }
  }

  function open(id = 'start', focusTitle = false) {
    const entry = documents.get(id);
    if (!entry) return;
    request++;
    selected = id;
    topic.value = id;
    payload = undefined;
    for (const item of nav.querySelectorAll('button[data-document]')) {
      if (item.dataset.document === id) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    manual.hidden = true;
    errorPanel.hidden = true;
    copyDocument.hidden = true;
    title.textContent = entry.label;
    sourceLabel.textContent = entry.path;
    status.textContent = 'Loading document…';
    content.replaceChildren();
    content.setAttribute('aria-busy', 'true');
    if (focusTitle) title.focus();

    try {
      const source = packageText(entry.path);

      const isJson = entry.path.endsWith('.json');
      const lines = proseLines(source);
      const first = lines.findIndex(line => line.trim());
      if (!isJson && lines[first]?.startsWith('# ')) title.textContent = lines.splice(first, 1)[0].slice(2);
      content.append(isJson ? codeBlock(source.trimEnd(), 'JSON', copy) : markdownBlocks(lines, entry, copy));
      payload = id === 'claude' ? lines.filter(line => line.startsWith('>')).map(line => line.replace(/^> ?/, '')).join('\n') : source;
      copyDocument.textContent = entry.copy ?? 'Copy Markdown';
      copyDocument.hidden = false;
      status.textContent = '';
    } catch {
      status.textContent = 'Document could not be loaded.';
      $('guide-error-text').textContent = 'Recreate index.html with tools/package.py to include ' + entry.path + '.';
      errorPanel.hidden = false;
    } finally {
      content.removeAttribute('aria-busy');
    }
  }

  const search = node('input','skill-search'); search.type='search';search.id='guide-search';search.placeholder='Search documentation';search.setAttribute('aria-label','Search documentation');
  const matches=node('p','guide-status');matches.setAttribute('role','status');matches.hidden=true;
  root.querySelector('.guide-reader').prepend(search,matches);
  search.addEventListener('input',()=>{
    const query=search.value.trim().toLowerCase();let count=0;
    for(const button of nav.querySelectorAll('[data-document]')){
      const entry=documents.get(button.dataset.document);let text='';try{text=packageText(entry.path);}catch{}
      const shown=(entry.label+' '+text).toLowerCase().includes(query);button.hidden=!shown;if(shown)count++;
      const option=[...topic.options].find(item=>item.value===entry.id);option.hidden=!shown;option.disabled=!shown;
    }
    for(const section of nav.querySelectorAll('.guide-group'))section.hidden=![...section.querySelectorAll('button')].some(button=>!button.hidden);
    matches.hidden=!query;matches.textContent=count?count+' matching topic'+(count===1?'':'s'):'No matching topics. Clear the search to show all documentation.';
  });
  nav.addEventListener('click', event => {
    const id = event.target.closest('[data-document]')?.dataset.document;
    if (id) open(id, true);
  });
  topic.addEventListener('change', () => open(topic.value));
  content.addEventListener('click', event => {
    const id = event.target.closest('a[data-document]')?.dataset.document;
    if (id) {
      event.preventDefault();
      open(id, true);
    }
  });
  $('guide-retry').addEventListener('click', () => open(selected, true));
  copyDocument.addEventListener('click', () => {
    if (payload !== undefined) copy(payload, copyDocument);
  });
  $('guide-dismiss').addEventListener('click', () => {
    manual.hidden = true;
    copyOrigin?.focus();
    status.textContent = '';
  });

  return {
    show: () => { if (!selected) open(); },
    snapshot: () => ({selected:selected??null,topics:[...documents.values()].map(entry=>({id:entry.id,title:entry.label,matching:![...topic.options].find(option=>option.value===entry.id)?.disabled}))}),
    select(id){if(!documents.has(id))throw Error('Unknown packaged documentation topic. Inspect the available topic IDs.');open(id,true);if(payload===undefined)throw Error('Packaged documentation is unavailable.');return {id,title:title.textContent,text:payload};}
  };
}

