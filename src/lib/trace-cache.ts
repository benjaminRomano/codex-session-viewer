import type { ParsedSession } from '../types';

// Budget is an admission estimate. JS engine object sizes are implementation-specific.
// Do not duplicate prompt/output bodies or persist a trace across selections.
export class TraceCache {
  private entries = new Map<object, { session: ParsedSession; weight: number }>();
  private used = 0;
  constructor(private limit = 32 * 1024 * 1024) {}
  get(key: object) {
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.session;
  }
  put(key: object, session: ParsedSession) {
    if (this.entries.has(key)) return;
    let weight = 2048 + session.spans.length * 960 + (session.logEntries?.length ?? 0) * 512;
    for (const span of session.spans)
      weight +=
        2 *
        ((span.args?.length ?? 0) +
          (span.output?.length ?? 0) +
          (span.code?.length ?? 0) +
          span.name.length);
    for (const turn of session.turns) weight += 512 + 2 * (turn.prompt?.length ?? 0);
    if (weight > this.limit) return;
    while (this.used + weight > this.limit) {
      const first = this.entries.entries().next().value;
      if (!first) break;
      this.used -= first[1].weight;
      this.entries.delete(first[0]);
    }
    this.entries.set(key, { session, weight });
    this.used += weight;
  }
}
