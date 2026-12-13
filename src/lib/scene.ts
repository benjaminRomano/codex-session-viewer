import { TRACK_LABELS, TRACKS, type ParsedSession, type Span, type TimeRange } from '../types';
import { partitionLanes, firstVisibleSpan } from './perfetto';

export const groupHeight = 22,
  laneHeight = 20,
  labelWidth = 150;
export const failureRadius = 6;

// Keep short failures centered on their time even when selection widens the outline.
export function failureCenter(status: string, start: number, end: number) {
  if (status !== 'error' && status !== 'failed') return undefined;
  return Math.max((start + end) / 2, end - failureRadius);
}

type Row = {
  y: number;
  label: string;
  agent: string;
  agentName: string;
  group: boolean;
  band?: { top: number; bottom: number };
  items: Span[];
  height: number;
};
export function scene(sessions: ParsedSession[], folded: Set<string>) {
  const rows: Row[] = [];
  const index = new Map<string, { span: Span; y: number; position: number }>();
  const order: Span[] = [];
  let height = 0,
    tracks = 0;
  for (const { metadata: m, spans } of sessions) {
    const agent = m.id;
    const name =
      m.agentName || m.agentPath?.split('/').at(-1) || (m.parentId ? m.title : 'Main agent');
    rows.push({
      agent,
      agentName: name,
      y: height,
      label: name,
      group: true,
      items: [],
      height: groupHeight,
    });
    height += groupHeight;
    if (folded.has(agent)) continue;
    const buckets = new Map<string, Span[]>();
    // Preserve Rust's cell match when the action filter hides its wrapper.
    for (const span of spans) {
      const lane = span.cellWindow
        ? 'code'
        : ['assistant', 'final', 'commentary'].includes(span.track)
          ? 'messages'
          : span.track === 'skills'
            ? 'shell'
            : span.track === 'files' || span.track === 'web' || span.track === 'approval'
              ? 'tools'
              : span.track;
      const list = buckets.get(lane);
      if (list) list.push(span);
      else buckets.set(lane, [span]);
    }
    for (const track of TRACKS) {
      const items = buckets.get(track);
      if (!items) continue;
      tracks++;
      const lanes = partitionLanes(items);
      // One label and boundary per track. Depth only determines geometry and hit testing.
      const band = { top: height, bottom: height + lanes.length * laneHeight };
      for (const lane of lanes) {
        rows.push({
          agent,
          agentName: name,
          y: height,
          label: TRACK_LABELS[track],
          group: false,
          band,
          items: lane,
          height: laneHeight,
        });
        for (const span of lane) {
          index.set(span.id, { span, y: height + laneHeight / 2, position: order.length });
          order.push(span);
        }
        height += laneHeight;
      }
    }
  }
  function rowAt(y: number) {
    let lo = 0,
      hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].y + rows[mid].height <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function visible(y: number, end: number) {
    return rows.slice(rowAt(y), rowAt(end) + 1);
  }
  return { rows, visible, row: (y: number) => rows[rowAt(y)], index, order, height, tracks };
}
export function visit(row: Row, view: TimeRange, draw: (span: Span) => void) {
  for (let i = firstVisibleSpan(row.items, view.start); i < row.items.length; i++) {
    const span = row.items[i];
    if (span.startTime > view.end) break;
    draw(span);
  }
}
