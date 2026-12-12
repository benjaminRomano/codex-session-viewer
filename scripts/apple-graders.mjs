// Explicitly opt in to Apple's on-device model. This starts a local viewer
// and a private Unix socket. It never contacts a model endpoint over HTTP.
import { execFile, spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir, release } from 'node:os';
import { once } from 'node:events';

const home = process.argv[2];
if (process.platform !== 'darwin' || !home)
  throw Error('Use node scripts/apple-graders.mjs ~/.codex on a Mac with Apple Intelligence.');
const folder = mkdtempSync(join(tmpdir(), 'rubric-'));
const socket = join(folder, 'model');
const executable = join(folder, 'judge');
mkdirSync('target/grade-swift', { recursive: true });
const server = createServer((client) => {
  let line = '';
  client.setTimeout(30000, () => client.destroy());
  client.on('error', () => client.destroy());
  client.setEncoding('utf8');
  client.on('data', (chunk) => {
    line += chunk;
    if (line.length > 1024 * 1024 + 1) return client.destroy();
    if (!line.endsWith('\n')) return;
    client.pause();
    try {
      const { schema, prompt, turns, actions } = JSON.parse(line);
      if (schema !== 1 || !Array.isArray(actions)) return client.destroy();
      // Compress repeated operations without dropping counts. Never silently
      // truncate a rubric or feed the model partial traces.
      const counts = new Map();
      for (const { name, track, status } of actions) {
        const key = JSON.stringify([name, track, status]);
        const item = counts.get(key) ?? { name, track, status, count: 0 };
        item.count++;
        counts.set(key, item);
      }
      const input = JSON.stringify({
        prompt,
        turns,
        total: actions.length,
        counts: [...counts.values()],
      });
      if (Buffer.byteLength(input) > 10000) return client.destroy();
      const worker = execFile(executable, { timeout: 28000, maxBuffer: 4096 }, (err, stdout) => {
        if (err) return client.destroy();
        client.end(stdout + '\n');
      });
      worker.stdin.on('error', () => client.destroy());
      worker.stdin.end(input);
    } catch {
      client.destroy();
    }
  });
});
let host;
try {
  execFileSync(
    'xcrun',
    [
      'swiftc',
      '-module-cache-path',
      'target/grade-swift',
      '-parse-as-library',
      'scripts/apple-graders.swift',
      '-o',
      executable,
    ],
    { stdio: 'inherit' },
  );
  try {
    execFileSync(executable, ['--check'], { stdio: 'ignore' });
  } catch {
    throw Error(
      'The on-device language model is unavailable. Check Apple Intelligence settings and model readiness.',
    );
  }
  execFileSync('cargo', ['build', '--release', '--locked', '-p', 'viewer-host'], {
    stdio: 'inherit',
  });
  server.listen(socket);
  await once(server, 'listening');
  host = spawn(join(process.env.CARGO_TARGET_DIR || 'target', 'release', 'viewer-host'), [home], {
    stdio: 'inherit',
    env: {
      ...process.env,
      VIEWER_GRADER_SOCKET: socket,
      VIEWER_GRADER_VERSION: 'apple-on-device-v1-' + release(),
    },
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => host.kill(signal));
  const [code] = await once(host, 'exit');
  process.exitCode = code ?? 0;
} finally {
  server.close();
  host?.kill();
  rmSync(folder, { recursive: true, force: true });
}
