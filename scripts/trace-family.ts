// A deterministic synthetic distributed trace. No files, clocks, IDs or
// command bodies come from the machine running the generator.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const epoch = Date.UTC(2026, 8, 7, 20);
export const thread = (i: number) => '10000000-0000-4000-8000-' + String(i).padStart(12, '0');
const agents = ['Coordinator', 'Parser', 'Storage', 'Renderer', 'Review', 'Interrupted'];
export const cells = 600;

export function family() {
  return agents.map((agent, i) => {
    const id = thread(i),
      turn = id + '-turn',
      agentPath = i ? '/root/' + agent.toLowerCase() : '/root';
    const records: { time: number; type: string; payload: object }[] = [];
    function add(time: number, type: string, payload: object) {
      records.push({ time, type, payload });
    }
    function event(time: number, payload: object) {
      add(time, 'event_msg', payload);
    }
    function call(time: number, name: string, call_id: string, args: object) {
      add(time, 'response_item', {
        type: 'function_call',
        name,
        call_id,
        arguments: JSON.stringify(args),
      });
    }
    function output(time: number, call_id: string, data: unknown) {
      add(time, 'response_item', {
        type: 'function_call_output',
        call_id,
        output: typeof data === 'string' ? data : JSON.stringify(data),
      });
    }
    function command(start: number, end: number, n: number, cmd: string, failed = false) {
      event(end + 1, {
        type: 'item_completed',
        thread_id: id,
        turn_id: turn,
        started_at_ms: epoch + start,
        completed_at_ms: epoch + end,
        item: {
          type: 'CommandExecution',
          id: 'exec-' + thread(i * 10000 + n),
          command: ['sh', '-c', cmd],
          cwd: '/synthetic',
          parsed_cmd: [],
          source: 'unified_exec_startup',
          status: failed ? 'failed' : 'completed',
          exit_code: failed ? 1 : 0,
          aggregated_output: failed ? 'Synthetic assertion failed' : 'Passed',
          duration: {
            secs: Math.floor((end - start) / 1000),
            nanos: ((end - start) % 1000) * 1000000,
          },
        },
      });
    }
    const start = i ? 1000 * i + 100 : 0;
    add(start, 'session_meta', {
      id,
      timestamp: new Date(epoch + start).toISOString(),
      cwd: '/synthetic',
      agent_nickname: agent,
      agent_path: agentPath,
      ...(i
        ? {
            parent_thread_id: thread(0),
            source: { subagent: { thread_spawn: { parent_thread_id: thread(0), depth: 1 } } },
          }
        : {}),
    });
    event(start, {
      type: 'task_started',
      turn_id: turn,
      started_at: Math.floor((epoch + start) / 1000),
    });
    add(start + 1, 'turn_context', { turn_id: turn, model: 'synthetic-model' });
    event(start + 2, {
      type: 'user_message',
      message: i ? 'Verify ' + agent : 'Coordinate a release verification',
    });
    event(start + 150, {
      type: 'agent_message',
      phase: 'commentary',
      message: 'Starting ' + agent,
    });
    const end = i ? 150000 + i * 10000 : 200000;
    if (!i) {
      for (let k = 1; k < agents.length; k++) {
        call(k * 1000, 'collaboration.spawn_agent', 'spawn-' + k, {
          task_name: agents[k].toLowerCase(),
          message: 'Verify ' + agents[k],
        });
        output(k * 1000 + 200, 'spawn-' + k, { agent_id: thread(k) });
      }
      call(6000, 'functions.exec_command', 'launch', { cmd: 'npm test', yield_time_ms: 1 });
      output(
        6200,
        'launch',
        'Wall time: 0.2000 seconds\nProcess running with session ID 37\nOutput:\nStarted',
      );
      call(6400, 'functions.exec', 'parallel', {
        code: 'await Promise.all([tools.exec_command({cmd:"cargo test"}),tools.exec_command({cmd:"npm run lint"})])',
      });
      command(6500, 8900, 1, 'cargo test');
      command(6700, 8100, 2, 'npm run lint', true);
      output(9000, 'parallel', 'Two recorded results');
      call(9200, 'functions.write_stdin', 'poll', { session_id: 37, chars: '' });
      output(
        9700,
        'poll',
        'Wall time: 0.5000 seconds\nProcess exited with code 1\nOutput:\nSynthetic test failed',
      );
      call(10000, 'collaboration.send_message', 'send', {
        target: '/root/review',
        message: 'Check lint failure',
      });
      output(10200, 'send', { ok: true });
      call(12000, 'collaboration.wait_agent', 'timeout', { targets: [thread(5)] });
      output(13000, 'timeout', { timed_out: true });
      call(14000, 'collaboration.wait_agent', 'join', { targets: [thread(4)] });
      output(191000, 'join', { timed_out: false, message: 'Wait completed' });
      add(192000, 'compacted', {
        message: 'Checkpoint',
        replacement_history: [
          { type: 'function_call', name: 'do_not_replay', call_id: 'history', arguments: '{}' },
        ],
      });
      event(193000, { type: 'agent_message', message: 'Verification complete' });
    } else if (i === 5) {
      call(5600, 'functions.exec_command', 'unpaired', { cmd: 'npm run pending' });
    } else {
      if (i === 4)
        add(10100, 'inter_agent_communication', {
          author: '/root',
          recipient: agentPath,
          other_recipients: [],
          content: 'Check lint failure',
          trigger_turn: false,
        });
      for (let j = 0; j < cells; j++) {
        const t = 15000 + j * 220;
        const a = 'cargo test --case ' + j,
          b = 'npm run lint -- ' + j;
        call(t, 'functions.exec', 'cell-' + j, {
          code:
            'await Promise.all([tools.exec_command({cmd:' +
            JSON.stringify(a) +
            '}),tools.exec_command({cmd:' +
            JSON.stringify(b) +
            '})])',
        });
        command(t + 10, t + 180, j * 2, a);
        command(t + 20, t + 140, j * 2 + 1, b, j % 100 === 0);
        output(t + 200, 'cell-' + j, 'Batch ' + j + ' recorded');
      }
      call(end - 5000, 'functions.exec_command', 'last', { cmd: 'npm run verify' });
      output(
        end - 1000,
        'last',
        'Wall time: 0.5000 seconds\nProcess exited with code 0\nOutput:\nPassed',
      );
    }
    if (i !== 5) {
      event(end - 100, {
        type: 'agent_message',
        phase: 'final_answer',
        message: agent + ' finished',
      });
      event(end, {
        type: 'task_complete',
        turn_id: turn,
        duration_ms: end - start,
        completed_at: (epoch + end) / 1000,
        time_to_first_token_ms: 90,
      });
    }
    return (
      records
        .sort((a, b) => a.time - b.time)
        .map(({ time, type, payload }) =>
          JSON.stringify({ timestamp: new Date(epoch + time).toISOString(), type, payload }),
        )
        .join('\n') + '\n'
    );
  });
}

if (process.argv[2] === '--write-example') {
  const dir = join('outputs', 'synthetic-' + Date.now());
  for (const folder of ['sessions', 'archived_sessions'])
    await mkdir(join(dir, folder), { recursive: true });
  for (const [index, body] of family().entries())
    await writeFile(
      join(
        dir,
        index === 4 ? 'archived_sessions' : 'sessions',
        'rollout-2026-09-07T20-00-00-' + thread(index) + '.jsonl',
      ),
      body,
      { flag: 'wx' },
    );
  console.log('Open this synthetic folder in the viewer: ' + dir);
}
