import { copyText } from './lib/clipboard';
import { Graders } from './components/Graders';
import { localKey, LocalHost } from './lib/local-host';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, FolderOpen, X, Keyboard, LoaderCircle, Menu, Link } from 'lucide-react';
import { Workspace } from './components/Workspace';
import { Sidebar, topLevelSessions } from './components/Sidebar';
import type { LoadDetail } from './components/SpanDetails';
import { readSessionLink, sessionPath, type SessionLink } from './lib/session-link';
import { SessionStore, type ScanProgress, type SessionGraph } from './lib/session-store';
import type { ParsedSession, SessionEntry } from './types';
const demoIds = ['demo-root', 'demo-parser', 'demo-timeline', 'demo-review'];
const bytes = (n: number) =>
  n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${(n / 1e6).toFixed(1)} MB`;
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isEngineError = (message: string) => message.includes('parser engine could not be loaded');
const local = localKey ? new LocalHost(localKey) : undefined;
const store = new SessionStore();
const loadDetail: LoadDetail = (id, selector, signal) =>
  store.loadDetails(id, selector, { signal });
if (import.meta.hot) import.meta.hot.dispose(() => store.dispose());

type Source =
  | { kind: 'directory'; handle: FileSystemDirectoryHandle }
  | { kind: 'folder'; files: FileList }
  | { kind: 'files'; files: File[] }
  | { kind: 'demo' }
  | { kind: 'local' }
  | { kind: 'refresh' };

function openIndex(
  source: Source,
  options: { signal: AbortSignal; onProgress: (p: ScanProgress) => void },
) {
  switch (source.kind) {
    case 'directory':
      return store.openDirectory(source.handle, options);
    case 'local':
      return store.openHost(local!, options);
    case 'refresh':
      return store.scan(options);
    case 'demo':
      return demoFiles(options.signal).then((files) => store.openFiles(files, options));
    default:
      return store.openFiles(source.files, options);
  }
}

function openLinkedFile(source: Source, id: string, signal: AbortSignal) {
  if (source.kind === 'directory') return store.openSession(source.handle, id, { signal });
  const suffix = '-' + id.toLowerCase() + '.jsonl';
  const file =
    source.kind === 'files'
      ? source.files[0]
      : source.kind === 'folder' &&
        Array.from(source.files).find(
          (file) =>
            /^(?:[^/]+\/)?(?:sessions|archived_sessions)\//.test(file.webkitRelativePath) &&
            file.name.startsWith('rollout-') &&
            file.name.toLowerCase().endsWith(suffix),
        );
  if (!file) throw new Error('Linked session was not found in the selected folder.');
  return store.openSessionFile(file, id, { signal });
}

function demoFiles(signal: AbortSignal) {
  return Promise.all(
    demoIds.map(async (id) => {
      const response = await fetch(`${import.meta.env.BASE_URL}demo/${id}.jsonl`, { signal });
      if (!response.ok) throw new Error('Could not load the example trace.');
      return new File([await response.blob()], id + '.jsonl');
    }),
  );
}

let requestedLink: SessionLink | undefined;
let linkError = '';
try {
  requestedLink = readSessionLink(window.location.pathname);
} catch (error) {
  linkError = errorMessage(error);
}

function OpenDialog({
  onClose,
  onOpen,
  onFiles,
  onDemo,
  onImport,
  saved,
  onReconnect,
  sessionLink,
  onFile,
}: {
  onClose: () => void;
  onOpen: () => void;
  onFiles: (files: FileList) => void;
  onDemo: () => void;
  onImport: () => void;
  saved: boolean;
  onReconnect: () => void;
  sessionLink?: SessionLink;
  onFile: (file: File) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const singleFile = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="open-dialog"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <button
        className="dialog-close icon-button"
        aria-label="Close directory instructions"
        onClick={onClose}
      >
        <X size={18} />
      </button>
      <div className="source-heading">
        <Activity size={20} />
        Codex Session Viewer
      </div>
      <h1>{sessionLink ? 'Open linked session' : 'Open your Codex sessions'}</h1>
      {sessionLink && (
        <p>
          Choose the rollout for <code>{sessionLink.sessionId}</code>. Only this thread will open.
        </p>
      )}
      <p>
        Read active and archived traces from <code>~/.codex</code>. Files stay on this computer. The
        browser caches titles and agent descriptions.
      </p>
      <div className="dialog-actions">
        <button onClick={onDemo}>Explore example</button>
        {saved && <button onClick={onReconnect}>Reconnect folder</button>}
        <button
          className="primary"
          onClick={'showDirectoryPicker' in window ? onOpen : () => files.current?.click()}
        >
          <FolderOpen size={16} /> Choose .codex folder
        </button>
      </div>
      {!sessionLink && (
        <button className="drop-target" onClick={onImport}>
          Choose or drop .jsonl files · Include related agents together
        </button>
      )}
      <details className="directory-help">
        <summary>Find the hidden folder</summary>
        <p>
          In the macOS picker press <kbd>⌘ ⇧ G</kbd> and enter <code>~/.codex</code>. Use{' '}
          <kbd>⌘ ⇧ .</kbd> to show hidden files.
        </p>
        <p>
          On Windows enter <code>%USERPROFILE%\.codex</code>. On Linux use <code>~/.codex</code>.
        </p>
        {'showDirectoryPicker' in window && (
          <button className="text-button" onClick={() => files.current?.click()}>
            Import a folder once
          </button>
        )}
      </details>
      <details className="directory-help">
        <summary>Use the local Rust server</summary>
        <p>
          From the{' '}
          <a
            href="https://github.com/benjaminRomano/codex-session-viewer#run-locally"
            target="_blank"
            rel="noreferrer"
          >
            viewer checkout
          </a>
          , run <code>npm run build</code> and <code>npm run local -- ~/.codex</code>. Open the
          launch file it prints in Chrome.
        </p>
      </details>
      {sessionLink && (
        <>
          <button
            className="text-button fallback-button"
            onClick={() => singleFile.current?.click()}
          >
            Choose individual rollout file
          </button>
          <input
            ref={singleFile}
            aria-label="Choose individual rollout file"
            type="file"
            accept=".jsonl"
            hidden
            onChange={(e) => {
              if (e.target.files?.[0]) onFile(e.target.files[0]);
            }}
          />
        </>
      )}
      <input
        ref={files}
        type="file"
        multiple
        {...{ webkitdirectory: '', directory: '' }}
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
        }}
      />
    </dialog>
  );
}

export default function App() {
  const [thread, showThread] = useState(false);
  const picks = useRef<HTMLInputElement>(null);
  const [native, setNative] = useState(false);
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const [sessions, setSessions] = useState<ParsedSession[]>([]);
  const [rootId, setRootId] = useState('');
  const [focusId, setFocusId] = useState('');
  const [evidence, setEvidence] = useState<{
    session: string;
    spans: string[];
    generation: number;
  }>();
  const [turnId, setTurnId] = useState('');
  const [modal, setModal] = useState(false);
  const [saved, setSaved] = useState<FileSystemDirectoryHandle>();
  const [query, setQuery] = useState('');
  const [archive, setArchive] = useState('all');
  const [limit, setLimit] = useState(100);
  const [progress, setProgress] = useState<ScanProgress>();
  const [missing, setMissing] = useState(0);
  const [standalone, setStandalone] = useState(false);
  const link = useRef(requestedLink);
  const [error, setError] = useState(linkError);
  const [copyStatus, setCopyStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  const [sidebar, setSidebar] = useState(() => {
    try {
      return localStorage.getItem('codex-viewer:sidebar') !== 'hidden';
    } catch {
      return true;
    }
  });
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 820px)').matches);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    const query = matchMedia('(max-width: 820px)');
    const change = () => {
      setCompact(query.matches);
      setDrawer(false);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const showSidebar = compact && rootId ? drawer : sidebar;
  const [help, setHelp] = useState(false);
  const toggleHelp = () => setHelp((shown) => !shown);
  const drawerOpen = compact && !!rootId && drawer;
  useEffect(() => {
    if (!drawerOpen && !help) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        e.stopPropagation();
        if (help) setHelp(false);
        else setDrawer(false);
      }
    };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [drawerOpen, help]);
  const scanAbort = useRef<AbortController | null>(null);
  const loadAbort = useRef<AbortController | null>(null);
  const generation = useRef(0);

  function focusSession(id: string) {
    setDrawer(false);
    setEvidence(undefined);
    setFocusId(id);
    setTurnId('');
  }
  function updateGraph(next: SessionGraph) {
    setMissing(next.missing.length);
    setSessions(
      [...next.sessions.values()].sort(
        (a, b) =>
          Number(b.metadata.id === next.rootId) - Number(a.metadata.id === next.rootId) ||
          a.metadata.startTime - b.metadata.startTime ||
          a.metadata.id.localeCompare(b.metadata.id),
      ),
    );
    if (next.complete && Object.keys(next.errors).length) {
      const message = Object.values(next.errors)[0];
      setError(
        isEngineError(message)
          ? message
          : `${Object.keys(next.errors).length} agent session files could not be read. ${message}`,
      );
    }
  }
  const selectSession = useCallback(async (id: string, matches?: string[]) => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setRootId(id);
    focusSession(id);
    if (matches?.length) {
      showThread(false);
      setEvidence({ session: id, spans: matches, generation: current });
    }
    setSessions([]);
    setMissing(0);
    try {
      const next = await store.loadGraph(id, {
        mode: 'eager',
        signal: controller.signal,
        onProgress: (next) => {
          if (generation.current === current) updateGraph(next);
        },
      });
      if (generation.current === current && next.errors[id]) setError(next.errors[id]);
    } catch (e) {
      if (!controller.signal.aborted) setError(errorMessage(e));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }, []);

  const scan = useCallback(
    async (source: Source) => {
      const refresh = source.kind === 'refresh';
      const target = refresh || source.kind === 'demo' ? undefined : link.current;
      const autoOpen = source.kind === 'files' || source.kind === 'demo';
      const single = source.kind !== 'local' ? target : undefined;
      scanAbort.current?.abort();
      loadAbort.current?.abort();
      const current = ++generation.current;
      const controller = new AbortController();
      const { signal } = controller;
      scanAbort.current = controller;
      setModal(false);
      setDrawer(false);
      setHelp(false);
      setError('');
      setProgress(undefined);
      setEntries([]);
      setSessions([]);
      setRootId('');
      setFocusId('');
      setTurnId('');
      setMissing(0);
      setNative(false);
      setBusy(Boolean(single || autoOpen || source.kind === 'local' || (refresh && local)));
      if (!refresh) {
        setDemo(source.kind === 'demo');
        setStandalone(autoOpen || !!single);
        setQuery('');
        setArchive('all');
        setLimit(100);
      }
      if (!autoOpen && !single) setSidebar(true);
      if (!target && location.pathname.startsWith('/session/')) {
        history.replaceState(null, '', '/');
        link.current = undefined;
      }

      try {
        const options = {
          signal,
          onProgress: (p: ScanProgress) => {
            if (signal.aborted) return;
            setProgress(p);
            if (!autoOpen) setEntries(p.sessions);
          },
        };
        if (single) {
          // Keep a failed deep link retryable. Once opened, later picks are independent.
          const parsed = await openLinkedFile(source, single.sessionId, signal);
          if (signal.aborted) return;
          setEntries(store.sessions);
          openLinked(parsed, single);
        } else {
          const index = await openIndex(source, options);
          if (signal.aborted) return;
          setNative(index.source === 'local');
          setEntries(index.sessions);
          if (target) {
            const graph = await store.loadGraph(target.sessionId, { mode: 'lazy', signal });
            if (signal.aborted) return;
            const session = graph.sessions.get(target.sessionId);
            if (!session) throw new Error('Linked session is unavailable in this snapshot.');
            openLinked(session, target);
          } else if (autoOpen) {
            const roots = topLevelSessions(index.sessions, true);
            if (roots.length === 1) await selectSession(roots[0].id);
            else setSidebar(true);
          }
          if (!signal.aborted && index.errors.length)
            setError(
              isEngineError(index.errors[0])
                ? index.errors[0]
                : index.errors.length + ' session files could not be read. ' + index.errors[0],
            );
        }
        if (!signal.aborted && source.kind === 'directory') setSaved(source.handle);
      } catch (e) {
        if (!signal.aborted) setError(errorMessage(e));
      } finally {
        if (!signal.aborted) setProgress(undefined);
        if (generation.current === current) setBusy(false);
      }
      function openLinked(parsed: ParsedSession, target: SessionLink) {
        link.current = undefined;
        setSessions([parsed]);
        setRootId(parsed.metadata.id);
        setFocusId(parsed.metadata.id);
        if (target.turnId && !parsed.turns.some((t) => t.id === target.turnId))
          setError(
            `Turn ${target.turnId} was not found in this session. Showing the whole session.`,
          );
        else setTurnId(target.turnId || '');
      }
    },
    [selectSession],
  );

  useEffect(() => {
    const initial = generation.current;
    let cancelled = false;
    const current = () => !cancelled && generation.current === initial;
    if (local) {
      void scan({ kind: 'local' });
      return () => {
        scanAbort.current?.abort();
      };
    }
    void store
      .restoreDirectory()
      .then(async (handle) => {
        if (!current()) return;
        setSaved(handle);
        if (handle && (await store.hasDirectoryPermission(handle))) {
          if (current()) void scan({ kind: 'directory', handle });
        } else if (current()) setModal(true);
      })
      .catch(() => {
        if (current()) setModal(true);
      });
    return () => {
      cancelled = true;
    };
  }, [scan]);
  useEffect(() => {
    try {
      localStorage.setItem('codex-viewer:sidebar', sidebar ? 'visible' : 'hidden');
    } catch {
      /* Folder access remains usable when browser preference storage is unavailable. */
    }
  }, [sidebar]);
  useEffect(() => {
    setCopyStatus('');
  }, [rootId, focusId, turnId]);
  const focused =
    sessions.find((s) => s.metadata.id === focusId) ??
    sessions.find((s) => s.metadata.id === rootId);
  const root = sessions.find((s) => s.metadata.id === rootId);
  const graded =
    native &&
    evidence?.generation === generation.current &&
    evidence.session === focused?.metadata.id &&
    !turnId
      ? evidence
      : undefined;
  const turn = focused?.turns.find((t) => t.id === turnId);
  function backToSessions() {
    if (location.pathname.startsWith('/session/')) history.replaceState(null, '', '/');
    loadAbort.current?.abort();
    generation.current++;
    setRootId('');
    setFocusId('');
    setSessions([]);
    setTurnId('');
    setMissing(0);
    setSidebar(true);
    setDrawer(false);
    setBusy(false);
    setError('');
  }
  async function openDirectory() {
    try {
      const handle = await (
        window as unknown as {
          showDirectoryPicker: (options: {
            mode: string;
            id: string;
          }) => Promise<FileSystemDirectoryHandle>;
        }
      ).showDirectoryPicker({ mode: 'read', id: 'codex-sessions' });
      await scan({ kind: 'directory', handle });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(errorMessage(e));
    }
  }
  async function reconnect() {
    if (!saved) return;
    try {
      if (await store.requestDirectoryPermission(saved))
        await scan({ kind: 'directory', handle: saved });
      else setError('Folder access was not granted. Choose the folder again to continue.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  function exportIndex() {
    const blob = new Blob([JSON.stringify({ version: 1, sessions: entries }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'codex-session-index.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importFiles(input: FileList) {
    const files = Array.from(input).filter(
      (file) => /[.]jsonl$/i.test(file.name) && file.name !== 'session_index.jsonl',
    );
    if (!files.length) {
      setModal(false);
      setError('Choose one or more Codex .jsonl files.');
      return;
    }
    if (files.length > 1) link.current = undefined;
    await scan({ kind: 'files', files });
  }
  const scanning = progress && progress.phase !== 'complete';
  const rootTitle =
    entries.find((s) => s.id === rootId)?.title || root?.metadata.title || 'Session viewer';
  return (
    <div
      className="application"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          void importFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        type="file"
        hidden
        multiple
        accept=".jsonl"
        aria-label="Import session files"
        ref={picks}
        onChange={(e) => {
          if (e.target.files?.length) void importFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <header className="app-header">
        <button
          className="brand"
          onClick={() => (compact && rootId ? setDrawer(!drawer) : setSidebar(!sidebar))}
          title="Toggle sidebar"
          aria-expanded={showSidebar}
          aria-label={showSidebar ? 'Collapse sidebar' : 'Expand sidebar'}
        >
          <Activity size={23} />
          <strong>Codex</strong>
          <span>Session Viewer</span>
          <Menu size={17} style={{ marginLeft: 8 }} />
        </button>
        <div className="header-title">
          {rootId && (
            <>
              <span className="header-divider" />
              {rootTitle}
            </>
          )}
        </div>
        <div className="header-actions">
          {native && local && !demo && (
            <Graders
              host={local}
              sessions={entries}
              onOpen={(id, matches) => void selectSession(id, matches)}
            />
          )}
          {demo && <span className="demo-label">Example trace</span>}
          {!!focused && !demo && (
            <button
              onClick={() =>
                void copyText(
                  () =>
                    new URL(sessionPath(focused.metadata.id, turnId || undefined), location.origin)
                      .href,
                ).then((ok) => setCopyStatus(ok ? 'Link copied' : 'Could not copy link'))
              }
            >
              <Link size={16} /> {copyStatus || (turnId ? 'Copy turn link' : 'Copy session link')}
            </button>
          )}
          <button
            className="icon-button"
            aria-label="Keyboard shortcuts"
            aria-expanded={help}
            onClick={toggleHelp}
          >
            <Keyboard size={18} />
          </button>
          <button onClick={() => picks.current?.click()}>Open files</button>
          {local ? (
            <button onClick={() => void scan({ kind: 'local' })}>
              <FolderOpen size={16} />
              {native ? 'Local server · Refresh' : 'Local server'}
            </button>
          ) : (
            <button onClick={() => setModal(true)}>
              <FolderOpen size={16} />
              Open folder
            </button>
          )}
        </div>
      </header>
      <div className="workspace">
        {showSidebar && (
          <Sidebar
            entries={entries}
            sessions={sessions}
            rootId={rootId}
            focusId={focusId}
            turnId={turnId}
            query={query}
            onQuery={(value) => {
              setQuery(value);
              setLimit(100);
            }}
            archive={archive}
            onArchive={setArchive}
            limit={limit}
            onMore={() => setLimit(limit + 100)}
            onSelect={(id) => void selectSession(id)}
            onBack={backToSessions}
            onFocus={focusSession}
            onTurn={(t) => {
              setDrawer(false);
              setEvidence(undefined);
              setTurnId(t?.id ?? '');
            }}
            busy={busy}
            scanning={!!scanning}
            demo={demo}
            standalone={standalone}
            onRefresh={() => void scan({ kind: 'refresh' })}
            onExport={exportIndex}
          />
        )}
        {drawerOpen && (
          <button
            className="drawer-scrim"
            aria-label="Close sidebar"
            onClick={() => setDrawer(false)}
          />
        )}
        <main className="main-panel" inert={drawerOpen}>
          {error && (
            <div className="error-banner" role="alert">
              {error}
              {isEngineError(error) && (
                <button onClick={() => window.location.reload()}>Reload viewer</button>
              )}
              <button
                className="icon-button"
                aria-label="Dismiss error"
                onClick={() => {
                  setError('');
                }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {!!scanning && (
            <div className="scan-progress">
              <LoaderCircle size={14} className="spin" />
              <span>
                {progress.phase === 'discovering'
                  ? 'Finding session files'
                  : `Indexing ${progress.completed} / ${progress.total} sessions`}
              </span>
              <progress value={progress.completed} max={Math.max(progress.total, 1)} />
              <small>
                {bytes(progress.bytesProcessed)} / {bytes(progress.totalBytes)} ·{' '}
                {progress.cacheHits} cached
              </small>
              <button
                onClick={() => {
                  scanAbort.current?.abort();
                  setProgress(undefined);
                  setEntries(store.sessions);
                  setSidebar(true);
                  if (!rootId) setBusy(false);
                }}
              >
                Stop
              </button>
            </div>
          )}
          {focused ? (
            <Workspace
              key={focused.metadata.id + ':' + turnId + ':' + (graded?.generation ?? '')}
              initialSelection={graded?.spans}
              sessions={sessions}
              thread={thread}
              showThread={showThread}
              toggleHelp={toggleHelp}
              focus={focused}
              root={rootId}
              turn={turn}
              loading={busy}
              missing={missing}
              load={loadDetail}
              inspect={focusSession}
            />
          ) : !rootId && entries.length > 0 ? (
            <div className="empty-trace">Select a session to view its timeline.</div>
          ) : (
            <div className="empty-workspace">
              <h1>
                {busy
                  ? 'Loading session…'
                  : scanning
                    ? 'Your sessions are appearing in the sidebar'
                    : local
                      ? 'No rollouts found'
                      : 'Select a session source'}
              </h1>
              <p>
                {scanning
                  ? 'You can open a session while the remaining files are indexed.'
                  : 'Follow turns, tools, and sub-agents on one timeline.'}
              </p>
              {!busy && !scanning && !local && (
                <div>
                  <button className="primary" onClick={() => setModal(true)}>
                    <FolderOpen size={16} /> Open .codex folder
                  </button>
                  <button onClick={() => void scan({ kind: 'demo' })}>Explore example</button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
      {help && (
        <div className="shortcut-popover">
          <button
            className="icon-button"
            aria-label="Close shortcuts"
            onClick={() => setHelp(false)}
          >
            <X size={14} />
          </button>
          <strong>Timeline shortcuts</strong>
          <dl>
            <dt>W / S</dt>
            <dd>Zoom in / out</dd>
            <dt>A / D</dt>
            <dd>Pan left / right</dd>
            <dt>Ctrl + wheel</dt>
            <dd>Zoom at cursor</dd>
            <dt>Drag</dt>
            <dd>Select spans across tracks</dd>
            <dt>Shift + drag</dt>
            <dd>Pan timeline</dd>
            <dt>Double-click</dt>
            <dd>Focus a span or reset on the ruler</dd>
            <dt>Enter</dt>
            <dd>Inspect the selected agent on the timeline</dd>
            <dt>Shift + click</dt>
            <dd>Add / remove selection</dd>
            <dt>C</dt>
            <dd>Toggle critical path</dd>
            <dt>M</dt>
            <dd>Measure selection</dd>
            <dt>&gt;</dt>
            <dd>Show / hide all links</dd>
            <dt>&lt;</dt>
            <dd>Show / hide links for selected spans</dd>
            <dt>[ / ]</dt>
            <dd>Follow previous / next link</dd>
            <dt>/</dt>
            <dd>Find actions · Enter / Shift + Enter to step</dd>
            <dt>F</dt>
            <dd>Center and zoom to selection</dd>
            <dt>?</dt>
            <dd>Show or hide shortcuts</dd>
          </dl>
        </div>
      )}
      {modal && (
        <OpenDialog
          onClose={() => setModal(false)}
          onOpen={() => void openDirectory()}
          onFiles={(files) => void scan({ kind: 'folder', files })}
          onImport={() => picks.current?.click()}
          onDemo={() => void scan({ kind: 'demo' })}
          sessionLink={link.current}
          onFile={(file) => void scan({ kind: 'files', files: [file] })}
          saved={!!saved}
          onReconnect={() => void reconnect()}
        />
      )}
    </div>
  );
}
