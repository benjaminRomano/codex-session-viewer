// Exercise directory handles and real WASM workers using only Chrome's ephemeral
// origin-private filesystem. Excludes synthetic fixture creation and React rendering.
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
const server = await createServer({
  server: { host: '127.0.0.1', port: 5188, strictPort: true, hmr: false },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });
  const p = await browser.newPage();
  await p.route('http://127.0.0.1:5188/', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await p.goto('http://127.0.0.1:5188/');
  const metrics = await p.evaluate(async () => {
    const { SessionStore } = await import('/src/lib/session-store.ts');
    const home = await navigator.storage.getDirectory();
    const dirs = await Promise.all(
      ['sessions', 'archived_sessions'].map((s) => home.getDirectoryHandle(s, { create: true })),
    );
    const count = 2000;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        while (cursor < count) {
          const i = cursor++,
            name = 'rollout-generated-' + i + '.jsonl';
          const handle = await dirs[i % 2].getFileHandle(name, { create: true });
          const w = await handle.createWritable();
          const timestamp = new Date(1800000000000 + i * 1000).toISOString();
          const data = [
            {
              timestamp,
              type: 'session_meta',
              payload: { id: 'fixture-' + i, cwd: '/synthetic', model: 'simulated' },
            },
            {
              timestamp,
              type: 'event_msg',
              payload: {
                type: 'user_message',
                message: 'Synthetic listing example ' + i + ' ' + 'sample '.repeat(22),
              },
            },
          ];
          await w.write(data.map((x) => JSON.stringify(x)).join('\n') + '\n');
          await w.close();
        }
      }),
    );
    const key = 'codex-session-viewer:metadata',
      results = [];
    let writes = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === key) writes++;
      return set.call(this, k, v);
    };
    for (let trial = 0; trial < 3; trial++) {
      localStorage.removeItem(key);
      const store = new SessionStore();
      for (const mode of ['cold', 'warm']) {
        let first = null,
          updates = 0,
          delay = 0,
          last = performance.now();
        writes = 0;
        const timer = setInterval(() => {
          const now = performance.now();
          delay = Math.max(delay, now - last - 10);
          last = now;
        }, 10);
        const started = performance.now();
        const options = {
          onProgress: (p) => {
            updates++;
            if (first === null && p.sessions.length) first = performance.now() - started;
          },
        };
        const index =
          mode === 'cold' ? await store.openDirectory(home, options) : await store.scan(options);
        const elapsed = performance.now() - started;
        if (index.sessions.length !== count || index.errors.length || first === null)
          throw Error('invalid result');
        if (mode === 'warm' && index.cacheHits !== count)
          throw Error('unchanged files were reparsed');
        await new Promise((resolve) => setTimeout(resolve, 20));
        clearInterval(timer);
        results.push({
          trial,
          mode,
          ms: Math.round(elapsed),
          first: Math.round(first),
          updates,
          writes,
          hits: index.cacheHits,
          maxDelay: Math.round(delay),
          chars: localStorage.getItem(key)?.length,
        });
      }
      store.dispose();
    }
    return results;
  });
  console.table(metrics);
} finally {
  await browser?.close();
  await server.close();
}
