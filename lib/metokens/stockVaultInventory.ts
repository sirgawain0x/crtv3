import { keccak256, stringToHex, type Address } from 'viem';
import { RPC_LOG_MAX_BLOCKS, clampLogChunkSize } from '@/lib/chain/log-range';
import { METOKEN_DIAMOND_BASE } from '@/lib/contracts/metokens/deployments';
import { STOCK_INVENTORY_EVENTS_ABI } from '@/lib/contracts/metokens/stockFacet';
import {
  extractSanitizedRpcError,
  type SanitizedRpcError,
  type StockVaultRpcMethod,
} from './rpcErrorSanitizer';

export type { SanitizedRpcError };

/** Base Mainnet block where Phase 1 StockFacet was installed via diamondCut. */
export const STOCK_FACET_DEPLOY_BLOCK = BigInt(66_256_702);

/** Initial bounded block span per eth_getLogs request. */
export const STOCK_INVENTORY_LOG_CHUNK_SIZE = RPC_LOG_MAX_BLOCKS;

/** Minimum adaptive block span when an RPC enforces tight range limits (e.g. Alchemy 10-block tier). */
export const STOCK_INVENTORY_MIN_CHUNK_SIZE = BigInt(10);

/** Safety cap on chunks scanned in a single client refresh to avoid RPC rate-limit storms. */
const MAX_CHUNKS_PER_REFRESH = 20;

const STORAGE_KEY_PREFIX = 'stock-vault-inventory:v1:';

interface CachedVaultInventory {
  stocks: Address[];
  lastScannedBlock: bigint;
}

export interface VaultInventoryScanResult {
  stocks: Address[];
  historyIncomplete: boolean;
  lastScannedBlock?: bigint;
  lastRpcError?: SanitizedRpcError;
}

export interface GlobalDiamondScanOptions {
  initialChunkSize?: bigint;
  maxChunks?: number;
  timeBudgetMs?: number;
  /** Maximum number of affected vaults persisted concurrently per checkpoint batch. */
  writeBatchSize?: number;
  /** Durable backlog (latestBlock - lastScannedBlock) recorded by the previous scheduled run. */
  previousBacklogBlocks?: bigint;
  /** Minimum blocks scanned per scheduled run to keep pace with Base (~900 blocks / 30 min). */
  minBlocksPerRun?: bigint;
}

export interface GlobalDiamondScanResult {
  stocksByMeToken: Record<string, Address[]>;
  lastScannedBlock?: bigint;
  blocksScanned: bigint;
  /** Undefined when the chain head could not be read (measurement unavailable). */
  backlogBlocks?: bigint;
  previousBacklogBlocks?: bigint;
  backlogGrowing: boolean;
  fallingBehind: boolean;
  headReadFailed: boolean;
  historyIncomplete: boolean;
  rpcRangeTooSmall: boolean;
  lastRpcError?: SanitizedRpcError;
}

const GLOBAL_CURSOR_KEY = '__global_diamond_cursor__' as Address;
const GLOBAL_CHUNK_RESUME_KEY = '__global_chunk_resume__' as Address;
const DEFAULT_WRITE_BATCH_SIZE = 10;
const EMPTY_CHUNK_CHECKPOINT_INTERVAL = 5;
// Base produces ~1 block every 2 seconds = ~900 blocks per 30-minute cron interval.
const DEFAULT_MIN_BLOCKS_PER_RUN = BigInt(900);

interface ChunkResumeMarker {
  start: bigint;
  end: bigint;
  eventSetHash: string;
  completed: number;
}

function computeChunkEventSetHash(
  entries: readonly [string, Map<string, Address>][]
): string {
  const canonical = entries
    .map(([mtKey, stockMap]) => {
      const stocks = Array.from(stockMap.keys()).sort().join(',');
      return `${mtKey}=${stocks}`;
    })
    .join('|');
  return keccak256(stringToHex(canonical)).toLowerCase();
}

function parseChunkResumeMarkers(
  rawEntries: readonly string[] | undefined
): ChunkResumeMarker[] {
  if (!Array.isArray(rawEntries)) return [];
  const parsed: ChunkResumeMarker[] = [];
  for (const entry of rawEntries) {
    const match = /^(\d+):(\d+):(0x[0-9a-f]{64}):(\d+)$/.exec(
      entry.toLowerCase()
    );
    if (!match) continue;
    const start = BigInt(match[1]);
    const end = BigInt(match[2]);
    const eventSetHash = match[3];
    const completed = Number.parseInt(match[4], 10);
    if (end >= start && Number.isFinite(completed) && completed > 0) {
      parsed.push({ start, end, eventSetHash, completed });
    }
  }
  return parsed;
}

