// React side of the store: the project and region contexts, and the hooks that read the store.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Kind, LiveData, LiveProject, Topic } from './store.ts';
import { isAbsent, type ApiFailure, type ApiResult } from './api.ts';

export const ProjectContext = createContext<LiveProject | null>(null);
export function useProject(): LiveProject {
  const p = useContext(ProjectContext);
  if (!p) throw new Error('A live panel is outside its project.');
  return p;
}
export function useTopic(topic: Topic): number {
  const p = useProject();
  return useSyncExternalStore(useCallback((fn: () => void) => p.subscribe(topic, fn), [p, topic]), () => p.version(topic));
}

/**
 * One mounted region (one React root). Its forms report unsaved input here; the region then keeps
 * the data on screen and shows "newer data" instead of a refresh. `generation` remounts the region
 * content when the user drops the edit.
 */
export interface Region { dirty: Set<symbol>; listeners: Set<() => void>; version: number }
export const RegionContext = createContext<Region | null>(null);
export const createRegion = (): Region => ({ dirty: new Set(), listeners: new Set(), version: 0 });
function bump(r: Region) { r.version++; for (const f of [...r.listeners]) f(); }
/** A form says whether it holds unsaved input. */
export function useDirty(dirty: boolean): void {
  const region = useContext(RegionContext);
  const id = useRef<symbol>(Symbol('form'));
  useEffect(() => {
    if (!region) return undefined;
    const me = id.current;
    if (dirty) { region.dirty.add(me); bump(region); }
    return () => { if (region.dirty.delete(me)) bump(region); };
  }, [region, dirty]);
}
function useRegionDirty(): boolean {
  const region = useContext(RegionContext);
  const sub = useCallback((fn: () => void) => { if (!region) return () => {}; region.listeners.add(fn); return () => { region.listeners.delete(fn); }; }, [region]);
  return useSyncExternalStore(sub, () => (region ? region.dirty.size > 0 : false));
}

/** The live data of a view: loads the kinds while the view is mounted. */
export function useLiveData(kinds: readonly Kind[]): LiveData {
  const p = useProject();
  const key = kinds.join(',');
  // The kinds are a value: the key holds them, so a new array with the same kinds keeps the effect.
  const stable = useMemo(() => kinds, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => p.use(stable), [p, stable]);
  const v = useTopic('data');
  return useMemo(() => p.data(stable), [p, stable, v]);
}

/**
 * The data that a view shows. New data replaces the shown data at once, except while a form of the
 * region holds unsaved input: then `stale` is true and `adopt()` drops the edit and shows the new data.
 */
export function useShownData(kinds: readonly Kind[]): { data: LiveData; stale: boolean; adopt: () => void } {
  const live = useLiveData(kinds);
  const dirty = useRegionDirty();
  const [shown, setShown] = useState(live);
  const reset = useContext(ResetContext);
  let current = shown;
  if (shown !== live && !(live.loading && !shown.loading) && (!dirty || shown.loading)) { current = live; setShown(live); }
  const stale = current !== live && !live.loading;
  const adopt = useCallback(() => { setShown(live); reset(); }, [live, reset]);
  return { data: current, stale, adopt };
}
/** Remounts the content of the region: the forms drop their drafts. */
export const ResetContext = createContext<() => void>(() => {});

/** A message line of a form: text and kind. */
export type MsgKind = '' | 'ok' | 'error';
export type Say = (text: string, kind?: MsgKind) => void;
export interface Msg { text: string; kind: MsgKind }
export function useMsg(): [Msg, (text: string, kind?: MsgKind) => void] {
  const [msg, setMsg] = useState<Msg>({ text: '', kind: '' });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const say = useCallback((text: string, kind: MsgKind = '') => { if (alive.current) setMsg({ text, kind }); }, []);
  return [msg, say];
}

export const conflictText = (what: string) => 'The ' + what + ' changed on the server since you opened it. The panel reloads the latest version; your change was not saved.';
/**
 * One revision-checked write. Gives true when saved. A 409 says so and reloads the kinds: the region
 * then shows the newer data, or the "newer data" notice while the form keeps the edit.
 */
export function useSave(say: (text: string, kind?: MsgKind) => void) {
  const p = useProject();
  return useCallback(async (what: string, kinds: readonly Kind[], run: () => Promise<ApiResult<unknown>>, okText?: string, saved?: () => void): Promise<boolean> => {
    say('Saving');
    const r = await run();
    if (r.ok) { say(''); saved?.(); if (okText) p.toast(okText); p.changed(kinds); return true; }
    // A 409 that is not a stale revision (a name that exists) keeps the text of the service.
    if (r.kind === 'conflict' && !/already exists/i.test(r.message)) { say(conflictText(what), 'error'); p.invalidate(kinds); }
    else say(failText(r), 'error');
    return false;
  }, [p, say]);
}
export function failText(r: ApiFailure): string {
  if (isAbsent(r)) return 'This server has no route for this change yet.';
  if (r.kind === 'network') return r.message || 'The service does not answer.';
  return r.message;
}

/** Panel state that survives a new mount of the same panel (the host mounts a section again on each open). */
export function useMemoState<T>(key: string, init: T): [T, (v: T | ((old: T) => T)) => void] {
  const p = useProject();
  const [v, setV] = useState<T>(() => (p.memo.has(key) ? (p.memo.get(key) as T) : init));
  const set = useCallback((next: T | ((old: T) => T)) => {
    setV(old => { const n = typeof next === 'function' ? (next as (o: T) => T)(old) : next; p.memo.set(key, n); return n; });
  }, [p, key]);
  return [v, set];
}

/** The author of the writes: the name of the host, else the name saved in this browser. */
export function useAuthor(): string {
  const p = useProject();
  useTopic('author');
  return p.author();
}
