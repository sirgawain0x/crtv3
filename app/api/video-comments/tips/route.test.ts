import { NextRequest } from "next/server";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUsdcTokenContract } from "@/lib/contracts/USDCToken";
import { ALCHEMY_DOCUMENTED_CALLS_ID } from "@/lib/video/comment-tip-wallet-calls";
import {
  COMMENT_TIP_CALLS_ID_CLEARED_CODE,
  COMMENT_TIP_PENDING_TTL_MS,
  commentTipUnmatchedBatchMessage,
  createCommentTipReservationId,
  type CommentTipRecord,
} from "@/lib/video/comment-tip";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getOwner: vi.fn(),
  getWallet: vi.fn(),
  fetchCallsStatus: vi.fn(),
}));

vi.mock("@/lib/sdk/supabase/service", () => ({ supabaseService: { from: mocks.from } }));
vi.mock("@/lib/auth/privy-server-auth", () => ({ getPrivyUserId: mocks.getOwner }));
vi.mock("@/lib/auth/require-wallet", () => ({
  WalletAuthError: class extends Error {},
  requireWalletAuth: mocks.getWallet,
}));
vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: { standard: vi.fn(), generous: vi.fn() },
}));
vi.mock("@/lib/video/comment-tip-wallet-calls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/comment-tip-wallet-calls")>();
  return { ...actual, fetchWalletCallsStatus: mocks.fetchCallsStatus };
});

const payer = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const hash = `0x${"ab".repeat(32)}` as const;
const legacyId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
const usdc = getUsdcTokenContract("base");
const url = "https://tv.creativeplatform.xyz/api/video-comments/tips";

function pendingRecord(overrides: Partial<CommentTipRecord> = {}): CommentTipRecord {
  return {
    payer, recipient, comment_id: 1, cents: 1, tx_hash: null,
    operation_id: ALCHEMY_DOCUMENTED_CALLS_ID,
    reservation_id: legacyId,
    ...overrides,
  };
}

function post(body: Record<string, unknown>) {
  return POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body) }));
}

function chainMock() {
  const chain: Record<string, unknown> = { eq: vi.fn(), is: vi.fn() };
  (chain.eq as ReturnType<typeof vi.fn>).mockReturnValue(chain);
  (chain.is as ReturnType<typeof vi.fn>).mockReturnValue(chain);
  return chain;
}

function callsStatusWithTransfer(status: number) {
  return {
    id: ALCHEMY_DOCUMENTED_CALLS_ID,
    status,
    receipts: [{
      status: "0x1",
      transactionHash: hash,
      logs: [{
        address: usdc.address,
        topics: encodeEventTopics({ abi: usdc.abi, eventName: "Transfer", args: { from: payer, to: recipient } }),
        data: encodeAbiParameters([{ type: "uint256" }], [10_000n]),
      }],
    }],
  };
}

function confirmMocks(record: CommentTipRecord, callsPayload: Record<string, unknown>, options?: {
  afterConfirm?: CommentTipRecord | null;
  withDelete?: boolean;
}) {
  mocks.fetchCallsStatus.mockResolvedValue(callsPayload);
  const after = options && "afterConfirm" in options
    ? options.afterConfirm
    : { ...record, tx_hash: hash };
  const select = {
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn()
      .mockResolvedValueOnce({ data: record })
      .mockResolvedValueOnce({ data: after }),
  };
  const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
  const remove = vi.fn(() => mutation);
  mocks.from.mockReturnValue({
    select: () => select,
    update: vi.fn(() => mutation),
    ...(options?.withDelete ? { delete: remove } : {}),
  });
  return { select, remove };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getOwner.mockResolvedValue("did:privy:sender");
  mocks.getWallet.mockResolvedValue({ address: payer });
});