function findMatchingResumeMarker(
  markers: readonly ChunkResumeMarker[],
  cursor: bigint,
  latestBlock: bigint,
  maxSpan: bigint
): ChunkResumeMarker | undefined {
  let best: ChunkResumeMarker | undefined;
  for (const m of markers) {
    if (m.start !== cursor) continue;
    if (m.end < cursor || m.end > latestBlock) continue;
    if (m.end - m.start + BigInt(1) > maxSpan) continue;
    if (
      !best ||
      m.end < best.end ||
      (m.end === best.end && m.completed > best.completed)
    ) {
      best = m;
    }
  }
  return best;
}

function findVerifiedResumeCount(
  markers: readonly ChunkResumeMarker[],
  cursor: bigint,
  chunkEnd: bigint,
  eventSetHash: string
): number {
  let maxCompleted = 0;
  for (const m of markers) {
    if (
      m.start === cursor &&
      m.end === chunkEnd &&
      m.eventSetHash === eventSetHash &&
      m.completed > maxCompleted
    ) {
      maxCompleted = m.completed;
    }
  }
  return maxCompleted;
}

export interface DurableInventoryStoreLike {
  read(
    meTokenAddress: Address
  ): Promise<{ stocks: Address[]; lastScannedBlock: bigint } | null>;
  mergeWrite(
    meTokenAddress: Address,
    incomingStocks: Address[],
    incomingLastBlock: bigint
  ): Promise<{ stocks: Address[]; lastScannedBlock: bigint }>;
}

interface LogClientLike {
  getBlock?: (params: {
    blockTag: 'finalized' | 'safe' | 'latest';
  }) => Promise<{ number: bigint | null }>;
  getBlockNumber?: () => Promise<bigint>;
  getLogs?: (params: any) => Promise<any[]>;
}

/**
 * Resolves the safe upper bound for durable log checkpoints.
 * Always queries Base's `finalized` block when `getBlock` is available so durable
 * cursors never advance onto unfinalized blocks that could later reorg and silently
 * omit replacement vault events. Falls back to `getBlockNumber` only for minimal
 * test doubles that omit `getBlock`.
 */
async function getFinalizedScanUpperBound(
  client: LogClientLike
): Promise<bigint | null> {
  if (typeof client.getBlock === 'function') {
    const finalizedBlock = await client.getBlock({ blockTag: 'finalized' });
    if (finalizedBlock && typeof finalizedBlock.number === 'bigint') {
      return finalizedBlock.number;
    }
    return null;
  }
  if (typeof client.getBlockNumber === 'function') {
    return await client.getBlockNumber();
  }
  return null;
}

function getHeadReadMethod(client: LogClientLike): StockVaultRpcMethod {
  return typeof client.getBlock === 'function'
    ? 'eth_getBlockByNumber'
    : 'eth_blockNumber';
}

const memoryCache = new Map<string, CachedVaultInventory>();
const inFlightScans = new Map<string, Promise<VaultInventoryScanResult>>();

function isRangeLimitError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  // Never treat rate-limiting / throttling as a block-range error
  if (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('throttle') ||
    msg.includes('quota')
  ) {
    return false;
  }
  return (
    msg.includes('block range') ||
    msg.includes('range') ||
    msg.includes('10 block') ||
    msg.includes('too large') ||
    msg.includes('more than') ||
    msg.includes('413') ||
    msg.includes('-32005') ||
    msg.includes('-32602')
  );
}

function readPersistedInventory(key: string): CachedVaultInventory | null {
  const inMem = memoryCache.get(key);
  if (inMem) return inMem;
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      stocks?: unknown;
      lastScannedBlock?: unknown;
    };
    if (
      !Array.isArray(parsed.stocks) ||
      typeof parsed.lastScannedBlock !== 'string'
    ) {
      return null;
    }
    const entry: CachedVaultInventory = {
      stocks: parsed.stocks.filter((s): s is Address => typeof s === 'string'),
      lastScannedBlock: BigInt(parsed.lastScannedBlock),
    };
    memoryCache.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

