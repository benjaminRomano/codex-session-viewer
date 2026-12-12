import type { DetailSelector } from './parser-pool';

// Offsets address physical bytes, independent of UTF-8 width and decoder boundaries.
// A pathological newline-only file falls back to streaming beyond the retained prefix.
export class RecordIndex {
  private starts = [0];
  append(bytes: Uint8Array, base: number) {
    for (let i = 0; this.starts.length < 1_000_000;) {
      const lf = bytes.indexOf(10, i);
      if (lf < 0) break;
      i = lf + 1;
      this.starts.push(base + i);
    }
  }
  finish(size: number) {
    if (this.starts.length < 1_000_000) this.starts.push(size);
    return Float64Array.from(this.starts);
  }
}

// Keep the original physical order even for a result reported before its call.
// Rust remains the sole interpreter of payloads, escapes, and paging.
export function detailInput(file: File, selector: DetailSelector, starts?: Float64Array) {
  const lines = [
    ...new Set(
      [selector.sourceLine, selector.outputLine].filter(
        (line): line is number => line !== undefined,
      ),
    ),
  ].sort((a, b) => a - b);
  if (
    !starts ||
    !lines.length ||
    lines.some((n) => !Number.isSafeInteger(n) || n < 1 || n >= starts.length)
  )
    return { file, selector };
  const parts = lines.map((n) => file.slice(starts[n - 1], starts[n]));
  const map = (n?: number) => (n === undefined ? undefined : lines.indexOf(n) + 1);
  return {
    file: new File(parts, 'selection.jsonl'),
    selector: {
      ...selector,
      sourceLine: map(selector.sourceLine),
      outputLine: map(selector.outputLine),
    },
  };
}
