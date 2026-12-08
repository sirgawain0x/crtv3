import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMENT_TIP_PENDING_TTL_MS,
  createCommentTipReservationId,
  type CommentTipRecord,
} from "@/lib/video/comment-tip";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getOwner: vi.fn(),
  getWallet: vi.fn(),
}));

vi.mock("@/lib/sdk/supabase/service", () => ({ supabaseService: { from: mocks.from } }));
vi.mock("@/lib/auth/privy-server-auth", () => ({ getPrivyUserId: mocks.getOwner }));
vi.mock("@/lib/auth/require-wallet", () => ({
  WalletAuthError: class extends Error {},
  requireWalletAuth: mocks.getWallet,
}));
vi.mock("@/lib/middleware/rateLimit", () => ({ rateLimiters: { standard: vi.fn(), generous: vi.fn() } }));
vi.mock("@/lib/viem", () => ({
  publicClient: { getTransactionReceipt: vi.fn() },
  fallbackPublicClient: { getTransactionReceipt: vi.fn() },
}));

const payer = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const owner = "did:privy:sender";
const url = "https://tv.creativeplatform.xyz/api/video-comments/tips";
const comment = { video_asset_id: 9, commenter_address: recipient };
const now = Date.UTC(2026, 11, 8, 12, 0, 0);

function reserveRequest(commentId = 1) {
  return POST(new NextRequest(url, {
    method: "POST",
    body: JSON.stringify({ action: "reserve", commentId, cents: 2 }),
  }));
}

function releaseRequest(reservationId: string, commentId = 1) {
  return POST(new NextRequest(url, {
    method: "POST",
    body: JSON.stringify({ action: "release", commentId, reservationId }),
  }));
}

function pendingTip(overrides: Partial<CommentTipRecord> & Pick<CommentTipRecord, "comment_id" | "reservation_id">): CommentTipRecord {
  return {
    payer, recipient, cents: 2, tx_hash: null, operation_id: null,
    ...overrides,
  };
}

