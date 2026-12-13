import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  defaultRangeExtractor,
  observeElementOffset,
  useVirtualizer,
  type Range,
  type VirtualItem,
} from '@tanstack/react-virtual';
import type { LogEntry, ParsedSession, Span } from '../types';
import { formatDuration } from '../lib/engine';
import {
  Search,
  Layers,
  Bot,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Terminal,
  UserRound,
} from 'lucide-react';
import { SpanDetails, type LoadDetail } from './SpanDetails';
import './session-log.css';

export interface ThreadBookmark {
  filters?: { agent: string; category: string; query: string };
  position?: { key: string; offset: number; measurements: VirtualItem[]; selectedId?: string };
}
interface SessionLogProps {
  bookmark?: ThreadBookmark;
  sessions: ParsedSession[];
  load: LoadDetail;
  onHover: (id: string | null) => void;
  onFocus: (span: Span) => void;
  scopeKey?: string;
  view?: 'dock' | 'page';
  selectedId?: string;
}
interface LogItem {
  entry: LogEntry;
  span: Span;
  session: ParsedSession;
}
const PREVIEW_LENGTH = 600;
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const ROLE_ICONS = {
  user: UserRound,
  assistant: Bot,
  tool: Terminal,
  agent: MessageSquare,
  system: MessageSquare,
} as const;

function isFailure(span: Span) {
  return ['error', 'failed', 'aborted'].includes(span.status);
}

function previewText({ entry, span, session }: LogItem) {
  if (entry.phase === 'call') return span.code || span.args;
  if (entry.role === 'user' && span.track === 'turns')
    return session.turns.find((turn) => turn.id === entry.turnId)?.prompt;
  return span.output;
}

function contentSpan(item: LogItem): Span {
  const { entry, span } = item;
  // The engine decides which event this entry represents. Physical record
  // selectors let call/result cards expand independently without duplicate text.
  if (entry.phase === 'call')
    return {
      ...span,
      outputLine: undefined,
      callId: span.sourceLine ? undefined : span.callId,
      output: undefined,
    };
  if (entry.phase === 'result')
    return {
      ...span,
      sourceLine: span.outputLine ? undefined : span.sourceLine,
      callId: span.outputLine || span.sourceLine ? undefined : span.callId,
      code: undefined,
      args: undefined,
    };
  return span;
}

