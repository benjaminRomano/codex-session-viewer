import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChartNoAxesColumn,
  ChevronDown,
  ChevronUp,
  MessagesSquare,
  PanelBottom,
  PanelRight,
  Route,
  Scan,
  X,
} from 'lucide-react';
import { formatDuration } from '../lib/engine';
import type { TimeRange } from '../types';

const tabs = ['Selection', 'Thread', 'Critical path', 'Statistics'] as const;
type Tab = (typeof tabs)[number];
const icons = {
  Selection: Scan,
  Thread: MessagesSquare,
  'Critical path': Route,
  Statistics: ChartNoAxesColumn,
};
const preference = 'codex-viewer:inspector';
const minWidth = 356;
const constrainHeight = (height: number) => Math.max(100, Math.min(innerHeight - 180, height));

function initialLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) ?? 'null') as Record<
      string,
      unknown
    > | null;
    return {
      side: saved?.side === true,
      thread: saved?.thread === true,
      width:
        typeof saved?.width === 'number' && Number.isFinite(saved.width)
          ? Math.max(minWidth, Math.min(760, saved.width))
          : 420,
    };
  } catch {
    return { side: false, thread: false, width: 420 };
  }
}

export function useInspectorDock(hasSelection: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(initialLayout);
  const [tab, open] = useState<Tab>(() => (layout.thread ? 'Thread' : 'Selection'));
  const [closed, collapse] = useState(!hasSelection && !layout.side && !layout.thread);
  const [available, setAvailable] = useState(0);
  const [height, resizeHeight] = useState(() => constrainHeight(280));
  const [width, resizeWidth] = useState(layout.width);

  useLayoutEffect(() => {
    const el = container.current!.parentElement!;
    const update = () => setAvailable(el.clientWidth - 480);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const canDock = available >= minWidth;
  const side = layout.side && canDock;
  const collapsed = !side && closed;
  const size = side ? Math.min(available, width) : height;
  function save(right: boolean, thread: boolean, value = width) {
    const next = { side: right, thread, width: value };
    setLayout(next);
    try {
      localStorage.setItem(preference, JSON.stringify(next));
    } catch {
      // Layout choices still apply to this workspace without browser storage.
    }
  }
  function activate(next: Tab, right = layout.side) {
    open(next);
    collapse(false);
    if (right !== layout.side || layout.thread !== (next === 'Thread'))
      save(right, next === 'Thread');
  }
  function toggle() {
    // Only an explicit collapse or dock change relinquishes the reserved column.
    if (layout.side || tab === 'Thread') save(false, collapsed && tab === 'Thread');
    collapse(!collapsed);
  }
  return {
    container,
    side,
    canDock,
    tab,
    activate,
    toggle,
    collapsed,
    size,
    clear() {
      if (!layout.side && tab !== 'Thread') collapse(true);
    },
    resize: (value: number, commit: boolean) => {
      collapse(false);
      if (side) {
        const next = Math.max(minWidth, Math.min(760, available, value));
        resizeWidth(next);
        if (commit) save(true, tab === 'Thread', next);
      } else resizeHeight(constrainHeight(value));
    },
  };
}

export function InspectorDock({
  dock,
  count,
  onTab,
  measure,
  onClear,
  children,
}: {
  dock: ReturnType<typeof useInspectorDock>;
  count: number;
  onTab: (tab: Tab) => void;
  measure: TimeRange | null;
  onClear: () => void;
  children: ReactNode;
}) {
  const { side, canDock, tab, collapsed, size, resize } = dock;
  const drag = useRef(0);
  const direction = side ? 'Dock below trace' : 'Dock right of trace';
  return (
    <section
      className={'details-panel' + (collapsed ? ' collapsed' : '')}
      style={side ? { width: size } : { height: collapsed ? (measure ? 62 : 37) : size }}
    >
      <div
        className="dock-resize"
        role="separator"
        aria-label="Resize details panel"
        aria-orientation={side ? 'vertical' : 'horizontal'}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = (side ? e.clientX : e.clientY) + size;
          if (collapsed) dock.toggle();
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(drag.current - (side ? e.clientX : e.clientY), false);
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(drag.current - (side ? e.clientX : e.clientY), true);
        }}
        onKeyDown={(e) => {
          const grow = side ? 'ArrowLeft' : 'ArrowUp';
          const shrink = side ? 'ArrowRight' : 'ArrowDown';
          if (e.key === grow || e.key === shrink) {
            e.preventDefault();
            resize(size + (e.key === grow ? 20 : -20), true);
          }
        }}
      />
      <div className="details-tabs">
        {tabs.map((t) => {
          const Icon = icons[t];
          return (
            <button
              key={t}
              className={tab === t ? 'active' : ''}
              aria-pressed={!collapsed && tab === t}
              aria-label={t === 'Thread' ? 'Thread in panel' : undefined}
              onClick={() => onTab(t)}
            >
              <Icon size={15} />
              {t}
              {t === 'Selection' && count ? ' (' + count + ')' : ''}
            </button>
          );
        })}
        <div className="dock-actions">
          {canDock && (
            <button
              title={direction}
              aria-label={direction}
              onClick={() => dock.activate(tab, !side)}
            >
              {side ? <PanelBottom size={15} /> : <PanelRight size={15} />}
            </button>
          )}
          <button
            aria-label={collapsed ? 'Expand details panel' : 'Collapse details panel'}
            title={
              collapsed
                ? 'Expand details panel'
                : side
                  ? 'Return to collapsed bottom panel'
                  : 'Collapse details panel'
            }
            onClick={dock.toggle}
          >
            {collapsed ? (
              <ChevronUp size={16} />
            ) : side ? (
              <X size={16} />
            ) : (
              <ChevronDown size={16} />
            )}
          </button>
        </div>
      </div>
      {measure && (
        <span className="measurement">
          Measurement {formatDuration(measure.end - measure.start)}
          <button aria-label="Clear measurement" className="icon-button" onClick={onClear}>
            <X size={13} />
          </button>
        </span>
      )}
      {!collapsed && <div className="details-content">{children}</div>}
    </section>
  );
}
