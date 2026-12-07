/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zeroAddress, type Address } from 'viem';
import {
  BASE_GOOGLC_ADDRESS,
  StockStrategyMode,
} from '@/lib/contracts/metokens/stockFacet';
import {
  clearStockVaultInventoryCache,
  STOCK_FACET_DEPLOY_BLOCK,
  STOCK_INVENTORY_LOG_CHUNK_SIZE,
} from '@/lib/metokens/stockVaultInventory';
import { useMeTokenStockVault } from './useMeTokenStockVault';

const mocks = vi.hoisted(() => ({
  wallet: '0x1111111111111111111111111111111111111111' as const,
  send: vi.fn(),
  wait: vi.fn(),
  read: vi.fn(),
  multicall: vi.fn(),
  getBlockNumber: vi.fn(),
  getLogs: vi.fn(),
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

vi.mock('@/lib/viem', () => ({
  publicClient: {
    readContract: mocks.read,
    multicall: mocks.multicall,
    getBlockNumber: mocks.getBlockNumber,
    getLogs: mocks.getLogs,
  },
}));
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

function Harness({ address = meTokenAddress }: { address?: Address }) {
  vault = useMeTokenStockVault(address, [], mocks.authorize);
  return null;
}

beforeEach(async () => {
  vi.resetAllMocks();
  clearStockVaultInventoryCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n };
    return zeroAddress;
  });
  mocks.authorize.mockResolvedValue(false);
  mocks.getBlockNumber.mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 500n);
  mocks.getLogs.mockResolvedValue([]);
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

it('blocks configureHybridIndex when denied and still discovers arbitrary off-basket holdings with empty catalog and stale oracle', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  const arbitraryOffBasketStock =
    '0xb20000000000000000000000000000000000cafe' as const;

  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n, owner: mocks.wallet };
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.HYBRID_INDEX,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 8000,
        beneficiary: mocks.wallet,
        basketStocks: [], // previously held stock was removed from basket
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 8000,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: true,
      };
    }
    if (functionName === 'getHybridIndexSnapshot') {
      // Simulate stale Chainlink oracle (weekend / market halt)
      throw new Error('oracle stale');
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });

  // Per-vault event log discovery returns the arbitrary historical stock without catalog or oracle
  mocks.getLogs.mockImplementation(async ({ event }) => {
    if (event?.name === 'StockConverted') {
      return [{ args: { stockOut: arbitraryOffBasketStock } }];
    }
    return [];
  });

  mocks.multicall.mockImplementation(async ({ contracts }) =>
    contracts.map((c: { functionName: string; args?: readonly unknown[] }) => {
      if (c.functionName === 'getPendingStockFees') {
        return { status: 'success', result: 0n };
      }
      if (c.functionName === 'getStockAssetConfig') {
        return {
          status: 'success',
          result: { active: true, decimals: 8, priceFeed: zeroAddress },
        };
      }
      if (c.functionName === 'getCreatorStockPosition') {
        const stock = String(c.args?.[1] ?? '').toLowerCase();
        const isHeld = stock === arbitraryOffBasketStock.toLowerCase();
        return {
          status: 'success',
          result: {
            rawBalance: isHeld ? 250_000_000n : 0n,
            scaledBalance: isHeld ? 250_000_000n : 0n,
            currentMultiplier: 1_000_000_000_000_000_000n,
            principalScaledBalance: isHeld ? 250_000_000n : 0n,
            costBasisAsset: zeroAddress,
            costBasis: 0n,
            multiplierDeltaRaw: 0n,
          },
        };
      }
      return { status: 'failure' };
    })
  );

  await act(async () => {
    await vault.refetch();
  });

  // 1. Denied user cannot submit configureHybridIndex
  await act(async () => {
    const res = await vault.configureHybridIndex({
      feeToStockBps: 1000,
      maxSlippageBps: 200,
      targetStockBps: 8000,
      driftThresholdBps: 500,
      rebalanceCooldown: 3600,
      allowKeeperExecution: false,
      beneficiary: zeroAddress,
      basketStocks: [BASE_GOOGLC_ADDRESS, token] as Address[],
      basketWeightsBps: [5000, 5000],
    });
    expect(res).toBeNull();
  });
  expect(mocks.authorize).toHaveBeenCalledWith(mocks.wallet);
  expect(mocks.send).not.toHaveBeenCalled();

  // 2. Even with catalog = [], stale/reverting snapshot, and token outside KNOWN_BASE_B20_STOCKS,
  //    the arbitrary off-basket holding is discovered via bounded log queries and is withdrawable!
  expect(mocks.getLogs).toHaveBeenCalled();
  for (const [params] of mocks.getLogs.mock.calls) {
    expect(params.fromBlock).toBeGreaterThanOrEqual(STOCK_FACET_DEPLOY_BLOCK);
    expect(params.toBlock - params.fromBlock).toBeLessThan(
      STOCK_INVENTORY_LOG_CHUNK_SIZE
    );
  }
  expect(vault.inventoryHistoryIncomplete).toBe(false);
  expect(vault.positions).toHaveLength(1);
  expect(vault.positions[0].stock.toLowerCase()).toBe(
    arbitraryOffBasketStock.toLowerCase()
  );
  expect(vault.positions[0].inActiveBasket).toBe(false);
  expect(vault.positions[0].rawBalance).toBe(250_000_000n);

  // 3. On a subsequent refresh where the RPC rejects eth_getLogs (rate limit / range error),
  //    keep the last successful inventory, flag inventoryHistoryIncomplete, and keep withdrawal working!
  mocks.getBlockNumber.mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 1_500n);
  mocks.getLogs.mockRejectedValue(new Error('429 rate limit exceeded'));
  await act(async () => {
    await vault.refetch();
  });
  expect(vault.inventoryHistoryIncomplete).toBe(true);
  expect(vault.positions).toHaveLength(1);
  expect(vault.positions[0].stock.toLowerCase()).toBe(
    arbitraryOffBasketStock.toLowerCase()
  );

  mocks.authorize.mockClear();
  await act(async () => {
    expect(
      await vault.withdrawStock(vault.positions[0].stock, vault.positions[0].rawBalance)
    ).toBe('0x456');
  });
  expect(mocks.authorize).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledTimes(1);
});

