import { NextRequest, NextResponse } from 'next/server';
import { indexMeTokenTrades, DEFAULT_LOOKBACK_BLOCKS } from '@/lib/metokens/tradeIndexer';
import { serverLogger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * GET /api/metokens/indexer/cron
 *
 * Rebuilds `metoken_transactions` from the Diamond's Mint/Burn logs so that any
 * trade — Creative TV, Creative Pixels, or a wallet calling the contract
 * directly — shows up in 24h volume, top gainers/losers and price history.
 *
 * Query params:
 *   lookback  blocks to scan back from head (default 50_000 ≈ a few hours of
 *             sub-second Base blocks; keeps every 5-minute run self-healing)
 *   fromBlock explicit start block (overrides lookback)
 *   dryRun    "true" to decode without writing
 *
 * Security: requires `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (!process.env.CRON_SECRET?.trim() || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    serverLogger.warn('[Cron] Unauthorized metoken trade indexer attempt');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const lookbackParam = searchParams.get('lookback');
  const fromBlockParam = searchParams.get('fromBlock');
  const dryRun = searchParams.get('dryRun') === 'true';

  const lookbackBlocks = lookbackParam ? Number(lookbackParam) : DEFAULT_LOOKBACK_BLOCKS;
  const fromBlock = fromBlockParam ? Number(fromBlockParam) : undefined;

  if (lookbackParam && (!Number.isFinite(lookbackBlocks) || lookbackBlocks <= 0)) {
    return NextResponse.json({ error: 'lookback must be a positive integer' }, { status: 400 });
  }
  if (fromBlockParam && (!Number.isFinite(fromBlock) || (fromBlock as number) < 0)) {
    return NextResponse.json({ error: 'fromBlock must be a non-negative integer' }, { status: 400 });
  }

  try {
    const result = await indexMeTokenTrades({ lookbackBlocks, fromBlock, dryRun });
    serverLogger.debug('[Cron] MeToken trade index complete', {
      fromBlock: result.fromBlock,
      toBlock: result.toBlock,
      events: result.eventsFound,
      inserted: result.inserted,
    });
    return NextResponse.json({ success: true, dryRun, ...result });
  } catch (error) {
    serverLogger.error('[Cron] MeToken trade index failed:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to index MeToken trades',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
