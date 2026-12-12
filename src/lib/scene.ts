import { TRACK_LABELS, TRACKS, type ParsedSession, type Span, type TimeRange } from '../types';
import { partitionLanes, firstVisibleSpan } from './perfetto';

export const groupHeight = 22,
  laneHeight = 22,
  labelWidth = 150;
type Row = {
  y: number;
  label: string;
  agent: string;
  group: boolean;
  nested?: boolean;
  items: Span[];
  height: number;
};
export function scene(sessions: ParsedSession[], folded: Set<string>) {
  const rows: Row[] = [];
  const index = new Map<string, { span: Span; y: number }>();
  const order: Span[] = [];
  let height = 0,
    tracks = 0;
  for (const { metadata: m, spans } of sessions) {
    const agent = m.id;
    const name =
      m.agentName || m.agentPath?.split('/').at(-1) || (m.parentId ? m.title : 'Main agent');
    rows.push({ agent, y: height, label: name, group: true, items: [], height: groupHeight });
    height += groupHeight;
    if (folded.has(agent)) continue;
    const buckets = new Map<string, Span[]>();
    const children: Span[] = [];
    const cells = new Set(spans.filter((s) => s.track === 'code').map((s) => s.id));
    for (const span of spans) {
      if (span.cellWindow && cells.has(span.cellWindow)) {
        children.push(span);
        continue;
      }
      const lane = ['assistant', 'final', 'commentary'].includes(span.track)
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
      let label = TRACK_LABELS[track];
      const parents = partitionLanes(items);
      const lanes = track === 'code' ? [...parents, ...partitionLanes(children)] : parents;
      for (const [depth, lane] of lanes.entries()) {
        rows.push({
          agent,
          y: height,
          label,
          group: false,
          nested: depth >= parents.length,
          items: lane,
          height: laneHeight,
        });
        for (const span of lane) {
          index.set(span.id, { span, y: height + laneHeight / 2 });
          order.push(span);
        }
        label = '';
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
  return { rows, visible, index, order, height, tracks };
}
export function visit(row: Row, view: TimeRange, draw: (span: Span) => void) {
  for (let i = firstVisibleSpan(row.items, view.start); i < row.items.length; i++) {
    const span = row.items[i];
    if (span.startTime > view.end) break;
    draw(span);
  }
}
