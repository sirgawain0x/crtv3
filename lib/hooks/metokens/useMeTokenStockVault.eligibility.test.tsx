/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zeroAddress, type Address } from 'viem';
import { StockStrategyMode } from '@/lib/contracts/metokens/stockFacet';
import { useMeTokenStockVault } from './useMeTokenStockVault';

const mocks = vi.hoisted(() => ({
  wallet: '0x1111111111111111111111111111111111111111' as const,
  send: vi.fn(),
  wait: vi.fn(),
  read: vi.fn(),
  toast: vi.fn(),
  authorize: vi.fn<(wallet: `0x${string}`) => Promise<boolean>>(),
}));

vi.mock('@/lib/wallet/react', () => ({
  useSmartAccountClient: () => ({
    client: {
      account: { address: mocks.wallet },
      sendUserOperation: mocks.send,
      waitForUserOperationTransaction: mocks.wait,
    },
  }),
}));

vi.mock('@/lib/viem', () => ({ publicClient: { readContract: mocks.read } }));
vi.mock('@/lib/hooks/wallet/useGasSponsorship', () => ({
  useGasSponsorship: () => ({ getGasContext: () => ({}) }),
}));
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/utils/builder-code', () => ({ appendBuilderCode: (data: string) => data }));

const meTokenAddress = '0x2222222222222222222222222222222222222222';
const token = '0x3333333333333333333333333333333333333333';
const strategy = {
  mode: StockStrategyMode.RETIREMENT_VAULT,
  feeToStockBps: 100,
  maxSlippageBps: 200,
  allowKeeperExecution: false,
  beneficiary: zeroAddress,
  basketStocks: [token] as Address[],
  basketWeightsBps: [10_000],
};

let vault: ReturnType<typeof useMeTokenStockVault>;
let root: ReturnType<typeof createRoot>;

function Harness() {
  vault = useMeTokenStockVault(meTokenAddress, [], mocks.authorize);
  return null;
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n };
    return zeroAddress;
  });
  mocks.authorize.mockResolvedValue(false);
  mocks.send.mockResolvedValue({ hash: '0x123' });
  mocks.wait.mockResolvedValue('0x456');
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('checks the transaction wallet and stops configuration and funding if denied', async () => {
  await act(async () => {
    expect(await vault.configureStrategy(strategy)).toBeNull();
    expect(await vault.fundVault(token, 100n)).toBeNull();
  });
  expect(mocks.authorize).toHaveBeenCalledTimes(2);
  expect(mocks.authorize).toHaveBeenCalledWith(mocks.wallet);
  expect(mocks.send).not.toHaveBeenCalled();
});

it('checks the server again before sending an approved transaction', async () => {
  mocks.authorize.mockResolvedValueOnce(true);
  await act(async () => {
    expect(await vault.configureStrategy(strategy)).toBe('0x456');
  });
  expect(mocks.authorize.mock.invocationCallOrder[0])
    .toBeLessThan(mocks.send.mock.invocationCallOrder[0]);
});

it('preserves withdrawals and disabling strategies without enrollment approval', async () => {
  await act(async () => {
    expect(await vault.withdrawStock(token, 1n)).toBe('0x456');
    expect(await vault.withdrawPendingFees(token, 1n)).toBe('0x456');
    expect(await vault.disableStrategy()).toBe('0x456');
  });
  expect(mocks.authorize).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledTimes(3);
});