it('flags incomplete history when initial log scan fails while keeping address-based recovery usable', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  const legacyStock = '0xb20000000000000000000000000000000000beef' as const;

  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n, owner: mocks.wallet };
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.RETIREMENT_VAULT,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 0,
        beneficiary: mocks.wallet,
        basketStocks: [],
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 0,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: false,
      };
    }
    if (functionName === 'getCreatorStockPosition') {
      return {
        rawBalance: 100_000_000n,
        scaledBalance: 100_000_000n,
        currentMultiplier: 1_000_000_000_000_000_000n,
        principalScaledBalance: 100_000_000n,
        costBasisAsset: zeroAddress,
        costBasis: 0n,
        multiplierDeltaRaw: 0n,
      };
    }
    if (functionName === 'getStockAssetConfig') {
      return { active: false, decimals: 8, priceFeed: zeroAddress };
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });
  mocks.multicall.mockResolvedValue([]);
  mocks.getLogs.mockRejectedValue(new Error('block range exceeded'));

  await act(async () => {
    await vault.refetch();
  });

  expect(vault.inventoryHistoryIncomplete).toBe(true);

  const recovered = await vault.lookupCustomStock(legacyStock);
  expect(recovered?.rawBalance).toBe(100_000_000n);
});

it('finishes vault loading and exposes beneficiary while background history scan is still pending', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  let releaseLogs!: () => void;
  const pendingLogs = new Promise<any[]>((resolve) => {
    releaseLogs = () => resolve([]);
  });

  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n, owner: mocks.wallet };
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.RETIREMENT_VAULT,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 0,
        beneficiary: mocks.wallet,
        basketStocks: [],
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 0,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: false,
      };
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });
  mocks.multicall.mockResolvedValue([]);
  mocks.getLogs.mockReturnValue(pendingLogs);

  await act(async () => {
    await vault.refetch();
  });

  // Vault loading is ALREADY complete and beneficiary is resolved even though getLogs has not finished!
  expect(vault.loading).toBe(false);
  expect(vault.config?.beneficiary).toBe(mocks.wallet);
  expect(vault.inventoryHistoryLoading).toBe(true);

  await act(async () => {
    releaseLogs();
    await pendingLogs;
  });
  expect(vault.inventoryHistoryLoading).toBe(false);
});

