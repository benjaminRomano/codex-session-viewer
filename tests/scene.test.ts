import { expect, it } from 'vitest';
import { scene } from '../src/lib/scene';
import type { ParsedSession, Span, TrackKind } from '../src/types';

it('keeps four message phases on one logical row and packs cells and actions into one async track', () => {
  const span = (
    track: TrackKind,
    id: string,
    start: number,
    end = start,
    cellWindow?: string,
  ): Span => ({
    track,
    id,
    name: id,
    startTime: start,
    endTime: end,
    sessionId: 'agent',
    status: 'complete',
    inferred: false,
    cellWindow,
  });
  const trace = {
    metadata: { id: 'agent' },
    spans: [
      span('messages', 'user', 1),
      span('commentary', 'update', 2),
      span('code', 'cell', 3, 10),
      span('shell', 'build', 4, 7, 'cell'),
      span('tools', 'lint', 5, 8, 'cell'),
      // Overlap between wrappers ends before actions reach peak concurrency.
      span('code', 'second', 9, 11),
      span('code', 'third', 11, 12),
      span('assistant', 'reply', 11),
      span('final', 'answer', 12),
      span('shell', 'other', 13, 14),
    ],
  } as ParsedSession;
  const layout = scene([trace], new Set());
  expect(layout.rows.filter((r) => !r.band || r.y === r.band.top).map((r) => r.label)).toEqual([
    'Main agent',
    'Messages',
    'Code mode',
    'Commands',
  ]);
  expect(layout.rows[1].items.map((s) => s.id)).toEqual(['user', 'update', 'reply', 'answer']);
  const code = layout.rows.slice(2, 5);
  expect(new Set(code.map((r) => r.band)).size).toBe(1);
  expect(code.map((r) => r.items.map((s) => s.id))).toEqual([
    ['cell', 'third'],
    ['build', 'second'],
    ['lint'],
  ]);
  for (const row of code)
    for (let i = 1; i < row.items.length; i++)
      expect(row.items[i].startTime).toBeGreaterThanOrEqual(row.items[i - 1].endTime);
  const filtered = scene(
    [{ ...trace, spans: trace.spans.filter((s) => s.id === 'build') }],
    new Set(),
  );
  expect(filtered.rows.map((r) => r.label)).toEqual(['Main agent', 'Code mode']);
  expect(layout.index.size).toBe(trace.spans.length);
  expect(layout.tracks).toBe(3);
  for (const [position, span] of layout.order.entries()) {
    const item = layout.index.get(span.id)!;
    expect(item.position).toBe(position);
    expect(layout.row(item.y).items).toContain(span);
  }
  expect(layout.row(layout.height)).toBeUndefined();
});
