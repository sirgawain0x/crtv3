import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, zeroAddress, type TransactionReceipt,
} from "viem";
import { describe, expect, it } from "vitest";
import { getUsdcTokenContract } from "@/lib/contracts/USDCToken";
import {
  buildCommentTipTransfer,
  COMMENT_TIP_PENDING_TTL_MS,
  commentTipStillPendingMessage,
  createCommentTipReservationId,
  getCommentTipAmount,
  getCommentTipCents,
  getCommentTipRecipient,
  getCommentTipReservationCreatedAt,
  hasCommentTipTransfer,
  isCommentTipPendingExpired,
  isCommentTipReservationAgeExpired,
  isLegacyV4UnsubmittedReservation,
} from "./comment-tip";

const sender = "0x1111111111111111111111111111111111111111";
const author = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
const usdc = getUsdcTokenContract("base");

describe("comment tips", () => {
  it("selects a penny for a tap, one cent per full second, and caps at five", () => {
    const times = [0, 150, 999, 1000, 1999, 2000, 3000, 4000, 5000, 60_000];
    expect(times.map(getCommentTipCents)).toEqual([1, 1, 1, 1, 1, 2, 3, 4, 5, 5]);
    expect(times.map((ms) => getCommentTipAmount(getCommentTipCents(ms)))).toEqual(
      [10_000n, 10_000n, 10_000n, 10_000n, 10_000n, 20_000n, 30_000n, 40_000n, 50_000n, 50_000n],
    );
  });

  it("only offers a tip to a different, valid nonzero wallet", () => {
    expect(getCommentTipRecipient(author, sender)).toBe(author);
    expect(getCommentTipRecipient(author, null)).toBeNull();
    expect(getCommentTipRecipient(sender, sender)).toBeNull();
    expect(getCommentTipRecipient(zeroAddress, sender)).toBeNull();
    expect(getCommentTipRecipient("invalid", sender)).toBeNull();
  });

  it("uses Base USDC with the exact author and amount, and transfers no native currency", () => {
    const call = buildCommentTipTransfer(author, 1_230_000n);
    expect(call.target).toBe(usdc.address);
    expect(call.value).toBe(0n);
    expect(decodeFunctionData({ abi: usdc.abi, data: call.data })).toEqual({
      functionName: "transfer",
      args: [author, 1_230_000n],
    });
  });

  it("verifies the exact token, payer, author, and amount in a successful receipt", () => {
    const log = {
      address: usdc.address,
      topics: encodeEventTopics({ abi: usdc.abi, eventName: "Transfer", args: { from: sender, to: author } }),
      data: encodeAbiParameters([{ type: "uint256" }], [1_230_000n]),
    } as TransactionReceipt["logs"][number];
    const receipt = { status: "success", logs: [log] } as const;
    const check = { ...receipt, logs: [...receipt.logs] };
    expect(hasCommentTipTransfer(check, sender, author, 1_230_000n)).toBe(true);
    expect(hasCommentTipTransfer(check, sender, other, 1_230_000n)).toBe(false);
    expect(hasCommentTipTransfer(check, other, author, 1_230_000n)).toBe(false);
    expect(hasCommentTipTransfer(check, sender, author, 2n)).toBe(false);
    expect(hasCommentTipTransfer({ ...check, status: "reverted" }, sender, author, 1_230_000n)).toBe(false);
    expect(hasCommentTipTransfer({
      ...check, logs: [{ ...log, address: other }],
    }, sender, author, 1_230_000n)).toBe(false);
  });
});

describe("comment tip reservations", () => {
  it("treats fresh v7 reservations as active and expired ones as reclaimable", () => {
    const now = Date.now();
    const freshId = createCommentTipReservationId(now);
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 1);
    const base = { tx_hash: null as const, operation_id: null as const };

    expect(getCommentTipReservationCreatedAt(freshId)).toBe(now);
    expect(isCommentTipPendingExpired({ ...base, reservation_id: freshId }, now)).toBe(false);
    expect(isCommentTipPendingExpired({ ...base, reservation_id: staleId }, now)).toBe(true);
    expect(isCommentTipReservationAgeExpired(staleId, now)).toBe(true);
    expect(isCommentTipReservationAgeExpired(freshId, now)).toBe(false);
  });

  it("does not TTL-expire v7 reservations after an operation hash is recorded", () => {
    const now = Date.now();
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 1);
    expect(isCommentTipPendingExpired({
      reservation_id: staleId, tx_hash: null, operation_id: `0x${"bb".repeat(32)}`,
    }, now)).toBe(false);
  });

  it("never TTL-expires legacy v4 reservations but flags them for cross-comment replace", () => {
    const legacyId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
    const nullOp = { reservation_id: legacyId, tx_hash: null as const, operation_id: null as const };
    expect(isCommentTipPendingExpired(nullOp)).toBe(false);
    expect(isLegacyV4UnsubmittedReservation(nullOp)).toBe(true);
    expect(isLegacyV4UnsubmittedReservation({
      reservation_id: legacyId, tx_hash: null, operation_id: "batch-id",
    })).toBe(false);
    const freshV7 = createCommentTipReservationId(Date.now());
    expect(isLegacyV4UnsubmittedReservation({
      reservation_id: freshV7, tx_hash: null, operation_id: null,
    })).toBe(false);
  });

  it("describes in-flight wallet status without implying TTL auto-release while a calls ID is recorded", () => {
    const message = commentTipStillPendingMessage();
    expect(message).toBe(
      "This tip is still processing in the wallet. Check status again soon. The hold stays in place until the wallet reports a final result.",
    );
    expect(message).not.toContain("released automatically");
  });
});