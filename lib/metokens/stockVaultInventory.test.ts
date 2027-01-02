/** @vitest-environment jsdom */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpRequestError, RpcRequestError, keccak256, stringToHex } from 'viem';
import {
  clearStockVaultInventoryCache,
  getCachedVaultStockInventory,
  scanGlobalDiamondInventory,
  scanVaultStockInventory,
  STOCK_FACET_DEPLOY_BLOCK,
} from './stockVaultInventory';
import { createFileInventoryStore } from './stockVaultInventoryStore';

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

  it('persists discovered holdings and cursor in durable store across a full server restart', async () => {
    const tmpFile = path.join(
      os.tmpdir(),
      `stock-vault-inv-test-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );
    const durableStore = createFileInventoryStore(tmpFile);

    try {
      // 1. First server process discovers STOCK_A up to deploy + 50 and persists durably
      const firstClient = {
        getBlockNumber: vi.fn().mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 50n),
        getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
          event.name === 'StockConverted' ? [{ args: { stockOut: STOCK_A } }] : []
        ),
      };
      const firstRes = await scanVaultStockInventory(
        firstClient,
        METOKEN,
        durableStore
      );
      expect(firstRes.stocks).toEqual([STOCK_A]);
      expect(firstRes.lastScannedBlock).toBe(STOCK_FACET_DEPLOY_BLOCK + 50n);

      // 2. Simulate full server restart: wipe all in-memory + browser caches
      clearStockVaultInventoryCache();

      // 3. New cold instance starts with RPC failing -> still serves persisted STOCK_A and
      //    resumes from deploy + 51 (never restarts at deploy block!)
      const restartedClient = {
        getBlockNumber: vi.fn().mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 100n),
        getLogs: vi.fn().mockRejectedValue(new Error('503 service unavailable')),
      };
      const restartedRes = await scanVaultStockInventory(
        restartedClient,
        METOKEN,
        durableStore
      );
      expect(restartedRes.stocks).toEqual([STOCK_A]);
      expect(restartedRes.historyIncomplete).toBe(true);
      expect(restartedClient.getLogs).toHaveBeenCalledWith(
        expect.objectContaining({
          fromBlock: STOCK_FACET_DEPLOY_BLOCK + 51n,
        })
      );
    } finally {
      await fs.rm(tmpFile, { force: true });
    }
  });

  it('surfaces durable store persistence errors and retries unsaved inventory before reporting complete', async () => {
    const failingStore = {
      read: vi.fn().mockResolvedValue(null),
      mergeWrite: vi
        .fn()
        .mockRejectedValueOnce(new Error('permission denied for table'))
        .mockRejectedValueOnce(new Error('still failing'))
        .mockResolvedValueOnce({
          stocks: [STOCK_A],
          lastScannedBlock: STOCK_FACET_DEPLOY_BLOCK + 10n,
        }),
    };
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(STOCK_FACET_DEPLOY_BLOCK + 10n),
      getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
        event.name === 'StockConverted' ? [{ args: { stockOut: STOCK_A } }] : []
      ),
    };

    // Call 1: scan succeeds, durable write fails -> historyIncomplete MUST be true
    const res1 = await scanVaultStockInventory(client, METOKEN, failingStore);
    expect(failingStore.mergeWrite).toHaveBeenCalledTimes(1);
    expect(res1.stocks).toEqual([STOCK_A]);
    expect(res1.historyIncomplete).toBe(true);

    // Call 2 at SAME latestBlock: MUST retry durable mergeWrite and stay incomplete while write fails
    const res2 = await scanVaultStockInventory(client, METOKEN, failingStore);
    expect(failingStore.mergeWrite).toHaveBeenCalledTimes(2);
    expect(res2.historyIncomplete).toBe(true);

    // Call 3 at SAME latestBlock: durable mergeWrite succeeds -> NOW historyIncomplete becomes false
    const res3 = await scanVaultStockInventory(client, METOKEN, failingStore);
    expect(failingStore.mergeWrite).toHaveBeenCalledTimes(3);
    expect(res3.stocks).toEqual([STOCK_A]);
    expect(res3.historyIncomplete).toBe(false);
  });

  it('bounds per-vault durable checkpoints to Base finalized block so post-checkpoint reorgs never omit replacement holdings', async () => {
    const finalizedRun1 = STOCK_FACET_DEPLOY_BLOCK + 50n;
    const finalizedRun2 = STOCK_FACET_DEPLOY_BLOCK + 100n;
    const unfinalizedBlock = STOCK_FACET_DEPLOY_BLOCK + 60n;

    const durableRows = new Map<
      string,
      { stocks: Set<string>; lastScannedBlock: bigint }
    >();
    const store = {
      read: vi.fn(async (key: string) => {
        const row = durableRows.get(key.toLowerCase());
        return row
          ? {
              stocks: Array.from(row.stocks) as `0x${string}`[],
              lastScannedBlock: row.lastScannedBlock,
            }
          : null;
      }),
      mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
        const lower = key.toLowerCase();
        const prev = durableRows.get(lower);
        const mergedStocks = new Set<string>(prev?.stocks ?? []);
        for (const s of stocks) mergedStocks.add(s.toLowerCase());
        const nextBlock =
          prev !== undefined && prev.lastScannedBlock > block
            ? prev.lastScannedBlock
            : block;
        durableRows.set(lower, {
          stocks: mergedStocks,
          lastScannedBlock: nextBlock,
        });
        return {
          stocks: Array.from(mergedStocks) as `0x${string}`[],
          lastScannedBlock: nextBlock,
        };
      }),
    };

    // Run 1: latest=deploy+100, finalized=deploy+50. Unfinalized block deploy+60 has STOCK_A.
    // Scanner MUST checkpoint at finalized (deploy+50), NOT latest (deploy+100).
    let reorged = false;
    let currentFinalized = finalizedRun1;
    const client = {
      getBlock: vi.fn(async ({ blockTag }: { blockTag: string }) => {
        expect(blockTag).toBe('finalized');
        return { number: currentFinalized };
      }),
      getBlockNumber: vi.fn().mockResolvedValue(finalizedRun2),
      getLogs: vi.fn(
        async ({
          event,
          fromBlock,
          toBlock,
        }: {
          event: { name: string };
          fromBlock: bigint;
          toBlock: bigint;
        }) => {
          if (
            event.name === 'StockConverted' &&
            fromBlock <= unfinalizedBlock &&
            toBlock >= unfinalizedBlock
          ) {
            return [{ args: { stockOut: reorged ? STOCK_B : STOCK_A } }];
          }
          return [];
        }
      ),
    };

    const run1 = await scanVaultStockInventory(client, METOKEN, store);
    expect(run1.historyIncomplete).toBe(false);
    expect(run1.lastScannedBlock).toBe(finalizedRun1);
    expect(client.getBlockNumber).not.toHaveBeenCalled();

    // Post-checkpoint reorg replaces STOCK_A with STOCK_B at deploy+60, then block finalizes.
    reorged = true;
    currentFinalized = finalizedRun2;

    const run2 = await scanVaultStockInventory(client, METOKEN, store);
    expect(run2.historyIncomplete).toBe(false);
    expect(run2.lastScannedBlock).toBe(finalizedRun2);
    expect(run2.stocks.map((s) => s.toLowerCase())).toContain(
      STOCK_B.toLowerCase()
    );
  });
});

describe('scanGlobalDiamondInventory', () => {
  it('caps caller-requested 50k chunks to 8k inclusive and persists the global cursor', async () => {
    const VAULT_1 = '0x1111111111111111111111111111111111111111' as const;
    const VAULT_2 = '0x2222222222222222222222222222222222222222' as const;
    const targetHead = STOCK_FACET_DEPLOY_BLOCK + 120_000n;

    const writes: Array<{ key: string; stocks: string[]; block: bigint }> = [];
    const store = {
      read: vi.fn().mockResolvedValue(null),
      mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
        writes.push({ key: key.toLowerCase(), stocks, block });
        return { stocks: stocks as `0x${string}`[], lastScannedBlock: block };
      }),
    };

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
        if (
          event.name === 'StockConverted' &&
          fromBlock === STOCK_FACET_DEPLOY_BLOCK
        ) {
          return [{ args: { meToken: VAULT_1, stockOut: STOCK_A } }];
        }
        if (
          event.name === 'StockStrategyConfigured' &&
          fromBlock <= STOCK_FACET_DEPLOY_BLOCK + 50_000n &&
          toBlock >= STOCK_FACET_DEPLOY_BLOCK + 50_000n
        ) {
          return [{ args: { meToken: VAULT_2, basketStocks: [STOCK_B] } }];
        }
        return [];
      }
    );

    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(targetHead),
      getLogs,
    };

    const res = await scanGlobalDiamondInventory(client, store, {
      initialChunkSize: 50_000n,
      maxChunks: 20,
    });

    expect(res.historyIncomplete).toBe(false);
    expect(res.rpcRangeTooSmall).toBe(false);
    expect(res.lastScannedBlock).toBe(targetHead);
    expect(res.stocksByMeToken[VAULT_1.toLowerCase()]).toEqual([STOCK_A]);
    expect(res.stocksByMeToken[VAULT_2.toLowerCase()]).toEqual([STOCK_B]);
    // 120,001 blocks / 8,000 = 16 chunks * 3 events.
    expect(getLogs).toHaveBeenCalledTimes(48);
    for (const [{ fromBlock, toBlock }] of getLogs.mock.calls) {
      expect(toBlock - fromBlock + 1n).toBeLessThanOrEqual(8_000n);
    }
    // Every block is covered once per event and the global cursor is monotonic.
    const ranges = getLogs.mock.calls.filter(([args]) => args.event.name === 'StockConverted').map(([args]) => args);
    expect(ranges[0].fromBlock).toBe(STOCK_FACET_DEPLOY_BLOCK);
    ranges.slice(1).forEach((r, i) => expect(r.fromBlock).toBe(ranges[i].toBlock + 1n));
    expect(ranges[ranges.length - 1].toBlock).toBe(targetHead);
    expect(writes.filter(w => w.key === VAULT_1.toLowerCase()).length).toBe(1);
    expect(writes.filter(w => w.key === VAULT_2.toLowerCase()).length).toBe(1);
    const cursors = writes.filter(w => w.key === '__global_diamond_cursor__').map(w => w.block);
    expect(cursors[cursors.length - 1]).toBe(targetHead);
    cursors.slice(1).forEach((cursor, i) => expect(cursor).toBeGreaterThan(cursors[i]));
    expect(res.backlogBlocks).toBe(0n);
    expect(res.backlogGrowing).toBe(false);
    expect(res.fallingBehind).toBe(false);
  });

  it('flags rpcRangeTooSmall and fallingBehind when the RPC rejects ranges larger than 10 blocks', async () => {
    const targetHead = STOCK_FACET_DEPLOY_BLOCK + 1_000n;
    const store = {
      read: vi.fn().mockResolvedValue(null),
      mergeWrite: vi.fn(async (_key: string, stocks: string[], block: bigint) => ({
        stocks: stocks as `0x${string}`[],
        lastScannedBlock: block,
      })),
    };

    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(targetHead),
      getLogs: vi.fn(
        async ({
          fromBlock,
          toBlock,
        }: {
          fromBlock: bigint;
          toBlock: bigint;
        }) => {
          if (toBlock - fromBlock + 1n > 10n) {
            throw new Error(
              'Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range.'
            );
          }
          return [];
        }
      ),
    };

    const res = await scanGlobalDiamondInventory(client, store, {
      initialChunkSize: 100n,
      maxChunks: 2,
    });

    expect(res.rpcRangeTooSmall).toBe(true);
    expect(res.fallingBehind).toBe(true);
    expect(res.historyIncomplete).toBe(true);
    expect(res.lastScannedBlock).toBe(STOCK_FACET_DEPLOY_BLOCK + 19n);
  });

  it('detects a growing backlog on a 50-block RPC cap across runs even without hitting the 10-block floor', async () => {
    // Reproduces a provider capped at 50 blocks where each run scans 4,800 blocks
    // while Base advances 9,000 blocks -> backlog grows from 4,200 to 8,400 blocks.
    let savedCursor: bigint | null = null;
    const store = {
      read: vi.fn(async (key: string) =>
        key === '__global_diamond_cursor__' && savedCursor !== null
          ? { stocks: [] as `0x${string}`[], lastScannedBlock: savedCursor }
          : null
      ),
      mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
        if (key === '__global_diamond_cursor__') {
          savedCursor = block;
        }
        return { stocks: stocks as `0x${string}`[], lastScannedBlock: block };
      }),
    };

    const makeClient = (head: bigint) => ({
      getBlockNumber: vi.fn().mockResolvedValue(head),
      getLogs: vi.fn(
        async ({
          fromBlock,
          toBlock,
        }: {
          fromBlock: bigint;
          toBlock: bigint;
        }) => {
          if (toBlock - fromBlock + 1n > 50n) {
            throw new Error('block range too large: max 50 blocks');
          }
          return [];
        }
      ),
    });

    // Run 1: head is 9,000 blocks ahead; 96 chunks * 50 blocks = 4,800 blocks scanned -> 4,200 backlog
    const head1 = STOCK_FACET_DEPLOY_BLOCK + 8_999n;
    const run1 = await scanGlobalDiamondInventory(makeClient(head1), store, {
      initialChunkSize: 100n, // halves once to 50n
      maxChunks: 96,
    });
    expect(run1.rpcRangeTooSmall).toBe(false);
    expect(run1.blocksScanned).toBe(4_800n);
    expect(run1.backlogBlocks).toBe(4_200n);
    expect(run1.backlogGrowing).toBe(false);

    // Run 2: head advances 9,000 blocks; another 4,800 blocks scanned -> 8,400 backlog (> 4,200)
    const head2 = head1 + 9_000n;
    const run2 = await scanGlobalDiamondInventory(makeClient(head2), store, {
      initialChunkSize: 100n,
      maxChunks: 96,
      previousBacklogBlocks: run1.backlogBlocks,
    });
    expect(run2.rpcRangeTooSmall).toBe(false);
    expect(run2.blocksScanned).toBe(4_800n);
    expect(run2.backlogBlocks).toBe(8_400n);
    expect(run2.backlogGrowing).toBe(true);
    expect(run2.fallingBehind).toBe(true);
  });

  it('checkpoints each chunk within timeBudgetMs so slow writes cannot lose prior progress or exceed budget', async () => {
    const VAULT_1 = '0x1111111111111111111111111111111111111111' as const;
    const VAULT_2 = '0x2222222222222222222222222222222222222222' as const;
    const VAULT_3 = '0x3333333333333333333333333333333333333333' as const;
    const VAULT_4 = '0x4444444444444444444444444444444444444444' as const;

    let fakeNow = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      let savedCursor: bigint | null = null;
      const store = {
        read: vi.fn(async (key: string) =>
          key === '__global_diamond_cursor__' && savedCursor !== null
            ? { stocks: [] as `0x${string}`[], lastScannedBlock: savedCursor }
            : null
        ),
        mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
          // Each write batch consumes 40ms
          if (key !== '__global_diamond_cursor__') {
            fakeNow += 40;
          } else {
            savedCursor = block;
          }
          return { stocks: stocks as `0x${string}`[], lastScannedBlock: block };
        }),
      };

      const chunk1Start = STOCK_FACET_DEPLOY_BLOCK;
      const chunk1End = chunk1Start + 999n;
      const chunk2Start = chunk1End + 1n;
      const targetHead = chunk2Start + 999n;

      const scannedFromBlocks: bigint[] = [];
      const client = {
        getBlockNumber: vi.fn().mockResolvedValue(targetHead),
        getLogs: vi.fn(
          async ({
            event,
            fromBlock,
          }: {
            event: { name: string };
            fromBlock: bigint;
          }) => {
            if (event.name === 'StockConverted') {
              scannedFromBlocks.push(fromBlock);
              if (fromBlock === chunk1Start) {
                return [{ args: { meToken: VAULT_1, stockOut: STOCK_A } }];
              }
              if (fromBlock === chunk2Start) {
                // 3 vaults with writeBatchSize=1 -> 120ms total, exceeding remaining budget after first write
                return [
                  { args: { meToken: VAULT_2, stockOut: STOCK_A } },
                  { args: { meToken: VAULT_3, stockOut: STOCK_A } },
                  { args: { meToken: VAULT_4, stockOut: STOCK_A } },
                ];
              }
            }
            return [];
          }
        ),
      };

      // Run 1: budget=100ms.
      // Chunk 1 writes VAULT_1 (40ms) and checkpoints cursor at chunk1End.
      // Chunk 2 writes VAULT_2 (80ms) and VAULT_3 (120ms >= 100ms), stops BEFORE VAULT_4,
      // and does NOT advance cursor past chunk1End.
      const run1 = await scanGlobalDiamondInventory(client, store, {
        initialChunkSize: 1_000n,
        maxChunks: 10,
        timeBudgetMs: 100,
        writeBatchSize: 1,
      });

      expect(run1.historyIncomplete).toBe(true);
      expect(run1.lastScannedBlock).toBe(chunk1End);
      expect(savedCursor).toBe(chunk1End);
      expect(run1.stocksByMeToken[VAULT_1.toLowerCase()]).toEqual([STOCK_A]);
      // Stopped before writing VAULT_4
      const writtenKeys = store.mergeWrite.mock.calls.map((c) =>
        String(c[0]).toLowerCase()
      );
      expect(writtenKeys).not.toContain(VAULT_4.toLowerCase());

      // Run 2: resumes directly at chunk2Start (never re-scans chunk1Start) and finishes
      fakeNow = 10_000;
      scannedFromBlocks.length = 0;
      const run2 = await scanGlobalDiamondInventory(client, store, {
        initialChunkSize: 1_000n,
        maxChunks: 10,
        timeBudgetMs: 500,
        writeBatchSize: 2,
      });

      expect(scannedFromBlocks).toEqual([chunk2Start]);
      expect(run2.historyIncomplete).toBe(false);
      expect(run2.lastScannedBlock).toBe(targetHead);
      expect(savedCursor).toBe(targetHead);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('resumes within a single oversized chunk at vault 21 instead of rewriting vaults 1..20', async () => {
    const chunkVaults = Array.from({ length: 25 }, (_, i) => {
      const hex = (i + 1).toString(16).padStart(40, '0');
      return `0x${hex}` as `0x${string}`;
    });

    let fakeNow = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      const durableRows = new Map<
        string,
        { stocks: Set<string>; lastScannedBlock: bigint }
      >();
      const vaultWritesPerRun: string[][] = [[], []];
      let currentRun = 0;

      const store = {
        read: vi.fn(async (key: string) => {
          const row = durableRows.get(key.toLowerCase());
          return row
            ? {
                stocks: Array.from(row.stocks) as `0x${string}`[],
                lastScannedBlock: row.lastScannedBlock,
              }
            : null;
        }),
        mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
          const lower = key.toLowerCase();
          const prev = durableRows.get(lower);
          const mergedStocks = new Set<string>(prev?.stocks ?? []);
          for (const s of stocks) mergedStocks.add(s.toLowerCase());
          const nextBlock =
            prev !== undefined && prev.lastScannedBlock > block
              ? prev.lastScannedBlock
              : block;
          durableRows.set(lower, {
            stocks: mergedStocks,
            lastScannedBlock: nextBlock,
          });
          if (
            lower !== '__global_diamond_cursor__' &&
            lower !== '__global_chunk_resume__'
          ) {
            vaultWritesPerRun[currentRun].push(lower);
            // 5ms per vault write -> 10-vault batch = 50ms
            fakeNow += 5;
          }
          return {
            stocks: Array.from(mergedStocks) as `0x${string}`[],
            lastScannedBlock: nextBlock,
          };
        }),
      };

      const targetHead = STOCK_FACET_DEPLOY_BLOCK + 999n;
      const client = {
        getBlockNumber: vi.fn().mockResolvedValue(targetHead),
        getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
          event.name === 'StockConverted'
            ? chunkVaults.map((meToken) => ({
                args: { meToken, stockOut: STOCK_A },
              }))
            : []
        ),
      };

      // Run 1: budget=100ms, writeBatchSize=10 -> writes vaults 1..20 (2 batches = 100ms),
      // checkpoints __global_chunk_resume__, stops before vault 21.
      currentRun = 0;
      const run1 = await scanGlobalDiamondInventory(client, store, {
        initialChunkSize: 1_000n,
        maxChunks: 5,
        timeBudgetMs: 100,
        writeBatchSize: 10,
      });
      expect(run1.historyIncomplete).toBe(true);
      expect(vaultWritesPerRun[0]).toEqual(chunkVaults.slice(0, 20));
      expect(durableRows.get('__global_diamond_cursor__')).toBeUndefined();

      // Run 2: same chunk, even if latestBlock advanced by 500 blocks, pins chunkEnd
      // and resumes directly at vault 21..25 without rewriting vaults 1..20!
      currentRun = 1;
      fakeNow = 10_000;
      client.getBlockNumber.mockResolvedValue(targetHead + 500n);
      const run2 = await scanGlobalDiamondInventory(client, store, {
        initialChunkSize: 1_000n,
        maxChunks: 1,
        timeBudgetMs: 100,
        writeBatchSize: 10,
      });
      expect(vaultWritesPerRun[1]).toEqual(chunkVaults.slice(20, 25));
      expect(run2.lastScannedBlock).toBe(targetHead);
      expect(
        durableRows.get('__global_diamond_cursor__')?.lastScannedBlock
      ).toBe(targetHead);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not omit vaults when RPC range limit shrinks from 100 to 50 blocks after a mid-chunk checkpoint', async () => {
    // Reproduces switching from a 100-block to a 50-block RPC limit after Run 1
    // saved a mid-chunk resume marker on [deploy, deploy+99]:
    // - [deploy, deploy+49] has vaults 1..2
    // - [deploy+50, deploy+99] has vault 3 (must NOT be skipped when cursor reaches deploy+50!)
    const V1 = '0x0000000000000000000000000000000000000001' as const;
    const V2 = '0x0000000000000000000000000000000000000002' as const;
    const V3 = '0x0000000000000000000000000000000000000003' as const;

    const rangeStart = STOCK_FACET_DEPLOY_BLOCK;
    const midpoint = rangeStart + 50n;
    const rangeEnd = rangeStart + 99n;

    let fakeNow = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      const durableRows = new Map<
        string,
        { stocks: Set<string>; lastScannedBlock: bigint }
      >();

      const store = {
        read: vi.fn(async (key: string) => {
          const row = durableRows.get(key.toLowerCase());
          return row
            ? {
                stocks: Array.from(row.stocks) as `0x${string}`[],
                lastScannedBlock: row.lastScannedBlock,
              }
            : null;
        }),
        mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
          const lower = key.toLowerCase();
          const prev = durableRows.get(lower);
          const mergedStocks = new Set<string>(prev?.stocks ?? []);
          for (const s of stocks) mergedStocks.add(s.toLowerCase());
          const nextBlock =
            prev !== undefined && prev.lastScannedBlock > block
              ? prev.lastScannedBlock
              : block;
          durableRows.set(lower, {
            stocks: mergedStocks,
            lastScannedBlock: nextBlock,
          });
          if (
            lower !== '__global_diamond_cursor__' &&
            lower !== '__global_chunk_resume__'
          ) {
            fakeNow += 60;
          }
          return {
            stocks: Array.from(mergedStocks) as `0x${string}`[],
            lastScannedBlock: nextBlock,
          };
        }),
      };

      const makeClient = (maxRange: bigint) => ({
        getBlockNumber: vi.fn().mockResolvedValue(rangeEnd),
        getLogs: vi.fn(
          async ({
            event,
            fromBlock,
            toBlock,
          }: {
            event: { name: string };
            fromBlock: bigint;
            toBlock: bigint;
          }) => {
            if (toBlock - fromBlock + 1n > maxRange) {
              throw new Error(`block range too large: max ${maxRange}`);
            }
            if (event.name !== 'StockConverted') return [];
            const logs: Array<{ args: { meToken: `0x${string}`; stockOut: `0x${string}` } }> = [];
            // V1 & V2 occurred in [rangeStart, midpoint - 1]
            if (fromBlock < midpoint) {
              logs.push(
                { args: { meToken: V1, stockOut: STOCK_A } },
                { args: { meToken: V2, stockOut: STOCK_A } }
              );
            }
            // V3 occurred in [midpoint, rangeEnd]
            if (toBlock >= midpoint) {
              logs.push({ args: { meToken: V3, stockOut: STOCK_B } });
            }
            return logs;
          }
        ),
      });

      // Run 1 (100-block RPC): writes V1 (60ms) + V2 (120ms >= 100ms), saves marker
      // `${rangeStart}:${rangeEnd}:2`, stops before V3.
      const run1 = await scanGlobalDiamondInventory(makeClient(100n), store, {
        initialChunkSize: 100n,
        maxChunks: 5,
        timeBudgetMs: 100,
        writeBatchSize: 1,
      });
      expect(run1.historyIncomplete).toBe(true);
      expect(durableRows.has(V3)).toBe(false);

      // Run 2 (50-block RPC): shrinks [rangeStart, rangeEnd] -> [rangeStart, midpoint-1],
      // finishes that sub-chunk, and checkpoints cursor at midpoint-1.
      fakeNow = 10_000;
      const run2 = await scanGlobalDiamondInventory(makeClient(50n), store, {
        initialChunkSize: 100n,
        maxChunks: 1,
        timeBudgetMs: 500,
        writeBatchSize: 2,
      });
      expect(run2.lastScannedBlock).toBe(midpoint - 1n);

      // Run 3 (50-block RPC): starts at cursor=midpoint. The old marker bound to
      // start=rangeStart MUST NOT apply to [midpoint, rangeEnd], so V3 MUST be persisted!
      fakeNow = 20_000;
      const run3 = await scanGlobalDiamondInventory(makeClient(50n), store, {
        initialChunkSize: 100n,
        maxChunks: 5,
        timeBudgetMs: 500,
        writeBatchSize: 2,
      });
      expect(run3.historyIncomplete).toBe(false);
      expect(run3.lastScannedBlock).toBe(rangeEnd);
      expect(Array.from(durableRows.get(V3)?.stocks ?? [])).toEqual([
        STOCK_B.toLowerCase(),
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('replays a legacy oversized resume marker in bounded chunks without losing persisted or later holdings', async () => {
    const vaultA = '0x0000000000000000000000000000000000000001' as const;
    const vaultB = '0x0000000000000000000000000000000000000002' as const;
    const start = STOCK_FACET_DEPLOY_BLOCK;
    const end = start + 49_999n;
    const oldHash = keccak256(stringToHex(`${vaultA}=${STOCK_A}|${vaultB}=${STOCK_B}`));
    const tmpFile = path.join(os.tmpdir(), `stock-vault-legacy-marker-${Date.now()}-${Math.random()}.json`);
    const store = createFileInventoryStore(tmpFile);
    try {
      // Before rollout, vaultA was written for the first legacy 50k range,
      // but vaultB was not. The global cursor was never advanced.
      await store.mergeWrite(vaultA, [STOCK_A], end);
      await store.mergeWrite('__global_chunk_resume__' as `0x${string}`, [
        `${start}:${end}:${oldHash}:1` as `0x${string}`,
      ], end);
      const getLogs = vi.fn(async ({ event, fromBlock, toBlock }: {
        event: { name: string }; fromBlock: bigint; toBlock: bigint;
      }) => {
        expect(toBlock - fromBlock + 1n).toBeLessThanOrEqual(8_000n);
        if (event.name !== 'StockConverted') return [];
        return [
          { block: start + 100n, args: { meToken: vaultA, stockOut: STOCK_A } },
          { block: end, args: { meToken: vaultB, stockOut: STOCK_B } },
        ].filter(log => log.block >= fromBlock && log.block <= toBlock);
      });
      const client = { getBlockNumber: vi.fn().mockResolvedValue(end), getLogs };
      const run1 = await scanGlobalDiamondInventory(client, store, { initialChunkSize: 50_000n, maxChunks: 1 });
      expect(run1.historyIncomplete).toBe(true);
      expect(run1.lastScannedBlock).toBe(start + 7_999n);
      expect(await store.read(vaultA)).toEqual({ stocks: [STOCK_A], lastScannedBlock: end });
      expect(await store.read(vaultB)).toBeNull();
      // Resume after restart, with the old marker still in the durable store.
      const restartedStore = createFileInventoryStore(tmpFile);
      const run2 = await scanGlobalDiamondInventory(client, restartedStore, { initialChunkSize: 50_000n, maxChunks: 10 });
      expect(run2.historyIncomplete).toBe(false);
      expect(run2.lastScannedBlock).toBe(end);
      expect(await restartedStore.read(vaultA)).toEqual({ stocks: [STOCK_A], lastScannedBlock: end });
      expect(await restartedStore.read(vaultB)).toEqual({ stocks: [STOCK_B], lastScannedBlock: end });
    } finally {
      await fs.rm(tmpFile, { force: true });
    }
  });

  it('does not reuse a resume count if the event set for the same block range changes (e.g. reorg)', async () => {
    const V_NEW = '0x0000000000000000000000000000000000000001' as const;
    const V2 = '0x0000000000000000000000000000000000000002' as const;
    const V3 = '0x0000000000000000000000000000000000000003' as const;
    const V4 = '0x0000000000000000000000000000000000000004' as const;

    const rangeEnd = STOCK_FACET_DEPLOY_BLOCK + 99n;
    let fakeNow = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      const durableRows = new Map<
        string,
        { stocks: Set<string>; lastScannedBlock: bigint }
      >();

      const store = {
        read: vi.fn(async (key: string) => {
          const row = durableRows.get(key.toLowerCase());
          return row
            ? {
                stocks: Array.from(row.stocks) as `0x${string}`[],
                lastScannedBlock: row.lastScannedBlock,
              }
            : null;
        }),
        mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
          const lower = key.toLowerCase();
          const prev = durableRows.get(lower);
          const mergedStocks = new Set<string>(prev?.stocks ?? []);
          for (const s of stocks) mergedStocks.add(s.toLowerCase());
          const nextBlock =
            prev !== undefined && prev.lastScannedBlock > block
              ? prev.lastScannedBlock
              : block;
          durableRows.set(lower, {
            stocks: mergedStocks,
            lastScannedBlock: nextBlock,
          });
          if (
            lower !== '__global_diamond_cursor__' &&
            lower !== '__global_chunk_resume__'
          ) {
            fakeNow += 60;
          }
          return {
            stocks: Array.from(mergedStocks) as `0x${string}`[],
            lastScannedBlock: nextBlock,
          };
        }),
      };

      // Run 1: sees [V2, V3, V4], writes V2 + V3 (count=2), stops on budget before V4.
      const run1Client = {
        getBlockNumber: vi.fn().mockResolvedValue(rangeEnd),
        getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
          event.name === 'StockConverted'
            ? [
                { args: { meToken: V2, stockOut: STOCK_A } },
                { args: { meToken: V3, stockOut: STOCK_A } },
                { args: { meToken: V4, stockOut: STOCK_A } },
              ]
            : []
        ),
      };

      const run1 = await scanGlobalDiamondInventory(run1Client, store, {
        initialChunkSize: 100n,
        maxChunks: 5,
        timeBudgetMs: 100,
        writeBatchSize: 1,
      });
      expect(run1.historyIncomplete).toBe(true);
      expect(durableRows.has(V_NEW)).toBe(false);

      // Run 2: same [deploy, deploy+99] range now includes V_NEW (which sorts at index 0,
      // BEFORE the old resume count=2!) after an unsafe-head reorg.
      // Because eventSetHash mismatches, the scanner MUST NOT skip index 0 and MUST persist V_NEW!
      fakeNow = 10_000;
      const run2Client = {
        getBlockNumber: vi.fn().mockResolvedValue(rangeEnd),
        getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
          event.name === 'StockConverted'
            ? [
                { args: { meToken: V_NEW, stockOut: STOCK_B } },
                { args: { meToken: V2, stockOut: STOCK_A } },
                { args: { meToken: V3, stockOut: STOCK_A } },
                { args: { meToken: V4, stockOut: STOCK_A } },
              ]
            : []
        ),
      };

      const run2 = await scanGlobalDiamondInventory(run2Client, store, {
        initialChunkSize: 100n,
        maxChunks: 5,
        timeBudgetMs: 500,
        writeBatchSize: 4,
      });
      expect(run2.historyIncomplete).toBe(false);
      expect(run2.lastScannedBlock).toBe(rangeEnd);
      expect(Array.from(durableRows.get(V_NEW)?.stocks ?? [])).toEqual([
        STOCK_B.toLowerCase(),
      ]);
      expect(Array.from(durableRows.get(V4)?.stocks ?? [])).toEqual([
        STOCK_A.toLowerCase(),
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('marks headReadFailed and leaves backlogBlocks undefined when getBlockNumber fails', async () => {
    const store = {
      read: vi.fn(async (key: string) =>
        key === '__global_diamond_cursor__'
          ? { stocks: [] as `0x${string}`[], lastScannedBlock: 66_266_302n }
          : null
      ),
      mergeWrite: vi.fn(),
    };
    const client = {
      getBlockNumber: vi.fn().mockRejectedValue(new Error('RPC 503 outage')),
      getLogs: vi.fn(),
    };

    const res = await scanGlobalDiamondInventory(client, store, {
      previousBacklogBlocks: 8_400n,
    });

    expect(res.headReadFailed).toBe(true);
    expect(res.backlogBlocks).toBeUndefined();
    expect(res.fallingBehind).toBe(false);
    expect(res.historyIncomplete).toBe(true);
    expect(res.lastScannedBlock).toBe(66_266_302n);
    expect(store.mergeWrite).not.toHaveBeenCalled();
  });

  it('bounds global checkpoints to Base finalized block so a post-checkpoint reorg never omits a replacement vault', async () => {
    const VAULT_OLD = '0x1111111111111111111111111111111111111111' as const;
    const VAULT_REPLACEMENT =
      '0x2222222222222222222222222222222222222222' as const;

    const finalizedRun1 = STOCK_FACET_DEPLOY_BLOCK + 50n;
    const finalizedRun2 = STOCK_FACET_DEPLOY_BLOCK + 100n;
    const reorgBlock = STOCK_FACET_DEPLOY_BLOCK + 60n;

    const durableRows = new Map<
      string,
      { stocks: Set<string>; lastScannedBlock: bigint }
    >();
    const store = {
      read: vi.fn(async (key: string) => {
        const row = durableRows.get(key.toLowerCase());
        return row
          ? {
              stocks: Array.from(row.stocks) as `0x${string}`[],
              lastScannedBlock: row.lastScannedBlock,
            }
          : null;
      }),
      mergeWrite: vi.fn(async (key: string, stocks: string[], block: bigint) => {
        const lower = key.toLowerCase();
        const prev = durableRows.get(lower);
        const mergedStocks = new Set<string>(prev?.stocks ?? []);
        for (const s of stocks) mergedStocks.add(s.toLowerCase());
        const nextBlock =
          prev !== undefined && prev.lastScannedBlock > block
            ? prev.lastScannedBlock
            : block;
        durableRows.set(lower, {
          stocks: mergedStocks,
          lastScannedBlock: nextBlock,
        });
        return {
          stocks: Array.from(mergedStocks) as `0x${string}`[],
          lastScannedBlock: nextBlock,
        };
      }),
    };

    let reorged = false;
    let currentFinalized = finalizedRun1;
    const client = {
      getBlock: vi.fn(async ({ blockTag }: { blockTag: string }) => {
        expect(blockTag).toBe('finalized');
        return { number: currentFinalized };
      }),
      // latest head is ahead of finalized — scanner MUST NOT checkpoint up to latest
      getBlockNumber: vi.fn().mockResolvedValue(finalizedRun2),
      getLogs: vi.fn(
        async ({
          event,
          fromBlock,
          toBlock,
        }: {
          event: { name: string };
          fromBlock: bigint;
          toBlock: bigint;
        }) => {
          if (
            event.name === 'StockConverted' &&
            fromBlock <= reorgBlock &&
            toBlock >= reorgBlock
          ) {
            return [
              {
                args: {
                  meToken: reorged ? VAULT_REPLACEMENT : VAULT_OLD,
                  stockOut: reorged ? STOCK_B : STOCK_A,
                },
              },
            ];
          }
          return [];
        }
      ),
    };

    // Run 1: checkpoints at finalizedRun1 (deploy+50), NOT latest (deploy+100)
    const run1 = await scanGlobalDiamondInventory(client, store, {
      initialChunkSize: 1_000n,
      maxChunks: 5,
    });
    expect(run1.historyIncomplete).toBe(false);
    expect(run1.lastScannedBlock).toBe(finalizedRun1);
    expect(
      durableRows.get('__global_diamond_cursor__')?.lastScannedBlock
    ).toBe(finalizedRun1);
    expect(client.getBlockNumber).not.toHaveBeenCalled();

    // Reorg replaces VAULT_OLD with VAULT_REPLACEMENT at deploy+60, then deploy+100 finalizes
    reorged = true;
    currentFinalized = finalizedRun2;

    // Run 2: scans deploy+51..deploy+100 and persists VAULT_REPLACEMENT
    const run2 = await scanGlobalDiamondInventory(client, store, {
      initialChunkSize: 1_000n,
      maxChunks: 5,
    });
    expect(run2.historyIncomplete).toBe(false);
    expect(run2.lastScannedBlock).toBe(finalizedRun2);
    expect(
      Array.from(durableRows.get(VAULT_REPLACEMENT)?.stocks ?? [])
    ).toEqual([STOCK_B.toLowerCase()]);
  });
});

describe('createFileInventoryStore concurrency', () => {
  it('serializes 10 concurrent mergeWrite calls across store instances without losing vaults', async () => {
    const tmpDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crtv3-inv-concurrent-')
    );
    const filePath = path.join(tmpDir, 'inventory.json');

    try {
      const vaults = Array.from({ length: 10 }, (_, i) => {
        const hex = (i + 1).toString(16).padStart(40, '0');
        return `0x${hex}` as `0x${string}`;
      });

      // Use separate store instances pointing to the same file to verify cross-instance serialization
      await Promise.all(
        vaults.map((v, idx) =>
          createFileInventoryStore(filePath).mergeWrite(
            v,
            [STOCK_A],
            STOCK_FACET_DEPLOY_BLOCK + BigInt(idx + 1)
          )
        )
      );

      const reader = createFileInventoryStore(filePath);
      for (let i = 0; i < vaults.length; i++) {
        const entry = await reader.read(vaults[i]);
        expect(entry).not.toBeNull();
        expect(entry?.stocks).toEqual([STOCK_A]);
        expect(entry?.lastScannedBlock).toBe(
          STOCK_FACET_DEPLOY_BLOCK + BigInt(i + 1)
        );
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not emit an unhandledRejection when a queued file-store operation fails and recovers on subsequent writes', async () => {
    const tmpDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crtv3-inv-rejection-')
    );
    const filePath = path.join(tmpDir, 'inventory.json');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      await fs.writeFile(filePath, '{corrupt-json', 'utf8');
      const store = createFileInventoryStore(filePath);

      await expect(
        store.mergeWrite(METOKEN, [STOCK_A], STOCK_FACET_DEPLOY_BLOCK + 1n)
      ).rejects.toThrow();

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toHaveLength(0);

      await fs.unlink(filePath);
      const recovered = await store.mergeWrite(
        METOKEN,
        [STOCK_A],
        STOCK_FACET_DEPLOY_BLOCK + 2n
      );
      expect(recovered.stocks).toEqual([STOCK_A]);
      expect(recovered.lastScannedBlock).toBe(STOCK_FACET_DEPLOY_BLOCK + 2n);

      const persisted = await store.read(METOKEN);
      expect(persisted).toEqual(recovered);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('sanitized lastRpcError propagation', () => {
  beforeEach(() => {
    clearStockVaultInventoryCache();
  });

  it('populates sanitized lastRpcError on scanGlobalDiamondInventory head-read and log-read failures without raw messages or URLs', async () => {
    const store = {
      read: vi.fn().mockResolvedValue(null),
      mergeWrite: vi.fn(),
    };

    const headErr = new HttpRequestError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      body: { method: 'eth_getBlockByNumber' },
      status: 403,
      details: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32600, message: 'Unspecified origin not on whitelist.' },
      }),
    });

    const headFailClient = {
      getBlock: vi.fn().mockRejectedValue(headErr),
      getLogs: vi.fn(),
    };
    const headRes = await scanGlobalDiamondInventory(headFailClient, store);
    expect(headRes.headReadFailed).toBe(true);
    expect(headRes.lastRpcError).toEqual({
      method: 'eth_getBlockByNumber',
      httpStatus: 403,
      rpcCode: -32600,
    });
    expect(JSON.stringify(headRes.lastRpcError)).not.toContain('SUPER_SECRET_KEY');
    expect(JSON.stringify(headRes.lastRpcError)).not.toContain('Unspecified origin');

    const blockNumberFailClient = {
      getBlockNumber: vi.fn().mockRejectedValue(
        Object.assign(new Error('https://secret.rpc/SECRET_KEY 503'), {
          status: 503,
        })
      ),
      getLogs: vi.fn(),
    };
    const bnRes = await scanGlobalDiamondInventory(blockNumberFailClient, store);
    expect(bnRes.headReadFailed).toBe(true);
    expect(bnRes.lastRpcError).toEqual({
      method: 'eth_blockNumber',
      httpStatus: 503,
    });

    const logsErr = new RpcRequestError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      body: { method: 'eth_getLogs' },
      error: { code: -32000, message: 'upstream rate limit secret message' },
    });
    const logsFailClient = {
      getBlock: vi.fn().mockResolvedValue({
        number: STOCK_FACET_DEPLOY_BLOCK + 10n,
      }),
      getLogs: vi.fn().mockRejectedValue(logsErr),
    };
    const logsRes = await scanGlobalDiamondInventory(logsFailClient, store);
    expect(logsRes.headReadFailed).toBe(false);
    expect(logsRes.historyIncomplete).toBe(true);
    expect(logsRes.lastRpcError).toEqual({
      method: 'eth_getLogs',
      rpcCode: -32000,
    });
    expect(JSON.stringify(logsRes.lastRpcError)).not.toContain('SUPER_SECRET_KEY');
    expect(JSON.stringify(logsRes.lastRpcError)).not.toContain('upstream rate limit');
  });

  it('populates sanitized lastRpcError on scanVaultStockInventory head-read and log-read failures', async () => {
    const headFailClient = {
      getBlock: vi.fn().mockRejectedValue(
        new HttpRequestError({
          url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
          status: 403,
          details: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32600, message: 'Forbidden secret' },
          }),
        })
      ),
      getLogs: vi.fn(),
    };

    const headRes = await scanVaultStockInventory(headFailClient, METOKEN);
    expect(headRes.historyIncomplete).toBe(true);
    expect(headRes.lastRpcError).toEqual({
      method: 'eth_getBlockByNumber',
      httpStatus: 403,
      rpcCode: -32600,
    });

    clearStockVaultInventoryCache();
    const logsFailClient = {
      getBlock: vi.fn().mockResolvedValue({
        number: STOCK_FACET_DEPLOY_BLOCK + 10n,
      }),
      getLogs: vi.fn().mockRejectedValue(
        new HttpRequestError({
          url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
          status: 429,
          details: 'Rate limit exceeded for secret endpoint',
        })
      ),
    };

    const logsRes = await scanVaultStockInventory(logsFailClient, METOKEN);
    expect(logsRes.historyIncomplete).toBe(true);
    expect(logsRes.lastRpcError).toEqual({
      method: 'eth_getLogs',
      httpStatus: 429,
    });
    expect(JSON.stringify(logsRes.lastRpcError)).not.toContain('SUPER_SECRET_KEY');
    expect(JSON.stringify(logsRes.lastRpcError)).not.toContain('Rate limit exceeded');
  });
});