/**
 * Monotonically merges discovered stocks and advances `lastScannedBlock` so an older
 * scan can never erase newer inventory or move the cursor backward.
 */
function mergeAndPersistInventory(
  key: string,
  incomingStocks: Address[],
  incomingLastBlock: bigint
): CachedVaultInventory {
  const existing = readPersistedInventory(key);
  const union = new Map<string, Address>();
  for (const s of existing?.stocks ?? []) {
    union.set(s.toLowerCase(), s);
  }
  for (const s of incomingStocks) {
    union.set(s.toLowerCase(), s);
  }
  const merged: CachedVaultInventory = {
    stocks: Array.from(union.values()),
    lastScannedBlock:
      existing && existing.lastScannedBlock > incomingLastBlock
        ? existing.lastScannedBlock
        : incomingLastBlock,
  };
  memoryCache.set(key, merged);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(
        `${STORAGE_KEY_PREFIX}${key}`,
        JSON.stringify({
          stocks: merged.stocks,
          lastScannedBlock: merged.lastScannedBlock.toString(),
        })
      );
    } catch {
      // Ignore storage quota or private-mode failures
    }
  }
  return merged;
}

export function getCachedVaultStockInventory(meTokenAddress: Address): Address[] {
  const cached = readPersistedInventory(meTokenAddress.toLowerCase());
  return cached ? [...cached.stocks] : [];
}

/**
 * Fetches server-side indexed per-vault holdings history from
 * `/api/metokens/stock-vault/inventory?meToken=...`.
 *
 * - Shares one in-flight request per vault and monotonically merges returned addresses
 *   into the client cache.
 * - On any server or network error, preserves the last successful cached inventory and
 *   returns `historyIncomplete: true` while leaving manual address-based recovery usable.
 */
export function fetchVaultStockInventory(
  meTokenAddress: Address
): Promise<VaultInventoryScanResult> {
  const key = meTokenAddress.toLowerCase();
  const existingFlight = inFlightScans.get(`api:${key}`);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async (): Promise<VaultInventoryScanResult> => {
    const cached = readPersistedInventory(key);
    const fallbackStocks = cached ? [...cached.stocks] : [];

    if (typeof fetch !== 'function') {
      return { stocks: fallbackStocks, historyIncomplete: true };
    }

    try {
      const res = await fetch(
        `/api/metokens/stock-vault/inventory?meToken=${encodeURIComponent(
          meTokenAddress
        )}`,
        {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        }
      );
      if (!res.ok) {
        return { stocks: fallbackStocks, historyIncomplete: true };
      }

      const payload = (await res.json()) as {
        stocks?: unknown;
        historyIncomplete?: unknown;
      };
      const incomingStocks = Array.isArray(payload.stocks)
        ? payload.stocks.filter((s): s is Address => typeof s === 'string')
        : [];
      const historyIncomplete = Boolean(payload.historyIncomplete);

      const merged = mergeAndPersistInventory(
        key,
        incomingStocks,
        cached?.lastScannedBlock ?? STOCK_FACET_DEPLOY_BLOCK
      );
      return {
        stocks: merged.stocks,
        historyIncomplete,
      };
    } catch {
      return { stocks: fallbackStocks, historyIncomplete: true };
    }
  })();

  inFlightScans.set(`api:${key}`, run);
  run.finally(() => {
    if (inFlightScans.get(`api:${key}`) === run) {
      inFlightScans.delete(`api:${key}`);
    }
  });
  return run;
}

export function clearStockVaultInventoryCache(): void {
  memoryCache.clear();
  inFlightScans.clear();
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(STORAGE_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access failures
  }
}

/**
 * Incrementally scans bounded `eth_getLogs` ranges starting at `STOCK_FACET_DEPLOY_BLOCK`
 * (or the last successfully scanned block) to build a per-vault historical stock inventory
 * without relying on the gated Coinbase catalog or live Chainlink price feeds.
 *
 * - Shares one in-flight scan per vault and monotonically merges results on write so
 *   overlapping refreshes never erase newer inventory or move the cursor backward.
 * - Adaptively halves the chunk span down to `STOCK_INVENTORY_MIN_CHUNK_SIZE` (10 blocks)
 *   when an RPC rejects a block range, allowing forward progress on strict RPC tiers.
 * - On any non-recoverable RPC error or unreached head blocks, preserves the last
 *   successful cached inventory and returns `historyIncomplete: true`.
 */
