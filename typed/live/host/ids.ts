// Validated identifiers and the URLs built from them. A URL of the host never concatenates raw
// user, server or page text: an ID goes through its check (the rules of the generated contract
// types), then into one path segment with encodeURIComponent, inside a URL object.
// A link that the server or a panel gives (share file, concept picture) is accepted only when it is
// a same-origin path under an expected prefix.
import type { C } from '../views.ts';

export type ProjectId = C.ProjectId;
export type ScreenId = C.ScreenId;
export type StateId = C.StateId;
export type ComponentId = C.ComponentId;
export type ItemName = C.ItemName;

const PROJECT = /^[a-z][a-z0-9._-]{0,79}$/;
const SCREEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const STATE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const COMPONENT = /^[A-Za-z0-9_.:-]{1,120}$/;
const ITEM = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const noDots = (v: string): boolean => !v.includes('..');

// The only places that give a branded type: each one checks the rule of the contract first.
export function projectId(v: unknown): ProjectId | null { return typeof v === 'string' && PROJECT.test(v) && noDots(v) ? (v as ProjectId) : null; }
export function screenId(v: unknown): ScreenId | null { return typeof v === 'string' && SCREEN.test(v) && noDots(v) ? (v as ScreenId) : null; }
export function stateId(v: unknown): StateId | null { return typeof v === 'string' && STATE.test(v) && noDots(v) ? (v as StateId) : null; }
export function componentId(v: unknown): ComponentId | null { return typeof v === 'string' && COMPONENT.test(v) ? (v as ComponentId) : null; }
export function itemName(v: unknown): ItemName | null { return typeof v === 'string' && ITEM.test(v) && noDots(v) ? (v as ItemName) : null; }

/** The origin of the application. A test gives its own. */
export interface Place { readonly origin: string }

function liveUrl(place: Place, project: ProjectId, ...parts: string[]): URL {
  const url = new URL('/', place.origin);
  url.pathname = '/live/' + [project, ...parts].map(encodeURIComponent).join('/') + '/';
  return url;
}

/** The page of the Live view and of Play: embedded mode, and the state to enter. */
export function playUrl(place: Place, project: ProjectId, state: StateId | null): string {
  const url = liveUrl(place, project, 'play');
  url.searchParams.set('tux-embed', '1');
  if (state) url.searchParams.set('tux-state', state);
  return url.pathname + url.search;
}

/** The intake page of an upload (opened in a new tab). */
export function intakeUrl(place: Place, project: ProjectId, name: ItemName): string {
  return liveUrl(place, project, 'intake', name).pathname;
}

const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
/** The picture of a concept. Null when an ID or the file name breaks its rule. */
export function conceptUrl(place: Place, project: ProjectId, screen: ScreenId, concept: string, file: string): string | null {
  const id = itemName(concept);
  if (!id || !FILE.test(file) || !noDots(file)) return null;
  const url = liveUrl(place, project, 'concept', screen, id, file);
  return url.pathname.replace(/\/$/, '');
}

/** The events stream of the project, with its single-use ticket (see events.ts). */
export function eventsUrl(place: Place, project: ProjectId, ticket: string): string {
  const url = new URL('/', place.origin);
  url.pathname = '/api/live/' + encodeURIComponent(project) + '/events';
  url.searchParams.set('ticket', ticket);
  return url.pathname + url.search;
}

/**
 * A same-origin path under one of the prefixes, or null. The value comes from the server or a
 * panel: an absolute URL of another origin, a protocol such as `javascript:`, a path with `..`
 * or a backslash, or a path outside the prefixes is refused.
 */
export function safePath(place: Place, value: unknown, prefixes: readonly string[]): string | null {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\\')) return null;
  let url: URL;
  try { url = new URL(value, place.origin); } catch { return null; }
  if (url.origin !== place.origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(url.pathname); } catch { return null; }
  if (decoded.split('/').includes('..')) return null;
  if (!prefixes.some(prefix => url.pathname.startsWith(prefix))) return null;
  return url.pathname + url.search;
}

/** The prefix of the static files of a project, for safePath. */
export function liveFilesPrefix(project: ProjectId, kind: 'share' | 'concept' | 'intake' | 'report'): string {
  return '/live/' + encodeURIComponent(project) + '/' + kind + '/';
}

/** A file name for a download: printable, no path, at most 120 characters. */
export function fileName(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120);
  return clean || 'download';
}
