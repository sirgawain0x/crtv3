import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  isAddress,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hash,
  type TransactionReceipt,
} from "viem";
import { v7 as uuidv7, validate as validateUuid, version as uuidVersion } from "uuid";
import { getUsdcTokenContract } from "@/lib/contracts/USDCToken";
import { appendBuilderCode } from "@/lib/utils/builder-code";

export const COMMENT_TIP_CHAIN_ID = 8453;
/** Pending tip reservations without a confirmed transfer are reclaimable after this window. */
export const COMMENT_TIP_PENDING_TTL_MS = 15 * 60 * 1000;
const usdc = getUsdcTokenContract("base");

const entryPointAddresses = new Set([
  "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789",
  "0x0000000071727de22e5e9d8baf0edac6f37da032",
]);

const userOperationEventAbi = [{
  type: "event",
  name: "UserOperationEvent",
  inputs: [
    { indexed: true, name: "userOpHash", type: "bytes32" },
    { indexed: true, name: "sender", type: "address" },
    { indexed: true, name: "paymaster", type: "address" },
    { indexed: false, name: "nonce", type: "uint256" },
    { indexed: false, name: "success", type: "bool" },
    { indexed: false, name: "actualGasCost", type: "uint256" },
    { indexed: false, name: "actualGasUsed", type: "uint256" },
  ],
}] as const;

export function createCommentTipReservationId(msecs = Date.now()): string {
  return uuidv7({ msecs });
}

export function getCommentTipReservationCreatedAt(reservationId: string): number | null {
  if (!validateUuid(reservationId) || uuidVersion(reservationId) !== 7) return null;
  const hex = reservationId.replace(/-/g, "");
  return Number.parseInt(hex.slice(0, 12), 16);
}

export function isCommentTipPendingExpired(
  tip: Pick<CommentTipRecord, "reservation_id" | "tx_hash" | "operation_id">,
  nowMs = Date.now(),
): boolean {
  if (tip.tx_hash) return false;
  // Submitted UserOps must be settled via confirm (or release on-chain failure), not TTL reclaim.
  if (tip.operation_id !== null) return false;
  const createdAt = getCommentTipReservationCreatedAt(tip.reservation_id);
  if (createdAt !== null) {
    return nowMs - createdAt > COMMENT_TIP_PENDING_TTL_MS;
  }
  // Legacy v4 reservations have no embedded time; reclaim only before an op hash is recorded.
  return true;
}

export function getCommentTipRecipient(author: string, sender: string | null): Address | null {
  if (!sender || !isAddress(sender) || !isAddress(author)) return null;
  const recipient = getAddress(author);
  return recipient === zeroAddress || recipient === getAddress(sender) ? null : recipient;
}

export const COMMENT_TIP_MAX_CENTS = 5;
export type CommentTipCents = 1 | 2 | 3 | 4 | 5;

export type CommentTipStatus = "pending" | "confirmed";
export type CommentTipRecord = {
  comment_id: number;
  payer: Address;
  recipient: Address;
  cents: CommentTipCents;
  reservation_id: string;
  operation_id: string | null;
  tx_hash: Hash | null;
};

export function getCommentTipCents(durationMs: number): CommentTipCents {
  return Math.min(COMMENT_TIP_MAX_CENTS, Math.max(1, Math.floor(durationMs / 1000))) as CommentTipCents;
}

export function getCommentTipAmount(cents: CommentTipCents): bigint {
  return BigInt(cents) * 10_000n; // One cent in six-decimal USDC.
}

export function buildCommentTipTransfer(recipient: Address, amount: bigint) {
  return {
    target: usdc.address,
    data: appendBuilderCode(encodeFunctionData({
      abi: usdc.abi,
      functionName: "transfer",
      args: [recipient, amount],
    })),
    value: 0n,
  };
}

/** `true` / `false` when matched; `null` when the receipt has no matching UserOperationEvent. */
export function getUserOperationSuccess(
  receipt: Pick<TransactionReceipt, "logs">,
  userOpHash: string,
): boolean | null {
  const expected = userOpHash.toLowerCase();
  for (const log of receipt.logs) {
    if (!entryPointAddresses.has(log.address.toLowerCase())) continue;
    try {
      const decoded = decodeEventLog({ abi: userOperationEventAbi, data: log.data, topics: log.topics });
      if (decoded.eventName !== "UserOperationEvent") continue;
      if (decoded.args.userOpHash.toLowerCase() !== expected) continue;
      return decoded.args.success;
    } catch {
      continue;
    }
  }
  return null;
}

export function hasCommentTipTransfer(
  receipt: Pick<TransactionReceipt, "status" | "logs">,
  payer: Address,
  recipient: Address,
  amount: bigint,
): boolean {
  if (receipt.status !== "success") return false;
  // A successful bundle transaction alone does not prove our transfer succeeded.
  const logs = receipt.logs.filter((log) => log.address.toLowerCase() === usdc.address.toLowerCase());
  return parseEventLogs({ abi: usdc.abi, eventName: "Transfer", logs }).some(({ args }) =>
    args.from.toLowerCase() === payer.toLowerCase() &&
    args.to.toLowerCase() === recipient.toLowerCase() &&
    args.value === amount,
  );
}
