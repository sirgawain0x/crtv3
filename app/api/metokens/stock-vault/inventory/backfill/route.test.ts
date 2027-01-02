import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverLogger } from '@/lib/utils/logger';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  scanGlobalDiamondInventory: vi.fn(),
  scanVaultStockInventory: vi.fn(),
  createServiceClient: vi.fn(),
  getDefaultDurableInventoryStore: vi.fn(),
}));

vi.mock('@/lib/metokens/stockVaultInventory', () => ({
  scanGlobalDiamondInventory: mocks.scanGlobalDiamondInventory,
  scanVaultStockInventory: mocks.scanVaultStockInventory,
}));

vi.mock('@/lib/metokens/stockVaultInventoryStore', () => ({
  getDefaultDurableInventoryStore: mocks.getDefaultDurableInventoryStore,
}));

vi.mock('@/lib/sdk/supabase/service', () => ({
  createServiceClient: mocks.createServiceClient,
}));

const VAULTS = [
  '0x1111111111111111111111111111111111111111',
  '0x2222222222222222222222222222222222222222',
  '0x3333333333333333333333333333333333333333',
  '0x4444444444444444444444444444444444444444',
  '0x5555555555555555555555555555555555555555',
] as const;
const STOCK_A = '0xb2000000000000000000002D0BA3164cc74f58B7';

