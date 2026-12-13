import { useLayoutEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  Columns2,
  Search,
  ChevronDown,
  ChevronUp,
  ArrowDown,
  ArrowUp,
} from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { sliceColor } from '../lib/perfetto';
import { InspectorDock, useInspectorDock } from './InspectorDock';
import { ActionSearch, useActionSearch } from './ActionSearch';
import { Timeline } from './Timeline';
import { SessionLog, type ThreadBookmark } from './SessionLog';
import { SpanDetails, type LoadDetail } from './SpanDetails';
import { formatDuration as duration, useEngineAnalysis } from '../lib/engine';
import { TRACK_LABELS, type ParsedSession, type TimeRange, type Span, type Turn } from '../types';

interface Props {
  initialSelection?: string[];
  thread: boolean;
  showThread: (value: boolean) => void;
  toggleHelp: () => void;
  sessions: ParsedSession[];
  focus: ParsedSession;
  root: string;
  turn?: Turn;
  loading: boolean;
  missing: number;
  load: LoadDetail;
  inspect: (id: string) => void;
}

function Table({
  columns,
  variant,
  header,
  count,
  activeIndex,
  row,
}: {
  columns: string[];
  variant: 'spans' | 'path' | 'stats';
  header?: (column: string) => ReactNode;
  count: number;
  activeIndex?: number;
  row: (index: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rowHeight = 30;
  const viewport = useVirtualizer({
    count,
    getScrollElement: () => ref.current,
    estimateSize: () => rowHeight,
    overscan: 8,
  });
  useLayoutEffect(() => {
    if (activeIndex == null || activeIndex < 0 || activeIndex >= count) return;
    const el = ref.current!;
    const header = el.querySelector('thead')!.offsetHeight;
    const y = activeIndex * rowHeight;
    if (y < el.scrollTop || y + rowHeight + header > el.scrollTop + el.clientHeight)
      el.scrollTop = y - (el.clientHeight - header - rowHeight) / 2;
  }, [activeIndex, count]);
  const rows = viewport.getVirtualItems();
  const pad = (height: number) =>
    height > 0 ? (
      <tr aria-hidden>
        <td style={{ height, padding: 0, border: 0 }} colSpan={columns.length} />
      </tr>
    ) : null;
  return (
    <div className="table-scroll" ref={ref}>
      <table className={variant + '-table'}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{header?.(c) ?? c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pad(rows[0]?.start ?? 0)}
          {rows.map((r) => row(r.index))}
          {pad(viewport.getTotalSize() - (rows.at(-1)?.end ?? 0))}
        </tbody>
      </table>
    </div>
  );
}

function CellActions({
  actions,
  focus,
  hover,
}: {
  actions: Span[];
  focus: (span: Span) => void;
  hover: (id?: string) => void;
}) {
  const pageSize = 4;
  const [start, setStart] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const paged = actions.length > pageSize;
  const end = Math.min(start + pageSize, actions.length);
  return (
    <div className="cell-actions">
      {paged ? (
        <div className="cell-nav">
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            {actions.length} recorded actions · matched by time
          </button>
          {expanded && (
            <>
              <span>
                {start + 1}–{end}
              </span>
              <button
                aria-label="Previous cell actions"
                disabled={!start}
                onClick={() => setStart(start - pageSize)}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                aria-label="Next cell actions"
                disabled={end >= actions.length}
                onClick={() => setStart(end)}
              >
                <ChevronRight size={13} />
              </button>
            </>
          )}
        </div>
      ) : (
        <strong>
          {actions.length
            ? 'Recorded actions during this cell · matched by time'
            : 'No individually timed actions matched this cell'}
        </strong>
      )}
      {(!paged || expanded) &&
        actions.slice(start, end).map((op) => (
          <button
            key={op.id}
            onClick={() => focus(op)}
            onMouseEnter={() => hover(op.id)}
            onMouseLeave={() => hover()}
          >
            <span>{op.language === 'bash' ? op.code || op.name : op.name}</span>
            {duration(op.endTime - op.startTime)}
          </button>
        ))}
    </div>
  );
}

function cohort(sessions: ParsedSession[], id: string) {
  const children = new Map(sessions.map((s) => [s.metadata.id, new Set(s.metadata.childIds)]));
  for (const { metadata: m } of sessions) if (m.parentId) children.get(m.parentId)?.add(m.id);
  const included = new Set([id]);
  for (const key of included) for (const child of children.get(key) ?? []) included.add(child);
  return sessions.filter((s) => included.has(s.metadata.id));
}
export function Workspace({
  initialSelection,
  thread,
  showThread,
  toggleHelp,
  sessions,
  focus,
  root,
  turn,
  loading,
  missing,
  load,
  inspect,
}: Props) {
  const id = focus.metadata.id;
  const all = useMemo(() => cohort(sessions, id), [sessions, id]);
  const range = useMemo(() => {
    if (turn) return { start: turn.startTime, end: turn.endTime };
    return all.reduce(
      (v, { metadata: m }) => ({
        start: Math.min(v.start, m.startTime),
        end: Math.max(v.end, m.endTime),
      }),
      { start: focus.metadata.startTime, end: focus.metadata.endTime },
    );
  }, [all, turn, focus]);
  const visible = useMemo(
    () =>
      turn
        ? all
            .filter(
              (s) =>
                s.metadata.id === id ||
                (s.metadata.endTime >= range.start && s.metadata.startTime <= range.end),
            )
            .map((s) => ({
              ...s,
              spans: s.spans.filter((x) => x.endTime >= range.start && x.startTime <= range.end),
              logEntries: s.logEntries?.filter(
                (x) => x.timestamp >= range.start && x.timestamp <= range.end,
              ),
            }))
        : all,
    [all, range, turn, id],
  );
  const { flows, path, statistics, error } = useEngineAnalysis(all, loading ? '' : id, range);
  const lookup = useMemo(
    () => new Map(visible.flatMap((s) => s.spans.map((x) => [x.id, x] as const))),
    [visible],
  );
  const turnSlice = turn && focus.spans.find((s) => s.track === 'turns' && s.turnId === turn.id);
  const [ids, select] = useState<string[]>(
    () => initialSelection?.filter((id) => lookup.has(id)) ?? (turnSlice ? [turnSlice.id] : []),
  );
  const dock = useInspectorDock(!!ids.length);
  const { tab } = dock;
  const split = !thread && tab === 'Thread' && !dock.collapsed;
  const search = useActionSearch(visible, flows, thread);
  const shownIds = useMemo(() => {
    const only = search.only;
    return only ? ids.filter((id) => only.has(id)) : ids;
  }, [ids, search.only]);
  const [critical, overlay] = useState(false);
  const [measure, measureRange] = useState<TimeRange | null>(null);
  const [highlight, hover] = useState<string>();
  const [request, jump] = useState<{ spanId: string; interval?: TimeRange } | undefined>(() =>
    initialSelection && ids.length ? { spanId: ids[0] } : undefined,
  );
  const bookmark = useRef<ThreadBookmark>({});
  const [inspected, detail] = useState('');
  const [segment, chooseSegment] = useState(-1);
  const selected = useMemo(
    () => ids.map((i) => lookup.get(i)).filter((s): s is Span => !!s),
    [lookup, ids],
  );
  const [comparison, compare] = useState<'Spans' | 'Messages' | 'Summary'>('Spans');
  const subset = useMemo(() => {
    if (selected.length < 2) return [];
    const keys = new Set(ids);
    return visible
      .map((session) => ({
        ...session,
        spans: session.spans.filter((s) => keys.has(s.id)),
        logEntries: session.logEntries?.filter((e) => keys.has(e.spanId)),
      }))
      .filter((s) => s.spans.length);
  }, [visible, ids, selected.length]);
  const ordered = useMemo(
    () => [...selected].sort((a, b) => a.startTime - b.startTime),
    [selected],
  );
  const item = selected.find((s) => s.id === inspected) ?? selected[0];
  const segments = useMemo(
    () =>
      critical ? path.segments.map((s) => ({ spanId: s.span.id, start: s.start, end: s.end })) : [],
    [critical, path],
  );
  const byAgent = useMemo(() => new Map(sessions.map((s) => [s.metadata.id, s])), [sessions]);
  function reveal(s: Span) {
    if (search.only && !search.only.has(s.id)) search.update({ only: false });
  }
  function inspectSelected(s: Span) {
    reveal(s);
    detail(s.id);
    jump({ spanId: s.id });
  }
  function focusSlice(s: Span) {
    select([s.id]);
    inspectSelected(s);
    activate('Selection');
  }
  function showSegment(index: number) {
    const cut = path.segments[index];
    if (!cut) return;
    reveal(cut.span);
    chooseSegment(index);
    select([cut.span.id]);
    detail(cut.span.id);
    jump({ spanId: cut.span.id, interval: { start: cut.start, end: cut.end } });
  }
  const cut = tab === 'Critical path' ? path.segments[segment] : undefined;
  const onPath = cut && item?.id === cut.span.id ? cut : undefined;
  function longestContribution(track: string, name: string) {
    let best = -1;
    for (const [index, part] of path.segments.entries()) {
      if (
        part.span.track === track &&
        part.span.name === name &&
        (best < 0 || part.duration > path.segments[best].duration)
      )
        best = index;
    }
    showSegment(best);
  }
  function showOperations(track: string, name: string) {
    const matches = visible.flatMap((s) =>
      s.spans.filter((op) => op.track === track && op.name === name),
    );
    selectMatches(matches, true);
  }
  function selectMatches(matches: Span[], all: boolean) {
    if (!matches.length) return;
    select(matches.map((s) => s.id));
    inspectSelected(matches.reduce((a, b) => (a.startTime <= b.startTime ? a : b)));
    if (all) compare('Spans');
    if (all || !split) activate('Selection');
  }
  function activate(next: typeof tab) {
    dock.activate(next);
    hover(undefined);
    if (next === 'Critical path' || next === 'Statistics') search.update({ only: false });
    if (next === 'Critical path') {
      overlay(true);
      if (tab !== next) chooseSegment(-1);
    }
  }
  const related = flows.filter(
    (f) => item && (item.id === f.sourceSpanId || item.id === f.targetSpanId),
  );
  // Match the statistics engine's turn clipping without changing the source spans.
  function inScope(start: number, end: number) {
    return turn
      ? Math.max(0, Math.min(end, range.end) - Math.max(start, range.start))
      : end - start;
  }
  const cellOps = useMemo(
    () =>
      item?.track === 'code'
        ? (byAgent
            .get(item.sessionId)
            ?.spans.filter((s) => s.cellWindow === item.id && lookup.has(s.id)) ?? [])
        : [],
    [item, byAgent, lookup],
  );
  const cell = item?.cellWindow ? lookup.get(item.cellWindow) : undefined;
  const details = item && (
    <div key={item.id} className="inspector">
      {cell && (
        <button className="edge" onClick={() => focusSlice(cell)}>
          ↑ Code cell · matched by time
        </button>
      )}
      {item.track === 'code' && <CellActions actions={cellOps} focus={focusSlice} hover={hover} />}
      {related.map((link) => {
        const incoming = item.id === link.targetSpanId;
        const target = lookup.get(incoming ? link.sourceSpanId : link.targetSpanId);
        if (!target) return null;
        const peer = byAgent.get(target.sessionId)?.metadata;
        return (
          <button key={link.id} className="edge" onClick={() => focusSlice(target)}>
            {incoming ? '←' : '→'} {link.kind} ·{' '}
            {peer?.agentName || peer?.agentPath || 'Main agent'} ·{' '}
            {link.inferred ? 'Matched by timing' : 'Shared call ID'}
          </button>
        );
      })}
      <SpanDetails
        span={item}
        session={byAgent.get(item.sessionId)}
        load={load}
        scopedDuration={turn ? inScope(item.startTime, item.endTime) : undefined}
        pathSegment={onPath?.duration}
      />
    </div>
  );
  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <div className="trace-heading">
        <div className="breadcrumbs">
          <div className="segmented">
            <button
              aria-pressed={!thread && !split}
              onClick={() => {
                showThread(false);
                if (tab === 'Thread' && !dock.collapsed) activate('Selection');
              }}
            >
              Timeline
            </button>
            <button
              aria-pressed={split}
              title="Show Thread alongside the timeline"
              aria-label="Split view"
              onClick={() => {
                showThread(false);
                dock.split();
                hover(undefined);
              }}
            >
              <Columns2 size={13} />
              Split
            </button>
            <button aria-pressed={thread} onClick={() => showThread(true)}>
              Thread
            </button>
          </div>
          {id !== root && (
            <button
              className="icon-button"
              aria-label="Back to main session"
              onClick={() => inspect(root)}
            >
              <ArrowLeft size={15} />
            </button>
          )}
          <span>{id === root ? 'Session' : focus.metadata.agentName || 'Agent'}</span>
          <ChevronRight size={12} />
          <strong>{turn ? 'Turn ' + (turn.index + 1) : 'All turns'}</strong>
          <span className="trace-time">{duration(range.end - range.start)}</span>
        </div>
        <div className="trace-info">
          {loading && <LoaderCircle className="spin" size={13} />}
          {search.only && !thread ? search.trace.sessions.length + ' / ' : ''}
          {visible.length} agent{visible.length === 1 ? '' : 's'}
          {missing > 0 && <span className="missing">{missing} missing</span>}
          {!thread && (
            <>
              <button
                aria-pressed={search.open}
                title="Find and filter actions (/)"
                aria-label="Find and filter actions"
                onClick={() => (search.open ? search.close() : search.show(true))}
              >
                <Search size={12} />
                Find
              </button>
              <span id="flow-controls" />
              <button
                className={critical ? 'active' : ''}
                aria-pressed={critical}
                onClick={() => (critical ? overlay(false) : activate('Critical path'))}
                title="Toggle critical path (C)"
              >
                <span className="critical-line" />
                Critical path
              </button>
            </>
          )}
        </div>
      </div>
      {!thread && search.open && (
        <ActionSearch
          search={search}
          sessions={visible}
          selected={ids.length === 1 ? ids[0] : undefined}
          onSelect={selectMatches}
        />
      )}
      {thread ? (
        <div className="thread-view">
          <SessionLog
            scopeKey={id + ':' + turn?.id}
            view="page"
            bookmark={bookmark.current}
            sessions={visible}
            load={load}
            onHover={() => {}}
            onFocus={(s) => {
              showThread(false);
              focusSlice(s);
            }}
          />
        </div>
      ) : null}
      <div
        ref={dock.container}
        className={'trace-area' + (dock.side ? ' dock-right' : '')}
        hidden={thread}
      >
        <Timeline
          sessions={search.trace.sessions}
          range={range}
          hidden={thread}
          flows={search.trace.flows}
          matches={search.matches?.ids}
          criticalSegments={segments}
          selectedIds={shownIds}
          onSelectionChange={(next, focusId) => {
            if (focusId) jump({ spanId: focusId });
            select(next);
            detail('');
            if (!split) {
              if (next.length || dock.side) activate('Selection');
              else dock.clear();
            }
          }}
          onToggleHelp={toggleHelp}
          onToggleCritical={() => (critical ? overlay(false) : activate('Critical path'))}
          highlightedId={highlight}
          focusRequest={request}
          selectedSegment={onPath && shownIds.length ? onPath : undefined}
          measurement={measure}
          onMeasureChange={measureRange}
          onInspectSession={inspect}
        />
        {!thread && (
          <InspectorDock
            dock={dock}
            count={ids.length}
            onTab={activate}
            measure={measure}
            onClear={() => measureRange(null)}
          >
            {tab === 'Thread' && (
              <SessionLog
                scopeKey={id + ':' + turn?.id}
                view="dock"
                bookmark={bookmark.current}
                sessions={visible}
                selectedId={item?.id}
                load={load}
                onHover={(v) => hover(v ?? undefined)}
                onFocus={(s) => {
                  select([s.id]);
                  inspectSelected(s);
                }}
              />
            )}
            {tab === 'Selection' &&
              (selected.length > 1 ? (
                <div className="selection-group">
                  <div className="selection-summary">
                    <div className="segmented">
                      {(['Spans', 'Messages', 'Summary'] as const).map((t) => (
                        <button key={t} aria-pressed={comparison === t} onClick={() => compare(t)}>
                          {t}
                        </button>
                      ))}
                    </div>
                    <span>
                      {subset.length} agent{subset.length === 1 ? '' : 's'} ·{' '}
                      {duration(
                        inScope(
                          ordered[0].startTime,
                          ordered.reduce((v, s) => Math.max(v, s.endTime), ordered[0].endTime),
                        ),
                      )}{' '}
                      elapsed
                    </span>
                  </div>
                  {comparison === 'Messages' ? (
                    <SessionLog
                      sessions={subset}
                      load={load}
                      onHover={(v) => hover(v ?? undefined)}
                      onFocus={(s) => {
                        inspectSelected(s);
                        compare('Spans');
                      }}
                    />
                  ) : comparison === 'Summary' ? (
                    <Summary sessions={subset} root={id} range={range} />
                  ) : (
                    <div className="selection-layout">
                      <Table
                        variant="spans"
                        activeIndex={ordered.indexOf(item)}
                        count={selected.length}
                        columns={['Operation', 'Agent', turn ? 'In turn' : 'Duration']}
                        row={(i) => {
                          const s = ordered[i];
                          const agent = byAgent.get(s.sessionId)?.metadata;
                          return (
                            <tr
                              key={s.id}
                              className={item === s ? 'selected' : ''}
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  inspectSelected(s);
                                }
                              }}
                              onMouseEnter={() => hover(s.id)}
                              onMouseLeave={() => hover(undefined)}
                              onClick={() => {
                                inspectSelected(s);
                              }}
                            >
                              <td title={TRACK_LABELS[s.track]}>
                                <Dot name={s.name} track={s.track} />
                                {['failed', 'error'].includes(s.status) && (
                                  <b className="failed-op">×</b>
                                )}
                                {s.language === 'bash' && s.code
                                  ? s.code.slice(0, 100)
                                  : s.name.replace(/^(functions|collaboration)[.]/, '')}
                              </td>
                              <td>{agent?.agentName || agent?.agentPath || 'Main agent'}</td>
                              <td>{duration(inScope(s.startTime, s.endTime))}</td>
                            </tr>
                          );
                        }}
                      />
                      {details}
                    </div>
                  )}
                </div>
              ) : (
                details || (
                  <div className="selection-empty">
                    Select a slice or drag across tracks to compare durations.
                  </div>
                )
              ))}
            {tab === 'Critical path' && (
              <div className="critical-panel">
                <div className="analysis-note">
                  <strong>{duration(path.total)}</strong>
                  <span>Reconstructed path · {path.segments.length} segments</span>
                  <div className="coverage">
                    <i
                      style={{
                        width: (path.total ? (path.observed / path.total) * 100 : 0) + '%',
                      }}
                    />
                  </div>
                  <span>
                    <i className="measured-key" />
                    {duration(path.observed)} observed
                  </span>
                  <span>
                    <i className="gap-key" />
                    {duration(path.inferred)} unattributed
                  </span>
                </div>
                <div className="critical-content">
                  <Table
                    variant="path"
                    activeIndex={segment}
                    count={path.segments.length}
                    columns={['Start', 'Operation', 'Agent', 'Duration']}
                    row={(i) => {
                      const cut = path.segments[i],
                        s = lookup.get(cut.span.id) ?? cut.span;
                      const agent = byAgent.get(s.sessionId)?.metadata;
                      const show = () => showSegment(i);
                      return (
                        <tr
                          key={i}
                          tabIndex={0}
                          className={i === segment ? 'selected' : ''}
                          onClick={show}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') show();
                          }}
                        >
                          <td title={'Segment ' + (i + 1)}>{duration(cut.start - range.start)}</td>
                          <td title={s.name}>
                            <Dot name={s.name} track={s.track} />
                            {['error', 'failed'].includes(s.status) && (
                              <b className="failed-op" aria-label="Failed">
                                ×
                              </b>
                            )}
                            {s.cellWindow && s.language === 'bash' && s.code
                              ? s.code.slice(0, 100)
                              : s.name}
                          </td>
                          <td>{agent?.agentName || agent?.agentPath || 'Main agent'}</td>
                          <td>{duration(cut.duration)}</td>
                        </tr>
                      );
                    }}
                  />
                  {onPath && details ? (
                    <div className="path-inspect">
                      <div className="segment-nav">
                        <button className="back-contributions" onClick={() => chooseSegment(-1)}>
                          <ArrowLeft size={12} /> Path breakdown
                        </button>
                        <span>{duration(onPath.duration)} on path</span>
                        <button
                          aria-label="Previous segment"
                          disabled={segment === 0}
                          onClick={() => showSegment(segment - 1)}
                        >
                          <ChevronLeft size={14} />
                        </button>
                        <button
                          aria-label="Next segment"
                          disabled={segment === path.segments.length - 1}
                          onClick={() => showSegment(segment + 1)}
                        >
                          <ChevronRight size={14} />
                        </button>
                      </div>
                      {details}
                    </div>
                  ) : (
                    <div className="breakdown">
                      <strong>Time on path{path.statistics.length > 12 && ' · top 12'}</strong>
                      {path.statistics.slice(0, 12).map((stat) => (
                        <button
                          key={stat.track + ':' + stat.name}
                          title={
                            'Jump to longest contribution · ' +
                            TRACK_LABELS[stat.track as keyof typeof TRACK_LABELS]
                          }
                          onClick={() => longestContribution(stat.track, stat.name)}
                        >
                          <span title={stat.name}>{stat.name}</span>
                          <Bar
                            track={stat.track}
                            name={stat.name}
                            total={stat.total}
                            scale={path.total}
                          />
                          <span>{duration(stat.total)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            {tab === 'Statistics' && <Stats onSelect={showOperations} statistics={statistics} />}
          </InspectorDock>
        )}
      </div>
    </>
  );
}

function Summary({
  sessions,
  root,
  range,
}: {
  sessions: ParsedSession[];
  root: string;
  range: TimeRange;
}) {
  const { statistics, error } = useEngineAnalysis(sessions, root, range);
  return error ? <div role="alert">{error}</div> : <Stats statistics={statistics} />;
}
function Dot({ name, track }: { name: string; track: string }) {
  return (
    <i
      className="op-dot"
      style={{ background: track === 'gap' ? '#a7b6c7' : sliceColor(name).base }}
    />
  );
}

function Bar({
  name,
  track,
  total,
  scale,
}: {
  name: string;
  track: string;
  total: number;
  scale: number;
}) {
  return (
    <span className="duration-bar" aria-hidden>
      <i
        style={{
          width: (scale ? (total / scale) * 100 : 0) + '%',
          background: track === 'gap' ? '#a7b6c7' : sliceColor(name).base,
        }}
      />
    </span>
  );
}

const metrics = { Count: 'count', Total: 'total', Average: 'average', Longest: 'max' } as const;
type Metric = keyof typeof metrics;
function Stats({
  statistics,
  onSelect,
}: {
  onSelect?: (track: string, name: string) => void;
  statistics: ReturnType<typeof useEngineAnalysis>['statistics'];
}) {
  const [order, sort] = useState<{ column: Metric; ascending: boolean }>({
    column: 'Total',
    ascending: false,
  });
  const duplicates = useMemo(() => {
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const stat of statistics) {
      if (names.has(stat.name)) repeated.add(stat.name);
      names.add(stat.name);
    }
    return repeated;
  }, [statistics]);
  const rows = useMemo(() => {
    const key = metrics[order.column];
    if (key === 'total' && !order.ascending) return statistics;
    const metric = (s: (typeof statistics)[number]) =>
      key === 'average' ? s.total / s.count : s[key];
    return [...statistics].sort((a, b) => (metric(a) - metric(b)) * (order.ascending ? 1 : -1));
  }, [statistics, order]);
  return (
    <Table
      variant="stats"
      count={rows.length}
      columns={['Operation', 'Track', 'Count', 'Total', 'Average', 'Longest']}
      header={(c) =>
        c in metrics ? (
          <button
            onClick={() =>
              sort({ column: c as Metric, ascending: order.column === c && !order.ascending })
            }
            title={
              c === 'Total'
                ? 'Summed durations can overlap. Bars compare totals with the largest row.'
                : 'Sort by ' + c
            }
          >
            {c}
            {order.column === c &&
              (order.ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
          </button>
        ) : (
          c
        )
      }
      row={(i) => {
        const stat = rows[i];
        const track = TRACK_LABELS[stat.track as keyof typeof TRACK_LABELS];
        return (
          <tr
            key={stat.track + ':' + stat.name}
            tabIndex={onSelect ? 0 : undefined}
            title={onSelect ? 'Select matching spans' : undefined}
            onClick={() => onSelect?.(stat.track, stat.name)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSelect?.(stat.track, stat.name);
            }}
          >
            <td
              title={stat.name + ' · ' + track + ' · Average ' + duration(stat.total / stat.count)}
            >
              <Dot name={stat.name} track={stat.track} />
              {duplicates.has(stat.name) && <span className="compact-track">{track} · </span>}
              {stat.name}
            </td>
            <td>{track}</td>
            <td>{stat.count}</td>
            <td>
              <div className="total-metric">
                <Bar
                  track={stat.track}
                  name={stat.name}
                  total={stat.total}
                  scale={statistics[0]?.total}
                />
                {duration(stat.total)}
              </div>
            </td>
            <td>{duration(stat.total / stat.count)}</td>
            <td>{duration(stat.max)}</td>
          </tr>
        );
      }}
    />
  );
}
