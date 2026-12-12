import type { ParsedSession, SessionEntry } from '../types';
import type { DetailSelector, SessionDetail } from './parser-pool';

// Only a launch on our own loopback origin enables native mode. Never probe
// localhost from a deployed site, or forward a key across a redirect.
function launchKey() {
  if (location.hostname !== '127.0.0.1') return;
  const key = /^#local=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if (key) {
    history.replaceState(null, '', location.pathname);
    sessionStorage.setItem('localViewer', key);
  }
  return key ?? sessionStorage.getItem('localViewer') ?? undefined;
}
export const localKey = launchKey();

interface Listing {
  revision: number;
  sessions: (SessionEntry & { key: number })[];
  cacheHits: number;
  errors: number;
}
export class LocalHost {
  private revision = 0;
  private keys = new Map<string, number>();
  constructor(private key: string) {}
  private async query<T>(body: object, signal?: AbortSignal): Promise<T> {
    const response = await fetch('/api', {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal,
      headers: { 'X-Viewer-Key': this.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error('Local snapshot unavailable. Refresh sessions or reopen the launch file.');
    return (await response.json()) as T;
  }
  async list(signal?: AbortSignal) {
    const result = await this.query<Listing>({ op: 'list' }, signal);
    signal?.throwIfAborted();
    this.revision = result.revision;
    this.keys = new Map(result.sessions.map((s) => [s.path, s.key]));
    return result;
  }
  catalogKey(path: string) {
    return this.keys.get(path);
  }
  grader<T>(action: string, fields: object = {}, path?: string) {
    return this.query<T>({
      ...fields,
      op: 'grader',
      action,
      key: path === undefined ? undefined : this.keys.get(path),
      revision: this.revision,
    });
  }
  trace(path: string, signal?: AbortSignal) {
    return this.query<ParsedSession>(
      { op: 'trace', revision: this.revision, key: this.keys.get(path) },
      signal,
    );
  }
  detail(path: string, selector: DetailSelector, signal?: AbortSignal) {
    return this.query<SessionDetail>(
      { op: 'detail', revision: this.revision, key: this.keys.get(path), selector },
      signal,
    );
  }
}
