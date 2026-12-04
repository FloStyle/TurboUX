// DOM helpers of the host. `el` makes an element with a class and a text node: the host never
// parses HTML (no innerHTML, outerHTML, insertAdjacentHTML or document.write), so a string of the
// server or of the page is always text. `Scope` owns every listener, timer and observer that a
// part of the host starts: dispose() releases all of them, so a dispose leaves nothing running.

declare global {
  interface DocumentEventMap {
    /** A rail panel of the shell opens (detail: its name). */
    'turboui-panel': CustomEvent<unknown>;
    /** The server state button of the top bar asks every poller to retry now. */
    'turboux-server-retry': Event;
    /** A poller reports the server state (detail: ok, retry delay, source). */
    'turboux-server': CustomEvent<{ ok: boolean; retry: number; source: string }>;
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, title: string, action: (event: MouseEvent) => void, className = ''): HTMLButtonElement {
  const item = el('button', className, label);
  item.type = 'button';
  item.title = title;
  item.addEventListener('click', action);
  return item;
}

type Timer = ReturnType<typeof setTimeout>;

/** Owner of listeners, timers and observers. After dispose() every method is a no-op. */
export class Scope {
  #release: (() => void)[] = [];
  #timers = new Set<Timer>();
  #intervals = new Set<ReturnType<typeof setInterval>>();
  #disposed = false;

  get disposed(): boolean { return this.#disposed; }

  /** Runs fn at dispose (in reverse order of add). */
  add(fn: () => void): void { if (this.#disposed) fn(); else this.#release.push(fn); }

  onWindow<K extends keyof WindowEventMap>(target: Window, type: K, fn: (event: WindowEventMap[K]) => void, options?: AddEventListenerOptions | boolean): void {
    if (this.#disposed) return;
    target.addEventListener(type, fn, options);
    this.#release.push(() => target.removeEventListener(type, fn, options));
  }
  onDocument<K extends keyof DocumentEventMap>(target: Document, type: K, fn: (event: DocumentEventMap[K]) => void, options?: AddEventListenerOptions | boolean): void {
    if (this.#disposed) return;
    target.addEventListener(type, fn, options);
    this.#release.push(() => target.removeEventListener(type, fn, options));
  }
  onElement<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions | boolean): void {
    if (this.#disposed) return;
    target.addEventListener(type, fn, options);
    this.#release.push(() => target.removeEventListener(type, fn, options));
  }
  observe(observer: { disconnect(): void }): void { if (this.#disposed) observer.disconnect(); else this.#release.push(() => observer.disconnect()); }

  timeout(fn: () => void, ms: number): Timer | null {
    if (this.#disposed) return null;
    const t = setTimeout(() => { this.#timers.delete(t); if (!this.#disposed) fn(); }, ms);
    this.#timers.add(t);
    return t;
  }
  clear(t: Timer | null): void { if (t !== null) { clearTimeout(t); this.#timers.delete(t); } }
  interval(fn: () => void, ms: number): ReturnType<typeof setInterval> | null {
    if (this.#disposed) return null;
    const t = setInterval(() => { if (!this.#disposed) fn(); }, ms);
    this.#intervals.add(t);
    return t;
  }
  clearInterval(t: ReturnType<typeof setInterval> | null): void { if (t !== null) { clearInterval(t); this.#intervals.delete(t); } }

  /** Counts for the leak tests. */
  counts(): { timers: number; intervals: number; releases: number } { return { timers: this.#timers.size, intervals: this.#intervals.size, releases: this.#release.length }; }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const t of this.#timers) clearTimeout(t);
    for (const t of this.#intervals) clearInterval(t);
    this.#timers.clear(); this.#intervals.clear();
    const release = this.#release.splice(0).reverse();
    for (const fn of release) { try { fn(); } catch { /* one failed release must not keep the others */ } }
  }
}

/** Download text as a file, through a blob URL that is released after the click. */
export function downloadText(name: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a');
  link.href = url; link.download = name; link.rel = 'noopener';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