function LogCard({
  item,
  selected,
  expanded,
  onExpand,
  load,
  onHover,
  onFocus,
}: {
  item: LogItem;
  selected: boolean;
  expanded: boolean;
  onExpand: () => void;
  load: LoadDetail;
  onHover: SessionLogProps['onHover'];
  onFocus: SessionLogProps['onFocus'];
}) {
  const { entry, session, span } = item;
  const message = expanded ? undefined : previewText(item);
  const timestamp = Math.abs(entry.timestamp) <= 8.64e15 ? new Date(entry.timestamp) : undefined;
  const name =
    session.metadata.agentName ||
    session.metadata.agentPath?.split('/').filter(Boolean).at(-1) ||
    'Main agent';
  const failure = isFailure(span);
  const isTool = entry.role === 'tool';
  const label =
    isTool || entry.role === 'system'
      ? span.name
      : entry.role === 'user'
        ? 'You'
        : span.track === 'inference' || span.track === 'commentary' || span.track === 'final'
          ? entry.title
          : name === 'Main agent' || name === 'root'
            ? 'Codex'
            : name;
  const Icon = ROLE_ICONS[entry.role];
  const preview = message
    ?.slice(0, PREVIEW_LENGTH)
    .trim()
    .replace(isTool ? /\s+/g : /\n[ \t]*\n(?:[ \t]*\n)+/g, isTool ? ' ' : '\n\n');
  return (
    <article
      className={`session-log-entry role-${entry.role}${expanded ? ' expanded' : ''}`}
      aria-current={selected || undefined}
      data-track={span.track}
      data-log-id={entry.id}
      data-span-id={span.id}
      data-log-role={entry.role}
      data-log-phase={entry.phase}
      onClick={(event) => {
        if ((event.target as Element).closest('button,.session-log-contents')) return;
        if (window.getSelection()?.isCollapsed === false) return;
        onFocus(span);
      }}
      onMouseEnter={() => onHover(span.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(span.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onHover(null);
      }}
    >
      <div className="session-log-entry-heading">
        <button
          className="session-log-expand"
          aria-label={expanded ? 'Collapse contents' : 'Full contents'}
          title={expanded ? 'Collapse contents' : 'Full contents'}
          aria-expanded={expanded}
          onClick={onExpand}
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <button
          className="session-log-focus"
          onClick={() => onFocus(span)}
          title="Show on timeline"
          aria-label={`Focus ${entry.title}`}
        >
          <Icon size={13} aria-hidden="true" />
          <strong title={label}>{label}</strong>
          {failure && (
            <span className="session-log-failure" aria-label="Failed">
              ×
            </span>
          )}
        </button>
        {(isTool || (label !== name && entry.role !== 'user')) && (
          <span className="session-log-source" title={name}>
            {name}
          </span>
        )}
        {isTool && entry.phase && <span className="session-log-phase">{entry.phase}</span>}
        <time dateTime={timestamp?.toISOString()}>
          {timestamp ? clock.format(timestamp) : 'Unknown'}
        </time>
        {(isTool ||
          ((span.track === 'context' || span.track === 'inference') &&
            span.endTime > span.startTime)) && (
          <span className="session-log-duration">
            {formatDuration(span.endTime - span.startTime)}
          </span>
        )}
        {isTool && preview && <span className="session-log-tool-preview">{preview}</span>}
      </div>
      {expanded ? (
        <div className="session-log-contents">
          <SpanDetails
            compact={span.track !== 'context'}
            phase={entry.phase}
            span={contentSpan(item)}
            session={session}
            load={load}
          />
        </div>
      ) : !isTool && preview ? (
        <pre className="session-log-message">
          {preview}
          {message!.length > PREVIEW_LENGTH ? '…' : ''}
        </pre>
      ) : null}
    </article>
  );
}

function LogFeed({
  view,
  bookmark,
  selectedId,
  reveal,
  followed,
  feedKey,
  items,
  load,
  onHover,
  onFocus,
}: Omit<SessionLogProps, 'sessions' | 'scopeKey'> & {
  items: LogItem[];
  feedKey: string;
  followed: { current: string | undefined };
  reveal?: () => void;
}) {
  const [expansion, setExpansion] = useState<{ current: string | null; previous: string | null }>({
    current: null,
    previous: null,
  });
  const scroll = useRef<HTMLDivElement>(null);
  const hoverCallback = useRef(onHover);
  hoverCallback.current = onHover;
  const getItemKey = useCallback((index: number) => items[index].entry.id, [items]);
  const destination = useMemo(
    () => (selectedId ? items.findIndex((item) => item.span.id === selectedId) : -1),
    [items, selectedId],
  );
  const retainedIndexes = useMemo(
    () =>
      [expansion.current, expansion.previous]
        .flatMap((id) => (id === null ? [] : [items.findIndex((item) => item.entry.id === id)]))
        .filter((index) => index >= 0),
    [items, expansion],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const rows = defaultRangeExtractor(range);
      // Mount the destination before changing scrollTop. Otherwise a distant
      // jump exposes an empty frame while React mounts the new range.
      if (destination >= 0 && selectedId !== followed.current) {
        rows.push(
          ...defaultRangeExtractor({ ...range, startIndex: destination, endIndex: destination }),
        );
      }
      // Retain the expanded payload when it leaves the viewport. Its predecessor
      // stays mounted collapsed so ResizeObserver can remove its former height.
      return [...new Set([...rows, ...retainedIndexes])].sort((a, b) => a - b);
    },
    [retainedIndexes, destination, selectedId, followed],
  );
  const saved = bookmark?.position?.key === feedKey ? bookmark?.position : undefined;
  // The dock wraps command previews onto a second line. Reserve that space
  // on the first frame of a jump, before ResizeObserver measures the rows.
  const toolHeight = view === 'dock' ? 46 : view === 'page' ? 31 : 24;
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    initialOffset: saved?.offset ?? 0,
    initialMeasurementsCache: saved?.measurements ?? [],
    count: items.length,
    getScrollElement: () => scroll.current,
    getItemKey,
    estimateSize: (index) => (items[index].entry.role === 'tool' ? toolHeight : 88),
    overscan: 12,
    rangeExtractor,
    paddingEnd: 8,
    // Commit the sizer and row positions with scroll compensation. Deferring
    // their geometry to React can measure a newly exposed range in old positions.
    directDomUpdates: true,
    // Expansion/width changes can resize the scroll extent during observer
    // delivery. Apply those measurements on the next frame, outside the loop.
    useAnimationFrameWithResizeObserver: true,
    // Ref measurements can run during a React commit. Queue their render
    // updates instead of recursively flushing a half-updated virtual range.
    useFlushSync: false,
    // The default idle debounce replays the last native scroll event's offset.
    // Row measurements may already have compensated scrollTop before the next
    // event arrives. Read that live offset so idle cannot undo compensation.
    observeElementOffset: (instance, callback) =>
      observeElementOffset(instance, (offset, isScrolling) =>
        callback(isScrolling ? offset : (instance.scrollElement?.scrollTop ?? offset), isScrolling),
      ),
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const offset = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
    // Static log rows can rewrap while the user scrolls upward. Preserve the
    // reading anchor even then: a retained expanded row above it may grow by
    // thousands of pixels. Rows spanning the fold must not move that anchor.
    return instance.itemSizeCache.has(item.key) ? item.end <= offset : item.start < offset;
  };
  // Follow a timeline selection once, even across filter remounts. A tool's
  // result can be far from its call, so keep either visible phase in place.
  useEffect(() => {
    if (selectedId === followed.current) return;
    if (!selectedId) {
      followed.current = undefined;
      return;
    }
    // Initial virtual rows use estimates. In a narrow dock a two-line tool row
    // can be twice as tall. Wait for layout before deciding a phase is visible.
    const frame = requestAnimationFrame(() => {
      const el = scroll.current;
      if (!el) return;
      followed.current = selectedId;
      const viewport = el.getBoundingClientRect();
      for (const entry of el.querySelectorAll('.session-log-entry[aria-current="true"]')) {
        const row = entry.getBoundingClientRect();
        const visible = Math.min(row.bottom, viewport.bottom) - Math.max(row.top, viewport.top);
        if (visible >= Math.min(20, row.height)) return;
      }
      if (destination >= 0) virtualizer.scrollToIndex(destination, { align: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId, followed, destination, virtualizer]);

  // Save measured heights only on navigation.
  useLayoutEffect(() => {
    const el = scroll.current;
    return () => {
      if (bookmark && feedKey && el)
        bookmark.position = {
          key: feedKey,
          offset: el.scrollTop,
          selectedId: followed.current,
          measurements: virtualizer.takeSnapshot(),
        };
    };
  }, [bookmark, feedKey, followed, virtualizer]);
  useEffect(() => () => hoverCallback.current(null), []);
  return (
    <div className="session-log" data-entry-count={items.length}>
      <div className="session-log-navigation">
        {items.length === 1
          ? '1 entry'
          : items.length
            ? `${items.length.toLocaleString()} entries`
            : 'No log entries in this scope'}
        {reveal && (
          <button className="text-button" onClick={reveal}>
            Clear filters to show selection
          </button>
        )}
      </div>
      <div
        className="session-log-scroll"
        ref={scroll}
        role="region"
        aria-label="Session log entries"
        tabIndex={0}
        onScroll={() => onHover(null)}
      >
        <div className="session-log-virtual-space" ref={virtualizer.containerRef}>
          {virtualizer.getVirtualItems().map((row) => {
            const item = items[row.index];
            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className="session-log-virtual-row"
              >
                <LogCard
                  item={item}
                  selected={selectedId === item.span.id}
                  expanded={expansion.current === item.entry.id}
                  onExpand={() =>
                    setExpansion((previous) => ({
                      current: previous.current === item.entry.id ? null : item.entry.id,
                      previous: previous.current,
                    }))
                  }
                  load={load}
                  onHover={onHover}
                  onFocus={onFocus}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Present the engine's canonical entries; no record or operation classification. */
export function SessionLog({
  sessions,
  load,
  onHover,
  onFocus,
  scopeKey,
  view,
  bookmark,
  selectedId,
}: SessionLogProps) {
  const followed = useRef(bookmark?.position?.selectedId);
  const [agent, pickAgent] = useState(bookmark?.filters?.agent ?? '');
  const [category, filter] = useState(bookmark?.filters?.category ?? 'All');
  const [query, search] = useState(bookmark?.filters?.query ?? '');
  useLayoutEffect(() => {
    if (bookmark) bookmark.filters = { agent, category, query };
  }, [bookmark, agent, category, query]);
  const items = useMemo(
    () =>
      sessions
        .flatMap((session) => {
          const spans = new Map(session.spans.map((span) => [span.id, span]));
          return (session.logEntries ?? []).flatMap((entry) => {
            const span = spans.get(entry.spanId);
            return span ? [{ entry, span, session }] : [];
          });
        })
        .sort((a, b) => a.entry.timestamp - b.entry.timestamp),
    [sessions],
  );
  const key =
    scopeKey ??
    sessions.map((session) => `${session.metadata.id}:${session.spans[0]?.id ?? ''}`).join('|');
  const feedKey = JSON.stringify([key, agent, category, query]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle && !agent && category === 'All') return items;
    return items.filter((item) => {
      const { entry, span } = item;
      if (agent && entry.sessionId !== agent) return false;
      if (category === 'Messages' && !['user', 'assistant', 'agent'].includes(entry.role))
        return false;
      if (category === 'Tools' && entry.role !== 'tool') return false;
      if (category === 'Failures' && !isFailure(span)) return false;
      if (category === 'Context' && span.track !== 'context' && span.track !== 'inference')
        return false;
      if (!needle) return true;
      return (
        entry.title.toLowerCase().includes(needle) ||
        previewText(item)?.toLowerCase().includes(needle) ||
        (entry.phase === 'call' && span.code && span.args?.toLowerCase().includes(needle))
      );
    });
  }, [items, query, agent, category]);
  const hiddenSelection = useMemo(
    () =>
      selectedId &&
      items !== filtered &&
      !filtered.some((item) => item.span.id === selectedId) &&
      items.some((item) => item.span.id === selectedId),
    [items, filtered, selectedId],
  );
  function reveal() {
    followed.current = undefined;
    pickAgent('');
    filter('All');
    search('');
  }
  return (
    <>
      {view && (
        <div className="thread-tools">
          {sessions.length > 1 && (
            <label className="thread-source">
              <Layers size={14} />
              <select
                aria-label="Thread agent"
                value={agent}
                onChange={(e) => pickAgent(e.target.value)}
              >
                <option value="">All agents</option>
                {sessions.map(({ metadata: m }) => (
                  <option key={m.id} value={m.id}>
                    {m.agentName || m.agentPath || m.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="thread-categories">
            {['All', 'Messages', 'Tools', 'Failures', 'Context'].map((c) => (
              <button key={c} aria-pressed={category === c} onClick={() => filter(c)}>
                {c}
              </button>
            ))}
          </div>
          <label className="thread-search">
            <Search size={14} />
            <input
              type="search"
              value={query}
              placeholder="Search previews"
              aria-label="Search thread previews"
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
      )}
      <LogFeed
        key={feedKey}
        feedKey={feedKey}
        view={view}
        bookmark={bookmark}
        selectedId={selectedId}
        followed={followed}
        reveal={hiddenSelection ? reveal : undefined}
        items={filtered}
        load={load}
        onHover={onHover}
        onFocus={onFocus}
      />
    </>
  );
}
