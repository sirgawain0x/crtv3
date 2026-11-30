/**
 * On-chain trade indexer for the MeTokens Diamond on Base.
 *
 * Why this exists
 * ---------------
 * `metoken_transactions` used to be written only by our own buy/sell dialog in
 * crtv3. Any other front end (Creative Pixels, a wallet, a bot) traded CRTVAI
 * on-chain and the market page never saw it, so 24h volume, top gainers/losers
 * and the 7D/30D percentage sat at zero.
 *
 * The Diamond emits `Mint` and `Burn` for every trade regardless of which app
 * sent it, so we read those logs and rebuild the ledger. This is the single
 * source of truth for volume, price history and 24h change.
 *
 * Units written to `metoken_transactions` (must match the existing rows):
 *   amount            -> MeTokens, 18 decimals, as whole tokens  (e.g. 4.957201216162958)
 *   collateral_amount -> hub asset, hub decimals, as whole USD  (e.g. 28.15)
 *
 * Never run these through `formatEther` downstream: they are already human units.
 */
import {
  createPublicClient,
  fallback,
  http,
  parseAbiItem,
  formatUnits,
  toEventSelector,
  type Address,
  type PublicClient,
} from 'viem';
import { baseMainnet } from '@/lib/utils/chains/base';
import { METOKEN_DIAMOND_BASE } from '@/lib/contracts/metokens/deployments';
import { resolveHubAsset } from '@/lib/utils/hubAssetUtils';
import { createServiceClient } from '@/lib/sdk/supabase/service';
import { syncMeTokenMarketData } from '@/lib/metokens/syncMeTokenMarketData';
import { serverLogger } from '@/lib/utils/logger';

export const MINT_EVENT = parseAbiItem(
  'event Mint(address meToken, address asset, address depositor, address recipient, uint256 assetsDeposited, uint256 meTokensMinted)'
);
export const BURN_EVENT = parseAbiItem(
  'event Burn(address meToken, address asset, address burner, address recipient, uint256 meTokensBurned, uint256 assetsReturned)'
);

const MINT_TOPIC = toEventSelector(MINT_EVENT).toLowerCase();
const BURN_TOPIC = toEventSelector(BURN_EVENT).toLowerCase();

/**
 * How far back a routine run looks. Base produces very short blocks (sub-second),
 * so this is roughly 2–3 hours of coverage — plenty of overlap for the 5-minute
 * cron, and cheap enough (≈25 eth_getLogs calls) that a missed run self-heals.
 * Pass `lookbackBlocks` explicitly for deeper backfills.
 */
export const DEFAULT_LOOKBACK_BLOCKS = 50_000;
/** eth_getLogs window. Halved automatically when a provider caps it lower. */
const LOG_CHUNK_BLOCKS = 20_000;
/** Smallest range we retry before recording a chunk as failed. */
const MIN_CHUNK_BLOCKS = 100;
/** Back off and retry the same range this many times when throttled. */
const MAX_THROTTLE_RETRIES = 3;
/** Provider capped the block span (e.g. "limited to a 200 range"). */
const RANGE_CAP_ERROR = /(limited to[^.]*range|range[s]? over \d+|not supported on free plan)/i;
/** Provider is throttling us rather than rejecting the span. */
const THROTTLE_ERROR = /(rate limit|request limit|too many|capacity|throttl|\b429\b)/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DIAMOND = METOKEN_DIAMOND_BASE as Address;

export interface TradeIndexerOptions {
  /** Explicit start block. Overrides `lookbackBlocks`. */
  fromBlock?: number;
  /** How many blocks back to scan when `fromBlock` is not given. */
  lookbackBlocks?: number;
  /** Decode and report without writing to Supabase. */
  dryRun?: boolean;
}

export interface IndexedTrade {
  meToken: string;
  type: 'mint' | 'burn';
  amount: number;
  collateral: number;
  userAddress: string;
  transactionHash: string;
  blockNumber: number;
}

/** A decoded log before hub decimals are known. */
interface RawTrade extends Omit<IndexedTrade, 'collateral'> {
  collateralRaw: bigint;
}

export interface TradeIndexerResult {
  fromBlock: number;
  toBlock: number;
  blocksScanned: number;
  eventsFound: number;
  inserted: number;
  duplicatesSkipped: number;
  unknownTokens: string[];
  errors: string[];
  insertedRows: IndexedTrade[];
}

/**
 * RPC endpoints tried in order. The bundled `mainnet.base.org` caps eth_getLogs
 * ranges aggressively, so a permissive public node is the default for log reads.
 */
