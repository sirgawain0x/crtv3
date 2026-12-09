import { type Hash, type TransactionReceipt } from "viem";
import { getAlchemyApiKey } from "@/lib/web3/alchemy-key";

/** Example from Alchemy `wallet_getCallsStatus` docs (64-byte-style hex calls ID). */
export const ALCHEMY_DOCUMENTED_CALLS_ID =
  "0x0000000000000000000000000000000000000000000000000000000000066eee1057eff9529142aa3b74adcaacfce5b99a09d80c9f2e38e35ea1f27535e61477";

export type WalletCallsLog = {
  address: string;
  topics: string[];
  data: string;
};

export type WalletCallsReceipt = {
  status?: string;
  transactionHash?: string;
  logs?: WalletCallsLog[];
};

export type WalletCallsStatusResult = {
  id: string;
  status: number;
  details?: {
    type?: string;
    data?: {
      /** Documented userOpHash for this call batch (not the calls ID). */
      hash?: string;
    };
  };
  receipts?: WalletCallsReceipt[];
};

/** EIP-5792 category: 100 — batch received, execution not complete onchain. */
export function isWalletCallsStatusPending(status: number): boolean {
  return status >= 100 && status < 200;
}

/** EIP-5792: 200 confirmed or 600 partial — verify receipts before settling. */
export function isWalletCallsStatusVerifyReceipts(status: number): boolean {
  return status === 200 || status === 600;
}

/** EIP-5792: 400 — batch not included onchain; wallet will not retry (offchain failure). */
export function isWalletCallsStatusOffchainFailure(status: number): boolean {
  return status === 400;
}

/** EIP-5792: 500 — batch reverted completely (only gas-related changes may be onchain). */
export function isWalletCallsStatusFullyReverted(status: number): boolean {
  return status === 500;
}

/** Status codes confirm maps to pending, abandon, or delete — not retry-only unknowns (e.g. 410, 701). */
export function isWalletCallsStatusActionable(status: number): boolean {
  return isWalletCallsStatusPending(status) ||
    isWalletCallsStatusOffchainFailure(status) ||
    isWalletCallsStatusFullyReverted(status) ||
    isWalletCallsStatusVerifyReceipts(status);
}

/** EIP-5792: 400 offchain failure, 500 full revert, or 200/600 without expected transfer — do not re-record calls ID. */
export function walletCallsStatusRefusesResubmit(
  status: number,
  hasMatchingTipTransfer: boolean,
): boolean {
  if (isWalletCallsStatusFullyReverted(status)) return true;
  if (isWalletCallsStatusOffchainFailure(status)) return !hasMatchingTipTransfer;
  if (isWalletCallsStatusVerifyReceipts(status)) return !hasMatchingTipTransfer;
  return false;
}

/** 1xx, 400 offchain failure, unknown codes, or missing status — keep row pending (409). */
export function isWalletCallsStatusKeepPending(status: number | undefined): boolean {
  if (status === undefined || Number.isNaN(status)) return true;
  if (isWalletCallsStatusPending(status)) return true;
  if (status === 400) return true;
  if (isWalletCallsStatusVerifyReceipts(status)) return false;
  if (isWalletCallsStatusFullyReverted(status)) return false;
  return true;
}

export async function fetchWalletCallsStatus(callId: string): Promise<WalletCallsStatusResult> {
  const apiKey = getAlchemyApiKey();
  if (!apiKey) throw new Error("Alchemy API key is not configured");
  const response = await fetch(`https://api.g.alchemy.com/v2/${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept-Encoding": "gzip" },
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "wallet_getCallsStatus",
      params: [callId],
    }),
  });
  if (!response.ok) {
    throw new Error(`wallet_getCallsStatus failed: ${response.status} ${response.statusText}`);
  }
  const payload = await response.json() as {
    result?: WalletCallsStatusResult;
    error?: { message: string };
  };
  if (payload.error) throw new Error(payload.error.message);
  if (!payload.result) throw new Error("wallet_getCallsStatus returned no result");
  return payload.result;
}

export function walletCallsReceiptForTipTransfer(
  result: WalletCallsStatusResult,
): { receipt: Pick<TransactionReceipt, "status" | "logs">; txHash: Hash | null } {
  const onchain = result.receipts?.find((entry) => entry.transactionHash);
  const logs = (onchain?.logs ?? []).map((log) => ({
    address: log.address as `0x${string}`,
    topics: log.topics as [`0x${string}`, ...`0x${string}`[]],
    data: log.data as `0x${string}`,
    blockHash: "0x" as `0x${string}`,
    blockNumber: 0n,
    logIndex: 0,
    transactionHash: (onchain?.transactionHash ?? "0x") as `0x${string}`,
    transactionIndex: 0,
    removed: false,
  }));
  const success = onchain?.status === "0x1";
  return {
    receipt: { status: success ? "success" : "reverted", logs },
    txHash: onchain?.transactionHash ? (onchain.transactionHash.toLowerCase() as Hash) : null,
  };
}