export function scanVaultStockInventory(
  client: LogClientLike,
  meTokenAddress: Address,
  durableStore?: DurableInventoryStoreLike
): Promise<VaultInventoryScanResult> {
  const key = meTokenAddress.toLowerCase();
  const existingFlight = inFlightScans.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async (): Promise<VaultInventoryScanResult> => {
    let persistenceFailed = false;
    let durableEntry: { stocks: Address[]; lastScannedBlock: bigint } | null =
      null;
    if (durableStore) {
      try {
        durableEntry = await durableStore.read(meTokenAddress);
      } catch {
        persistenceFailed = true;
      }
    }
    if (durableEntry) {
      mergeAndPersistInventory(
        key,
        durableEntry.stocks,
        durableEntry.lastScannedBlock
      );
    }

    const cached = readPersistedInventory(key);
    const discovered = new Map<string, Address>();
    for (const s of cached?.stocks ?? []) {
      discovered.set(s.toLowerCase(), s);
    }

    if (
      typeof client.getLogs !== 'function' ||
      (typeof client.getBlock !== 'function' &&
        typeof client.getBlockNumber !== 'function')
    ) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: true,
        lastScannedBlock: cached?.lastScannedBlock,
      };
    }

    let latestBlock: bigint;
    try {
      const upperBound = await getFinalizedScanUpperBound(client);
      if (upperBound === null) {
        return {
          stocks: Array.from(discovered.values()),
          historyIncomplete: true,
          lastScannedBlock: cached?.lastScannedBlock,
        };
      }
      latestBlock = upperBound;
    } catch (err) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: true,
        lastScannedBlock: cached?.lastScannedBlock,
        lastRpcError: extractSanitizedRpcError(err, getHeadReadMethod(client)),
      };
    }

    if (latestBlock < STOCK_FACET_DEPLOY_BLOCK) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: false,
        lastScannedBlock: cached?.lastScannedBlock,
      };
    }

    let cursor = cached
      ? cached.lastScannedBlock + BigInt(1)
      : STOCK_FACET_DEPLOY_BLOCK;

    if (cursor > latestBlock) {
      let currentStocks = Array.from(discovered.values());
      let currentBlock = cached?.lastScannedBlock;
      if (durableStore && currentBlock !== undefined) {
        const durableStockSet = new Set(
          (durableEntry?.stocks ?? []).map((s) => s.toLowerCase())
        );
        const hasUnsavedStocks = currentStocks.some(
          (s) => !durableStockSet.has(s.toLowerCase())
        );
        const cursorAheadOfDurable =
          !durableEntry || currentBlock > durableEntry.lastScannedBlock;

        if (cursorAheadOfDurable || hasUnsavedStocks) {
          try {
            const persisted = await durableStore.mergeWrite(
              meTokenAddress,
              currentStocks,
              currentBlock
            );
            const merged = mergeAndPersistInventory(
              key,
              persisted.stocks,
              persisted.lastScannedBlock
            );
            currentStocks = merged.stocks;
            currentBlock = merged.lastScannedBlock;
          } catch {
            persistenceFailed = true;
          }
        }
      }
      return {
        stocks: currentStocks,
        historyIncomplete: persistenceFailed,
        lastScannedBlock: currentBlock,
      };
    }

    let lastGoodBlock =
      cached?.lastScannedBlock ?? STOCK_FACET_DEPLOY_BLOCK - BigInt(1);
    let historyIncomplete = false;
    let chunksScanned = 0;
    let chunkSize = STOCK_INVENTORY_LOG_CHUNK_SIZE;
    let lastRpcError: SanitizedRpcError | undefined;

    while (cursor <= latestBlock && chunksScanned < MAX_CHUNKS_PER_REFRESH) {
      const spanEnd = cursor + chunkSize - BigInt(1);
      const chunkEnd = spanEnd < latestBlock ? spanEnd : latestBlock;

      try {
        const [convertedLogs, rebalancedLogs, configuredLogs] =
          await Promise.all([
            client.getLogs({
              address: METOKEN_DIAMOND_BASE,
              event: STOCK_INVENTORY_EVENTS_ABI[0],
              args: { meToken: meTokenAddress },
              fromBlock: cursor,
              toBlock: chunkEnd,
            }),
            client.getLogs({
              address: METOKEN_DIAMOND_BASE,
              event: STOCK_INVENTORY_EVENTS_ABI[1],
              args: { meToken: meTokenAddress },
              fromBlock: cursor,
              toBlock: chunkEnd,
            }),
            client.getLogs({
              address: METOKEN_DIAMOND_BASE,
              event: STOCK_INVENTORY_EVENTS_ABI[2],
              args: { meToken: meTokenAddress },
              fromBlock: cursor,
              toBlock: chunkEnd,
            }),
          ]);

        for (const log of convertedLogs) {
          const addr = log?.args?.stockOut as Address | undefined;
          if (addr) discovered.set(addr.toLowerCase(), addr);
        }
        for (const log of rebalancedLogs) {
          const addr = log?.args?.stock as Address | undefined;
          if (addr) discovered.set(addr.toLowerCase(), addr);
        }
        for (const log of configuredLogs) {
          const list = log?.args?.basketStocks as Address[] | undefined;
          if (Array.isArray(list)) {
            for (const addr of list) {
              if (addr) discovered.set(addr.toLowerCase(), addr);
            }
          }
        }

        lastGoodBlock = chunkEnd;
        cursor = chunkEnd + BigInt(1);
        chunksScanned += 1;
      } catch (err) {
        if (
          isRangeLimitError(err) &&
          chunkSize > STOCK_INVENTORY_MIN_CHUNK_SIZE
        ) {
          const halved = chunkSize / BigInt(2);
          chunkSize =
            halved >= STOCK_INVENTORY_MIN_CHUNK_SIZE
              ? halved
              : STOCK_INVENTORY_MIN_CHUNK_SIZE;
          continue;
        }
        historyIncomplete = true;
        lastRpcError = extractSanitizedRpcError(err, 'eth_getLogs');
        break;
      }
    }

    if (cursor <= latestBlock) {
      historyIncomplete = true;
    }

    if (lastGoodBlock >= STOCK_FACET_DEPLOY_BLOCK) {
      let merged = mergeAndPersistInventory(
        key,
        Array.from(discovered.values()),
        lastGoodBlock
      );
      if (durableStore) {
        try {
          const persisted = await durableStore.mergeWrite(
            meTokenAddress,
            merged.stocks,
            merged.lastScannedBlock
          );
          merged = mergeAndPersistInventory(
            key,
            persisted.stocks,
            persisted.lastScannedBlock
          );
        } catch {
          persistenceFailed = true;
        }
      }
      return {
        stocks: merged.stocks,
        historyIncomplete: historyIncomplete || persistenceFailed,
        lastScannedBlock: merged.lastScannedBlock,
        ...(lastRpcError ? { lastRpcError } : {}),
      };
    }

    const latestCached = readPersistedInventory(key);
    for (const s of latestCached?.stocks ?? []) {
      discovered.set(s.toLowerCase(), s);
    }
    return {
      stocks: Array.from(discovered.values()),
      historyIncomplete: historyIncomplete || persistenceFailed,
      lastScannedBlock: latestCached?.lastScannedBlock,
      ...(lastRpcError ? { lastRpcError } : {}),
    };
  })();

  inFlightScans.set(key, run);
  run.finally(() => {
    if (inFlightScans.get(key) === run) {
      inFlightScans.delete(key);
    }
  });
  return run;
}