describe("tip confirm via wallet_getCallsStatus", () => {
  it("keeps in-flight status 100 within the reservation TTL", async () => {
    const freshReservationId = createCommentTipReservationId();
    const record = pendingRecord({ reservation_id: freshReservationId });
    confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 }, { afterConfirm: record });
    const response = await post({
      action: "confirm", commentId: 1, reservationId: freshReservationId,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);
    expect(mocks.fetchCallsStatus).toHaveBeenCalledWith(ALCHEMY_DOCUMENTED_CALLS_ID);
  });

  it("records tx_hash on status 200 when the expected transfer is in receipts", async () => {
    const record = pendingRecord();
    confirmMocks(record, callsStatusWithTransfer(200));
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tip: { tx_hash: hash } });
  });

  it("clears the calls ID on status 400 and returns an ambiguous pending message", async () => {
    const record = pendingRecord();
    const cleared = { ...record, operation_id: null };
    const { remove } = confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 400 }, {
      afterConfirm: cleared,
      withDelete: true,
    });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(409);
    expect(remove).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.tip?.operation_id).toBeNull();
    expect(body.error).toBe(commentTipUnmatchedBatchMessage());
    expect(body.code).toBe(COMMENT_TIP_CALLS_ID_CLEARED_CODE);
    expect(body.cleared).toBe(true);
  });

  it("releases the reservation on status 500 full revert only", async () => {
    const record = pendingRecord();
    const { remove } = confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 500 }, {
      afterConfirm: null,
      withDelete: true,
    });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ tip: null });
  });

  it("records tx_hash on status 600 when the tip transfer is present", async () => {
    const record = pendingRecord();
    confirmMocks(record, callsStatusWithTransfer(600));
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tip: { tx_hash: hash } });
  });

  it("keeps pending on status 600 when the tip transfer is absent", async () => {
    const record = pendingRecord();
    const cleared = { ...record, operation_id: null };
    confirmMocks(record, {
      id: ALCHEMY_DOCUMENTED_CALLS_ID,
      status: 600,
      receipts: [{ status: "0x1", transactionHash: hash, logs: [] }],
    }, { afterConfirm: cleared });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toBe(commentTipUnmatchedBatchMessage());
    expect(body.tip?.operation_id).toBeNull();
  });

  it("clears the calls ID on status 200 when the expected transfer is missing", async () => {
    const record = pendingRecord();
    const cleared = { ...record, operation_id: null };
    confirmMocks(record, {
      id: ALCHEMY_DOCUMENTED_CALLS_ID,
      status: 200,
      receipts: [{ status: "0x1", transactionHash: hash, logs: [] }],
    }, { afterConfirm: cleared, withDelete: true });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.tip?.operation_id).toBeNull();
    expect(body.error).toBe(commentTipUnmatchedBatchMessage());
  });

  it("allows release after a status 200 transfer mismatch cleared the calls ID", async () => {
    const reservationId = legacyId;
    const record = pendingRecord({ operation_id: null });
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: record }),
    };
    const deleteChain = chainMock();
    deleteChain.is
      .mockReturnValueOnce(deleteChain)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    mocks.from.mockReturnValue({ select: () => select, delete: remove });

    const response = await post({ action: "release", commentId: 1, reservationId });
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
  });

  it("keeps the calls ID on undocumented numeric status codes and returns 503", async () => {
    const record = pendingRecord();
    confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 701 }, { afterConfirm: record });
    const confirmResponse = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(confirmResponse.status).toBe(503);
    const body = await confirmResponse.json();
    expect(body.tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);
    expect(body.error).toContain("temporarily unavailable");
  });

  it("keeps the calls ID on status 100 even when the reservation TTL has passed", async () => {
    const staleReservationId = createCommentTipReservationId(Date.now() - COMMENT_TIP_PENDING_TTL_MS - 60_000);
    const record = pendingRecord({ reservation_id: staleReservationId });
    confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 }, { afterConfirm: record });
    const confirmResponse = await post({
      action: "confirm", commentId: 1, reservationId: staleReservationId,
    });
    expect(confirmResponse.status).toBe(409);
    expect((await confirmResponse.json()).tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);

    vi.resetAllMocks();
    mocks.getOwner.mockResolvedValue("did:privy:sender");
    mocks.getWallet.mockResolvedValue({ address: payer });
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: record }),
    };
    mocks.from.mockReturnValue({ select: () => select, delete: vi.fn() });
    const releaseResponse = await post({
      action: "release", commentId: 1, reservationId: staleReservationId,
    });
    expect(releaseResponse.status).toBe(409);
  });

  it("keeps the calls ID through repeated status 100 then clears on 400 and allows release", async () => {
    const record = pendingRecord();
    const cleared = { ...record, operation_id: null };
    mocks.fetchCallsStatus
      .mockResolvedValueOnce({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 })
      .mockResolvedValueOnce({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 })
      .mockResolvedValueOnce({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 400 });
    const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: cleared })
        .mockResolvedValueOnce({ data: cleared }),
    };
    mocks.from.mockReturnValue({
      select: () => select,
      update: vi.fn(() => mutation),
    });

    for (let i = 0; i < 2; i += 1) {
      const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
      expect(response.status).toBe(409);
      expect((await response.json()).tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);
    }
    const finalConfirm = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(finalConfirm.status).toBe(409);
    expect((await finalConfirm.json()).tip?.operation_id).toBeNull();

    vi.resetAllMocks();
    mocks.getOwner.mockResolvedValue("did:privy:sender");
    mocks.getWallet.mockResolvedValue({ address: payer });
    const deleteChain = chainMock();
    deleteChain.is
      .mockReturnValueOnce(deleteChain)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const releaseSelect = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: cleared })
        .mockResolvedValueOnce({ data: null }),
    };
    mocks.from.mockReturnValue({ select: () => releaseSelect, delete: remove });
    const releaseResponse = await post({ action: "release", commentId: 1, reservationId: legacyId });
    expect(releaseResponse.status).toBe(200);
    expect(remove).toHaveBeenCalled();
  });

  it("returns 503 on wallet_getCallsStatus error then clears on a later status 400", async () => {
    const record = pendingRecord();
    const cleared = { ...record, operation_id: null };
    mocks.fetchCallsStatus
      .mockRejectedValueOnce(new Error("Call batch not found"))
      .mockResolvedValueOnce({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 400 });
    const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: cleared }),
    };
    mocks.from.mockReturnValue({
      select: () => select,
      update: vi.fn(() => mutation),
    });
    const retryResponse = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(retryResponse.status).toBe(503);
    expect((await retryResponse.json()).tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);

    const clearedResponse = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(clearedResponse.status).toBe(409);
    expect((await clearedResponse.json()).tip?.operation_id).toBeNull();
  });

  it("keeps the calls ID when wallet_getCallsStatus returns a JSON-RPC error", async () => {
    const record = pendingRecord();
    mocks.fetchCallsStatus.mockRejectedValue(new Error("Call batch not found"));
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValueOnce({ data: record }),
    };
    mocks.from.mockReturnValue({ select: () => select });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(503);
    expect((await response.json()).tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);
  });

  it("keeps the calls ID when wallet_getCallsStatus omits a numeric status", async () => {
    const record = pendingRecord();
    confirmMocks(record, { id: ALCHEMY_DOCUMENTED_CALLS_ID }, { afterConfirm: record });
    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });
    expect(response.status).toBe(503);
    expect((await response.json()).tip?.operation_id).toBe(ALCHEMY_DOCUMENTED_CALLS_ID);
  });
});

