import {
  firstVisibleSpan,
  formatDuration,
  sliceColor,
  type CriticalSegmentRange,
} from './perfetto';
import {
  failureCenter,
  failureRadius,
  labelWidth as left,
  laneHeight,
  type scene,
  visit,
} from './scene';
import type { Flow, Span, TimeRange } from '../types';

export const minMatchWidth = 3;

function surface(el: HTMLCanvasElement, width: number, height: number) {
  const d = devicePixelRatio || 1;
  const w = Math.round(d * width),
    h = Math.round(d * height);
  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
    el.style.height = height + 'px';
  }
  const c = el.getContext('2d')!;
  c.setTransform(d, 0, 0, d, 0, 0);
  c.clearRect(0, 0, width, height);
  c.textBaseline = 'middle';
  c.font = '11px system-ui';
  c.lineWidth = 1;
  return c;
}
function label(c: CanvasRenderingContext2D, text: string, x: number, y: number, max: number) {
  if (max < 13) return;
  if (c.measureText(text).width <= max) {
    c.fillText(text, x, y);
    return;
  }
  let n = Math.min(text.length, Math.ceil(max / 3));
  while (n > 0 && c.measureText(text.slice(0, n) + '…').width > max) n--;
  c.fillText(text.slice(0, n) + '…', x, y);
}

