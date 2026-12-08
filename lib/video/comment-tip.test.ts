import { encodeAbiParameters, encodeEventTopics } from "viem";
import { describe, expect, it } from "vitest";
import {
  COMMENT_TIP_PENDING_TTL_MS,
  createCommentTipReservationId,
  getCommentTipReservationCreatedAt,
  getUserOperationSuccess,
  isCommentTipPendingExpired,
} from "./comment-tip";

const payer = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";

describe("comment tip reservations", () => {
  it("treats fresh v7 reservations as active and expired ones as reclaimable", () => {
    const now = Date.now();
    const freshId = createCommentTipReservationId(now);
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 1);
    const base = { tx_hash: null as const, operation_id: null as const };

    expect(getCommentTipReservationCreatedAt(freshId)).toBe(now);
    expect(isCommentTipPendingExpired({ ...base, reservation_id: freshId }, now)).toBe(false);
    expect(isCommentTipPendingExpired({ ...base, reservation_id: staleId }, now)).toBe(true);
  });

  it("does not TTL-expire v7 reservations after an operation hash is recorded", () => {
    const now = Date.now();
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 1);
    expect(isCommentTipPendingExpired({
      reservation_id: staleId, tx_hash: null, operation_id: `0x${"bb".repeat(32)}`,
    }, now)).toBe(false);
  });

  it("reclaims legacy v4 reservations only before an operation hash exists", () => {
    const legacyId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
    expect(isCommentTipPendingExpired({
      reservation_id: legacyId, tx_hash: null, operation_id: null,
    })).toBe(true);
    expect(isCommentTipPendingExpired({
      reservation_id: legacyId, tx_hash: null, operation_id: "batch-id",
    })).toBe(false);
  });
});

describe("getUserOperationSuccess", () => {
  it("returns false when the bundled user operation reverted", () => {
    const userOpHash = `0x${"aa".repeat(32)}` as const;
    const eventAbi = [{
      type: "event" as const,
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
    }];
    const success = getUserOperationSuccess({
      logs: [{
        address: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
        topics: encodeEventTopics({
          abi: eventAbi,
          eventName: "UserOperationEvent",
          args: { userOpHash, sender: payer, paymaster: "0x0000000000000000000000000000000000000000" },
        }),
        data: encodeAbiParameters(
          [{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }],
          [0n, false, 0n, 0n],
        ),
        blockHash: "0x01",
        blockNumber: 1n,
        logIndex: 0,
        transactionHash: "0x02",
        transactionIndex: 0,
        removed: false,
      }],
    }, userOpHash);
    expect(success).toBe(false);
  });
});