describe("tip submitted guards", () => {
  it("refuses submitted when wallet_getCallsStatus reports EIP-5792 offchain failure 400", async () => {
    const record = pendingRecord({ operation_id: null });
    mocks.fetchCallsStatus.mockResolvedValue({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 400 });
    const update = vi.fn();
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: record }),
      }),
      update,
    });
    const response = await post({
      action: "submitted",
      commentId: 1,
      reservationId: legacyId,
      operationId: ALCHEMY_DOCUMENTED_CALLS_ID,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe(COMMENT_TIP_CALLS_ID_CLEARED_CODE);
    expect(body.tip?.operation_id).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it("returns 503 without writing submitted when wallet_getCallsStatus throws", async () => {
    const record = pendingRecord({ operation_id: null });
    mocks.fetchCallsStatus.mockRejectedValue(new Error("upstream down"));
    const update = vi.fn();
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: record }),
      }),
      update,
    });
    const response = await post({
      action: "submitted",
      commentId: 1,
      reservationId: legacyId,
      operationId: ALCHEMY_DOCUMENTED_CALLS_ID,
    });
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("15");
    expect(body.tip).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });

  it("returns 503 without writing submitted on an unknown wallet_getCallsStatus code", async () => {
    const record = pendingRecord({ operation_id: null });
    mocks.fetchCallsStatus.mockResolvedValue({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 410 });
    const update = vi.fn();
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: record }),
      }),
      update,
    });
    const response = await post({
      action: "submitted",
      commentId: 1,
      reservationId: legacyId,
      operationId: ALCHEMY_DOCUMENTED_CALLS_ID,
    });
    expect(response.status).toBe(503);
    expect(update).not.toHaveBeenCalled();
  });

  it("allows submitted when wallet_getCallsStatus is still pending in the 1xx range", async () => {
    const record = pendingRecord({ operation_id: null });
    mocks.fetchCallsStatus.mockResolvedValue({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 150 });
    const afterSubmit = { ...record, operation_id: ALCHEMY_DOCUMENTED_CALLS_ID };
    const updateChain = chainMock();
    (updateChain.is as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(updateChain)
      .mockResolvedValueOnce({ error: null });
    const update = vi.fn(() => updateChain);
    let tipLookups = 0;
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(() => {
          tipLookups += 1;
          return Promise.resolve({ data: tipLookups === 1 ? record : afterSubmit });
        }),
      }),
      update,
    });
    const response = await post({
      action: "submitted",
      commentId: 1,
      reservationId: legacyId,
      operationId: ALCHEMY_DOCUMENTED_CALLS_ID,
    });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalled();
  });
});

