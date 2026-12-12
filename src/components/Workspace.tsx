import { useMemo, useState, useRef, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, LoaderCircle, X } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Timeline } from './Timeline';
import { SessionLog } from './SessionLog';
import { SpanDetails, type LoadDetail } from './SpanDetails';
import { formatDuration as duration, useEngineAnalysis } from '../lib/engine';
import { TRACK_LABELS, type ParsedSession, type TimeRange, type Span, type Turn } from '../types';

interface Props {
  thread: boolean;
  showThread: (value: boolean) => void;
  sessions: ParsedSession[];
  focus: ParsedSession;
  root: string;
  turn?: Turn;
  loading: boolean;
  missing: number;
  load: LoadDetail;
  inspect: (id: string) => void;
}

type Tab = 'Selection' | 'Session Log' | 'Critical path' | 'Statistics';
const tabs: Tab[] = ['Selection', 'Session Log', 'Critical path', 'Statistics'];
const constrain = (height: number) => Math.max(100, Math.min(innerHeight - 180, height));

function Table({
  columns,
  count,
  row,
}: {
  columns: string[];
  count: number;
  row: (index: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const viewport = useVirtualizer({
    count,
    getScrollElement: () => ref.current,
    estimateSize: () => 28,
    overscan: 8,
  });
  const rows = viewport.getVirtualItems();
  const pad = (height: number) =>
    height > 0 ? (
      <tr aria-hidden>
        <td style={{ height, padding: 0, border: 0 }} colSpan={columns.length} />
      </tr>
    ) : null;
  return (
    <div className="table-scroll" ref={ref}>
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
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

function cohort(sessions: ParsedSession[], id: string) {
  const children = new Map(sessions.map((s) => [s.metadata.id, new Set(s.metadata.childIds)]));
  for (const { metadata: m } of sessions) if (m.parentId) children.get(m.parentId)?.add(m.id);
  const included = new Set([id]);
  for (const key of included) for (const child of children.get(key) ?? []) included.add(child);
  return sessions.filter((s) => included.has(s.metadata.id));
}
export function Workspace({
  thread,
  showThread,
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
  const { flows, parallelism, path, statistics, error } = useEngineAnalysis(
    all,
    loading ? '' : id,
    range,
  );
  const lookup = useMemo(
    () => new Map(visible.flatMap((s) => s.spans.map((x) => [x.id, x] as const))),
    [visible],
  );
  const turnSlice = turn && focus.spans.find((s) => s.track === 'turns' && s.turnId === turn.id);
  const [ids, select] = useState<string[]>(turnSlice ? [turnSlice.id] : []);
  const [tab, open] = useState<Tab>('Selection');
  const [height, resize] = useState(240),
    [collapsed, collapse] = useState(!turnSlice);
  const [critical, overlay] = useState(false);
  const [measure, measureRange] = useState<TimeRange | null>(null);
  const [highlight, hover] = useState<string>();
  const [request, jump] = useState<{ spanId: string; nonce: number }>();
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
  const drag = useRef<number>(0);
  function focusSlice(s: Span) {
    select([s.id]);
    detail(s.id);
    jump((prev) => ({ spanId: s.id, nonce: (prev?.nonce ?? 0) + 1 }));
  }
  function activate(next: Tab) {
    open(next);
    hover(undefined);
    collapse(false);
    if (next === 'Critical path') overlay(true);
  }
  const related = flows.filter(
    (f) => item && (item.id === f.sourceSpanId || item.id === f.targetSpanId),
  );
  const cellOps = useMemo(
    () =>
      item?.track === 'code'
        ? (byAgent.get(item.sessionId)?.spans.filter((s) => s.cellWindow === item.id) ?? [])
        : [],
    [item, byAgent],
  );
  const cell = item?.cellWindow ? lookup.get(item.cellWindow) : undefined;
  const details = item && (
    <div className="inspector">
      {cell && (
        <button className="edge" onClick={() => focusSlice(cell)}>
          ↑ Code cell · matched by time
        </button>
      )}
      {item.track === 'code' && (
        <div className="cell-actions">
          <strong>
            {cellOps.length
              ? 'Recorded actions during this cell · matched by time'
              : 'No individually timed actions matched this cell'}
          </strong>
          {cellOps.map((op) => (
            <button
              key={op.id}
              onClick={() => focusSlice(op)}
              onMouseEnter={() => hover(op.id)}
              onMouseLeave={() => hover(undefined)}
            >
              <span>{op.language === 'bash' ? op.code || op.name : op.name}</span>
              {duration(op.endTime - op.startTime)}
            </button>
          ))}
        </div>
      )}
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
      <SpanDetails key={item.id} span={item} session={byAgent.get(item.sessionId)} load={load} />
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
            {['Timeline', 'Thread'].map((t, i) => (
              <button key={t} aria-pressed={thread === !!i} onClick={() => showThread(!!i)}>
                {t}
              </button>
            ))}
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
          {visible.length} agent{visible.length === 1 ? '' : 's'}
          {missing > 0 && <span className="missing">{missing} missing</span>}
          {!thread && (
            <>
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
      {thread ? (
        <div className="thread-view">
          <SessionLog
            scopeKey={id + ':' + turn?.id}
            sessions={visible.filter((s) => s.metadata.id === id)}
            load={load}
            onHover={() => {}}
            onFocus={(s) => {
              showThread(false);
              focusSlice(s);
              activate('Selection');
            }}
          />
        </div>
      ) : (
        <>
          <Timeline
            sessions={visible}
            range={range}
            parallelism={parallelism}
            flows={flows}
            criticalSegments={segments}
            selectedIds={ids}
            onSelectionChange={(next) => {
              select(next);
              detail('');
              activate('Selection');
              collapse(!next.length);
            }}
            onToggleCritical={() => (critical ? overlay(false) : activate('Critical path'))}
            highlightedId={highlight}
            focusRequest={request}
            measurement={measure}
            onMeasureChange={measureRange}
            onInspectSession={inspect}
          />
          <section
            className={'details-panel' + (collapsed ? ' collapsed' : '')}
            style={{ height: collapsed ? 31 : height }}
          >
            <div
              className="dock-resize"
              role="separator"
              aria-label="Resize details panel"
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = e.clientY + (collapsed ? 240 : height);
                collapse(false);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  resize(constrain(drag.current - e.clientY));
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  collapse(false);
                  resize(constrain((collapsed ? 240 : height) + (e.key === 'ArrowUp' ? 20 : -20)));
                }
              }}
            />
            <div className="details-tabs">
              {tabs.map((t) => (
                <button key={t} className={tab === t ? 'active' : ''} onClick={() => activate(t)}>
                  {t}
                  {t === 'Selection' && ids.length ? ' (' + ids.length + ')' : ''}
                </button>
              ))}
              {measure && (
                <span className="measurement">
                  Measurement {duration(measure.end - measure.start)}
                  <button
                    aria-label="Clear measurement"
                    className="icon-button"
                    onClick={() => measureRange(null)}
                  >
                    <X size={13} />
                  </button>
                </span>
              )}
              <button
                className="dock-toggle"
                aria-label={collapsed ? 'Expand details panel' : 'Collapse details panel'}
                onClick={() => collapse(!collapsed)}
              >
                {collapsed ? '▴' : '▾'}
              </button>
            </div>
            {!collapsed && (
              <div className="details-content">
                {tab === 'Session Log' && (
                  <SessionLog
                    scopeKey={id + ':' + turn?.id}
                    sessions={visible}
                    load={load}
                    onHover={(v) => hover(v ?? undefined)}
                    onFocus={focusSlice}
                  />
                )}
                {tab === 'Selection' &&
                  (selected.length > 1 ? (
                    <div className="selection-group">
                      <div className="selection-summary">
                        <div className="segmented">
                          {(['Spans', 'Messages', 'Summary'] as const).map((t) => (
                            <button
                              key={t}
                              aria-pressed={comparison === t}
                              onClick={() => compare(t)}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        <span>
                          {subset.length} agent{subset.length === 1 ? '' : 's'} ·{' '}
                          {duration(
                            ordered.reduce((v, s) => Math.max(v, s.endTime), ordered[0].endTime) -
                              ordered[0].startTime,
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
                            detail(s.id);
                            jump({ spanId: s.id, nonce: Date.now() });
                            compare('Spans');
                          }}
                        />
                      ) : comparison === 'Summary' ? (
                        <Summary sessions={subset} root={id} range={range} />
                      ) : (
                        <div className="selection-layout">
                          <Table
                            count={selected.length}
                            columns={['Operation', 'Agent', 'Duration']}
                            row={(i) => {
                              const s = ordered[i];
                              const agent = byAgent.get(s.sessionId)?.metadata;
                              return (
                                <tr
                                  key={s.id}
                                  className={item === s ? 'selected' : ''}
                                  tabIndex={0}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') detail(s.id);
                                  }}
                                  onMouseEnter={() => hover(s.id)}
                                  onMouseLeave={() => hover(undefined)}
                                  onClick={() => detail(s.id)}
                                >
                                  <td title={TRACK_LABELS[s.track]}>
                                    {['failed', 'error'].includes(s.status) && (
                                      <b className="failed-op">×</b>
                                    )}
                                    {s.language === 'bash' && s.code
                                      ? s.code.slice(0, 100)
                                      : s.name.replace(/^(functions|collaboration)[.]/, '')}
                                  </td>
                                  <td>{agent?.agentName || agent?.agentPath || 'Main agent'}</td>
                                  <td>{duration(s.endTime - s.startTime)}</td>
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
                      Reconstructed blocking path · {duration(path.total)} ·{' '}
                      {duration(path.inferred)} unattributed · {path.segments.length} segments
                    </div>
                    <div className="critical-content">
                      <Table
                        count={path.segments.length}
                        columns={['#', 'Operation', 'Agent', 'Duration']}
                        row={(i) => {
                          const cut = path.segments[i],
                            s = lookup.get(cut.span.id) ?? cut.span;
                          const agent = byAgent.get(s.sessionId)?.metadata;
                          const show = () => {
                            chooseSegment(i);
                            focusSlice(s);
                          };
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
                              <td>{i + 1}</td>
                              <td>
                                <span className="critical-dot" />
                                {s.name}
                              </td>
                              <td>{agent?.agentName || agent?.agentPath || 'Main agent'}</td>
                              <td>{duration(cut.duration)}</td>
                            </tr>
                          );
                        }}
                      />
                      {details || (
                        <div className="critical-empty">
                          Select a segment to inspect its source and linked operations.
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {tab === 'Statistics' && <Stats statistics={statistics} />}
              </div>
            )}
          </section>
        </>
      )}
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
function Stats({ statistics }: { statistics: ReturnType<typeof useEngineAnalysis>['statistics'] }) {
  return (
    <Table
      count={statistics.length}
      columns={['Operation', 'Track', 'Count', 'Total', 'Average', 'Longest']}
      row={(i) => {
        const stat = statistics[i];
        return (
          <tr key={i}>
            <td>{stat.name}</td>
            <td>{TRACK_LABELS[stat.track as keyof typeof TRACK_LABELS]}</td>
            <td>{stat.count}</td>
            <td>{duration(stat.total)}</td>
            <td>{duration(stat.total / stat.count)}</td>
            <td>{duration(stat.max)}</td>
          </tr>
        );
      }}
    />
  );
}
