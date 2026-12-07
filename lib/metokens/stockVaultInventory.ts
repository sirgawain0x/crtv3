import type { Address } from 'viem';
import { METOKEN_DIAMOND_BASE } from '@/lib/contracts/metokens/deployments';
import { STOCK_INVENTORY_EVENTS_ABI } from '@/lib/contracts/metokens/stockFacet';

/** Base Mainnet block where Phase 1 StockFacet was installed via diamondCut. */
export const STOCK_FACET_DEPLOY_BLOCK = BigInt(66_256_702);

/** Initial bounded block span per eth_getLogs request. */
export const STOCK_INVENTORY_LOG_CHUNK_SIZE = BigInt(10_000);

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
}

interface LogClientLike {
  getBlockNumber?: () => Promise<bigint>;
  getLogs?: (params: any) => Promise<any[]>;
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
  meTokenAddress: Address
): Promise<VaultInventoryScanResult> {
  const key = meTokenAddress.toLowerCase();
  const existingFlight = inFlightScans.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async (): Promise<VaultInventoryScanResult> => {
    const cached = readPersistedInventory(key);
    const discovered = new Map<string, Address>();
    for (const s of cached?.stocks ?? []) {
      discovered.set(s.toLowerCase(), s);
    }

    if (
      typeof client.getLogs !== 'function' ||
      typeof client.getBlockNumber !== 'function'
    ) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: true,
      };
    }

    let latestBlock: bigint;
    try {
      latestBlock = await client.getBlockNumber();
    } catch {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: true,
      };
    }

    if (latestBlock < STOCK_FACET_DEPLOY_BLOCK) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: false,
      };
    }

    let cursor = cached
      ? cached.lastScannedBlock + BigInt(1)
      : STOCK_FACET_DEPLOY_BLOCK;

    if (cursor > latestBlock) {
      return {
        stocks: Array.from(discovered.values()),
        historyIncomplete: false,
      };
    }

    let lastGoodBlock =
      cached?.lastScannedBlock ?? STOCK_FACET_DEPLOY_BLOCK - BigInt(1);
    let historyIncomplete = false;
    let chunksScanned = 0;
    let chunkSize = STOCK_INVENTORY_LOG_CHUNK_SIZE;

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
        break;
      }
    }

    if (cursor <= latestBlock) {
      historyIncomplete = true;
    }

    if (lastGoodBlock >= STOCK_FACET_DEPLOY_BLOCK) {
      const merged = mergeAndPersistInventory(
        key,
        Array.from(discovered.values()),
        lastGoodBlock
      );
      return {
        stocks: merged.stocks,
        historyIncomplete,
      };
    }

    const latestCached = readPersistedInventory(key);
    for (const s of latestCached?.stocks ?? []) {
      discovered.set(s.toLowerCase(), s);
    }
    return {
      stocks: Array.from(discovered.values()),
      historyIncomplete,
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
