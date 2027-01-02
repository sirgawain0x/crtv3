import { NextResponse } from 'next/server';
import { createPublicClient, http, isAddress, type Address } from 'viem';
import { base } from '@account-kit/infra';
import { getBaseRpcUrl } from '@/lib/chain/base-rpc';
import { RPC_LOG_MAX_BLOCKS } from '@/lib/chain/log-range';
import { createServiceClient } from '@/lib/sdk/supabase/service';
import { serverLogger } from '@/lib/utils/logger';
import {
  scanGlobalDiamondInventory,
  scanVaultStockInventory,
} from '@/lib/metokens/stockVaultInventory';
import { formatSanitizedRpcError } from '@/lib/metokens/rpcErrorSanitizer';
import { getDefaultDurableInventoryStore } from '@/lib/metokens/stockVaultInventoryStore';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const BACKFILL_OFFSET_KEY = '__backfill_vault_offset__';
const GLOBAL_BACKLOG_KEY = '__global_diamond_backlog__';
const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 500;
// Leave 60s headroom below Vercel's 300s maxDuration so the route always persists
// its resume cursor and returns a clean response before timing out.
const DEFAULT_TIME_BUDGET_MS = 240_000;
const GLOBAL_SCAN_MAX_BUDGET_MS = 180_000;

function getHistoryRpcUrl(): string {
  return process.env.STOCK_VAULT_HISTORY_RPC_URL?.trim() || getBaseRpcUrl();
}

function parseBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
}