describe("tip release guards", () => {
  it("refuses to release a row that already has a calls ID", async () => {
    const record = pendingRecord();
    const select = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: record }) };
    const remove = vi.fn();
    mocks.from.mockReturnValue({ select: () => select, delete: remove });

    const response = await post({ action: "release", commentId: 1, reservationId: legacyId });

    expect(response.status).toBe(409);
    expect(remove).not.toHaveBeenCalled();
  });

  it("lets the payer cancel their own unsubmitted reservation", async () => {
    const record = pendingRecord({ operation_id: null });
    const deleteChain = chainMock();
    (deleteChain.is as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(deleteChain)
      .mockResolvedValueOnce({});
    const remove = vi.fn(() => deleteChain);
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: null }),
    };
    mocks.from.mockReturnValue({ select: () => select, delete: remove });

    const response = await post({ action: "release", commentId: 1, reservationId: legacyId });

    expect(response.status).toBe(200);
    expect(deleteChain.is).toHaveBeenCalledWith("operation_id", null);
    expect(remove).toHaveBeenCalled();
  });

  it("blocks another owner from cancelling a reservation", async () => {
    mocks.getOwner.mockResolvedValue("did:privy:other");
    const select = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: null }) };
    mocks.from.mockReturnValue({ select: () => select, delete: vi.fn() });

    const response = await post({ action: "release", commentId: 1, reservationId: legacyId });

    expect(response.status).toBe(409);
  });
});

it("keeps tip markers private when a caller has no verified session", async () => {
  mocks.getOwner.mockResolvedValue(null);
  const response = await GET(new NextRequest(`${url}?videoId=1&payer=${payer}`));
  expect(response.status).toBe(401);
  expect(mocks.from).not.toHaveBeenCalled();
});

describe("tip GET for payer-scoped pending markers", () => {
  it("returns reservation_id for the authenticated owner's pending tips only", async () => {
    const reservationId = "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54";
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: undefined,
    };
    const chain = {
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
    };
    chain.eq.mockReturnValue(chain);
    mocks.from.mockReturnValue({
      select: vi.fn().mockReturnValue(chain),
      ...select,
    });
    const queryResult = {
      data: [{
        comment_id: 1,
        tx_hash: null,
        reservation_id: reservationId,
        operation_id: null,
      }],
      error: null,
    };
    const finalEq = vi.fn().mockResolvedValue(queryResult);
    let eqCalls = 0;
    chain.eq = vi.fn().mockImplementation(() => {
      eqCalls += 1;
      if (eqCalls >= 3) return { eq: chain.eq, ...queryResult };
      return chain;
    });
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn()
          .mockReturnValueOnce({
            eq: vi.fn().mockReturnValueOnce({
              eq: vi.fn().mockResolvedValue(queryResult),
            }),
          }),
      }),
    });

    const response = await GET(new NextRequest(`${url}?videoId=9&payer=${payer}`, {
      headers: { Authorization: "Bearer session" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tips: [{
        commentId: 1,
        status: "pending",
        reservationId,
        operationId: null,
      }],
    });
  });

  it("omits pending markers when the session owner has no matching rows", async () => {
    mocks.getOwner.mockResolvedValue("did:privy:other");
    mocks.from.mockReturnValue({
      select: () => ({
        eq: vi.fn()
          .mockReturnValueOnce({
            eq: vi.fn().mockReturnValueOnce({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          }),
      }),
    });
    const response = await GET(new NextRequest(`${url}?videoId=9&payer=${payer}`, {
      headers: { Authorization: "Bearer session" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tips: [] });
  });
});