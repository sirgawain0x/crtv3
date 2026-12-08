import { NextRequest } from "next/server";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { beforeEach, expect, it, vi } from "vitest";
import { getUsdcTokenContract } from "@/lib/contracts/USDCToken";
import type { CommentTipRecord } from "@/lib/video/comment-tip";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getOwner: vi.fn(),
  getWallet: vi.fn(),
  getReceipt: vi.fn(),
  getFallbackReceipt: vi.fn(),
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
vi.mock("@/lib/viem", () => ({
  publicClient: { getTransactionReceipt: mocks.getReceipt },
  fallbackPublicClient: { getTransactionReceipt: mocks.getFallbackReceipt },
}));

const payer = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const hash = `0x${"ab".repeat(32)}` as const;
const operationId = `0x${"cc".repeat(32)}` as const;
const record: CommentTipRecord = {
  payer, recipient, comment_id: 1, cents: 1, tx_hash: null,
  operation_id: operationId, reservation_id: "4eb3e226-f5a1-4eb1-bcf2-039960fd8c54",
};
const url = "https://tv.creativeplatform.xyz/api/video-comments/tips";
const confirm = () => POST(new NextRequest(url, {
  method: "POST",
  body: JSON.stringify({
    action: "confirm", commentId: 1, reservationId: record.reservation_id, txHash: hash,
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getOwner.mockResolvedValue("did:privy:sender");
  mocks.getWallet.mockResolvedValue({ address: payer });
});

it("keeps tip markers private when a caller has no verified session", async () => {
  mocks.getOwner.mockResolvedValue(null);
  const response = await GET(new NextRequest(`${url}?videoId=1&payer=${payer}`));
  expect(response.status).toBe(401);
  expect(mocks.from).not.toHaveBeenCalled();
});

it("uses the fallback Base reader and records the exact USDC transfer when the primary RPC fails", async () => {
  const usdc = getUsdcTokenContract("base");
  mocks.getReceipt.mockRejectedValue(new Error("RPC unavailable"));
  mocks.getFallbackReceipt.mockResolvedValue({ status: "success", logs: [{
    address: usdc.address,
    topics: encodeEventTopics({ abi: usdc.abi, eventName: "Transfer", args: { from: payer, to: recipient } }),
    data: encodeAbiParameters([{ type: "uint256" }], [10_000n]),
  }] });
  const select = {
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValueOnce({ data: record })
      .mockResolvedValueOnce({ data: { ...record, tx_hash: hash } }),
  };
  const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
  const update = vi.fn(() => mutation);
  mocks.from.mockReturnValue({ select: () => select, update });

  const response = await confirm();

  expect(response.status).toBe(200);
  expect(select.eq).toHaveBeenCalledWith("owner_id", "did:privy:sender");
  expect(mocks.getReceipt).toHaveBeenCalledWith({ hash });
  expect(mocks.getFallbackReceipt).toHaveBeenCalledWith({ hash });
  expect(update).toHaveBeenCalledWith({ tx_hash: hash });
  expect(await response.json()).toMatchObject({ tip: { tx_hash: hash } });
});

it("leaves a reservation pending when the receipt is temporarily unavailable", async () => {
  mocks.getReceipt.mockRejectedValue(new Error("Primary receipt missing"));
  mocks.getFallbackReceipt.mockRejectedValue(new Error("Fallback receipt missing"));
  const select = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: record }) };
  const update = vi.fn();
  const remove = vi.fn();
  mocks.from.mockReturnValue({ select: () => select, update, delete: remove });

  const response = await confirm();

  expect(response.status).toBe(503);
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("keeps the reservation when a settled transaction lacks the expected tip transfer", async () => {
  mocks.getReceipt.mockResolvedValue({ status: "success", logs: [] });
  const select = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: record }) };
  const update = vi.fn();
  const remove = vi.fn();
  mocks.from.mockReturnValue({ select: () => select, update, delete: remove });

  const response = await confirm();

  expect(response.status).toBe(409);
  expect(mocks.getFallbackReceipt).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("releases the reservation when the bundled user operation reverted", async () => {
  const userOpEventAbi = [{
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
  mocks.getReceipt.mockResolvedValue({
    status: "success",
    logs: [{
      address: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
      topics: encodeEventTopics({
        abi: userOpEventAbi,
        eventName: "UserOperationEvent",
        args: { userOpHash: operationId, sender: payer, paymaster: "0x0000000000000000000000000000000000000000" },
      }),
      data: encodeAbiParameters(
        [{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }],
        [0n, false, 0n, 0n],
      ),
    }],
  });
  const select = {
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn()
      .mockResolvedValueOnce({ data: record })
      .mockResolvedValueOnce({ data: null }),
  };
  const mutation = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockResolvedValue({}) };
  const remove = vi.fn(() => mutation);
  mocks.from.mockReturnValue({ select: () => select, delete: remove });

  const response = await confirm();

  expect(response.status).toBe(200);
  expect(remove).toHaveBeenCalled();
  expect(await response.json()).toMatchObject({ tip: null });
});