function resolveRpcUrls(): string[] {
  return [
    process.env.METOKEN_INDEXER_RPC_URL,
    process.env.NEXT_PUBLIC_BASE_RPC_URL,
    process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL,
    'https://base-rpc.publicnode.com',
    'https://mainnet.base.org',
  ].filter((url): url is string => Boolean(url && url.startsWith('http')));
}

export function createIndexerClient(): PublicClient {
  const urls = resolveRpcUrls();
  const transport =
    urls.length > 1 ? fallback(urls.map((url) => http(url, { timeout: 30_000 }))) : http(urls[0]);
  return createPublicClient({ chain: baseMainnet, transport }) as PublicClient;
}

/**
 * Decode a Mint/Burn log.
 *
 * Both events share the same 6-word non-indexed data layout, differing only in
 * which slot holds the MeToken amount vs the collateral amount:
 *   Mint: [meToken, asset, depositor, recipient, assetsDeposited, meTokensMinted]
 *   Burn: [meToken, asset, burner,    recipient, meTokensBurned,  assetsReturned]
 */
export function decodeTradeLog(log: {
  topics: readonly string[];
  data: string;
  transactionHash: string;
  blockNumber: string | number | bigint;
}): RawTrade | null {
  const topic = String(log.topics?.[0] ?? '').toLowerCase();
  const isMint = topic === MINT_TOPIC;
  if (!isMint && topic !== BURN_TOPIC) return null;

  const data = String(log.data ?? '').slice(2);
  if (data.length < 6 * 64) return null;

  const word = (index: number) => data.slice(index * 64, index * 64 + 64);
  const address = (index: number) => `0x${word(index).slice(-40)}`.toLowerCase();

  const meTokenRaw = isMint ? word(5) : word(4);
  const collateralRaw = isMint ? word(4) : word(5);

  return {
    meToken: address(0),
    type: isMint ? 'mint' : 'burn',
    amount: Number(formatUnits(BigInt(`0x${meTokenRaw}`), 18)),
    // Raw hub-asset integer; hub decimals are applied once the token is known.
    collateralRaw: BigInt(`0x${collateralRaw}`),
    userAddress: address(2),
    transactionHash: log.transactionHash,
    blockNumber: Number(log.blockNumber),
  };
}

