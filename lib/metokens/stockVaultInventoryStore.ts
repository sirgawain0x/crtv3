import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Address } from 'viem';
import { supabaseService } from '@/lib/sdk/supabase/service';
import { serverLogger } from '@/lib/utils/logger';

export interface PersistedVaultInventory {
  stocks: Address[];
  lastScannedBlock: bigint;
}

export interface DurableVaultInventoryStore {
  read(meTokenAddress: Address): Promise<PersistedVaultInventory | null>;
  mergeWrite(
    meTokenAddress: Address,
    incomingStocks: Address[],
    incomingLastBlock: bigint
  ): Promise<PersistedVaultInventory>;
}

function mergeRecords(
  existing: PersistedVaultInventory | null,
  incomingStocks: Address[],
  incomingLastBlock: bigint
): PersistedVaultInventory {
  const union = new Map<string, Address>();
  for (const s of existing?.stocks ?? []) {
    union.set(s.toLowerCase(), s);
  }
  for (const s of incomingStocks) {
    union.set(s.toLowerCase(), s);
  }
  return {
    stocks: Array.from(union.values()),
    lastScannedBlock:
      existing && existing.lastScannedBlock > incomingLastBlock
        ? existing.lastScannedBlock
        : incomingLastBlock,
  };
}

/**
 * Durable Supabase-backed store (`public.metoken_stock_vault_inventory`) using the
 * atomic Postgres RPC `merge_metoken_stock_vault_inventory`.
 *
 * Surfaces persistence errors by logging and throwing so callers mark `historyIncomplete`
 * instead of silently discarding durability failures.
 */
export function createSupabaseInventoryStore(): DurableVaultInventoryStore | null {
  if (!supabaseService) return null;
  const client = supabaseService;

  return {
    async read(meTokenAddress: Address): Promise<PersistedVaultInventory | null> {
      const { data, error } = await client
        .from('metoken_stock_vault_inventory')
        .select('stocks, last_scanned_block')
        .eq('me_token_address', meTokenAddress.toLowerCase())
        .maybeSingle();

      if (error) {
        serverLogger.error('Failed to read Stock Vault durable inventory:', error);
        throw new Error(`Inventory store read failed: ${error.message}`);
      }
      if (!data) return null;
      const stocks = Array.isArray(data.stocks)
        ? data.stocks.filter((s: unknown): s is Address => typeof s === 'string')
        : [];
      return {
        stocks,
        lastScannedBlock: BigInt(String(data.last_scanned_block)),
      };
    },

    async mergeWrite(
      meTokenAddress: Address,
      incomingStocks: Address[],
      incomingLastBlock: bigint
    ): Promise<PersistedVaultInventory> {
      const { data, error } = await client.rpc(
        'merge_metoken_stock_vault_inventory',
        {
          p_me_token_address: meTokenAddress.toLowerCase(),
          p_stocks: incomingStocks.map((s) => s.toLowerCase()),
          p_last_scanned_block: Number(incomingLastBlock),
        }
      );

      if (error) {
        serverLogger.error('Failed to persist Stock Vault durable inventory:', error);
        throw new Error(`Inventory store merge failed: ${error.message}`);
      }

      const row = Array.isArray(data) ? data[0] : data;
      const stocks = Array.isArray(row?.stocks)
        ? row.stocks.filter((s: unknown): s is Address => typeof s === 'string')
        : incomingStocks;
      const persistedBlock =
        row?.last_scanned_block !== undefined && row?.last_scanned_block !== null
          ? BigInt(String(row.last_scanned_block))
          : incomingLastBlock;

      return {
        stocks,
        lastScannedBlock: persistedBlock,
      };
    },
  };
}

const fileWriteQueues = new Map<string, Promise<unknown>>();

function serializeFileOperation<T>(
  filePath: string,
  operation: () => Promise<T>
): Promise<T> {
  const normalized = path.resolve(filePath);
  const previous = fileWriteQueues.get(normalized) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  const cleanup = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (fileWriteQueues.get(normalized) === cleanup) {
        fileWriteQueues.delete(normalized);
      }
    });
  fileWriteQueues.set(normalized, cleanup);
  return next;
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  );
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Durable JSON file-backed store used when Supabase service credentials are not configured
 * (local dev, self-hosted Node, and restart-persistence integration tests).
 *
 * Serializes all read-modify-write operations per file path across store instances and
 * writes atomically via temp-file rename so concurrent requests cannot lose holdings
 * history or expose partially written JSON.
 */
export function createFileInventoryStore(
  filePath?: string
): DurableVaultInventoryStore {
  const resolvedPath =
    filePath ||
    process.env.STOCK_VAULT_INVENTORY_STORE_PATH?.trim() ||
    path.join(os.tmpdir(), 'crtv3-stock-vault-inventory.json');

  async function readAll(): Promise<
    Record<string, { stocks: Address[]; lastScannedBlock: string }>
  > {
    try {
      const raw = await fs.readFile(resolvedPath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err: any) {
      if (err?.code === 'ENOENT') return {};
      throw err;
    }
  }

  return {
    async read(meTokenAddress: Address): Promise<PersistedVaultInventory | null> {
      const all = await readAll();
      const entry = all[meTokenAddress.toLowerCase()];
      if (!entry || !Array.isArray(entry.stocks)) return null;
      return {
        stocks: entry.stocks.filter((s): s is Address => typeof s === 'string'),
        lastScannedBlock: BigInt(entry.lastScannedBlock),
      };
    },

    async mergeWrite(
      meTokenAddress: Address,
      incomingStocks: Address[],
      incomingLastBlock: bigint
    ): Promise<PersistedVaultInventory> {
      return serializeFileOperation(resolvedPath, async () => {
        const all = await readAll();
        const key = meTokenAddress.toLowerCase();
        const existingEntry = all[key];
        const existing: PersistedVaultInventory | null =
          existingEntry && Array.isArray(existingEntry.stocks)
            ? {
                stocks: existingEntry.stocks,
                lastScannedBlock: BigInt(existingEntry.lastScannedBlock),
              }
            : null;
        const merged = mergeRecords(existing, incomingStocks, incomingLastBlock);
        all[key] = {
          stocks: merged.stocks,
          lastScannedBlock: merged.lastScannedBlock.toString(),
        };
        await writeFileAtomic(resolvedPath, JSON.stringify(all));
        return merged;
      });
    },
  };
}

export function getDefaultDurableInventoryStore(): DurableVaultInventoryStore {
  return createSupabaseInventoryStore() ?? createFileInventoryStore();
}