/**
 * Scheduled / operator backfill endpoint for durable Stock Vault holdings history.
 *
 * 1. Runs a global O(blocks) scan of `METOKEN_DIAMOND_BASE` (`scanGlobalDiamondInventory`)
 *    at up to 8,000 blocks/chunk so scheduled runs keep up with Base's block production
 *    rate (~900 blocks / 30 min) and immediately flag misconfigured 10-block RPC tiers.
 * 2. Paginates `public.metokens` with deterministic `.order('address').range(...)` pages
 *    and persists a durable resume offset (`__backfill_vault_offset__`) whenever the
 *    wall-clock time budget is reached so large vault sets complete across scheduled runs
 *    without truncation or skipped vaults.
 *
 * Security: Requires `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(request: Request) {
  const startedAt = Date.now();
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = request.headers.get('authorization');
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const { searchParams } = new URL(request.url);
  const singleMeToken = searchParams.get('meToken')?.trim();

  const client = createPublicClient({
    chain: base,
    transport: http(getHistoryRpcUrl()),
  });
  const durableStore = getDefaultDurableInventoryStore();

  // Targeted single-vault operator backfill
  if (singleMeToken) {
    if (!isAddress(singleMeToken)) {
      return NextResponse.json(
        { error: 'Invalid meToken address' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const scan = await scanVaultStockInventory(
      client,
      singleMeToken as Address,
      durableStore
    );
    if (scan.lastRpcError) {
      serverLogger.error(
        `[StockVaultBackfill] Single-vault scan RPC error (${formatSanitizedRpcError(scan.lastRpcError)}).`
      );
    }
    const result = {
      meToken: singleMeToken as Address,
      stockCount: scan.stocks.length,
      lastScannedBlock: scan.lastScannedBlock?.toString() ?? null,
      historyIncomplete: scan.historyIncomplete,
    };

    return NextResponse.json(
      {
        totalVaults: 1,
        completedVaults: scan.historyIncomplete ? 0 : 1,
        incompleteVaults: scan.historyIncomplete ? 1 : 0,
        results: [result],
      },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const pageSize = parseBoundedInt(
    searchParams.get('pageSize'),
    DEFAULT_PAGE_SIZE,
    1,
    MAX_PAGE_SIZE
  );
  const timeBudgetMs = parseBoundedInt(
    searchParams.get('timeBudgetMs'),
    DEFAULT_TIME_BUDGET_MS,
    1,
    DEFAULT_TIME_BUDGET_MS
  );
  const explicitOffsetRaw = searchParams.get('offset');
  const explicitOffset =
    explicitOffsetRaw !== null
      ? parseBoundedInt(explicitOffsetRaw, 0, 0, Number.MAX_SAFE_INTEGER)
      : null;

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch (err) {
    serverLogger.error('[StockVaultBackfill] Supabase error:', err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to initialize Supabase client',
      },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // Read previous durable backlog (latestBlock - lastScannedBlock) so we detect
  // growing backlogs across ANY RPC limit (10-block, 50-block, rate-limited, etc.).
  let previousBacklogBlocks: bigint | undefined;
  const { data: backlogRow, error: backlogReadErr } = await supabase
    .from('metoken_stock_vault_inventory')
    .select('last_scanned_block')
    .eq('me_token_address', GLOBAL_BACKLOG_KEY)
    .maybeSingle();

  if (backlogReadErr) {
    serverLogger.error(
      '[StockVaultBackfill] Failed to read previous backlog metric:',
      backlogReadErr
    );
  } else if (
    backlogRow?.last_scanned_block !== undefined &&
    backlogRow?.last_scanned_block !== null
  ) {
    try {
      const parsed = BigInt(String(backlogRow.last_scanned_block));
      if (parsed >= BigInt(0)) {
        previousBacklogBlocks = parsed;
      }
    } catch {
      // Ignore malformed stored backlog
    }
  }

  // Step 1: Global O(blocks) Diamond scan across all MeTokens with per-chunk
  // bounded-batch checkpointing within the execution budget.
  const globalScanBudgetMs = Math.min(
    GLOBAL_SCAN_MAX_BUDGET_MS,
    Math.max(1, Math.floor(timeBudgetMs * 0.75))
  );
  const globalScan = await scanGlobalDiamondInventory(client, durableStore, {
    initialChunkSize: RPC_LOG_MAX_BLOCKS,
    maxChunks: 100,
    timeBudgetMs: globalScanBudgetMs,
    previousBacklogBlocks,
  });

  if (globalScan.headReadFailed) {
    const rpcContext = globalScan.lastRpcError
      ? ` (${formatSanitizedRpcError(globalScan.lastRpcError)})`
      : '';
    serverLogger.error(
      `[StockVaultBackfill] Failed to read Base chain head${rpcContext}; retaining previous backlog (${previousBacklogBlocks?.toString() ?? 'none'}).`
    );
    return NextResponse.json(
      {
        error:
          'Failed to read Base chain head for Stock Vault backfill; retryable.',
        globalLastScannedBlock: globalScan.lastScannedBlock?.toString() ?? null,
        globalHistoryIncomplete: true,
        headReadFailed: true,
        blocksScanned: '0',
        backlogBlocks: null,
        previousBacklogBlocks: previousBacklogBlocks?.toString() ?? null,
        backlogGrowing: false,
        fallingBehind: false,
        rpcRangeTooSmall: false,
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  if (
    globalScan.lastScannedBlock !== undefined &&
    globalScan.backlogBlocks !== undefined
  ) {
    const { error: backlogWriteErr } = await supabase
      .from('metoken_stock_vault_inventory')
      .upsert(
        {
          me_token_address: GLOBAL_BACKLOG_KEY,
          stocks: [],
          last_scanned_block: Number(globalScan.backlogBlocks),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'me_token_address' }
      );
    if (backlogWriteErr) {
      serverLogger.error(
        '[StockVaultBackfill] Failed to persist backlog metric:',
        backlogWriteErr
      );
    }
  }

  if (globalScan.fallingBehind) {
    serverLogger.error(
      `[StockVaultBackfill] Backfill is falling behind Base (blocksScanned=${globalScan.blocksScanned.toString()}, backlogBlocks=${globalScan.backlogBlocks?.toString() ?? 'unknown'}, previousBacklogBlocks=${previousBacklogBlocks?.toString() ?? 'none'}, rpcRangeTooSmall=${globalScan.rpcRangeTooSmall}). Configure STOCK_VAULT_HISTORY_RPC_URL with a higher log-range/throughput RPC tier.`
    );
  }

  if (globalScan.lastRpcError) {
    serverLogger.error(
      `[StockVaultBackfill] Global scan RPC error (${formatSanitizedRpcError(globalScan.lastRpcError)}).`
    );
  }

  // Step 2: Load durable pagination resume offset (unless explicitly overridden).
  let startOffset = explicitOffset ?? 0;
  if (explicitOffset === null) {
    const { data: cursorRow, error: cursorErr } = await supabase
      .from('metoken_stock_vault_inventory')
      .select('last_scanned_block')
      .eq('me_token_address', BACKFILL_OFFSET_KEY)
      .maybeSingle();

    if (cursorErr) {
      serverLogger.error(
        '[StockVaultBackfill] Failed to read pagination resume offset:',
        cursorErr
      );
    } else if (
      cursorRow?.last_scanned_block !== undefined &&
      cursorRow?.last_scanned_block !== null
    ) {
      const saved = Number(cursorRow.last_scanned_block);
      if (Number.isFinite(saved) && saved >= 0) {
        startOffset = Math.floor(saved);
      }
    }
  }

  const results: Array<{
    meToken: Address;
    stockCount: number;
    lastScannedBlock: string | null;
    historyIncomplete: boolean;
  }> = [];

  let currentOffset = startOffset;
  let nextOffset = startOffset;
  let hasMoreVaults = false;

  // Step 3: Paginate public.metokens in deterministic order and advance each vault's
  // durable cursor to globalScan.lastScannedBlock within the remaining time budget.
  if (globalScan.lastScannedBlock !== undefined) {
    while (true) {
      if (Date.now() - startedAt >= timeBudgetMs) {
        hasMoreVaults = true;
        nextOffset = currentOffset;
        break;
      }

      const { data: pageRows, error: pageErr } = await supabase
        .from('metokens')
        .select('address')
        .order('address', { ascending: true })
        .range(currentOffset, currentOffset + pageSize - 1);

      if (pageErr) {
        serverLogger.error(
          '[StockVaultBackfill] Failed to load MeTokens page:',
          pageErr
        );
        return NextResponse.json(
          { error: 'Failed to load MeTokens for backfill' },
          { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
        );
      }

      const rows = pageRows ?? [];
      let stoppedForBudget = false;

      for (const row of rows) {
        if (Date.now() - startedAt >= timeBudgetMs) {
          hasMoreVaults = true;
          nextOffset = currentOffset;
          stoppedForBudget = true;
          break;
        }

        const rawAddr = (row as { address?: unknown }).address;
        if (typeof rawAddr === 'string' && isAddress(rawAddr)) {
          const meToken = rawAddr as Address;
          const discoveredStocks =
            globalScan.stocksByMeToken[meToken.toLowerCase()] ?? [];
          try {
            const persisted = await durableStore.mergeWrite(
              meToken,
              discoveredStocks,
              globalScan.lastScannedBlock
            );
            results.push({
              meToken,
              stockCount: persisted.stocks.length,
              lastScannedBlock: persisted.lastScannedBlock.toString(),
              historyIncomplete: globalScan.historyIncomplete,
            });
          } catch (writeErr) {
            serverLogger.error(
              `[StockVaultBackfill] Failed to persist cursor for ${meToken}:`,
              writeErr
            );
            results.push({
              meToken,
              stockCount: discoveredStocks.length,
              lastScannedBlock: null,
              historyIncomplete: true,
            });
          }
        }

        currentOffset += 1;
      }

      if (stoppedForBudget) {
        break;
      }

      if (rows.length < pageSize) {
        // Reached the end of public.metokens; wrap resume offset back to 0.
        hasMoreVaults = false;
        nextOffset = 0;
        break;
      }
    }

    // Persist the updated resume offset so the next scheduled run continues seamlessly.
    const { error: saveOffsetErr } = await supabase
      .from('metoken_stock_vault_inventory')
      .upsert(
        {
          me_token_address: BACKFILL_OFFSET_KEY,
          stocks: [],
          last_scanned_block: nextOffset,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'me_token_address' }
      );

    if (saveOffsetErr) {
      serverLogger.error(
        '[StockVaultBackfill] Failed to persist pagination resume offset:',
        saveOffsetErr
      );
    }
  } else {
    hasMoreVaults = true;
    nextOffset = startOffset;
  }

  const completedVaults = results.filter((r) => !r.historyIncomplete).length;
  const incompleteVaults = results.length - completedVaults;

  const status = globalScan.fallingBehind ? 503 : 200;

  return NextResponse.json(
    {
      globalLastScannedBlock: globalScan.lastScannedBlock?.toString() ?? null,
      globalHistoryIncomplete: globalScan.historyIncomplete,
      headReadFailed: false,
      blocksScanned: globalScan.blocksScanned.toString(),
      backlogBlocks: globalScan.backlogBlocks?.toString() ?? null,
      previousBacklogBlocks: previousBacklogBlocks?.toString() ?? null,
      backlogGrowing: globalScan.backlogGrowing,
      fallingBehind: globalScan.fallingBehind,
      rpcRangeTooSmall: globalScan.rpcRangeTooSmall,
      ...(globalScan.fallingBehind
        ? {
            warning: globalScan.rpcRangeTooSmall
              ? 'Configured RPC enforces a 10-block eth_getLogs limit and cannot keep up with Base. Set STOCK_VAULT_HISTORY_RPC_URL to a wider log-range RPC.'
              : `Backfill is falling behind Base (backlog ${previousBacklogBlocks?.toString() ?? 'initial'} -> ${globalScan.backlogBlocks?.toString() ?? 'unknown'} blocks; scanned ${globalScan.blocksScanned.toString()} blocks). Upgrade STOCK_VAULT_HISTORY_RPC_URL or increase scan throughput.`,
          }
        : {}),
      startOffset,
      nextOffset,
      hasMoreVaults,
      totalVaults: results.length,
      completedVaults,
      incompleteVaults,
      results,
    },
    { status, headers: { 'Cache-Control': 'private, no-store' } }
  );
}
