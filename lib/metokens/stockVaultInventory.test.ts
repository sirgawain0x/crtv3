/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearStockVaultInventoryCache,
  getCachedVaultStockInventory,
  scanVaultStockInventory,
  STOCK_FACET_DEPLOY_BLOCK,
} from './stockVaultInventory';

const METOKEN = '0x2222222222222222222222222222222222222222' as const;
const STOCK_A = '0xb20000000000000000000000000000000000aaaa' as const;
const STOCK_B = '0xb20000000000000000000000000000000000bbbb' as const;

describe('scanVaultStockInventory', () => {
  beforeEach(() => {
    clearStockVaultInventoryCache();
  });

  it('shares a single in-flight scan per vault and never erases newer inventory on overlap or RPC failure', async () => {
    let releaseLogs!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLogs = resolve;
    });

    const getLogs = vi.fn(async ({ event }: { event: { name: string } }) => {
      await gate;
      if (event.name === 'StockConverted') {
        return [{ args: { stockOut: STOCK_A } }];
      }
      return [];
    });

    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 100n),
      getLogs,
    };

    const p1 = scanVaultStockInventory(client, METOKEN);
    const p2 = scanVaultStockInventory(client, METOKEN);
    expect(p1).toBe(p2);

    releaseLogs();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.stocks).toEqual([STOCK_A]);
    expect(r2.stocks).toEqual([STOCK_A]);
    expect(getLogs).toHaveBeenCalledTimes(3); // Only 1 scan (3 events), not 2

    // Subsequent scan discovers STOCK_B, then a third scan fails with 429 -> both STOCK_A & STOCK_B preserved
    client.getBlockNumber.mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 200n);
    client.getLogs.mockImplementation(async ({ event }: { event: { name: string } }) => {
      if (event.name === 'HybridIndexRebalanced') {
        return [{ args: { stock: STOCK_B } }];
      }
      return [];
    });
    const r3 = await scanVaultStockInventory(client, METOKEN);
    expect(r3.stocks).toEqual([STOCK_A, STOCK_B]);
    expect(r3.historyIncomplete).toBe(false);

    client.getBlockNumber.mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 300n);
    client.getLogs.mockClear();
    client.getLogs.mockRejectedValue(new Error('429 rate limit exceeded'));
    const r4 = await scanVaultStockInventory(client, METOKEN);
    expect(r4.historyIncomplete).toBe(true);
    expect(r4.stocks).toEqual([STOCK_A, STOCK_B]);
    expect(getCachedVaultStockInventory(METOKEN)).toEqual([STOCK_A, STOCK_B]);
    // 429 rate limit must stop immediately (1 attempt = 3 parallel event calls) without halving/retrying
    expect(client.getLogs).toHaveBeenCalledTimes(3);
  });

  it('adaptively halves chunk size after a 10-block range rejection and makes forward progress', async () => {
    const getLogs = vi.fn(
      async ({
        event,
        fromBlock,
        toBlock,
      }: {
        event: { name: string };
        fromBlock: bigint;
        toBlock: bigint;
      }) => {
        if (toBlock - fromBlock + 1n > 10n) {
          throw new Error('eth_getLogs is limited to a 10 block range');
        }
        if (
          event.name === 'StockConverted' &&
          fromBlock <= STOCK_FACET_DEPLOY_BLOCK + 5n &&
          toBlock >= STOCK_FACET_DEPLOY_BLOCK + 5n
        ) {
          return [{ args: { stockOut: STOCK_A } }];
        }
        return [];
      }
    );

    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 25n),
      getLogs,
    };

    const res = await scanVaultStockInventory(client, METOKEN);
    expect(res.historyIncomplete).toBe(false);
    expect(res.stocks).toEqual([STOCK_A]);
    expect(getCachedVaultStockInventory(METOKEN)).toEqual([STOCK_A]);
  });
});
