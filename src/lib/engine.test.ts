import { expect, test } from 'vitest';
import { formatDuration } from './engine';

test('inspector durations retain fractional seconds and carry minute boundaries', () => {
  expect(formatDuration(130500)).toBe('2m 10.5s');
  expect(formatDuration(69500)).toBe('1m 9.5s');
  expect(formatDuration(119999)).toBe('2m 0s');
  expect(formatDuration(3600020)).toBe('1h 0m 0.02s');
});
