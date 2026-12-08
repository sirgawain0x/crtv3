import { NextResponse } from 'next/server';
import { createPublicClient, http, isAddress, type Address } from 'viem';
import { base } from '@account-kit/infra';
import { getBaseRpcUrl } from '@/lib/chain/base-rpc';
import { scanVaultStockInventory } from '@/lib/metokens/stockVaultInventory';
import {
  extractSanitizedRpcError,
  formatSanitizedRpcError,
} from '@/lib/metokens/rpcErrorSanitizer';
import { getDefaultDurableInventoryStore } from '@/lib/metokens/stockVaultInventoryStore';
import { serverLogger } from '@/lib/utils/logger';

function getHistoryRpcUrl(): string {
  return process.env.STOCK_VAULT_HISTORY_RPC_URL?.trim() || getBaseRpcUrl();
}

/**
 * Server-side durable per-vault holdings history for Stock Vault exits.
 *
 * Reads and updates the durable inventory index (Supabase `metoken_stock_vault_inventory`
 * or file fallback) so discovered holdings and the scanned block cursor survive cold starts
 * and server restarts. Intentionally NOT gated by pilot enrollment so denied/exiting creators
 * can always discover historical off-basket holdings to withdraw them.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawMeToken = searchParams.get('meToken')?.trim() ?? '';

  if (!rawMeToken || !isAddress(rawMeToken)) {
    return NextResponse.json(
      { error: 'Valid meToken address is required.', stocks: [], historyIncomplete: true },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const meToken = rawMeToken as Address;
  const durableStore = getDefaultDurableInventoryStore();

  try {
    const client = createPublicClient({
      chain: base,
      transport: http(getHistoryRpcUrl()),
    });

    const scan = await scanVaultStockInventory(client, meToken, durableStore);
    if (scan.lastRpcError) {
      serverLogger.error(
        `[StockVaultInventory] Vault scan RPC error (${formatSanitizedRpcError(scan.lastRpcError)}).`
      );
    }

    return NextResponse.json(
      {
        meToken,
        stocks: scan.stocks,
        lastScannedBlock: scan.lastScannedBlock?.toString() ?? null,
        historyIncomplete: scan.historyIncomplete,
        source: 'base-diamond-durable-index',
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'private, no-store' },
      }
    );
  } catch (err) {
    serverLogger.error(
      `[StockVaultInventory] Inventory scan failed (${formatSanitizedRpcError(extractSanitizedRpcError(err))}).`
    );
    // Even if client creation fails, still serve any durably persisted inventory
    const persisted = await durableStore.read(meToken).catch(() => null);
    if (persisted && persisted.stocks.length > 0) {
      return NextResponse.json(
        {
          meToken,
          stocks: persisted.stocks,
          lastScannedBlock: persisted.lastScannedBlock.toString(),
          historyIncomplete: true,
          source: 'base-diamond-durable-index',
        },
        { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    return NextResponse.json(
      {
        error: 'Failed to load indexed vault holdings history.',
        stocks: [],
        historyIncomplete: true,
      },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
