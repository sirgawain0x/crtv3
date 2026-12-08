import { describe, expect, it } from "vitest";
import {
  COMMENT_TIP_PENDING_TTL_MS,
  createCommentTipReservationId,
  getCommentTipReservationCreatedAt,
  isCommentTipPendingExpired,
} from "./comment-tip";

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

  it("never TTL-expires legacy v4 reservations", () => {
    const legacyId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
    expect(isCommentTipPendingExpired({
      reservation_id: legacyId, tx_hash: null, operation_id: null,
    })).toBe(false);
    expect(isCommentTipPendingExpired({
      reservation_id: legacyId, tx_hash: null, operation_id: "batch-id",
    })).toBe(false);
  });
});