import { expect, it } from 'vitest';
import { scene } from '../src/lib/scene';
import type { ParsedSession, Span, TrackKind } from '../src/types';

it('keeps four message phases on one logical row and nests concurrent actions below their cell', () => {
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
      span('assistant', 'reply', 11),
      span('final', 'answer', 12),
      span('shell', 'other', 13, 14),
    ],
  } as ParsedSession;
  const layout = scene([trace], new Set());
  expect(layout.rows.map((r) => r.label)).toEqual([
    'Main agent',
    'Messages',
    'Code mode',
    '',
    '',
    'Commands',
  ]);
  expect(layout.rows[1].items.map((s) => s.id)).toEqual(['user', 'update', 'reply', 'answer']);
  expect(layout.rows.filter((r) => r.nested).flatMap((r) => r.items.map((s) => s.id))).toEqual([
    'build',
    'lint',
  ]);
  expect(layout.index.size).toBe(trace.spans.length);
  expect(layout.tracks).toBe(3);
});
