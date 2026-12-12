import {
  useState,
  useCallback,
  useMemo,
  useLayoutEffect,
  useEffect,
  useRef,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { Flow, ParsedSession, TimeRange, Span } from '../types';
import type { EngineAnalysis } from '../lib/engine';
import {
  attachKeyboardNavigation,
  normalizeCriticalSegments,
  fitRange,
  focusRange,
  zoomRange,
  formatDuration,
  wheelZoomRatio,
  type CriticalSegmentRange,
} from '../lib/perfetto';
import { scene, visit, groupHeight, laneHeight, labelWidth as left } from '../lib/scene';
import { paint } from '../lib/paint';
import './timeline.css';

interface Props {
  sessions: ParsedSession[];
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  range: TimeRange;
  parallelism: EngineAnalysis['parallelism'];
  flows: Flow[];
  criticalSegments: CriticalSegmentRange[];
  measurement: TimeRange | null;
  onMeasureChange: (value: TimeRange | null) => void;
  onInspectSession: (id: string) => void;
  onToggleCritical: () => void;
  highlightedId?: string;
  focusRequest?: { spanId: string; nonce: number };
}
type Point = { x: number; y: number };
type Drag = Point & {
  mode: 'pan' | 'measure' | 'area' | 'overview';
  view: TimeRange;
  add: boolean;
};
function point(e: PointerEvent<HTMLCanvasElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
const interval = (a: number, b: number) => ({ start: Math.min(a, b), end: Math.max(a, b) });
const enabled = () => !document.querySelector('dialog[open]');

export function Timeline(p: Props) {
  const { sessions, flows, selectedIds, range, parallelism } = p;
  const bounds = useMemo(
    () => ({ start: range.start, end: Math.max(range.start + 1, range.end) }),
    [range.start, range.end],
  );
  const path = useMemo(
    () => normalizeCriticalSegments(p.criticalSegments, bounds),
    [p.criticalSegments, bounds],
  );
  const [view, setView] = useState(bounds);
  const [folded, fold] = useState(() => new Set<string>());
  const [showAll, all] = useState(false),
    [showSelected, connected] = useState(true);
  const [measuring, arm] = useState(false),
    [help, hints] = useState(false);
  const [tip, hover] = useState<Point & { span: Span }>();
  const [box, preview] = useState<{ x: number; y: number; width: number; height: number }>();
  const drag = useRef<Drag | null>(null);
  const [top, scroll] = useState(0),
    [size, resize] = useState({ width: 1, height: 1 });
  const { width, height } = size,
    plot = Math.max(1, width - left);
  const panel = useRef<HTMLDivElement>(null),
    overview = useRef<HTMLCanvasElement>(null),
    ruler = useRef<HTMLCanvasElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const layout = useMemo(() => scene(sessions, folded), [sessions, folded]);
  const ids = useMemo(() => new Set(selectedIds), [selectedIds]);
  const links = useMemo(
    () =>
      showAll
        ? flows
        : showSelected
          ? flows.filter((f) => ids.has(f.sourceSpanId) || ids.has(f.targetSpanId))
          : [],
    [showAll, showSelected, flows, ids],
  );
  const current = layout.index.get(selectedIds.at(-1) ?? '')?.span;
  const duration = view.end - view.start;
  const time = (x: number, r = view) =>
    r.start + Math.max(0, Math.min(1, (x - left) / plot)) * (r.end - r.start);
  useLayoutEffect(() => {
    const el = panel.current!;
    const observer = new ResizeObserver(() =>
      resize({ width: el.clientWidth, height: el.clientHeight }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setView(bounds);
    hover(undefined);
    panel.current!.scrollTop = 0;
  }, [bounds]);
  useLayoutEffect(() => {
    if (width > left && height > 0)
      paint(
        [overview.current!, ruler.current!, canvas.current!],
        layout,
        width,
        height,
        top,
        bounds,
        view,
        ids,
        p.highlightedId,
        links,
        path,
        parallelism,
        folded,
        p.measurement,
      );
  }, [
    layout,
    width,
    height,
    top,
    bounds,
    view,
    ids,
    p.highlightedId,
    links,
    path,
    parallelism,
    folded,
    p.measurement,
  ]);
  useEffect(() => {
    const el = panel.current!;
    function pan(px: number) {
      setView((v) => {
        const delta = (px / plot) * (v.end - v.start);
        return fitRange({ start: v.start + delta, end: v.end + delta }, bounds);
      });
      hover(undefined);
    }
    function zoom(x: number, ratio: number) {
      setView((v) => zoomRange(v, ratio, (x - left) / plot, bounds));
      hover(undefined);
    }
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoom(e.clientX - el.getBoundingClientRect().left, wheelZoomRatio(e.deltaY));
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        pan(e.deltaX || e.deltaY);
      }
    }
    el.addEventListener('wheel', wheel, { passive: false });
    const release = attachKeyboardNavigation(el, { pan, zoom, isEnabled: enabled });
    return () => {
      release();
      el.removeEventListener('wheel', wheel);
    };
  }, [plot, bounds]);
  const center = useCallback(
    (id: string) => {
      const item = layout.index.get(id);
      if (!item) return;
      const mid = (item.span.startTime + item.span.endTime) / 2;
      setView(fitRange({ start: mid - duration / 2, end: mid + duration / 2 }, bounds));
      if (item.y < top + 12 || item.y > top + height - 12)
        panel.current!.scrollTop = Math.max(0, item.y - height / 2);
    },
    [duration, layout, top, height, bounds],
  );
  const lastFocus = useRef<Props['focusRequest']>(undefined);
  useLayoutEffect(() => {
    if (p.focusRequest && lastFocus.current !== p.focusRequest) {
      const id = p.focusRequest.spanId;
      const session = sessions.find(
        (s) => folded.has(s.metadata.id) && s.spans.some((span) => span.id === id),
      );
      if (session) {
        const next = new Set(folded);
        next.delete(session.metadata.id);
        fold(next);
        return;
      }
      center(id);
    }
    lastFocus.current = p.focusRequest;
  }, [center, folded, p.focusRequest, sessions]);
  function choose(id: string, add: boolean) {
    p.onSelectionChange(
      add ? (ids.has(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]) : [id],
    );
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        !enabled() ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        (e.target as Element)?.closest?.('input,textarea,select,[contenteditable=true]')
      )
        return;
      const k = e.key.toLowerCase();
      if (k === '>') all(!showAll);
      else if (k === '<') connected(!showSelected);
      else if (k === '?') hints(!help);
      else if (k === 'c') p.onToggleCritical();
      else if (k === 'escape') {
        p.onSelectionChange([]);
        arm(false);
        p.onMeasureChange(null);
        hints(false);
      } else if (k === 'm' || k === 'f') {
        let start = Infinity,
          end = -Infinity;
        for (const id of ids) {
          const s = layout.index.get(id)?.span;
          if (s) {
            start = Math.min(start, s.startTime);
            end = Math.max(end, s.endTime);
          }
        }
        if (k === 'f')
          setView(
            end >= start ? focusRange({ start, end: Math.max(start + 1, end) }, bounds) : bounds,
          );
        else if (end >= start) p.onMeasureChange({ start, end });
        else arm(!measuring);
      } else if (k === '[' || k === ']') {
        const edge = flows.find((f) => ids.has(k === '[' ? f.targetSpanId : f.sourceSpanId));
        if (edge) {
          const id = k === '[' ? edge.sourceSpanId : edge.targetSpanId;
          connected(true);
          choose(id, false);
          center(id);
        }
      } else if (
        e.target === canvas.current &&
        ['home', 'end', 'arrowright', 'arrowleft', 'arrowup', 'arrowdown', 'enter'].includes(k)
      ) {
        const order = layout.order;
        const pos = current ? order.indexOf(current) : -1;
        const i =
          k === 'home'
            ? 0
            : k === 'end'
              ? order.length - 1
              : k === 'enter'
                ? pos
                : pos + (k === 'arrowleft' || k === 'arrowup' ? -1 : 1);
        const next = order[Math.max(0, Math.min(order.length - 1, i))];
        if (next) {
          choose(next.id, e.shiftKey);
          center(next.id);
        }
      } else return;
      hover(undefined);
      e.preventDefault();
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  function hit({ x, y }: Point) {
    if (x < left) return;
    const row = layout.visible(top + y, top + y)[0];
    if (!row) return;
    let found: Span | undefined,
      best = Infinity;
    const t = time(x),
      slop = (5 * duration) / plot;
    visit(row, { start: t - slop, end: t + slop }, (s) => {
      const distance = Math.max(0, s.startTime - t, t - s.endTime);
      if (distance < best) {
        found = s;
        best = distance;
      }
    });
    return found;
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button > 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pos = point(e);
    drag.current = {
      ...pos,
      view,
      mode:
        e.currentTarget === overview.current
          ? 'overview'
          : e.button === 1 || e.shiftKey
            ? 'pan'
            : measuring
              ? 'measure'
              : 'area',
      add: e.shiftKey || e.metaKey,
    };
    hover(undefined);
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current,
      pos = point(e);
    if (!d) {
      if (e.currentTarget === overview.current) {
        const t = time(pos.x, bounds);
        const n = parallelism.windows.find((w) => w.start <= t && w.end > t)?.agents ?? 0;
        e.currentTarget.title =
          formatDuration(t - bounds.start) +
          ' · ' +
          n +
          ' active agents · Drag to zoom, double-click to reset';
        return;
      }
      const span = hit(pos);
      hover(span ? { span, x: e.clientX, y: e.clientY } : undefined);
      return;
    }
    if (d.mode === 'overview') {
      const next = interval(time(d.x, bounds), time(pos.x, bounds));
      if (next.end > next.start) setView(fitRange(next, bounds));
    } else if (d.mode === 'pan') {
      const delta = ((d.x - pos.x) * duration) / plot;
      setView(fitRange({ start: d.view.start + delta, end: d.view.end + delta }, bounds));
    } else if (d.mode === 'measure') p.onMeasureChange(interval(time(d.x), time(pos.x)));
    else
      preview({
        x: Math.min(d.x, pos.x),
        y: Math.min(d.y, pos.y),
        width: Math.abs(d.x - pos.x),
        height: Math.abs(d.y - pos.y),
      });
  }
  function up(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    preview(undefined);
    const pos = point(e);
    if (Math.hypot(d.x - pos.x, d.y - pos.y) < 4) {
      if (d.mode === 'overview') {
        const t = time(pos.x, bounds);
        setView(fitRange({ start: t - duration / 2, end: t + duration / 2 }, bounds));
        return;
      }
      const row = layout.visible(top + pos.y, top + pos.y)[0];
      if (row?.group) {
        if (pos.x < left) {
          const next = new Set(folded);
          if (next.has(row.agent)) next.delete(row.agent);
          else next.add(row.agent);
          fold(next);
        } else p.onInspectSession(row.agent);
        return;
      }
      const s = hit(pos);
      if (s) choose(s.id, d.add);
      else p.onSelectionChange([]);
    } else if (d.mode === 'area') {
      const selected = new Set(d.add ? selectedIds : []);
      const area = interval(time(d.x), time(pos.x));
      for (const row of layout.visible(top + Math.min(d.y, pos.y), top + Math.max(d.y, pos.y)))
        visit(row, area, (s) => {
          if (s.track !== 'gap') selected.add(s.id);
        });
      p.onSelectionChange([...selected]);
    }
    arm(false);
  }
  const actions = document.getElementById('flow-controls');
  return (
    <section className="trace-timeline" aria-label="Session performance timeline">
      {actions &&
        createPortal(
          <button
            aria-pressed={showAll}
            title="Show all agent links (>)"
            onClick={() => all(!showAll)}
          >
            Links · {flows.length}
          </button>,
          actions,
        )}
      {help && (
        <div className="timeline-help">
          Drag selects across tracks · Shift + drag pans · W S zoom · A D pan · F focus · M measure
          · C critical path · [ ] follow links
        </div>
      )}
      <canvas
        className="timeline-overview"
        ref={overview}
        onDoubleClick={() => setView(bounds)}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        title="Drag to zoom into an interval of concurrent agent turns"
      />
      <canvas
        className="timeline-ruler"
        ref={ruler}
        data-view-start={view.start}
        data-view-end={view.end}
      />
      <div
        className="timeline-viewport"
        ref={panel}
        onScroll={(e) => {
          scroll(e.currentTarget.scrollTop);
          hover(undefined);
        }}
      >
        <div
          className="timeline-scroll-content"
          style={{ height: Math.max(layout.height, height) }}
        >
          <canvas
            className={'timeline-canvas' + (measuring ? ' is-measuring' : '')}
            tabIndex={0}
            ref={canvas}
            aria-label="Agent tracks"
            data-testid="timeline-canvas"
            data-agent-count={sessions.length}
            data-flow-count={flows.length}
            data-flow-mode={showAll ? 'all' : showSelected ? 'selected' : 'hidden'}
            data-show-all-flows={showAll}
            data-show-selected-flows={showSelected}
            data-enabled-flow-count={links.length}
            data-highlighted-id={p.highlightedId}
            data-span-count={layout.index.size}
            data-visible-rows={layout.visible(top, top + height).length}
            data-label-width={left}
            data-group-height={groupHeight}
            data-lane-height={laneHeight}
            data-measure-start={p.measurement?.start}
            data-measure-end={p.measurement?.end}
            data-logical-track-count={layout.tracks}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              drag.current = null;
              preview(undefined);
            }}
            onPointerLeave={() => hover(undefined)}
          />
          {box && (
            <div
              style={{
                position: 'absolute',
                pointerEvents: 'none',
                background: '#2667e720',
                border: '1px solid #2667e7',
                left: box.x,
                top: box.y + top,
                width: box.width,
                height: box.height,
              }}
            />
          )}
        </div>
      </div>
      {tip && (
        <div
          className="timeline-tooltip"
          role="tooltip"
          style={{
            left: Math.min(innerWidth - 230, tip.x + 12),
            top: Math.min(innerHeight - 35, tip.y + 12),
          }}
        >
          {formatDuration(tip.span.endTime - tip.span.startTime)} {tip.span.name}
        </div>
      )}
      <span className="timeline-sr-status" aria-live="polite">
        {current &&
          current.name +
            ' · ' +
            formatDuration(current.endTime - current.startTime) +
            ' · ' +
            current.id}
      </span>
    </section>
  );
}