function chainMock() {
  const chain: { eq: ReturnType<typeof vi.fn>; is: ReturnType<typeof vi.fn>; maybeSingle?: ReturnType<typeof vi.fn> } = {
    eq: vi.fn(),
    is: vi.fn(),
  };
  chain.eq.mockReturnValue(chain);
  chain.is.mockReturnValue(chain);
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  mocks.getOwner.mockResolvedValue(owner);
  mocks.getWallet.mockResolvedValue({ address: payer });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("tip reservation lifecycle", () => {
  it("reclaims a stale pending row and reserves again", async () => {
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 60_000);
    const stale = pendingTip({ comment_id: 2, reservation_id: staleId });
    const inserted = pendingTip({ comment_id: 1, reservation_id: createCommentTipReservationId(now) });
    const deleteChain = chainMock();
    deleteChain.is.mockReturnValueOnce(deleteChain).mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const insert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      })),
    }));
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const tipForRecipient = chainMock();
    tipForRecipient.maybeSingle = vi.fn()
      .mockResolvedValueOnce({ data: stale, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    let tipQuery = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return {
        select: vi.fn(() => {
          tipQuery += 1;
          return tipQuery === 1 ? tipForComment : tipForRecipient;
        }),
        insert,
        delete: remove,
      };
    });

    const response = await reserveRequest();
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(insert).toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ reserved: true, tip: { comment_id: 1 } });
  });

  it("replaces a legacy v4 unsubmitted blocker when tipping another comment by the same author", async () => {
    const legacyId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
    const legacy = pendingTip({ comment_id: 2, reservation_id: legacyId });
    const inserted = pendingTip({ comment_id: 1, reservation_id: createCommentTipReservationId(now) });
    const deleteChain = chainMock();
    deleteChain.is
      .mockReturnValueOnce(deleteChain)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const insert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      })),
    }));
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const tipForRecipient = chainMock();
    tipForRecipient.maybeSingle = vi.fn().mockResolvedValue({ data: legacy, error: null });
    let tipQuery = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return {
        select: vi.fn(() => {
          tipQuery += 1;
          return tipQuery === 1 ? tipForComment : tipForRecipient;
        }),
        insert,
        delete: remove,
      };
    });

    const response = await reserveRequest();
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(deleteChain.is).toHaveBeenCalledWith("operation_id", null);
    expect(insert).toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ reserved: true, tip: { comment_id: 1 } });
  });

  it("replaces another comment's unsubmitted null-operation blocker for the same recipient", async () => {
    const freshId = createCommentTipReservationId(now - 60_000);
    const fresh = pendingTip({ comment_id: 2, reservation_id: freshId });
    const inserted = pendingTip({ comment_id: 1, reservation_id: createCommentTipReservationId(now) });
    const deleteChain = chainMock();
    deleteChain.is
      .mockReturnValueOnce(deleteChain)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const insert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      })),
    }));
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const tipForRecipient = chainMock();
    tipForRecipient.maybeSingle = vi.fn().mockResolvedValue({ data: fresh, error: null });
    let tipQuery = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return {
        select: vi.fn(() => {
          tipQuery += 1;
          return tipQuery === 1 ? tipForComment : tipForRecipient;
        }),
        insert,
        delete: remove,
      };
    });

    const response = await reserveRequest();
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(insert).toHaveBeenCalled();
  });

  it("reclaims a stale same-comment row after offchain failure cleared the calls ID", async () => {
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 60_000);
    const stale = pendingTip({ comment_id: 1, reservation_id: staleId, operation_id: null });
    const inserted = pendingTip({ comment_id: 1, reservation_id: createCommentTipReservationId(now) });
    const deleteChain = chainMock();
    deleteChain.is
      .mockReturnValueOnce(deleteChain)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const insert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      })),
    }));
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: stale, error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return { select: vi.fn(() => tipForComment), insert, delete: remove };
    });

    const response = await reserveRequest(1);
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ reserved: true, tip: { comment_id: 1 } });
  });

  it("keeps the same-comment pending row instead of replacing it", async () => {
    const existingId = createCommentTipReservationId(now - 60_000);
    const existing = pendingTip({ comment_id: 1, reservation_id: existingId });
    const insert = vi.fn();
    const remove = vi.fn();
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: existing, error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return { select: vi.fn(() => tipForComment), insert, delete: remove };
    });

    const response = await reserveRequest(1);
    expect(response.status).toBe(200);
    expect(insert).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ reserved: false, tip: { comment_id: 1, reservation_id: existingId } });
  });

  it("only deletes unsubmitted rows during TTL reclaim", async () => {
    const staleId = createCommentTipReservationId(now - COMMENT_TIP_PENDING_TTL_MS - 60_000);
    const stale = pendingTip({ comment_id: 2, reservation_id: staleId });
    const deleteChain = chainMock();
    deleteChain.is.mockReturnValueOnce(deleteChain).mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const inserted = pendingTip({ comment_id: 1, reservation_id: createCommentTipReservationId(now) });
    const insert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      })),
    }));
    const videoComments = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: comment, error: null }),
    };
    const tipForComment = chainMock();
    tipForComment.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const tipForRecipient = chainMock();
    tipForRecipient.maybeSingle = vi.fn()
      .mockResolvedValueOnce({ data: stale, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    let tipQuery = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === "video_comments") return videoComments;
      return {
        select: vi.fn(() => {
          tipQuery += 1;
          return tipQuery === 1 ? tipForComment : tipForRecipient;
        }),
        insert,
        delete: remove,
      };
    });

    await reserveRequest();
    expect(deleteChain.is).toHaveBeenCalledWith("operation_id", null);
  });

  it("refuses release when a calls ID is already stored", async () => {
    const reservationId = createCommentTipReservationId(now);
    const tip = pendingTip({
      comment_id: 1, reservation_id: reservationId, operation_id: `0x${"aa".repeat(32)}`,
    });
    const findSelect = chainMock();
    findSelect.maybeSingle = vi.fn().mockResolvedValue({ data: tip, error: null });
    const remove = vi.fn();
    mocks.from.mockReturnValue({ select: () => findSelect, delete: remove });

    const response = await releaseRequest(reservationId);
    expect(response.status).toBe(409);
    expect(remove).not.toHaveBeenCalled();
  });
});