function createPaginatedSupabaseMock(
  allAddresses: readonly string[],
  initialRows: Record<string, number> = {}
) {
  const metadataRows = new Map<string, number>(Object.entries(initialRows));
  const rangeCalls: Array<[number, number]> = [];

  const client = {
    from: (table: string) => {
      if (table === 'metokens') {
        return {
          select: () => ({
            order: () => ({
              range: async (from: number, to: number) => {
                rangeCalls.push([from, to]);
                return {
                  data: allAddresses
                    .slice(from, to + 1)
                    .map((address) => ({ address })),
                  error: null,
                };
              },
            }),
          }),
        };
      }
      if (table === 'metoken_stock_vault_inventory') {
        return {
          select: () => ({
            eq: (_col: string, key: string) => ({
              maybeSingle: async () => {
                const value = metadataRows.get(key);
                return {
                  data:
                    value !== undefined ? { last_scanned_block: value } : null,
                  error: null,
                };
              },
            }),
          }),
          upsert: async (payload: {
            me_token_address: string;
            last_scanned_block: number;
          }) => {
            metadataRows.set(
              payload.me_token_address,
              payload.last_scanned_block
            );
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  return {
    client,
    rangeCalls,
    getSavedOffset: () => metadataRows.get('__backfill_vault_offset__') ?? null,
    getSavedBacklog: () =>
      metadataRows.get('__global_diamond_backlog__') ?? null,
  };
}

describe('GET /api/metokens/stock-vault/inventory/backfill', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
    mocks.getDefaultDurableInventoryStore.mockReturnValue({
      read: vi.fn(),
      mergeWrite: vi.fn(
        async (_meToken: string, stocks: string[], block: bigint) => ({
          stocks,
          lastScannedBlock: block,
        })
      ),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('rejects requests without a valid CRON_SECRET bearer token', async () => {
    const res = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill'
      )
    );
    expect(res.status).toBe(401);
    expect(mocks.scanGlobalDiamondInventory).not.toHaveBeenCalled();
    expect(mocks.scanVaultStockInventory).not.toHaveBeenCalled();
  });

  it('runs a global Diamond scan and paginates all vaults across multiple range() pages', async () => {
    const supa = createPaginatedSupabaseMock(VAULTS);
    mocks.createServiceClient.mockReturnValue(supa.client);

    mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
      stocksByMeToken: {
        [VAULTS[0].toLowerCase()]: [STOCK_A],
      },
      lastScannedBlock: 67_000_000n,
      blocksScanned: 100_000n,
      backlogBlocks: 0n,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: false,
      historyIncomplete: false,
      rpcRangeTooSmall: false,
    });

    const res = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill?pageSize=2',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.globalLastScannedBlock).toBe('67000000');
    expect(body.backlogBlocks).toBe('0');
    expect(body.fallingBehind).toBe(false);
    expect(body.rpcRangeTooSmall).toBe(false);
    expect(body.totalVaults).toBe(5);
    expect(body.completedVaults).toBe(5);
    expect(body.incompleteVaults).toBe(0);
    expect(body.hasMoreVaults).toBe(false);
    expect(body.nextOffset).toBe(0);

    expect(supa.rangeCalls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
    expect(supa.getSavedOffset()).toBe(0);
    expect(supa.getSavedBacklog()).toBe(0);
    expect(mocks.scanGlobalDiamondInventory).toHaveBeenCalledTimes(1);
    expect(mocks.scanGlobalDiamondInventory).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.objectContaining({ initialChunkSize: 8_000n })
    );
  });

  it('stops cleanly on time budget exhaustion and resumes across scheduled runs without skipping vaults', async () => {
    const supa = createPaginatedSupabaseMock(VAULTS);
    mocks.createServiceClient.mockReturnValue(supa.client);

    let fakeNow = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    const mergeWrite = vi.fn(
      async (_meToken: string, stocks: string[], block: bigint) => {
        fakeNow += 40;
        return { stocks, lastScannedBlock: block };
      }
    );
    mocks.getDefaultDurableInventoryStore.mockReturnValue({
      read: vi.fn(),
      mergeWrite,
    });

    mocks.scanGlobalDiamondInventory.mockResolvedValue({
      stocksByMeToken: {},
      lastScannedBlock: 67_500_000n,
      blocksScanned: 50_000n,
      backlogBlocks: 0n,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: false,
      historyIncomplete: false,
      rpcRangeTooSmall: false,
    });

    const res1 = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill?pageSize=2&timeBudgetMs=100',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.startOffset).toBe(0);
    expect(body1.totalVaults).toBe(3);
    expect(body1.hasMoreVaults).toBe(true);
    expect(body1.nextOffset).toBe(3);
    expect(supa.getSavedOffset()).toBe(3);

    fakeNow = 10_000;
    const res2 = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill?pageSize=2&timeBudgetMs=500',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.startOffset).toBe(3);
    expect(body2.totalVaults).toBe(2);
    expect(body2.hasMoreVaults).toBe(false);
    expect(body2.nextOffset).toBe(0);
    expect(supa.getSavedOffset()).toBe(0);

    const processed = [
      ...body1.results.map((r: { meToken: string }) => r.meToken),
      ...body2.results.map((r: { meToken: string }) => r.meToken),
    ];
    expect(processed).toEqual([...VAULTS]);
  });

  it('returns 503 with warning when the RPC enforces a 10-block range limit', async () => {
    const supa = createPaginatedSupabaseMock([VAULTS[0]]);
    mocks.createServiceClient.mockReturnValue(supa.client);

    mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
      stocksByMeToken: {},
      lastScannedBlock: 66_257_702n,
      blocksScanned: 1_000n,
      backlogBlocks: 500_000n,
      backlogGrowing: false,
      fallingBehind: true,
      headReadFailed: false,
      historyIncomplete: true,
      rpcRangeTooSmall: true,
    });

    const res = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.rpcRangeTooSmall).toBe(true);
    expect(body.fallingBehind).toBe(true);
    expect(body.warning).toMatch(/10-block/i);
  });

  it('persists durable backlog and returns 503 when backlog grows across runs on a 50-block RPC tier', async () => {
    const supa = createPaginatedSupabaseMock([VAULTS[0]], {
      __global_diamond_backlog__: 4_200,
    });
    mocks.createServiceClient.mockReturnValue(supa.client);

    mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
      stocksByMeToken: {},
      lastScannedBlock: 66_266_302n,
      blocksScanned: 4_800n,
      backlogBlocks: 8_400n,
      previousBacklogBlocks: 4_200n,
      backlogGrowing: true,
      fallingBehind: true,
      headReadFailed: false,
      historyIncomplete: true,
      rpcRangeTooSmall: false,
    });

    const res = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );

    // Must pass previousBacklogBlocks from Supabase into scanGlobalDiamondInventory
    expect(mocks.scanGlobalDiamondInventory).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ previousBacklogBlocks: 4_200n })
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.rpcRangeTooSmall).toBe(false);
    expect(body.backlogGrowing).toBe(true);
    expect(body.fallingBehind).toBe(true);
    expect(body.previousBacklogBlocks).toBe('4200');
    expect(body.backlogBlocks).toBe('8400');
    expect(body.warning).toMatch(/falling behind/i);
    expect(supa.getSavedBacklog()).toBe(8_400);
  });

  it('preserves the last known backlog and returns 503 when getBlockNumber fails', async () => {
    const supa = createPaginatedSupabaseMock([VAULTS[0]], {
      __global_diamond_backlog__: 8_400,
    });
    mocks.createServiceClient.mockReturnValue(supa.client);

    mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
      stocksByMeToken: {},
      lastScannedBlock: 66_266_302n,
      blocksScanned: 0n,
      backlogBlocks: undefined,
      previousBacklogBlocks: 8_400n,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: true,
      historyIncomplete: true,
      rpcRangeTooSmall: false,
    });

    const res = await GET(
      new Request(
        'https://example.test/api/metokens/stock-vault/inventory/backfill',
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.headReadFailed).toBe(true);
    expect(body.backlogBlocks).toBeNull();
    expect(body.previousBacklogBlocks).toBe('8400');
    // Prior known backlog of 8,400 MUST NOT be overwritten with 0
    expect(supa.getSavedBacklog()).toBe(8_400);
  });

  it('supports targeted single-vault backfill via ?meToken=0x...', async () => {
    mocks.scanVaultStockInventory.mockResolvedValueOnce({
      stocks: [STOCK_A],
      lastScannedBlock: 67_000_000n,
      historyIncomplete: false,
    });

    const res = await GET(
      new Request(
        `https://example.test/api/metokens/stock-vault/inventory/backfill?meToken=${VAULTS[0]}`,
        { headers: { Authorization: 'Bearer test-cron-secret' } }
      )
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.totalVaults).toBe(1);
    expect(body.completedVaults).toBe(1);
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
  });

  it('logs sanitized method, HTTP status, and JSON-RPC error code on headReadFailed, global getLogs failure, and single-vault failure', async () => {
    const errSpy = vi.spyOn(serverLogger, 'error').mockImplementation(() => {});
    try {
      const supa = createPaginatedSupabaseMock([VAULTS[0]]);
      mocks.createServiceClient.mockReturnValue(supa.client);

      mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
        stocksByMeToken: {},
        lastScannedBlock: undefined,
        blocksScanned: 0n,
        backlogBlocks: undefined,
        previousBacklogBlocks: undefined,
        backlogGrowing: false,
        fallingBehind: false,
        headReadFailed: true,
        historyIncomplete: true,
        rpcRangeTooSmall: false,
        lastRpcError: {
          method: 'eth_getBlockByNumber',
          httpStatus: 403,
          rpcCode: -32600,
        },
      });

      const headRes = await GET(
        new Request(
          'https://example.test/api/metokens/stock-vault/inventory/backfill',
          { headers: { Authorization: 'Bearer test-cron-secret' } }
        )
      );
      expect(headRes.status).toBe(503);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'method=eth_getBlockByNumber httpStatus=403 rpcCode=-32600'
        )
      );

      errSpy.mockClear();
      mocks.scanGlobalDiamondInventory.mockResolvedValueOnce({
        stocksByMeToken: {},
        lastScannedBlock: 66_266_302n,
        blocksScanned: 1_000n,
        backlogBlocks: 0n,
        previousBacklogBlocks: undefined,
        backlogGrowing: false,
        fallingBehind: false,
        headReadFailed: false,
        historyIncomplete: true,
        rpcRangeTooSmall: false,
        lastRpcError: {
          method: 'eth_getLogs',
          httpStatus: 429,
        },
      });

      const globalLogsRes = await GET(
        new Request(
          'https://example.test/api/metokens/stock-vault/inventory/backfill',
          { headers: { Authorization: 'Bearer test-cron-secret' } }
        )
      );
      expect(globalLogsRes.status).toBe(200);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('method=eth_getLogs httpStatus=429 rpcCode=none')
      );

      errSpy.mockClear();
      mocks.scanVaultStockInventory.mockResolvedValueOnce({
        stocks: [],
        lastScannedBlock: undefined,
        historyIncomplete: true,
        lastRpcError: {
          method: 'eth_getLogs',
          rpcCode: -32005,
        },
      });

      const singleRes = await GET(
        new Request(
          `https://example.test/api/metokens/stock-vault/inventory/backfill?meToken=${VAULTS[0]}`,
          { headers: { Authorization: 'Bearer test-cron-secret' } }
        )
      );
      expect(singleRes.status).toBe(200);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('method=eth_getLogs httpStatus=none rpcCode=-32005')
      );
    } finally {
      errSpy.mockRestore();
    }
  });
});
