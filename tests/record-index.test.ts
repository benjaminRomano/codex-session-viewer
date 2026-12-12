import { expect, it } from 'vitest';
import { RecordIndex, detailInput } from '../src/lib/record-index';
it('seeks two exact physical records across UTF-8, CRLF, a blank line and an unterminated tail', async () => {
  const file = new File(['🧭\r\n\nignored\n終'], 'rollout-test.jsonl');
  const index = new RecordIndex(),
    data = new Uint8Array(await file.arrayBuffer());
  for (let i = 0; i < data.length; i++) index.append(data.subarray(i, i + 1), i);
  const offsets = index.finish(data.length);
  const pair = detailInput(file, { sourceLine: 4, outputLine: 1, offset: 200 }, offsets);
  expect(pair.selector).toEqual({ sourceLine: 2, outputLine: 1, offset: 200 });
  expect(await pair.file.text()).toBe('🧭\r\n終');
  expect(detailInput(file, { sourceLine: 1, outputLine: 1 }, offsets).file.size).toBe(6);
  expect(detailInput(file, { callId: 'x' }, offsets).file).toBe(file);
  expect(detailInput(file, { sourceLine: 99 }, offsets).file).toBe(file);
});