export async function indexMeTokenTrades(
  options: TradeIndexerOptions = {}
): Promise<TradeIndexerResult> {
  const { dryRun = false } = options;
  const client = createIndexerClient();
  const supabase = createServiceClient();

  const head = await client.getBlockNumber();
  const toBlock = Number(head);
  const fromBlock =
    options.fromBlock ?? Math.max(0, toBlock - (options.lookbackBlocks ?? DEFAULT_LOOKBACK_BLOCKS));

  const result: TradeIndexerResult = {
    fromBlock,
    toBlock,
    blocksScanned: Math.max(0, toBlock - fromBlock + 1),
    eventsFound: 0,
    inserted: 0,
    duplicatesSkipped: 0,
    unknownTokens: [],
    errors: [],
    insertedRows: [],
  };

  const trades: RawTrade[] = [];

  /**
   * Fetch Mint/Burn logs for a block range.
   *
   * Two different failures look alike but need opposite handling:
   *  - a range cap ("limited to a 200 range") -> split the range and retry
   *  - throttling ("too many requests", "request limit reached") -> back off and
   *    retry the SAME range, because splitting multiplies the request count.
   */
  const fetchLogs = async (start: number, end: number, attempt = 0): Promise<any[]> => {
    try {
      return await client.getLogs({
        address: DIAMOND,
        events: [MINT_EVENT, BURN_EVENT],
        fromBlock: BigInt(start),
        toBlock: BigInt(end),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const span = end - start + 1;
      const isRangeCap = RANGE_CAP_ERROR.test(message);

      if (!isRangeCap && THROTTLE_ERROR.test(message) && attempt < MAX_THROTTLE_RETRIES) {
        await sleep(1_000 * (attempt + 1));
        return fetchLogs(start, end, attempt + 1);
      }

      // Splitting a throttled/auth-failed request amplifies the RPC bill. Only
      // split when the provider explicitly rejects the block-range size.
      if (!isRangeCap) {
        result.errors.push(`logs ${start}-${end}: provider unavailable`);
        return [];
      }

      if (span <= MIN_CHUNK_BLOCKS) {
        result.errors.push(`logs ${start}-${end}: ${message}`);
        serverLogger.warn('[tradeIndexer] chunk failed', { start, end, err });
        return [];
      }

      const mid = start + Math.floor(span / 2) - 1;
      const left = await fetchLogs(start, mid);
      const right = await fetchLogs(mid + 1, end);
      return [...left, ...right];
    }
  };

  for (let start = fromBlock; start <= toBlock; start += LOG_CHUNK_BLOCKS) {
    const end = Math.min(start + LOG_CHUNK_BLOCKS - 1, toBlock);
    const logs = await fetchLogs(start, end);
    for (const log of logs) {
      const decoded = decodeTradeLog(log);
      if (decoded) trades.push(decoded);
    }
  }

  result.eventsFound = trades.length;
  if (trades.length === 0) return result;

  // Map on-chain addresses to our rows so we can attach metoken_id + hub decimals.
  const addresses = [...new Set(trades.map((t) => t.meToken))];
  const { data: tokens, error: tokenError } = await supabase
    .from('metokens')
    .select('id, address, hub_id')
    .in('address', addresses);

  if (tokenError) throw new Error(`Failed to load metokens: ${tokenError.message}`);

  const tokenByAddress = new Map(
    (tokens ?? []).map((token) => [String(token.address).toLowerCase(), token])
  );

  // Skip trades we already have. `transaction_hash` is not unique (one tx can
  // hold several mints), so key on hash + event type.
  const hashes = [...new Set(trades.map((t) => t.transactionHash))];
  const { data: existing, error: existingError } = await supabase
    .from('metoken_transactions')
    .select('transaction_hash, transaction_type')
    .in('transaction_hash', hashes);

  if (existingError) throw new Error(`Failed to load existing trades: ${existingError.message}`);

  const knownKeys = new Set(
    (existing ?? []).map((row) => `${row.transaction_hash}:${row.transaction_type}`)
  );

  const rows: Array<Record<string, unknown>> = [];
  const unknown = new Set<string>();
  const seen = new Set<string>();
  const blockTimestamps = new Map<number, number>();

  for (const trade of trades) {
    const token = tokenByAddress.get(trade.meToken);
    if (!token) {
      unknown.add(trade.meToken);
      continue;
    }

    const key = `${trade.transactionHash}:${trade.type}`;
    if (knownKeys.has(key) || seen.has(key)) {
      result.duplicatesSkipped += 1;
      continue;
    }
    seen.add(key);

    // `collateralRaw` is a hub-decimal integer; scale it once the hub is known.
    const hub = resolveHubAsset(Number(token.hub_id) || undefined);
    const collateral = Number(formatUnits(trade.collateralRaw, hub.decimals));

    // `created_at` must be the on-chain time, not the insert time: the 24h
    // volume window and the price-history buckets both key off it.
    if (!blockTimestamps.has(trade.blockNumber)) {
      try {
        const block = await client.getBlock({ blockNumber: BigInt(trade.blockNumber) });
        blockTimestamps.set(trade.blockNumber, Number(block.timestamp));
      } catch (err) {
        result.errors.push(
          `block ${trade.blockNumber} timestamp: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    const blockTimestamp = blockTimestamps.get(trade.blockNumber);

    const row: IndexedTrade = {
      meToken: trade.meToken,
      type: trade.type,
      amount: trade.amount,
      collateral,
      userAddress: trade.userAddress,
      transactionHash: trade.transactionHash,
      blockNumber: trade.blockNumber,
    };
    rows.push({
      metoken_id: token.id,
      user_address: trade.userAddress,
      transaction_type: trade.type,
      amount: trade.amount,
      collateral_amount: collateral,
      transaction_hash: trade.transactionHash,
      block_number: trade.blockNumber,
      ...(blockTimestamp ? { created_at: new Date(blockTimestamp * 1000).toISOString() } : {}),
    });
    result.insertedRows.push(row);
  }

  result.unknownTokens = [...unknown];

  if (dryRun || rows.length === 0) return result;

  const { error: insertError } = await supabase.from('metoken_transactions').insert(rows);
  if (insertError) throw new Error(`Failed to insert trades: ${insertError.message}`);

  result.inserted = rows.length;

  // Refresh the stored TVL/supply for every token that traded so the market
  // page and price history read accurate numbers immediately, instead of
  // waiting for the next daily sync. Best effort: never fail the index on this.
  const affectedTokens = [...new Set(result.insertedRows.map((row) => row.meToken))];
  for (const address of affectedTokens) {
    try {
      await syncMeTokenMarketData(address);
    } catch (err) {
      result.errors.push(
        `post-trade sync ${address}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return result;
}
