
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getLogs: vi.fn(), getBlockNumber: vi.fn() }));
vi.mock('viem', async (importOriginal) => ({
  ...await importOriginal<typeof import('viem')>(),
  createPublicClient: () => mocks,
}));
vi.mock('@/lib/web3/alchemy-key', () => ({ getAlchemyApiKey: () => undefined }));
import { pollUserOperationReceipt } from './transactionPolling';
const hash = '0x' + '1'.repeat(64);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getBlockNumber.mockResolvedValue(78_000_000n);
  mocks.getLogs.mockResolvedValue([]);
});
it('caps even oversized caller-supplied receipt lookbacks at 8k inclusive', async () => {
  expect(await pollUserOperationReceipt(hash, { maxAttempts: 1, pollInterval: 0, maxBlocksBack: 50_000_000 })).toMatchObject({ found: false });
  expect(mocks.getLogs).toHaveBeenCalledTimes(2);
  for (const [range] of mocks.getLogs.mock.calls) {
    expect(range).toMatchObject({ fromBlock: 77_992_001n, toBlock: 78_000_000n });
  }
});
