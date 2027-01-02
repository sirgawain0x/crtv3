import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getBlockNumber: vi.fn(), getLogs: vi.fn() }));
vi.mock('viem', async (importOriginal) => ({
  ...await importOriginal<typeof import('viem')>(),
  createPublicClient: () => mocks,
}));
import { getLatestMeTokenByOwner } from './metokenUtils';
const owner = '0x0000000000000000000000000000000000000001';
const token = '0x0000000000000000000000000000000000000002';
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getBlockNumber.mockResolvedValue(20_000n);
});
it('preserves the original search horizon using two non-overlapping owner-filtered requests', async () => {
  mocks.getLogs.mockResolvedValueOnce([]).mockResolvedValueOnce([{ args: { meToken: token } }]);
  expect(await getLatestMeTokenByOwner(owner)).toBe(token);
  expect(mocks.getLogs).toHaveBeenCalledTimes(2);
  expect(mocks.getLogs).toHaveBeenNthCalledWith(1, expect.objectContaining({ args: { owner }, fromBlock: 12_001n, toBlock: 20_000n }));
  expect(mocks.getLogs).toHaveBeenNthCalledWith(2, expect.objectContaining({ args: { owner }, fromBlock: 10_000n, toBlock: 12_000n }));
});
it('stops immediately when the newest bounded range includes a result', async () => {
  mocks.getLogs.mockResolvedValue([{ args: { meToken: token } }]);
  expect(await getLatestMeTokenByOwner(owner)).toBe(token);
  expect(mocks.getLogs).toHaveBeenCalledTimes(1);
});
