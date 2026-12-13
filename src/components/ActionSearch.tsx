import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { TRACK_LABELS, type Flow, type ParsedSession, type Span } from '../types';

const empty = { text: '', action: '', agent: '', failures: false, only: false };

export function useActionSearch(sessions: ParsedSession[], flows: Flow[], hidden: boolean) {
  const input = useRef<HTMLInputElement>(null);
  const [open, show] = useState(false);
  const [filter, setFilter] = useState(empty);
  useEffect(() => {
    if (hidden) return;
    function key(event: KeyboardEvent) {
      if (
        event.key !== '/' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        document.querySelector('dialog[open],.drawer-scrim') ||
        (event.target as Element)?.closest?.('input,textarea,select,[contenteditable=true]')
      )
        return;
      event.preventDefault();
      show(true);
      input.current?.select();
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [hidden]);

  function close() {
    show(false);
    setFilter(empty);
  }
  function update(patch: Partial<typeof empty>) {
    setFilter((prev) => ({ ...prev, ...patch }));
  }
  const { text, action, agent, failures } = filter;
  const query = text.trim().toLowerCase();
  // Keep this index transient. Only engine labels and bounded command previews
  // participate, so a search never reopens files or copies large tool responses.
  const index = useMemo(() => {
    if (!open) return;
    const names = new Map<string, string>();
    const spans = sessions.flatMap((s) => s.spans);
    for (const span of spans) {
      if (!names.has(span.name)) names.set(span.name, span.name.toLowerCase());
    }
    return { names, spans: spans.sort((a, b) => a.startTime - b.startTime) };
  }, [sessions, open]);
  const matches = useMemo(() => {
    if (!index || (!query && !action && !agent && !failures)) return;
    const hits = index.spans.filter((s) => {
      if (agent && s.sessionId !== agent) return false;
      if (failures && !['failed', 'error', 'aborted'].includes(s.status)) return false;
      if (action && action !== s.name) return false;
      return (
        !query ||
        index.names.get(s.name)!.includes(query) ||
        TRACK_LABELS[s.track].toLowerCase().includes(query) ||
        (s.language === 'bash' && s.code?.slice(0, 512).toLowerCase().includes(query))
      );
    });
    return { hits, ids: new Set(hits.map((s) => s.id)) };
  }, [index, query, action, agent, failures]);
  const only = filter.only ? matches?.ids : undefined;
  const trace = useMemo(() => {
    if (!only) return { sessions, flows };
    return {
      sessions: sessions
        .map((s) => ({ ...s, spans: s.spans.filter((span) => only.has(span.id)) }))
        .filter((s) => s.spans.length),
      flows: flows.filter((f) => only.has(f.sourceSpanId) && only.has(f.targetSpanId)),
    };
  }, [only, sessions, flows]);

  return { open, input, close, show, filter, update, matches, trace, only, names: index?.names };
}

export function ActionSearch({
  search,
  sessions,
  selected,
  onSelect,
}: {
  search: ReturnType<typeof useActionSearch>;
  sessions: ParsedSession[];
  selected?: string;
  onSelect: (spans: Span[], all: boolean) => void;
}) {
  const { filter, update, matches, names, close } = search;
  const results = matches?.hits;
  const current = results?.findIndex((s) => s.id === selected) ?? -1;
  // Very long sessions can have a unique turn label for every turn. Limit the
  // native menu to 200 options. A typed prefix narrows the entire name index.
  const actions = useMemo(() => {
    if (!names) return [];
    const query = filter.text.trim().toLowerCase();
    const options: string[] = [];
    for (const [name, label] of names) {
      if (names.size <= 200 || !query || label.includes(query)) options.push(name);
      if (options.length === 201) break;
    }
    if (filter.action && !options.slice(0, 200).includes(filter.action))
      options.unshift(filter.action);
    return options;
  }, [names, filter.text, filter.action]);
  function step(direction: number) {
    if (!results?.length) return;
    const i =
      current < 0 && direction < 0
        ? results.length - 1
        : (current + direction + results.length) % results.length;
    onSelect([results[i]], false);
  }
  return (
    <div
      className="action-search"
      role="search"
      aria-label="Trace actions"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <label className="action-query">
        <Search size={14} />
        <input
          type="search"
          aria-label="Find actions"
          autoFocus
          ref={search.input}
          placeholder="Action, track or command"
          value={filter.text}
          onChange={(e) => update({ text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
      </label>
      <select
        aria-label="Action name"
        value={filter.action}
        onChange={(e) => update({ action: e.target.value })}
      >
        <option value="">All actions</option>
        {actions
          .slice(0, 200)
          .sort()
          .map((name) => (
            <option value={name} key={name}>
              {name}
            </option>
          ))}
        {actions.length > 200 && <option disabled>Type to narrow actions…</option>}
      </select>
      {sessions.length > 1 && (
        <select
          aria-label="Action agent"
          value={filter.agent}
          onChange={(e) => update({ agent: e.target.value })}
        >
          <option value="">All agents</option>
          {sessions.map(({ metadata: m }) => (
            <option value={m.id} key={m.id}>
              {m.agentName || m.agentPath || (m.parentId ? m.title : 'Main agent')}
            </option>
          ))}
        </select>
      )}
      <button aria-pressed={filter.failures} onClick={() => update({ failures: !filter.failures })}>
        Failures
      </button>
      <div className="action-results">
        <output aria-live="polite">
          {results
            ? !results.length
              ? 'No matches'
              : current >= 0
                ? current + 1 + ' / ' + results.length
                : results.length + (results.length === 1 ? ' match' : ' matches')
            : ''}
        </output>
        <button
          aria-label="Previous match"
          title="Previous match (Shift + Enter)"
          disabled={!results?.length}
          onClick={() => step(-1)}
        >
          <ChevronUp size={14} />
        </button>
        <button
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={!results?.length}
          onClick={() => step(1)}
        >
          <ChevronDown size={14} />
        </button>
        <button
          aria-pressed={!!search.only}
          disabled={!results}
          title="Hide other slices on the timeline"
          onClick={() => update({ only: !filter.only })}
        >
          Only matches
        </button>
        <button disabled={!results?.length} onClick={() => results && onSelect(results, true)}>
          Select matches
        </button>
        <button aria-label="Close action search" title="Clear and close (Esc)" onClick={close}>
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