it('preserves background-discovered off-basket holdings when foreground reads finish last', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  const offBasketStock = '0xb20000000000000000000000000000000000d00d' as const;
  let releaseForegroundPositions!: () => void;
  const fgGate = new Promise<void>((resolve) => {
    releaseForegroundPositions = resolve;
  });

  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n, owner: mocks.wallet };
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.RETIREMENT_VAULT,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 0,
        beneficiary: mocks.wallet,
        basketStocks: [],
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 0,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: true,
      };
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });

  mocks.getLogs.mockImplementation(async ({ event }) => {
    if (event?.name === 'StockConverted') {
      return [{ args: { stockOut: offBasketStock } }];
    }
    return [];
  });

  mocks.multicall.mockImplementation(async ({ contracts }) => {
    const first = contracts[0] as
      | { functionName: string; args?: readonly unknown[] }
      | undefined;
    const isBgExtraCall =
      contracts.length === 1 &&
      String(first?.args?.[1] ?? first?.args?.[0] ?? '').toLowerCase() ===
        offBasketStock.toLowerCase();

    // Delay the foreground position multicall so the background scan publishes first!
    if (first?.functionName === 'getCreatorStockPosition' && !isBgExtraCall) {
      await fgGate;
    }

    return contracts.map((c: { functionName: string; args?: readonly unknown[] }) => {
      if (c.functionName === 'getPendingStockFees') {
        return { status: 'success', result: 0n };
      }
      if (c.functionName === 'getStockAssetConfig') {
        return {
          status: 'success',
          result: { active: true, decimals: 8, priceFeed: zeroAddress },
        };
      }
      if (c.functionName === 'getCreatorStockPosition') {
        const stock = String(c.args?.[1] ?? '').toLowerCase();
        const isHeld = stock === offBasketStock.toLowerCase();
        return {
          status: 'success',
          result: {
            rawBalance: isHeld ? 125_000_000n : 0n,
            scaledBalance: isHeld ? 125_000_000n : 0n,
            currentMultiplier: 1_000_000_000_000_000_000n,
            principalScaledBalance: isHeld ? 125_000_000n : 0n,
            costBasisAsset: zeroAddress,
            costBasis: 0n,
            multiplierDeltaRaw: 0n,
          },
        };
      }
      return { status: 'failure' };
    });
  });

  let refetchPromise!: Promise<void>;
  await act(async () => {
    refetchPromise = vault.refetch();
    // Flush microtasks so the background scan completes and publishes BEFORE foreground finishes
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(vault.positions).toHaveLength(1);
  expect(vault.positions[0].stock.toLowerCase()).toBe(offBasketStock.toLowerCase());

  // Now let the foreground position read finish — it MUST NOT erase the background holding!
  await act(async () => {
    releaseForegroundPositions();
    await refetchPromise;
  });

  expect(vault.positions).toHaveLength(1);
  expect(vault.positions[0].stock.toLowerCase()).toBe(offBasketStock.toLowerCase());
  expect(vault.positions[0].rawBalance).toBe(125_000_000n);
});

