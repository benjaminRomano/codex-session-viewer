import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X } from 'lucide-react';
import type { LocalHost } from '../lib/local-host';
import type { SessionEntry } from '../types';
import './graders.css';

interface Props {
  host: LocalHost;
  sessions: SessionEntry[];
  onOpen: (id: string, matches?: string[]) => void;
}
interface Grader {
  id?: number;
  version?: number;
  name: string;
  kind: 'literal' | 'prompt' | 'failures';
  prompt: string;
}
interface Library {
  bridge: boolean;
  apple: boolean;
  graders: Grader[];
  scores: { id: number; key: number; score: number; graded: number; explanation: string }[];
}
const blank: Grader = { name: '', kind: 'literal', prompt: '' };
const pageSize = 40;
export function Graders(props: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Graders
      </button>
      {open &&
        createPortal(
          <Panel
            {...props}
            selected={selected}
            setSelected={setSelected}
            close={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

function Panel({
  host,
  sessions,
  onOpen,
  close,
  selected,
  setSelected,
}: Props & {
  close: () => void;
  selected?: number;
  setSelected: (id?: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stopped = useRef(false);
  const [library, setLibrary] = useState<Library>();
  const [edit, setEdit] = useState<Grader>();
  const [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState(new Map<string, string>());
  const [band, setBand] = useState<number | 'low'>();
  const [expanded, setExpanded] = useState<string>();
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let active = true;
    void host
      .grader<Library>('list')
      .then((data) => {
        if (!active) return;
        setLibrary(data);
        if (!data.graders.length) setEdit(blank);
      })
      .catch(() => {
        if (active)
          setError(
            'Cannot open the local grader database. Check the private data folder and refresh sessions.',
          );
      });
    return () => {
      active = false;
      stopped.current = true;
      el.close();
    };
  }, [host]);

  const current = library?.graders.find((g) => g.id === selected) ?? library?.graders[0];
  const scores = new Map(
    library?.scores.filter((r) => r.id === current?.id).map((r) => [r.key, r]),
  );
  const distribution = [0, 0, 0, 0, 0];
  const search = query.trim().toLowerCase();
  let skipped = 0;
  const rows = sessions
    .flatMap((entry) => {
      const key = host.catalogKey(entry.path);
      if (key === undefined) return [];
      const result = scores.get(key);

      const title = entry.title || entry.agentName || entry.id;
      if (search && !title.toLowerCase().includes(search)) return [];
      if (result) distribution[result.score - 1]++;
      if (band === 'low' ? !result || result.score > 2 : band && result?.score !== band) return [];
      if (excluded.has(entry.path)) skipped++;
      return [{ entry, title, result }];
    })
    .sort(
      (a, b) =>
        (a.result?.score ?? 6) - (b.result?.score ?? 6) || b.entry.startTime - a.entry.startTime,
    );
  const graded = distribution.reduce((a, b) => a + b, 0);
  const pending = rows.filter((r) => !r.result && !excluded.has(r.entry.path));
  const unavailable = current?.kind === 'prompt' && !library?.bridge;
  const busy = !!progress;
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const start = Math.min(page, last) * pageSize;

  function selectGrader(id?: number) {
    setSelected(id);
    setExcluded(new Map());
    setBand(undefined);
    setExpanded(undefined);
    setDeleting(false);
    setPage(0);
    setError('');
  }
  async function inspectMatches(entry: SessionEntry) {
    if (!current || current.kind === 'prompt') return;
    stopped.current = false;
    setProgress('Finding matching calls…');
    setError('');
    try {
      const result = await host.grader<{ ids: string[]; total: number }>(
        'run',
        { id: current.id, version: current.version, evidence: true },
        entry.path,
      );
      if (stopped.current) return;
      if (!result.ids?.length) throw Error();
      close();
      onOpen(entry.id, result.ids);
    } catch {
      setError(
        'Could not match this score to the current snapshot. Refresh the catalog and reopen Graders.',
      );
    } finally {
      setProgress('');
    }
  }

  async function write(action: 'save' | 'delete', grader: Grader) {
    setProgress('Saving…');
    setError('');
    try {
      const { id } = await host.grader<{ id: number }>(action, grader);
      const data = await host.grader<Library>('list');
      setLibrary(data);
      selectGrader(action === 'save' ? id : data.graders[0]?.id);
      setEdit(data.graders.length ? undefined : blank);
    } catch {
      setError('Could not save. Reopen Graders to check for changes or shorten the prompt.');
    } finally {
      setProgress('');
    }
  }
  async function run(batch: typeof rows) {
    if (!current || !batch.length) return;
    stopped.current = false;
    setError('');
    let failures = 0;
    for (const [i, row] of batch.entries()) {
      if (stopped.current) break;
      setProgress(`Grading ${i + 1} / ${batch.length}`);
      try {
        const key = host.catalogKey(row.entry.path)!;
        const reply = await host.grader<
          { score: number; explanation: string } | { unavailable: string }
        >('run', { id: current.id, version: current.version }, row.entry.path);
        if ('unavailable' in reply) {
          setExcluded((previous) => new Map(previous).set(row.entry.path, reply.unavailable));
          continue;
        }
        const { score, explanation } = reply;
        setLibrary(
          (previous) =>
            previous && {
              ...previous,
              scores: [
                ...previous.scores,
                { id: current.id!, key, score, explanation, graded: Date.now() / 1000 },
              ],
            },
        );
      } catch {
        failures++;
        if (current.kind === 'prompt') break;
      }
    }
    if (failures) setError(`${failures} failed. Refresh changed files or check the local adapter.`);
    setProgress('');
  }
  return (
    <dialog ref={dialog} className="graders" aria-label="Session graders" onCancel={close}>
      <div className="grader-line">
        <strong>Session graders</strong>
        <small>{library?.apple ? 'Apple Intelligence · On device' : 'Local experiment'}</small>
        <button aria-label="Close graders" className="icon-button" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {library &&
        (edit ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void write('save', edit);
            }}
          >
            <label>
              Name
              <input
                required
                maxLength={120}
                value={edit.name}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                placeholder="Repeated emulator calls"
              />
            </label>
            <label>
              Method
              <select
                value={edit.kind}
                onChange={(e) => setEdit({ ...edit, kind: e.target.value as Grader['kind'] })}
              >
                <option value="literal">Local tool pattern</option>
                <option value="failures">Local tool failures</option>
                <option value="prompt">
                  {library?.apple ? 'Prompt · Apple on device' : 'Prompt via local adapter'}
                </option>
              </select>
            </label>
            {edit.kind !== 'failures' && (
              <label>
                {edit.kind === 'literal' ? 'Text to match' : 'Grading prompt'}
                <textarea
                  required
                  maxLength={3000}
                  rows={edit.kind === 'literal' ? 2 : 5}
                  value={edit.prompt}
                  onChange={(e) => setEdit({ ...edit, prompt: e.target.value })}
                  placeholder={
                    edit.kind === 'literal'
                      ? 'adb shell'
                      : 'Score from 1 (poor) to 5 (excellent). Describe your criteria…'
                  }
                />
              </label>
            )}
            <p>
              {edit.kind === 'failures'
                ? 'Each recorded tool error costs one point, down to 1/5. Calls without outcomes are excluded. No model is used.'
                : edit.kind === 'literal'
                  ? 'Each matching tool call costs one point, down to 1/5. Matches ignore case and check tool names, code and argument previews.'
                  : library?.apple
                    ? 'The on-device model receives the rubric, turn count and call counts by tool, track and status. Describe how to rate those counts from 1 to 5. Model scores can be wrong.'
                    : 'The local adapter receives the rubric, turn count and tool names, tracks, statuses and line numbers. Only run with an adapter you trust.'}
            </p>
            {edit.id && <p>Saving clears previous scores for this grader.</p>}
            <div className="grader-line">
              <button
                type="submit"
                className="primary"
                disabled={
                  busy || !edit.name.trim() || (edit.kind !== 'failures' && !edit.prompt.trim())
                }
              >
                Save grader
              </button>
              {current && (
                <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>
                  Cancel
                </button>
              )}
            </div>
          </form>
        ) : (
          current && (
            <>
              <div className="grader-line">
                <select
                  aria-label="Grader"
                  disabled={busy}
                  value={current.id}
                  onChange={(e) => {
                    selectGrader(Number(e.target.value));
                  }}
                >
                  {library.graders.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <button
                  disabled={busy}
                  onClick={() => {
                    setEdit(blank);
                    setDeleting(false);
                  }}
                >
                  New
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    setEdit(current);
                    setDeleting(false);
                  }}
                >
                  Edit
                </button>
                <button disabled={busy} onClick={() => setDeleting(!deleting)}>
                  {deleting ? 'Cancel' : 'Delete'}
                </button>
                {deleting && (
                  <button disabled={busy} onClick={() => void write('delete', current)}>
                    Delete grader and scores
                  </button>
                )}
              </div>
              <p className="grader-summary">
                {current.kind === 'failures'
                  ? '5 minus recorded tool errors, minimum 1'
                  : current.kind === 'literal'
                    ? '5 minus matching calls, minimum 1'
                    : library.apple
                      ? 'On-device prompt'
                      : 'Prompt · local adapter'}
                {current.prompt && ' · ' + current.prompt}
              </p>
              {unavailable && (
                <p role="status">
                  Launch with <code>node scripts/apple-graders.mjs ~/.codex</code> on a Mac with
                  Apple Intelligence, or configure VIEWER_GRADER_SOCKET.
                </p>
              )}
              {graded > 0 && (
                <div className="grade-distribution" role="group" aria-label="Filter by score">
                  {distribution.map((count, index) => (
                    <button
                      type="button"
                      key={index}
                      aria-label={`Score ${index + 1}, ${count} sessions`}
                      aria-pressed={band === index + 1}
                      disabled={count === 0}
                      onClick={() => {
                        setPage(0);
                        setBand(band === index + 1 ? undefined : index + 1);
                      }}
                    >
                      <span>{index + 1} / 5</span>
                      <b>{count}</b>
                      <i>
                        <span style={{ width: `${(100 * count) / graded}%` }} />
                      </i>
                    </button>
                  ))}
                </div>
              )}
              <div className="grader-line">
                <input
                  type="search"
                  placeholder="Filter threads and agents"
                  aria-label="Filter graded sessions"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setBand(undefined);
                    setPage(0);
                  }}
                />
                {graded > 0 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={band === 'low'}
                      onChange={(e) => {
                        setBand(e.target.checked ? 'low' : undefined);
                        setPage(0);
                      }}
                    />{' '}
                    Scores 1–2
                  </label>
                )}
                {busy ? (
                  <>
                    <span role="status">{progress}</span>
                    <button
                      onClick={() => {
                        stopped.current = true;
                      }}
                    >
                      Stop after current
                    </button>
                  </>
                ) : (
                  pending.length > 0 && (
                    <button
                      className="primary"
                      disabled={unavailable || deleting}
                      onClick={() => void run(pending)}
                    >
                      Grade unscored ({pending.length})
                    </button>
                  )
                )}
              </div>
              <div className="grader-list">
                {rows.slice(start, start + pageSize).map(({ entry, title, result }) => (
                  <div key={entry.path}>
                    <button
                      className="text-button"
                      title={title}
                      onClick={() => {
                        close();
                        onOpen(entry.id);
                      }}
                    >
                      {title}
                    </button>
                    <small>
                      {entry.parentId ? 'Agent' : 'Thread'} ·{' '}
                      {new Date(entry.startTime).toLocaleDateString()}
                    </small>
                    {result ? (
                      <button
                        className="grade-score"
                        title="Explain score"
                        aria-expanded={entry.path === expanded}
                        onClick={() =>
                          setExpanded(entry.path === expanded ? undefined : entry.path)
                        }
                      >
                        <strong data-low={result.score <= 2}>{result.score} / 5</strong>
                        <ChevronDown size={13} />
                      </button>
                    ) : excluded.has(entry.path) ? (
                      <small>{excluded.get(entry.path)}</small>
                    ) : (
                      <button
                        disabled={busy || unavailable || deleting}
                        onClick={() => void run([{ entry, title, result }])}
                      >
                        Grade
                      </button>
                    )}
                    {result && entry.path === expanded && (
                      <div className="grade-explanation">
                        <p>{result.explanation || 'No explanation was saved with this score.'}</p>
                        <small>
                          {current.kind === 'prompt'
                            ? 'Model assessment · Verify against the trace'
                            : current.kind === 'failures'
                              ? 'Failure count'
                              : 'Pattern count'}{' '}
                          · {new Date(result.graded * 1000).toLocaleString()}
                        </small>
                        {current.kind !== 'prompt' && result.score < 5 && (
                          <button
                            className="inspect-matches"
                            disabled={busy || deleting}
                            onClick={() => void inspectMatches(entry)}
                            title="Select up to 100 matching calls in the timeline"
                          >
                            Inspect matching calls
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {!rows.length && <p>No matching sessions</p>}
              </div>
              {rows.length > 0 && (
                <div className="grader-line">
                  <small>
                    {last > 0 && `${start + 1}–${Math.min(start + pageSize, rows.length)} of `}
                    {rows.length} session{rows.length !== 1 && 's'}
                    {graded > 0 && !band && ` · ${graded} scored · Lowest scores first`}
                    {skipped > 0 && ` · ${skipped} skipped`}
                  </small>
                  {last > 0 && (
                    <>
                      <button disabled={!start} onClick={() => setPage(Math.min(page, last) - 1)}>
                        Previous
                      </button>
                      <button disabled={page >= last} onClick={() => setPage(page + 1)}>
                        Next
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )
        ))}
    </dialog>
  );
}
