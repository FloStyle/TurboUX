// Compatibility client for src/live-host.js: the method names and the thrown errors of the former
// src/live-api.js, built on the typed client. The host reads raw JSON through it until the host is
// TypeScript; the panels use the typed client that it carries (`client`).
import { createLiveClient, type ApiFailure, type ApiResult, type LiveClientOptions } from './api.ts';

/** The error that the legacy methods throw: status, body, and the 409 and offline flags. */
export class LiveApiError extends Error {
  readonly status: number;
  readonly data: unknown;
  readonly conflict: boolean;
  readonly offline: boolean;
  readonly kind: ApiFailure['kind'];
  constructor(f: ApiFailure) {
    super(f.message);
    this.status = f.status; this.data = f.body; this.kind = f.kind;
    this.conflict = f.status === 409;
    this.offline = f.kind === 'network';
  }
}
async function unwrap(r: Promise<ApiResult<unknown>>): Promise<unknown> {
  const x = await r;
  if (x.ok) return x.value;
  throw new LiveApiError(x);
}
type CallOptions = { body?: unknown; text?: boolean; method?: 'GET' | 'POST' | 'PUT'; raw?: BodyInit; contentType?: string };

export function createLiveApi(options: LiveClientOptions = {}) {
  const client = createLiveClient(options);
  const seg = (v: string | number) => encodeURIComponent(String(v));
  const p = (id: string) => seg(id) + '/';
  function call(path: string, o: CallOptions = {}): Promise<unknown> {
    if (o.raw !== undefined) return unwrap(client.rawPut(path, o.raw, o.contentType ?? 'application/octet-stream'));
    if (o.body !== undefined || o.method === 'POST') return unwrap(client.rawPost(path, o.body ?? {}));
    return unwrap(o.text ? client.rawText(path) : client.raw(path));
  }
  const contractPath = (id: string, screen?: string | null, rev?: number | null) => p(id) + 'contracts' + (screen ? '/' + seg(screen) + (rev != null ? '/' + seg(rev) : '') : '');
  return {
    client, call,
    projects: () => call('projects'),
    summary: (id: string) => call(p(id) + 'summary'),
    read: (id: string, kind: string) => call(p(id) + seg(kind)),
    contracts: (id: string, screen?: string | null, rev?: number | null) => call(contractPath(id, screen, rev)),
    pack: (id: string, screen: string, rev?: number | null) => call(contractPath(id, screen, rev) + '?pack=1', { text: true }).then(v => (typeof v === 'string' ? v : v && typeof v === 'object' && 'text' in v && typeof v.text === 'string' ? v.text : '')),
    startJob: (id: string, type: string, args: Record<string, unknown> = {}, author?: string) => call(p(id) + 'jobs', { body: author ? { type, args, author } : { type, args } }),
    job: (id: string, jobId: string) => call(p(id) + 'jobs/' + seg(jobId)),
    jobs: (id: string) => call(p(id) + 'jobs'),
    pulse: (id: string) => call(p(id) + 'pulse'),
    presence: (id: string, body: unknown) => call(p(id) + 'presence', { body }),
    spec: (id: string, screen: string) => call(p(id) + 'spec/' + seg(screen)),
    concepts: (id: string, screen?: string) => call(p(id) + 'concepts' + (screen ? '/' + seg(screen) : '')),
    thumbUrl: client.thumbUrl, reportUrl: client.reportUrl, shareUrl: client.shareUrl, staticUrl: client.staticUrl, playUrl: client.playUrl, exists: client.exists,
  };
}
export type LegacyLiveApi = ReturnType<typeof createLiveApi>;