it('ignores a late refresh from vault A after switching to vault B so payout wallet never bleeds over', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  const vaultA = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const;
  const vaultB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const;
  const ownerA = '0x111111111111111111111111111111111111aaaa' as const;
  const ownerB = '0x222222222222222222222222222222222222bbbb' as const;
  const beneficiaryA = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1111' as const;
  const beneficiaryB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2222' as const;

  let releaseVaultAConfig!: () => void;
  const vaultAGate = new Promise<void>((resolve) => {
    releaseVaultAConfig = resolve;
  });

  mocks.read.mockImplementation(async ({ functionName, args }) => {
    const target = String(args?.[0] ?? '').toLowerCase();
    if (functionName === 'getMeTokenInfo') {
      return {
        hubId: 0n,
        owner: target === vaultA ? ownerA : ownerB,
      };
    }
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      if (target === vaultA) {
        await vaultAGate;
        return {
          enabled: true,
          allowKeeperExecution: false,
          mode: StockStrategyMode.RETIREMENT_VAULT,
          feeToStockBps: 1000,
          maxSlippageBps: 200,
          targetStockBps: 0,
          beneficiary: beneficiaryA,
          basketStocks: [],
          basketWeightsBps: [],
        };
      }
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.RETIREMENT_VAULT,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 0,
        beneficiary: beneficiaryB,
        basketStocks: [],
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 0,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: true,
      };
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });
  mocks.multicall.mockResolvedValue([]);

  // 1. Mount vault A (its getMeTokenStockConfig stays pending)
  await act(async () => {
    root.render(<Harness address={vaultA} />);
  });

  // 2. Switch to vault B before vault A finishes -> vault B resolves immediately with beneficiaryB
  await act(async () => {
    root.render(<Harness address={vaultB} />);
  });
  expect(vault.config?.beneficiary).toBe(beneficiaryB);
  expect(vault.meTokenOwner).toBe(ownerB);

  // 3. Release vault A's late response -> vault B's beneficiary and owner MUST NOT be overwritten!
  await act(async () => {
    releaseVaultAConfig();
    await vaultAGate;
  });
  expect(vault.config?.beneficiary).toBe(beneficiaryB);
  expect(vault.meTokenOwner).toBe(ownerB);
});

it('ignores a stale refetch callback from vault A after switching to vault B without leaving B stuck loading', async () => {
  const facetAddr = '0x9999999999999999999999999999999999999999';
  const vaultA = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const;
  const vaultB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const;
  const beneficiaryB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2222' as const;

  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'getMeTokenInfo') return { hubId: 0n, owner: mocks.wallet };
    if (functionName === 'facetAddress') return facetAddr;
    if (functionName === 'isStockPaused') return false;
    if (functionName === 'getMaxFeeToStockBps') return 2500;
    if (functionName === 'getMeTokenStockConfig') {
      return {
        enabled: true,
        allowKeeperExecution: false,
        mode: StockStrategyMode.RETIREMENT_VAULT,
        feeToStockBps: 1000,
        maxSlippageBps: 200,
        targetStockBps: 0,
        beneficiary: beneficiaryB,
        basketStocks: [],
        basketWeightsBps: [],
      };
    }
    if (functionName === 'getHybridIndexConfig') {
      return {
        targetStockBps: 0,
        driftThresholdBps: 500,
        rebalanceCooldown: 3600,
        lastRebalanceAt: 0n,
        trackedStocksSynced: true,
      };
    }
    if (functionName === 'getCumulativeDividendDonations') return 0n;
    return zeroAddress;
  });
  mocks.multicall.mockResolvedValue([]);

  // 1. Mount vault A and capture its refetch callback (as a post-tx continuation would)
  await act(async () => {
    root.render(<Harness address={vaultA} />);
  });
  const staleRefetchA = vault.refetch;

  // 2. Switch to vault B and wait for B to finish loading
  await act(async () => {
    root.render(<Harness address={vaultB} />);
  });
  expect(vault.loading).toBe(false);
  expect(vault.config?.beneficiary).toBe(beneficiaryB);

  // 3. Call vault A's stale refetch callback -> MUST NOT set loading=true or invalidate vault B!
  await act(async () => {
    await staleRefetchA();
  });
  expect(vault.loading).toBe(false);
  expect(vault.config?.beneficiary).toBe(beneficiaryB);
});
