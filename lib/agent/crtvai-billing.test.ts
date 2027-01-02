import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { CRTVAI_TOKEN_ADDRESS, MOCK_CRTVAI_TX_PREFIX } from "./crtvai-config";
import {
  findMatchingCrtvaiPaymentLog,
  getAgentBillingMode,
  getAgentPaymentEnv,
  isAgentBillingAllowedForWallet,
  verifyCrtvaiOrderPayment,
  withAgentTurnEntitlement,
  wrapMonitoredDataStreamResponse,
} from "./crtvai-billing";

const PAYER = "0x1111111111111111111111111111111111111111" as const;
const OTHER = "0x2222222222222222222222222222222222222222" as const;
const TREASURY = "0x9999999999999999999999999999999999999999" as const;
const TURN_ID = "33333333-3333-4333-8333-333333333333";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const LEASE_ID = "22222222-2222-4222-8222-222222222222";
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

function encodedStream(chunks: string[], errorAfter?: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
        return;
      }
      if (errorAfter) {
        controller.error(errorAfter);
        return;
      }
      controller.close();
    },
  });
}

async function consumeStream(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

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

describe("internal-only mainnet billing gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults to internal mode and restricts non-allowlisted wallets", () => {
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "");
    vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", PAYER);
    expect(getAgentBillingMode()).toBe("internal");
    expect(isAgentBillingAllowedForWallet(PAYER)).toBe(true);
    expect(isAgentBillingAllowedForWallet(OTHER)).toBe(false);
  });

  it("allows all wallets only when explicitly promoted to mainnet", () => {
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "mainnet");
    vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", "");
    expect(getAgentBillingMode()).toBe("mainnet");
    expect(isAgentBillingAllowedForWallet(OTHER)).toBe(true);
  });
});

describe("staging mock payment mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.supabaseAvailable = true;
    vi.stubEnv("CREATIVE_TV_CRTVAI_TREASURY", TREASURY);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hard-blocks mock mode on Vercel Production or public mainnet billing mode", () => {
    vi.stubEnv("CREATIVE_TV_AGENT_PAYMENT_ENV", "mock");
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "internal");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(getAgentPaymentEnv()).toBe("mainnet");

    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "mainnet");
    expect(getAgentPaymentEnv()).toBe("mainnet");
  });

  it("enables mock mode only when non-production AND internal billing mode AND mock env are set", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "internal");
    vi.stubEnv("CREATIVE_TV_AGENT_PAYMENT_ENV", "mock");
    expect(getAgentPaymentEnv()).toBe("mock");
  });

  it("accepts 0xface0000... hashes, rejects non-prefixed hashes, and enforces 23505 replay protection without Base RPC", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "internal");
    vi.stubEnv("CREATIVE_TV_AGENT_PAYMENT_ENV", "mock");

    const nowEpoch = Math.floor(Date.now() / 1000);
    const mockOrder = {
      id: ORDER_ID,
      wallet_address: PAYER.toLowerCase(),
      treasury: TREASURY.toLowerCase(),
      amount: AMOUNT.toString(),
      start_block: 1,
      expires: nowEpoch + 75,
      tx_log_key: null,
      spent: false,
    };

    const mockSelectMaybeSingle = vi.fn().mockResolvedValue({ data: mockOrder, error: null });
    const mockUpdateSelect = vi.fn();

    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: mockSelectMaybeSingle,
          }),
        }),
      }),
      update: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              select: mockUpdateSelect,
            }),
          }),
        }),
      }),
    }));

    const nonPrefixed = ("0x" + "d".repeat(64)) as `0x${string}`;
    const rejected = await verifyCrtvaiOrderPayment(PAYER, {
      orderId: ORDER_ID,
      transactionHash: nonPrefixed,
    });
    expect(rejected.verified).toBe(false);
    expect(rejected.error).toContain(MOCK_CRTVAI_TX_PREFIX);
    expect(mockUpdateSelect).not.toHaveBeenCalled();

    const validMockHash = `${MOCK_CRTVAI_TX_PREFIX}${"a".repeat(56)}`;
    mockUpdateSelect.mockResolvedValueOnce({ data: [{ id: ORDER_ID }], error: null });
    const accepted = await verifyCrtvaiOrderPayment(PAYER, {
      orderId: ORDER_ID,
      transactionHash: validMockHash,
    });
    expect(accepted).toEqual({ verified: true });

    mockUpdateSelect.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    const replayed = await verifyCrtvaiOrderPayment(PAYER, {
      orderId: ORDER_ID,
      transactionHash: validMockHash,
    });
    expect(replayed.verified).toBe(false);
    expect(replayed.error).toMatch(/already redeemed/i);
  });
});