export function paint(
  els: HTMLCanvasElement[],
  layout: ReturnType<typeof scene>,
  width: number,
  height: number,
  top: number,
  bounds: TimeRange,
  view: TimeRange,
  selected: Set<string>,
  highlight: string | undefined,
  links: Flow[],
  path: CriticalSegmentRange[],
  folded: Set<string>,
  measure?: TimeRange | null,
  matches?: ReadonlySet<string>,
  hoveredId?: string,
) {
  const [ruler, canvas] = els,
    plot = width - left;
  const c = surface(canvas, width, height),
    r = surface(ruler, width, 27);
  const x = (t: number) => left + ((t - view.start) / (view.end - view.start)) * plot;
  const rows = layout.visible(top, top + height);
  // Pin the agent in the ruler when its header scrolls away, without covering slices.
  const firstRow = rows[0];
  const pinned = firstRow && (!firstRow.group || firstRow.y + firstRow.height / 2 <= top);
  if (pinned) {
    r.font = '600 11px system-ui';
    r.fillStyle = '#172d42';
    label(r, firstRow.agentName, 10, 7, left - 20);
  }
  r.fillStyle = '#53667c';
  r.font = '10px ui-monospace, monospace';
  r.fillText(formatDuration(view.end - view.start) + ' visible', 10, pinned ? 20 : 14);
  const ideal = ((view.end - view.start) * 94) / plot;
  const unit = 10 ** Math.floor(Math.log10(ideal));
  const step = ([1, 2, 5, 10].find((n) => n * unit >= ideal) ?? 10) * unit;
  const first = Math.ceil((view.start - bounds.start) / step);
  const ticks: number[] = [];
  for (let i = first; i < first + Math.ceil(plot / 60) + 2; i++) {
    const px = Math.round(x(bounds.start + i * step));
    if (px > width) break;
    ticks.push(px);
    r.fillRect(px, 16, 1, 11);
    r.fillText(i ? formatDuration(i * step) : '0 s', px + 5, 12);
  }
  // Only keep references for the current visible lane. Paint matches and focus
  // last so a later 2px slice cannot hide a subpixel search result.
  const hits: Span[] = [];
  const focus: Span[] = [];
  for (const row of rows) {
    const y = Math.round(row.y - top),
      mid = y + row.height / 2;
    c.fillStyle = row.group ? '#e7edf3' : '#fafbfd';
    c.fillRect(0, y, row.group ? width : left, row.height);
    c.fillStyle = '#e6eaf0';
    const end = row.y + row.height;
    if (row.group || row.band?.bottom === end) c.fillRect(0, y + row.height - 1, width, 1);
    c.font = row.group ? '600 12px system-ui' : '11px system-ui';
    c.fillStyle = row.group ? '#172d42' : '#455569';
    if (row.group) c.fillText(folded.has(row.agent) ? '▸' : '▾', 8, mid);
    if (row.group) label(c, row.label, 22, mid, left - 29);
    // Paint once after the last visible layer. Tall tracks keep their label when scrolled.
    if (row.band && row.y < top + height && end >= Math.min(top + height, row.band.bottom)) {
      const startY = Math.max(0, row.band.top - top);
      const endY = Math.min(height, row.band.bottom - top);
      if (endY - startY >= 12) label(c, row.label, 12, (startY + endY) / 2, left - 29);
    }
    if (row.group) continue;
    c.fillStyle = '#e8eef3';
    for (const px of ticks) c.fillRect(px, y, 1, row.height);
    c.save();
    c.beginPath();
    c.rect(left, y, plot, row.height);
    c.clip();
    const failures: number[] = [];
    const draw = (span: Span, dim: boolean, matched: boolean) => {
      const on = selected.has(span.id) || highlight === span.id;
      const color = dim ? undefined : sliceColor(span.name);
      const start = x(span.startTime),
        end = x(span.endTime);
      // In a dense multi-selection expanded outlines would cover nearby slices.
      // Keep each short interval at its ordinary width with Perfetto's selected hue.
      const outline = on && (selected.size <= 1 || highlight === span.id || end - start >= 12);
      const w = Math.max(outline ? 12 : matched ? minMatchWidth : 2, end - start),
        l = start - (w - (end - start)) / 2;
      // Opaque neutrals avoid accumulating opacity in dense runs of nonmatches.
      if (!color) c.fillStyle = span.track === 'gap' ? '#f3f6f8' : '#e1e7ee';
      else if (on || matched) c.fillStyle = color.variant;
      else c.fillStyle = span.track === 'gap' ? '#e3e9ee' : color.base;
      c.fillRect(l, y + 2, w, row.height - 4);
      if (outline) {
        c.strokeStyle = '#101722';
        c.lineWidth = 2;
        c.strokeRect(l - 1, y + 1, w + 2, row.height - 2);
      }
      const tx = Math.max(l, left) + 4;
      const marker = failureCenter(span.status, start, end);
      if (marker !== undefined) failures.push(marker);
      const available =
        Math.min(width, marker === undefined ? l + w : marker - failureRadius) - tx - 3;
      if (available > 26 && span.track !== 'gap') {
        c.fillStyle = !color ? '#5d6c7c' : on || matched ? color.textVariant : color.text;
        const name =
          (span.track === 'shell' || span.track === 'skills' ? span.code?.slice(0, 120) : null) ||
          span.name.replace(/^(functions|collaboration)\./, '');
        label(c, name, tx, mid, available);
      }
    };
    visit(row, view, (span) => {
      if (!matches) draw(span, false, false);
      else if (selected.has(span.id) || highlight === span.id || hoveredId === span.id)
        focus.push(span);
      else if (matches.has(span.id)) hits.push(span);
      else draw(span, true, false);
    });
    for (const span of hits) draw(span, false, true);
    for (const span of focus) draw(span, false, !!matches?.has(span.id));
    hits.length = focus.length = 0;
    // Draw after ordinary slices so subpixel neighbors cannot cover the cross.
    for (const cx of failures) {
      c.fillStyle = '#cf2029';
      c.beginPath();
      c.arc(cx, mid, failureRadius, 0, 2 * Math.PI);
      c.fill();
      c.lineWidth = 1.6;
      c.strokeStyle = '#fff';
      c.beginPath();
      for (const k of [-1, 1]) {
        c.moveTo(cx - 2.6, mid - k * 2.6);
        c.lineTo(cx + 2.6, mid + k * 2.6);
      }
      c.stroke();
    }
    c.restore();
  }
  c.fillStyle = '#cad4df';
  c.fillRect(left - 1, 0, 1, height);
  c.save();
  c.beginPath();
  c.rect(left, 0, plot, height);
  c.clip();
  for (const edge of links) {
    const from = layout.index.get(edge.sourceSpanId),
      to = layout.index.get(edge.targetSpanId);
    if (!from || !to) continue;
    const sx = x(edge.sourceTime ?? from.span.startTime),
      ex = x(edge.targetTime ?? to.span.startTime);
    const sy = from.y - top,
      ey = to.y - top;
    if (
      Math.max(sx, ex) < left ||
      Math.min(sx, ex) > width ||
      Math.max(sy, ey) < 0 ||
      Math.min(sy, ey) > height
    )
      continue;
    const on = selected.has(from.span.id) || selected.has(to.span.id);
    c.fillStyle = c.strokeStyle = on ? '#d66a00' : '#e88718';
    c.lineWidth = on ? 3 : 2;
    const dx = Math.max(22, Math.min(110, (ex - sx) / 2));
    c.beginPath();
    c.moveTo(sx, sy);
    c.bezierCurveTo(sx + dx, sy, ex - dx, ey, ex, ey);
    c.stroke();
    c.beginPath();
    c.moveTo(ex, ey);
    c.lineTo(ex - 8, ey - 5);
    c.lineTo(ex - 8, ey + 5);
    c.fill();
  }
  const connectors = new Path2D();
  c.beginPath();
  let lastY = 0;
  let last: number | undefined;
  let lastWidth = 0;
  for (let i = firstVisibleSpan(path, view.start); i < path.length; i++) {
    const seg = path[i];
    if (seg.start > view.end) break;
    const point = layout.index.get(seg.spanId);
    if (!point) continue;
    const y = point.y - top + laneHeight / 2 - 3;
    // Preserve horizontal coverage. Suppress dense vertical connectors that
    // would otherwise turn parallel work into a solid rectangle at low zoom.
    const px = x(seg.start),
      right = x(seg.end);
    if (last === seg.start && (lastWidth >= 3 || right - px >= 3)) {
      connectors.moveTo(px, lastY);
      connectors.lineTo(px, y);
    }
    lastY = y;
    c.moveTo(px, y);
    c.lineTo(right, y);
    lastWidth = right - px;
    last = seg.end;
  }
  c.lineWidth = 1.5;
  c.strokeStyle = '#ce203586';
  c.stroke(connectors);
  c.lineWidth = 3;
  c.strokeStyle = '#ce2035';
  c.stroke();
  if (measure) {
    c.fillStyle = '#2667e71a';
    c.fillRect(x(measure.start), 0, x(measure.end) - x(measure.start), height);
    c.fillStyle = '#2667e7';
    for (const t of [measure.start, measure.end]) c.fillRect(x(t), 0, 1, height);
  }
  c.restore();
}