/**
 * Scans `METOKEN_DIAMOND_BASE` StockFacet / StockIndexFacet events globally (across ALL
 * MeTokens in a single pass per block chunk) starting from the durable global cursor.
 *
 * - Uses O(blocks) RPC calls instead of O(vaults * blocks).
 * - Checkpoints affected vaults in bounded batches and advances `__global_diamond_cursor__`
 *   after each chunk is durable, enforcing `timeBudgetMs` across BOTH log fetches and writes
 *   so a timeout never loses prior chunk progress.
 * - Detects falling behind across ANY RPC limit (10-block, 50-block, rate-limited, etc.)
 *   by comparing durable cursor backlog against the previous run's backlog and Base's block
 *   production cadence.
 */
export async function scanGlobalDiamondInventory(
  client: LogClientLike,
  durableStore: DurableInventoryStoreLike,
  options: GlobalDiamondScanOptions = {}
): Promise<GlobalDiamondScanResult> {
  // A legacy resume marker may describe a larger chunk. Do not reuse a
  // count for a different range; replay capped chunks from the durable global
  // cursor. mergeWrite unions holdings and keeps monotonic per-vault cursors.
  const initialChunkSize = clampLogChunkSize(options.initialChunkSize ?? STOCK_INVENTORY_LOG_CHUNK_SIZE);
  const maxChunks = options.maxChunks ?? 100;
  const timeBudgetMs = options.timeBudgetMs ?? 200_000;
  const writeBatchSize = Math.max(
    1,
    options.writeBatchSize ?? DEFAULT_WRITE_BATCH_SIZE
  );
  const previousBacklogBlocks = options.previousBacklogBlocks;
  const minBlocksPerRun = options.minBlocksPerRun ?? DEFAULT_MIN_BLOCKS_PER_RUN;
  const startedAt = Date.now();

  const allStocksByMeToken = new Map<string, Map<string, Address>>();
  const recordInto = (
    target: Map<string, Map<string, Address>>,
    meToken: Address | undefined,
    stock: Address | undefined
  ) => {
    if (!meToken || !stock) return;
    const mtKey = meToken.toLowerCase();
    let set = target.get(mtKey);
    if (!set) {
      set = new Map<string, Address>();
      target.set(mtKey, set);
    }
    set.set(stock.toLowerCase(), stock);
  };

  let durableCursor: bigint | undefined;
  const resumeMarkers: ChunkResumeMarker[] = [];
  let persistenceFailed = false;
  try {
    const existingGlobal = await durableStore.read(GLOBAL_CURSOR_KEY);
    durableCursor = existingGlobal?.lastScannedBlock;
    const existingResume = await durableStore.read(GLOBAL_CHUNK_RESUME_KEY);
    resumeMarkers.push(...parseChunkResumeMarkers(existingResume?.stocks));
  } catch {
    persistenceFailed = true;
  }

  if (
    typeof client.getLogs !== 'function' ||
    (typeof client.getBlock !== 'function' &&
      typeof client.getBlockNumber !== 'function')
  ) {
    return {
      stocksByMeToken: {},
      lastScannedBlock: durableCursor,
      blocksScanned: BigInt(0),
      backlogBlocks: undefined,
      previousBacklogBlocks,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: true,
      historyIncomplete: true,
      rpcRangeTooSmall: false,
    };
  }

  let latestBlock: bigint;
  try {
    const upperBound = await getFinalizedScanUpperBound(client);
    if (upperBound === null) {
      return {
        stocksByMeToken: {},
        lastScannedBlock: durableCursor,
        blocksScanned: BigInt(0),
        backlogBlocks: undefined,
        previousBacklogBlocks,
        backlogGrowing: false,
        fallingBehind: false,
        headReadFailed: true,
        historyIncomplete: true,
        rpcRangeTooSmall: false,
      };
    }
    latestBlock = upperBound;
  } catch (err) {
    return {
      stocksByMeToken: {},
      lastScannedBlock: durableCursor,
      blocksScanned: BigInt(0),
      backlogBlocks: undefined,
      previousBacklogBlocks,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: true,
      historyIncomplete: true,
      rpcRangeTooSmall: false,
      lastRpcError: extractSanitizedRpcError(err, getHeadReadMethod(client)),
    };
  }

  if (latestBlock < STOCK_FACET_DEPLOY_BLOCK) {
    return {
      stocksByMeToken: {},
      lastScannedBlock: durableCursor,
      blocksScanned: BigInt(0),
      backlogBlocks: BigInt(0),
      previousBacklogBlocks,
      backlogGrowing: false,
      fallingBehind: false,
      headReadFailed: false,
      historyIncomplete: persistenceFailed,
      rpcRangeTooSmall: false,
    };
  }

  let cursor =
    durableCursor !== undefined
      ? durableCursor + BigInt(1)
      : STOCK_FACET_DEPLOY_BLOCK;

  let lastCheckpointedBlock: bigint | undefined = durableCursor;
  let pendingEmptyBlock: bigint | undefined;
  let emptyChunksSinceCheckpoint = 0;
  let historyIncomplete = false;
  let rpcRangeTooSmall = false;
  let chunksScanned = 0;
  let chunkSize = initialChunkSize;
  let lastRpcError: SanitizedRpcError | undefined;

  const persistGlobalCursor = async (block: bigint): Promise<boolean> => {
    try {
      await durableStore.mergeWrite(GLOBAL_CURSOR_KEY, [], block);
      lastCheckpointedBlock = block;
      pendingEmptyBlock = undefined;
      emptyChunksSinceCheckpoint = 0;
      return true;
    } catch {
      persistenceFailed = true;
      historyIncomplete = true;
      return false;
    }
  };

  while (
    cursor <= latestBlock &&
    chunksScanned < maxChunks &&
    Date.now() - startedAt < timeBudgetMs
  ) {
    const matchedResume = findMatchingResumeMarker(
      resumeMarkers,
      cursor,
      latestBlock,
      chunkSize
    );
    const spanEnd = cursor + chunkSize - BigInt(1);
    const chunkEnd = matchedResume
      ? matchedResume.end
      : spanEnd < latestBlock
        ? spanEnd
        : latestBlock;

    let convertedLogs: any[];
    let rebalancedLogs: any[];
    let configuredLogs: any[];

    try {
      [convertedLogs, rebalancedLogs, configuredLogs] = await Promise.all([
        client.getLogs({
          address: METOKEN_DIAMOND_BASE,
          event: STOCK_INVENTORY_EVENTS_ABI[0],
          fromBlock: cursor,
          toBlock: chunkEnd,
        }),
        client.getLogs({
          address: METOKEN_DIAMOND_BASE,
          event: STOCK_INVENTORY_EVENTS_ABI[1],
          fromBlock: cursor,
          toBlock: chunkEnd,
        }),
        client.getLogs({
          address: METOKEN_DIAMOND_BASE,
          event: STOCK_INVENTORY_EVENTS_ABI[2],
          fromBlock: cursor,
          toBlock: chunkEnd,
        }),
      ]);
    } catch (err) {
      if (
        isRangeLimitError(err) &&
        chunkSize > STOCK_INVENTORY_MIN_CHUNK_SIZE
      ) {
        const halved = chunkSize / BigInt(2);
        chunkSize =
          halved >= STOCK_INVENTORY_MIN_CHUNK_SIZE
            ? halved
            : STOCK_INVENTORY_MIN_CHUNK_SIZE;
        if (chunkSize === STOCK_INVENTORY_MIN_CHUNK_SIZE) {
          rpcRangeTooSmall = true;
        }
        continue;
      }
      if (isRangeLimitError(err)) {
        rpcRangeTooSmall = true;
      }
      historyIncomplete = true;
      lastRpcError = extractSanitizedRpcError(err, 'eth_getLogs');
      break;
    }

    const chunkStocksByMeToken = new Map<string, Map<string, Address>>();
    for (const log of convertedLogs) {
      recordInto(chunkStocksByMeToken, log?.args?.meToken, log?.args?.stockOut);
    }
    for (const log of rebalancedLogs) {
      recordInto(chunkStocksByMeToken, log?.args?.meToken, log?.args?.stock);
    }
    for (const log of configuredLogs) {
      const list = log?.args?.basketStocks as Address[] | undefined;
      if (Array.isArray(list)) {
        for (const stock of list) {
          recordInto(chunkStocksByMeToken, log?.args?.meToken, stock);
        }
      }
    }

    if (chunkStocksByMeToken.size > 0) {
      // Sort deterministically by lowercased meToken address and hash the full
      // (meToken -> stocks) event set so a resume count is ONLY reused when both
      // the exact [cursor, chunkEnd] range AND the fetched event set match.
      const entries = Array.from(chunkStocksByMeToken.entries()).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0
      );
      const eventSetHash = computeChunkEventSetHash(entries);
      const verifiedCompleted = findVerifiedResumeCount(
        resumeMarkers,
        cursor,
        chunkEnd,
        eventSetHash
      );
      const startIndex = Math.min(verifiedCompleted, entries.length);

      let completedCount = startIndex;
      let chunkBudgetExceeded = false;
      let chunkWriteFailed = false;

      for (let i = startIndex; i < entries.length; i += writeBatchSize) {
        if (Date.now() - startedAt >= timeBudgetMs) {
          chunkBudgetExceeded = true;
          break;
        }
        const batch = entries.slice(i, i + writeBatchSize);
        try {
          await Promise.all(
            batch.map(([mtKey, stockMap]) =>
              durableStore.mergeWrite(
                mtKey as Address,
                Array.from(stockMap.values()),
                chunkEnd
              )
            )
          );
        } catch {
          chunkWriteFailed = true;
          persistenceFailed = true;
          break;
        }

        completedCount = i + batch.length;
        // Persist intra-chunk resume progress bound to cursor, chunkEnd, and eventSetHash
        // whenever more batches remain in this chunk.
        if (completedCount < entries.length) {
          try {
            const markerTag = `${cursor.toString()}:${chunkEnd.toString()}:${eventSetHash}:${completedCount}`;
            await durableStore.mergeWrite(
              GLOBAL_CHUNK_RESUME_KEY,
              [markerTag as Address],
              chunkEnd
            );
            resumeMarkers.push({
              start: cursor,
              end: chunkEnd,
              eventSetHash,
              completed: completedCount,
            });
          } catch {
            chunkWriteFailed = true;
            persistenceFailed = true;
            break;
          }
        }
      }

      if (chunkBudgetExceeded || chunkWriteFailed) {
        historyIncomplete = true;
        break;
      }

      const cursorSaved = await persistGlobalCursor(chunkEnd);
      if (!cursorSaved) {
        break;
      }

      for (const [mtKey, stockMap] of entries) {
        for (const stock of stockMap.values()) {
          recordInto(allStocksByMeToken, mtKey as Address, stock);
        }
      }

      cursor = chunkEnd + BigInt(1);
      chunksScanned += 1;
    } else {
      pendingEmptyBlock = chunkEnd;
      emptyChunksSinceCheckpoint += 1;
      cursor = chunkEnd + BigInt(1);
      chunksScanned += 1;

      if (
        emptyChunksSinceCheckpoint >= EMPTY_CHUNK_CHECKPOINT_INTERVAL ||
        cursor > latestBlock ||
        chunksScanned >= maxChunks ||
        Date.now() - startedAt >= timeBudgetMs
      ) {
        const cursorSaved = await persistGlobalCursor(pendingEmptyBlock);
        if (!cursorSaved) {
          break;
        }
      }
    }
  }

  // Flush any remaining empty-chunk progress that has not yet been checkpointed.
  if (
    pendingEmptyBlock !== undefined &&
    !persistenceFailed &&
    (lastCheckpointedBlock === undefined ||
      pendingEmptyBlock > lastCheckpointedBlock)
  ) {
    await persistGlobalCursor(pendingEmptyBlock);
  }

  if (cursor <= latestBlock) {
    historyIncomplete = true;
  }

  const outMap: Record<string, Address[]> = {};
  for (const [mtKey, stockMap] of allStocksByMeToken.entries()) {
    outMap[mtKey] = Array.from(stockMap.values());
  }

  const startBaseline =
    durableCursor ?? STOCK_FACET_DEPLOY_BLOCK - BigInt(1);
  const blocksScanned =
    lastCheckpointedBlock !== undefined && lastCheckpointedBlock > startBaseline
      ? lastCheckpointedBlock - startBaseline
      : BigInt(0);
  const backlogBlocks =
    lastCheckpointedBlock !== undefined
      ? latestBlock > lastCheckpointedBlock
        ? latestBlock - lastCheckpointedBlock
        : BigInt(0)
      : latestBlock - STOCK_FACET_DEPLOY_BLOCK + BigInt(1);

  const backlogGrowing =
    previousBacklogBlocks !== undefined &&
    previousBacklogBlocks > BigInt(0) &&
    backlogBlocks > previousBacklogBlocks;

  const incomplete = historyIncomplete || persistenceFailed;
  const fallingBehind =
    rpcRangeTooSmall ||
    backlogGrowing ||
    (incomplete && backlogBlocks > BigInt(0) && blocksScanned < minBlocksPerRun);

  return {
    stocksByMeToken: outMap,
    lastScannedBlock: lastCheckpointedBlock,
    blocksScanned,
    backlogBlocks,
    previousBacklogBlocks,
    backlogGrowing,
    fallingBehind,
    headReadFailed: false,
    historyIncomplete: incomplete,
    rpcRangeTooSmall,
    ...(lastRpcError ? { lastRpcError } : {}),
  };
}
