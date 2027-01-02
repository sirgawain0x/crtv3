import { expect, it } from 'vitest';
import { clampLogChunkSize, recentLogRange } from './log-range';

it('caps positive ranges and prevents empty or negative ranges', () => {
  expect(clampLogChunkSize(50_000n)).toBe(8_000n);
  expect(clampLogChunkSize(10n)).toBe(10n);
  expect(clampLogChunkSize(0n)).toBe(1n);
  expect(recentLogRange(78_000_000n, 52_000_000n)).toEqual({ fromBlock: 77_992_001n, toBlock: 78_000_000n });
  expect(recentLogRange(10n, 50_000n)).toEqual({ fromBlock: 0n, toBlock: 10n });
});
