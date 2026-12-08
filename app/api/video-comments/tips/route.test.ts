import { NextRequest } from "next/server";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUsdcTokenContract } from "@/lib/contracts/USDCToken";
import { ALCHEMY_DOCUMENTED_CALLS_ID } from "@/lib/video/comment-tip-wallet-calls";
import type { CommentTipRecord } from "@/lib/video/comment-tip";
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

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getOwner.mockResolvedValue("did:privy:sender");
  mocks.getWallet.mockResolvedValue({ address: payer });
});

describe("tip confirm via wallet_getCallsStatus", () => {
  it("records tx_hash when the calls status is confirmed with the expected transfer", async () => {
    const record = pendingRecord();
    mocks.fetchCallsStatus.mockResolvedValue({
      id: ALCHEMY_DOCUMENTED_CALLS_ID,
      status: 200,
      details: { type: "user-operation", data: { hash: `0x${"cc".repeat(32)}` } },
      receipts: [{
        status: "0x1",
        transactionHash: hash,
        logs: [{
          address: usdc.address,
          topics: encodeEventTopics({ abi: usdc.abi, eventName: "Transfer", args: { from: payer, to: recipient } }),
          data: encodeAbiParameters([{ type: "uint256" }], [10_000n]),
        }],
      }],
    });
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: { ...record, tx_hash: hash } }),
    };
    const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
    mocks.from.mockReturnValue({ select: () => select, update: vi.fn(() => mutation) });

    const response = await post({
      action: "confirm", commentId: 1, reservationId: legacyId,
    });

    expect(response.status).toBe(200);
    expect(mocks.fetchCallsStatus).toHaveBeenCalledWith(ALCHEMY_DOCUMENTED_CALLS_ID);
    expect(await response.json()).toMatchObject({ tip: { tx_hash: hash } });
  });

  it("releases the reservation when calls status reports failure", async () => {
    const record = pendingRecord();
    mocks.fetchCallsStatus.mockResolvedValue({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 500 });
    const select = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({ data: null }),
    };
    const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
    const remove = vi.fn(() => mutation);
    mocks.from.mockReturnValue({ select: () => select, delete: remove });

    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });

    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ tip: null });
  });

  it("keeps the reservation pending when calls status is still in flight", async () => {
    const record = pendingRecord();
    mocks.fetchCallsStatus.mockResolvedValue({ id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 });
    const select = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: record }) };
    mocks.from.mockReturnValue({ select: () => select, update: vi.fn(), delete: vi.fn() });

    const response = await post({ action: "confirm", commentId: 1, reservationId: legacyId });

    expect(response.status).toBe(409);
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