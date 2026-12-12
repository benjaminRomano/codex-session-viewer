import { formatDuration, sliceColor, type CriticalSegmentRange } from './perfetto';
import { labelWidth as left, type scene, visit } from './scene';
import type { Flow, Span, TimeRange } from '../types';
import type { EngineAnalysis } from './engine';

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
  parallel: EngineAnalysis['parallelism'],
  folded: Set<string>,
  measure?: TimeRange | null,
) {
  const [overview, ruler, canvas] = els,
    plot = width - left;
  const c = surface(canvas, width, height),
    r = surface(ruler, width, 27),
    o = surface(overview, width, 37);
  const x = (t: number) => left + ((t - view.start) / (view.end - view.start)) * plot;
  const full = (t: number) => left + ((t - bounds.start) / (bounds.end - bounds.start)) * plot;
  o.fillStyle = '#f5f8fa';
  o.fillRect(0, 0, width, 37);
  o.fillStyle = '#314354';
  o.font = '600 11px system-ui';
  o.fillText('Concurrent turns', 10, 11);
  o.fillStyle = '#52667b';
  o.font = '10px system-ui';
  o.fillText('Peak ' + parallel.peak + ' agents', 10, 26);
  for (const w of parallel.windows) {
    const h = (w.agents / parallel.peak) * 27;
    o.fillStyle = w.agents > 1 ? '#5086be' : '#a4bdd6';
    o.fillRect(full(w.start), 33 - h, Math.max(1, full(w.end) - full(w.start)), h);
  }
  // Separate selection and path marks remain visible outside the zoom window.
  o.fillStyle = '#234c88';
  for (const id of selected) {
    const s = layout.index.get(id)?.span;
    if (s) o.fillRect(full(s.startTime), 1, Math.max(2, full(s.endTime) - full(s.startTime)), 4);
  }
  o.fillStyle = '#ce2035';
  for (const seg of path)
    o.fillRect(full(seg.start), 32, Math.max(1, full(seg.end) - full(seg.start)), 3);
  const a = full(view.start),
    b = full(view.end);
  o.fillStyle = '#f3f6f9b0';
  o.fillRect(left, 0, a - left, 37);
  o.fillRect(b, 0, width - b, 37);
  o.strokeStyle = '#326eac';
  o.strokeRect(a + 0.5, 0.5, b - a - 1, 36);
  for (const edge of [a, b]) {
    o.fillStyle = '#326eac';
    o.fillRect(edge - 1.5, 9, 3, 19);
  }
  r.fillStyle = '#53667c';
  r.font = '10px ui-monospace, monospace';
  r.fillText(formatDuration(view.end - view.start) + ' visible', 10, 14);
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
  for (const row of layout.visible(top, top + height)) {
    const y = Math.round(row.y - top),
      mid = y + row.height / 2;
    c.fillStyle = row.group ? '#e7edf3' : '#fafbfd';
    c.fillRect(0, y, row.group ? width : left, row.height);
    c.fillStyle = '#e6eaf0';
    c.fillRect(0, y + row.height - 1, width, 1);
    c.font = row.group ? '600 12px system-ui' : '11px system-ui';
    c.fillStyle = row.group ? '#172d42' : '#455569';
    if (row.group) c.fillText(folded.has(row.agent) ? '▸' : '▾', 8, mid);
    if (row.label) label(c, row.label, row.group ? 22 : 12, mid, left - 29);
    if (row.group) continue;
    if (row.nested) {
      c.fillStyle = '#f1f6fb';
      c.fillRect(left, y, plot, row.height - 1);
      c.fillStyle = '#adc1d6';
      c.fillRect(18, y, 1, row.height / 2);
      c.fillRect(18, mid, 8, 1);
    }
    c.fillStyle = '#e8eef3';
    for (const px of ticks) c.fillRect(px, y, 1, row.height);
    c.save();
    c.beginPath();
    c.rect(left, y, plot, row.height);
    c.clip();
    const failures: number[] = [];
    visit(row, view, (span: Span) => {
      const on = selected.has(span.id) || highlight === span.id;
      const color = sliceColor(span.name);
      const start = x(span.startTime),
        end = x(span.endTime);
      const w = Math.max(on ? 12 : 2, end - start),
        l = start - (w - (end - start)) / 2;
      c.fillStyle = on ? color.variant : span.track === 'gap' ? '#e3e9ee' : color.base;
      c.fillRect(l, y + 2, w, row.height - 4);
      if (on) {
        c.strokeStyle = '#101722';
        c.lineWidth = 2;
        c.strokeRect(l - 1, y + 1, w + 2, row.height - 2);
      }
      c.fillStyle = on ? color.textVariant : span.track === 'gap' ? '#53687b' : color.text;
      const tx = Math.max(l, left) + 4;
      const available = Math.min(width, l + w) - tx - 3;
      if (available > 26 && span.track !== 'gap') {
        const name =
          (span.track === 'shell' || span.track === 'skills' ? span.code?.slice(0, 120) : null) ||
          span.name.replace(/^(functions|collaboration)\./, '');
        label(c, name, tx, mid, available);
      }
      if (['error', 'failed'].includes(span.status)) failures.push(Math.max(l + 5, end - 6));
    });
    // Draw after ordinary slices so subpixel neighbors cannot cover the cross.
    for (const cx of failures) {
      c.fillStyle = '#cf2029';
      c.beginPath();
      c.arc(cx, mid, 6, 0, 2 * Math.PI);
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
  c.strokeStyle = '#ce2035';
  c.lineWidth = 3;
  c.beginPath();
  let last: number | undefined;
  let lastWidth = 0;
  for (const seg of path) {
    if (seg.end < view.start) continue;
    if (seg.start > view.end) break;
    const point = layout.index.get(seg.spanId);
    if (!point) continue;
    const y = point.y - top + 8;
    // Preserve horizontal coverage. Suppress dense vertical connectors that
    // would otherwise turn parallel work into a solid rectangle at low zoom.
    const px = x(seg.start),
      right = x(seg.end);
    if (last === seg.start && (lastWidth >= 3 || right - px >= 3)) c.lineTo(px, y);
    else c.moveTo(px, y);
    c.lineTo(right, y);
    lastWidth = right - px;
    last = seg.end;
  }
  c.stroke();
  if (measure) {
    c.fillStyle = '#2667e71a';
    c.fillRect(x(measure.start), 0, x(measure.end) - x(measure.start), height);
    c.fillStyle = '#2667e7';
    for (const t of [measure.start, measure.end]) c.fillRect(x(t), 0, 1, height);
  }
  c.restore();
}
