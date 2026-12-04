// Client of the live project service (/api/live/...). One object per application; every call
// carries the session key. A stale revision comes back as an error with conflict=true, so a
// panel can reload and tell the user instead of showing a generic failure.
export function createLiveApi({ key, base = '', fetchImpl } = {}) {
 const doFetch = fetchImpl || ((url, init) => fetch(url, init));
 let keyPromise = null;
 // The key can come late: the application reads /api/session once, the harness may not.
 function sessionKey() {
  if (typeof key === 'function') return Promise.resolve(key());
  if (key) return Promise.resolve(key);
  if (!keyPromise) keyPromise = doFetch(base + '/api/session').then(r => r.json()).then(v => v.key).catch(error => { keyPromise = null; throw error; });
  return keyPromise;
 }
 const seg = value => encodeURIComponent(String(value));
 // raw: bytes (Blob, File, ArrayBuffer) sent as they are with contentType, for the PUT upload routes.
 async function call(path, { body, text = false, method, raw, contentType } = {}) {
  const k = await sessionKey();
  const headers = { 'X-TurboUX-Key': k };
  if (raw !== undefined) headers['Content-Type'] = contentType || 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try { response = await doFetch(base + '/api/live/' + path, { method: method || (raw !== undefined ? 'PUT' : body !== undefined ? 'POST' : 'GET'), headers, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined }); }
  catch (error) { const e = new Error('The service does not answer. ' + (error.message || '')); e.offline = true; throw e; }
  const type = response.headers.get('content-type') || '';
  let value = null;
  if (text && response.ok && !type.includes('json')) value = await response.text();
  else if (type.includes('json')) { try { value = await response.json(); } catch { value = null; } }
  else { const raw = await response.text(); try { value = JSON.parse(raw); } catch { value = raw ? { error: raw.slice(0, 300) } : null; } }
  if (!response.ok) {
   const e = new Error((value && value.error) || ('HTTP ' + response.status));
   e.status = response.status; e.data = value; e.conflict = response.status === 409;
   throw e;
  }
  return value;
 }
 const p = id => seg(id) + '/';
 const uploadQuery = (author, rev) => { const q = []; if (author) q.push('author=' + encodeURIComponent(author)); if (Number.isInteger(rev) && rev >= 0) q.push('expectedRevision=' + rev); return q.length ? '?' + q.join('&') : ''; };
 const api = {
  call,
  projects: () => call('projects'),
  summary: id => call(p(id) + 'summary'),
  // kind: flow, states, ids, provenance, rules, tracker, feedback, overrides, lint, canvas.
  read: (id, kind) => call(p(id) + seg(kind)),
  contracts: (id, screen, rev) => call(p(id) + 'contracts' + (screen ? '/' + seg(screen) + (rev != null ? '/' + seg(rev) : '') : '')),
  pack: (id, screen, rev) => call(p(id) + 'contracts/' + seg(screen) + (rev != null ? '/' + seg(rev) : '') + '?pack=1', { text: true }).then(v => (typeof v === 'string' ? v : (v && v.text) || '')),
  feedback: (id, body) => call(p(id) + 'feedback', { body }),
  provenance: (id, body) => call(p(id) + 'provenance', { body }),
  tracker: (id, body) => call(p(id) + 'tracker', { body }),
  overrides: (id, body) => call(p(id) + 'overrides', { body }),
  startJob: (id, type, args = {}, author) => call(p(id) + 'jobs', { body: author ? { type, args, author } : { type, args } }),
  job: (id, jobId) => call(p(id) + 'jobs/' + seg(jobId)),
  jobs: id => call(p(id) + 'jobs'),
  // Section 9.13. kind: tokens, components, bindings, decisions, concepts, intake, spec (with a screen).
  write: (id, kind, body) => call(p(id) + String(kind).split('/').map(seg).join('/'), { body }),
  spec: (id, screen) => call(p(id) + 'spec/' + seg(screen)),
  saveSpec: (id, screen, body) => call(p(id) + 'spec/' + seg(screen), { body }),
  concepts: (id, screen) => call(p(id) + 'concepts' + (screen ? '/' + seg(screen) : '')),
  intake: (id, name) => call(p(id) + 'intake' + (name ? '/' + seg(name) : '')),
  unrealIndex: (id, query) => call(p(id) + 'unreal-index?query=' + encodeURIComponent(String(query || '').slice(0, 120))),
  pulse: id => call(p(id) + 'pulse'),
  presence: (id, body) => call(p(id) + 'presence', { body }),
  // Uploads carry the author and the expected revision in the query: the body is the bytes.
  // expectedRevision: the revision of concept.json or intake.json (0 for a new intake name).
  uploadConcept: (id, screen, conceptId, file, type, author, expectedRevision) => call(p(id) + 'concepts/' + seg(screen) + '/' + seg(conceptId) + '/image' + uploadQuery(author, expectedRevision), { raw: file, contentType: type }),
  uploadIntake: (id, name, file, author, expectedRevision) => call(p(id) + 'intake/' + seg(name) + '/page' + uploadQuery(author, expectedRevision), { raw: file, contentType: 'text/html' }),
  // Static routes need no key: the browser can load them as plain links and images.
  thumbUrl: (id, state, w = 384) => base + '/live/' + seg(id) + '/thumb/' + seg(state) + '.png' + (w ? '?w=' + w : ''),
  reportUrl: (id, name) => base + '/live/' + seg(id) + '/report/' + seg(name) + '.html',
  shareUrl: (id, file) => base + '/live/' + seg(id) + '/share/' + String(file).split(/[\\/]/).map(seg).join('/'),
  // kind: concept (screen, conceptId, file), intake (name, then a trailing slash), kit, page, template.
  staticUrl: (id, kind, ...parts) => base + '/live/' + seg(id) + '/' + kind + '/' + parts.map(seg).join('/') + (kind === 'intake' ? '/' : ''),
  playUrl: (id, state) => base + '/live/' + seg(id) + '/play/?tux-embed=1' + (state ? '&tux-state=' + seg(state) : ''),
  async exists(url) { try { const r = await doFetch(url, { method: 'HEAD' }); return r.ok; } catch { return false; } },
 };
 return api;
}