describe("withAgentTurnEntitlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.supabaseAvailable = true;
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "mainnet");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 503 CRTVAI_BILLING_INTERNAL_ONLY for non-allowlisted wallets in default internal mode", async () => {
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "");
    vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", "");
    const run = vi.fn();

    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-guide" },
      run,
    );
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("CRTVAI_BILLING_INTERNAL_ONLY");
    expect(run).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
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
      data: [{ granted: false, source: "none", remaining_free: 0, available_credits: 0, turn_id: null, order_id: null, lease_id: null }],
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
        data: [{ granted: true, source: "free", remaining_free: 2, available_credits: 0, turn_id: TURN_ID, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      async () => NextResponse.json({ error: "Upstream failed" }, { status: 502 }),
    );

    expect(res.status).toBe(502);
    expect(res.headers.get("X-AI-Remaining")).toBe("3");
    expect(res.headers.get("X-AI-Turn-Id")).toBe(TURN_ID);
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_turn_id: TURN_ID,
      p_succeeded: false,
    });
  });

  it("marks leased CRTVAI credit spent on 200 OK using unique turn_id", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "credit", remaining_free: 0, available_credits: 1, turn_id: TURN_ID, order_id: ORDER_ID, lease_id: LEASE_ID }],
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
    expect(res.headers.get("X-AI-Turn-Id")).toBe(TURN_ID);
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_turn_id: TURN_ID,
      p_succeeded: true,
    });
  });

  it("defers streaming finalization until EOF and charges ONLY on clean non-empty completion", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "free", remaining_free: 2, available_credits: 0, turn_id: TURN_ID, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const res = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-guide" },
      async (ctx) =>
        ctx.deferFinalize(
          new Response(encodedStream(['0:"Hello "\n', '0:"world"\n', 'd:{"finishReason":"stop"}\n']), {
            status: 200,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          }),
        ),
    );

    // Must NOT finalize when HTTP 200 headers are returned.
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(await consumeStream(res)).toContain("world");
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_turn_id: TURN_ID,
      p_succeeded: true,
    });
  });

  it("does NOT charge a streaming HTTP 200 response that emits an AI SDK 3: error frame", async () => {
    const finalize = vi.fn(async () => {});
    const wrapped = wrapMonitoredDataStreamResponse(
      new Response(encodedStream(['0:"Partial"\n', '3:"Gemini quota exceeded"\n']), { status: 200 }),
      finalize,
    );

    await consumeStream(wrapped);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledWith(false);
  });

  it("does NOT charge a streaming HTTP 200 response that throws mid-stream or is cancelled", async () => {
    const finalizeThrow = vi.fn(async () => {});
    const throwingRes = wrapMonitoredDataStreamResponse(
      new Response(encodedStream(['0:"Partial"\n'], new Error("socket reset")), { status: 200 }),
      finalizeThrow,
    );
    await expect(consumeStream(throwingRes)).rejects.toThrow("socket reset");
    expect(finalizeThrow).toHaveBeenCalledTimes(1);
    expect(finalizeThrow).toHaveBeenCalledWith(false);

    const finalizeCancel = vi.fn(async () => {});
    const cancelRes = wrapMonitoredDataStreamResponse(
      new Response(encodedStream(['0:"First chunk"\n', '0:"Second chunk"\n']), { status: 200 }),
      finalizeCancel,
    );
    const reader = cancelRes.body!.getReader();
    await reader.read();
    await reader.cancel("client navigated away");
    expect(finalizeCancel).toHaveBeenCalledTimes(1);
    expect(finalizeCancel).toHaveBeenCalledWith(false);
  });

  it("aborts a stalled deferred stream when the shared turn deadline expires and finalizes false", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "free", remaining_free: 2, available_credits: 0, turn_id: TURN_ID, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    let capturedSignal: AbortSignal | null = null;
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('0:"Started"\n'));
        // Never closes on its own.
      },
    });

    const res = await withAgentTurnEntitlement(
      {
        walletAddress: PAYER,
        route: "creative-guide",
        executionBudgetMs: 60,
        renewIntervalMs: 5_000,
      },
      async (ctx) => {
        capturedSignal = ctx.signal;
        return ctx.deferFinalize(new Response(stalledStream, { status: 200 }));
      },
    );

    await expect(consumeStream(res)).rejects.toThrow(/deadline exceeded/i);
    expect(capturedSignal!.aborted).toBe(true);
    expect(mocks.rpc).toHaveBeenLastCalledWith("finalize_creative_tv_agent_turn", {
      p_wallet_address: PAYER.toLowerCase(),
      p_turn_id: TURN_ID,
      p_succeeded: false,
    });
  });

  it("aborts execution immediately if lease renewal fails", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "credit", remaining_free: 0, available_credits: 0, turn_id: TURN_ID, order_id: ORDER_ID, lease_id: LEASE_ID }],
        error: null,
      })
      .mockResolvedValueOnce({ data: false, error: null }) // renew failed
      .mockResolvedValueOnce({ data: false, error: null }); // finalize rejected

    let abortedByLeaseLoss = false;
    const res = await withAgentTurnEntitlement(
      {
        walletAddress: PAYER,
        route: "creative-tv",
        executionBudgetMs: 5_000,
        renewIntervalMs: 25,
      },
      async (ctx) => {
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener(
            "abort",
            () => {
              abortedByLeaseLoss = true;
              resolve();
            },
            { once: true },
          );
        });
        return NextResponse.json({ error: "lease lost" }, { status: 504 });
      },
    );

    expect(abortedByLeaseLoss).toBe(true);
    expect(res.status).toBe(504);
    expect(res.headers.get("X-AI-Finalize-Status")).toBe("unverified");
    expect(mocks.rpc).toHaveBeenCalledWith("renew_creative_tv_agent_turn_lease", {
      p_wallet_address: PAYER.toLowerCase(),
      p_turn_id: TURN_ID,
      p_extend_seconds: 90,
    });
  });

  it("marks X-AI-Finalize-Status as finalized when RPC returns true and unverified when false", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "free", remaining_free: 2, available_credits: 0, turn_id: TURN_ID, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const okRes = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      async () => NextResponse.json({ ok: true }),
    );
    expect(okRes.headers.get("X-AI-Finalize-Status")).toBe("finalized");

    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ granted: true, source: "free", remaining_free: 1, available_credits: 0, turn_id: TURN_ID, order_id: null, lease_id: null }],
        error: null,
      })
      .mockResolvedValueOnce({ data: false, error: null });

    const rejectedRes = await withAgentTurnEntitlement(
      { walletAddress: PAYER, route: "creative-tv" },
      async () => NextResponse.json({ ok: true }),
    );
    expect(rejectedRes.headers.get("X-AI-Finalize-Status")).toBe("unverified");
  });
});
