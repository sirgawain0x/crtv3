import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeEventTopics, encodeAbiParameters, erc20Abi, parseAbiParameters, type Log } from "viem";
import { NextResponse } from "next/server";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  supabaseAvailable: true,
}));

vi.mock("@/lib/sdk/supabase/service", () => ({
  get supabaseService() {
    if (!mocks.supabaseAvailable) return null;
    return { rpc: mocks.rpc, from: mocks.from };
  },
}));

vi.mock("@/lib/viem", () => ({
  publicClient: {},
  fallbackPublicClient: {},
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { CRTVAI_TOKEN_ADDRESS } from "./crtvai-config";
import {
  findMatchingCrtvaiPaymentLog,
  withAgentTurnEntitlement,
} from "./crtvai-billing";

const PAYER = "0x1111111111111111111111111111111111111111" as const;
const OTHER = "0x2222222222222222222222222222222222222222" as const;
const TREASURY = "0x9999999999999999999999999999999999999999" as const;
const AMOUNT = 500_000_000_000_000_000n;

function transferLog(opts: {
  token?: `0x${string}`;
  from?: `0x${string}`;
  to?: `0x${string}`;
  value?: bigint;
  logIndex?: number;
}): Log {
  return {
    address: opts.token ?? CRTVAI_TOKEN_ADDRESS,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: opts.from ?? PAYER, to: opts.to ?? TREASURY },
    }) as [`0x${string}`, ...`0x${string}`[]],
    data: encodeAbiParameters(parseAbiParameters("uint256 value"), [
      opts.value ?? AMOUNT,
    ]),
    blockHash: ("0x" + "b".repeat(64)) as `0x${string}`,
    blockNumber: 105n,
    logIndex: opts.logIndex ?? 0,
    removed: false,
    transactionHash: ("0x" + "a".repeat(64)) as `0x${string}`,
    transactionIndex: 0,
  };
}

const ORDER = {
  treasury: TREASURY.toLowerCase(),
  amount: AMOUNT.toString(),
  start_block: 100,
  expires: 1000,
};

describe("findMatchingCrtvaiPaymentLog", () => {
  it("accepts an exact CRTVAI transfer from the verified wallet to treasury after start_block", () => {
    const match = findMatchingCrtvaiPaymentLog(
      ORDER,
      PAYER,
      { status: "success", blockNumber: 105n, logs: [transferLog({})] },
      1100,
    );
    expect(match).toBeDefined();
    expect(match?.logIndex).toBe(0);
  });

  it("rejects wrong sender, wrong recipient, wrong token, wrong amount, reverted tx, old block, or expired timestamp", () => {
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 105n, logs: [transferLog({ from: OTHER })] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 105n, logs: [transferLog({ to: OTHER })] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 105n, logs: [transferLog({ token: OTHER })] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 105n, logs: [transferLog({ value: AMOUNT - 1n })] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "reverted", blockNumber: 105n, logs: [transferLog({})] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 100n, logs: [transferLog({})] }, 1100),
    ).toBeUndefined();
    expect(
      findMatchingCrtvaiPaymentLog(ORDER, PAYER, { status: "success", blockNumber: 105n, logs: [transferLog({})] }, 1000 + 826),
    ).toBeUndefined();
  });
});

describe("withAgentTurnEntitlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.supabaseAvailable = true;
  });

  it("fails closed with 503 when Supabase service client is unavailable", async () => {
    mocks.supabaseAvailable = false;
    const run = vi.fn();
    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      run,
    );
    expect(res.status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it("returns 402 CRTVAI_PAYMENT_REQUIRED when starter turns and credits are exhausted", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [{ granted: false, source: "none", remaining_free: 0, available_credits: 0, order_id: null, lease_id: null }],
      error: null,
    });
    const run = vi.fn();
    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-guide" },
      run,
    );
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.code).toBe("CRTVAI_PAYMENT_REQUIRED");
    expect(body.priceUsd).toBe("0.05");
    expect(body.checkoutEndpoint).toBe("/api/agent/checkout");
    expect(res.headers.get("X-AI-Remaining")).toBe("0");
    expect(res.headers.get("X-AI-Credits")).toBe("0");
    expect(run).not.toHaveBeenCalled();
  });

  it("rolls back free starter turn when upstream returns non-OK", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "free", remaining_free: 2, available_credits: 0, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      async () => NextResponse.json({ error: "Upstream failed" }, { status: 502 }),
    );

    expect(res.status).toBe(502);
    expect(res.headers.get("X-AI-Remaining")).toBe("3");
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_source: "free",
      p_order_id: null,
      p_lease_id: null,
      p_succeeded: false,
    });
  });

  it("marks leased CRTVAI credit spent on 200 OK and attaches entitlement headers", async () => {
    const orderId = "11111111-1111-4111-8111-111111111111";
    const leaseId = "22222222-2222-4222-8222-222222222222";
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "credit", remaining_free: 0, available_credits: 1, order_id: orderId, lease_id: leaseId }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      async () => NextResponse.json({ ok: true }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-AI-Remaining")).toBe("0");
    expect(res.headers.get("X-AI-Credits")).toBe("1");
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_source: "credit",
      p_order_id: orderId,
      p_lease_id: leaseId,
      p_succeeded: true,
    });
  });
});
