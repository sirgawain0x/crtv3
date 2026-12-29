import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

/**
 * Isolated Postgres-backed Supabase RPC adapter executing the real migration
 * SQL against an in-memory PGlite database — zero production DB or mainnet calls.
 */
async function pgliteRpc(fnName: string, args: Record<string, unknown>) {
  const db = state.db!;
  try {
    if (fnName === "reserve_creative_tv_agent_turn") {
      const { rows } = await db.query(
        "select * from public.reserve_creative_tv_agent_turn($1, $2, $3, $4)",
        [args.p_wallet_address, args.p_route, args.p_free_limit, args.p_lease_seconds],
      );
      return { data: rows, error: null };
    }
    if (fnName === "finalize_creative_tv_agent_turn") {
      const { rows } = await db.query<{ finalize_creative_tv_agent_turn: boolean }>(
        "select public.finalize_creative_tv_agent_turn($1, $2, $3)",
        [args.p_wallet_address, args.p_turn_id, args.p_succeeded],
      );
      return { data: rows[0]?.finalize_creative_tv_agent_turn ?? false, error: null };
    }
    if (fnName === "renew_creative_tv_agent_turn_lease") {
      const { rows } = await db.query<{ renew_creative_tv_agent_turn_lease: boolean }>(
        "select public.renew_creative_tv_agent_turn_lease($1, $2, $3)",
        [args.p_wallet_address, args.p_turn_id, args.p_extend_seconds],
      );
      return { data: rows[0]?.renew_creative_tv_agent_turn_lease ?? false, error: null };
    }
    if (fnName === "get_creative_tv_agent_entitlement") {
      const { rows } = await db.query(
        "select * from public.get_creative_tv_agent_entitlement($1, $2)",
        [args.p_wallet_address, args.p_free_limit],
      );
      return { data: rows, error: null };
    }
    if (fnName === "claim_creative_tv_agent_order_submission") {
      const { rows } = await db.query(
        "select * from public.claim_creative_tv_agent_order_submission($1, $2, $3)",
        [args.p_wallet_address, args.p_order_id, args.p_now_epoch ?? null],
      );
      return { data: rows, error: null };
    }
    if (fnName === "release_creative_tv_agent_order_submission") {
      const { rows } = await db.query<{ release_creative_tv_agent_order_submission: boolean }>(
        "select public.release_creative_tv_agent_order_submission($1, $2, $3)",
        [args.p_wallet_address, args.p_order_id, args.p_submission_token],
      );
      return { data: rows[0]?.release_creative_tv_agent_order_submission ?? false, error: null };
    }
    throw new Error(`Unexpected RPC: ${fnName}`);
  } catch (error) {
    return { data: null, error };
  }
}

vi.mock("@/lib/sdk/supabase/service", () => ({
  get supabaseService() {
    if (!state.db) return null;
    return { rpc: pgliteRpc };
  },
}));

vi.mock("@/lib/viem", () => ({
  publicClient: {},
  fallbackPublicClient: {},
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { withAgentTurnEntitlement } from "./crtvai-billing";
import {
  WalletRequestGuard,
  executeCrtvaiCheckoutStep,
  loadPendingCheckout,
  loadWalletMessages,
  memoryKeyForWallet,
  saveWalletMessages,
  type StorageLike,
} from "./creative-guide-client-state";
import type { CrtvaiQuote } from "./crtvai-config";

const TEST_WALLET_A = "0x1111111111111111111111111111111111111111" as const;
const TEST_WALLET_B = "0x2222222222222222222222222222222222222222" as const;
const TREASURY = "0x9999999999999999999999999999999999999999" as const;
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const TX_LOG_1 = `0x${"a".repeat(64)}:0`;
const UO_HASH = `0x${"c".repeat(64)}` as const;
const TX_HASH = `0x${"a".repeat(64)}` as const;

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeQuote(): CrtvaiQuote {
  return {
    id: ORDER_ID,
    payer: TEST_WALLET_A,
    treasury: TREASURY,
    amount: "500000000000000000",
    balance: "1000000000000000000",
    usdcBalance: "5000000",
    mintEstimate: "10000000000000000000",
    expires: Math.floor(Date.now() / 1000) + 120,
    priceUsd: "0.05",
    tokenAddress: "0xecb695544a3d2a64d579b3828f3f60f6932f4846",
    tokenSymbol: "CRTVAI",
  };
}

async function seedPaidCredit(wallet: string, orderId = ORDER_ID, txLogKey = TX_LOG_1) {
  await state.db!.query(
    `insert into public.creative_tv_agent_orders
      (id, wallet_address, treasury, amount, start_block, expires, tx_log_key)
     values ($1, $2, $3, '500000000000000000', 100, 9999999999, $4)`,
    [orderId, wallet, TREASURY, txLogKey],
  );
}

async function readEntitlement(wallet: string) {
  const { rows } = await state.db!.query<{
    remaining_free: number;
    available_credits: number;
    is_member: boolean;
  }>("select * from public.get_creative_tv_agent_entitlement($1, 3)", [wallet]);
  return rows[0];
}

async function drainStream(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

beforeAll(async () => {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
  `);
  await db.exec(
    readFileSync(
      new URL(
        "../../supabase/migrations/20261229000001_creative_tv_agent_billing.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  state.db = db;
}, 30_000);

afterAll(async () => {
  await state.db?.close();
  state.db = null;
});

beforeEach(async () => {
  // Keep billing in internal allowlist mode targeting only TEST_WALLET_A / TEST_WALLET_B.
  vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "internal");
  vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", `${TEST_WALLET_A},${TEST_WALLET_B}`);
  await state.db!.exec(`
    truncate table public.creative_tv_agent_turns;
    truncate table public.creative_tv_agent_orders cascade;
    truncate table public.creative_tv_agent_usage;
  `);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PR #570 isolated staging verification (4 required scenarios)", () => {
  it("Scenario 1: grants 3 free advanced turns, then requires exactly 1 payment for the 4th", async () => {
    for (const expectedRemaining of ["2", "1", "0"]) {
      const res = await withAgentTurnEntitlement(
        { walletAddress: TEST_WALLET_A, route: "creative-guide" },
        async () => NextResponse.json({ ok: true, answer: "ok" }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("X-AI-Remaining")).toBe(expectedRemaining);
      expect(res.headers.get("X-AI-Finalize-Status")).toBe("finalized");
    }

    // 4th turn hits 402 payment wall.
    const blocked4 = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-tv" },
      async () => NextResponse.json({ ok: true }),
    );
    expect(blocked4.status).toBe(402);
    expect((await blocked4.json()).code).toBe("CRTVAI_PAYMENT_REQUIRED");

    // Seed 1 verified CRTVAI credit representing the single payment.
    await seedPaidCredit(TEST_WALLET_A);

    const paid4 = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-guide" },
      async () => NextResponse.json({ ok: true, answer: "paid answer" }),
    );
    expect(paid4.status).toBe(200);
    expect(paid4.headers.get("X-AI-Remaining")).toBe("0");
    expect(paid4.headers.get("X-AI-Credits")).toBe("0");
    expect(paid4.headers.get("X-AI-Finalize-Status")).toBe("finalized");

    // 5th turn requires another payment.
    const blocked5 = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-guide" },
      async () => NextResponse.json({ ok: true }),
    );
    expect(blocked5.status).toBe(402);
  });

  it("Scenario 2: handles storage failure, truly simultaneous two-tab race (empty storage), lost response, refresh, and expired login without double payment", async () => {
    const quote = makeQuote();
    await state.db!.query(
      `insert into public.creative_tv_agent_orders
        (id, wallet_address, treasury, amount, start_block, expires)
       values ($1, $2, $3, '500000000000000000', 100, $4)`,
      [ORDER_ID, TEST_WALLET_A, TREASURY, quote.expires],
    );

    const makeServerPost = () => async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") {
        const res = await pgliteRpc("claim_creative_tv_agent_order_submission", {
          p_wallet_address: TEST_WALLET_A,
          p_order_id: payload.orderId,
        });
        const row = (res.data as Array<{
          claimed: boolean;
          active_order_id: string | null;
          submission_token: string | null;
          reason: string;
        }>)?.[0];
        if (row?.claimed) {
          return {
            ok: true,
            status: 200,
            data: { claimed: true, orderId: payload.orderId, submissionToken: row.submission_token },
          };
        }
        return {
          ok: false,
          status: 409,
          data: {
            claimed: false,
            code: "SUBMISSION_IN_PROGRESS",
            activeOrderId: row?.active_order_id,
            reason: row?.reason,
            error: "A CRTVAI payment is already in progress.",
          },
        };
      }
      if (payload.action === "release") {
        const res = await pgliteRpc("release_creative_tv_agent_order_submission", {
          p_wallet_address: TEST_WALLET_A,
          p_order_id: payload.orderId,
          p_submission_token: payload.submissionToken,
        });
        return { ok: true, status: 200, data: { released: Boolean(res.data) } };
      }
      return { ok: true, status: 200, data: { status: "pending", verified: false } };
    };

    // 2a) Storage failure blocks payment AND releases server claim cleanly.
    const sendBlocked = vi.fn(async () => ({ hash: UO_HASH }));
    const blockedRes = await executeCrtvaiCheckoutStep({
      wallet: TEST_WALLET_A,
      action: "pay",
      quote,
      pending: null,
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
        removeItem: () => {},
      },
      isCurrent: () => true,
      sendUserOperation: sendBlocked,
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: makeServerPost(),
    });
    expect(blockedRes).toMatchObject({
      kind: "error",
      code: "STORAGE_PERSISTENCE_FAILED",
    });
    expect(sendBlocked).not.toHaveBeenCalled();

    // 2b) Truly simultaneous Promise.all two-tab race with TWO SEPARATE EMPTY storages.
    // Atomic server-side checkout reservation ensures EXACTLY ONE tab broadcasts.
    const storageA = createMemoryStorage();
    const storageB = createMemoryStorage();
    const sendTabA = vi.fn(async () => {
      throw new Error("RPC connection lost after broadcast");
    });
    const sendTabB = vi.fn(async () => {
      throw new Error("RPC connection lost after broadcast");
    });

    const [resA, resB] = await Promise.all([
      executeCrtvaiCheckoutStep({
        wallet: TEST_WALLET_A,
        action: "pay",
        quote,
        pending: null,
        storage: storageA,
        isCurrent: () => true,
        sendUserOperation: sendTabA,
        waitForUserOperationTransaction: vi.fn(),
        postCheckout: makeServerPost(),
      }),
      executeCrtvaiCheckoutStep({
        wallet: TEST_WALLET_A,
        action: "pay",
        quote,
        pending: null,
        storage: storageB,
        isCurrent: () => true,
        sendUserOperation: sendTabB,
        waitForUserOperationTransaction: vi.fn(),
        postCheckout: makeServerPost(),
      }),
    ]);

    const totalSends = sendTabA.mock.calls.length + sendTabB.mock.calls.length;
    expect(totalSends).toBe(1);
    const pair = [resA, resB];
    const winnerRes = pair.find((r) => r.kind === "verification_pending");
    const loserRes = pair.find((r) => r.kind === "blocked_pending");
    expect(winnerRes).toBeDefined();
    expect(loserRes).toBeDefined();

    const winningStorage = sendTabA.mock.calls.length === 1 ? storageA : storageB;

    // 2c) Refresh + expired login (401) preserves receipt without permanentError.
    const afterRefresh = loadPendingCheckout(winningStorage, TEST_WALLET_A);
    expect(afterRefresh).toMatchObject({
      wallet: TEST_WALLET_A,
      orderId: ORDER_ID,
      status: "submitting",
    });

    const authExpired = await executeCrtvaiCheckoutStep({
      wallet: TEST_WALLET_A,
      action: "resume",
      quote: null,
      pending: afterRefresh,
      storage: winningStorage,
      isCurrent: () => true,
      sendUserOperation: vi.fn(),
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: vi.fn(async () => ({
        ok: false,
        status: 401,
        data: { error: "Auth signature expired" },
      })),
    });
    expect(authExpired.kind).toBe("auth_expired");
    expect(loadPendingCheckout(winningStorage, TEST_WALLET_A)?.permanentError).toBeUndefined();

    // 2d) After re-auth, resume reconciles the exact same order with 0 duplicate payments.
    await state.db!.query(
      "update public.creative_tv_agent_orders set tx_log_key = $1, submission_state = 'verified' where id = $2",
      [TX_LOG_1, ORDER_ID],
    );
    const recovered = await executeCrtvaiCheckoutStep({
      wallet: TEST_WALLET_A,
      action: "resume",
      quote: null,
      pending: loadPendingCheckout(winningStorage, TEST_WALLET_A),
      storage: winningStorage,
      isCurrent: () => true,
      sendUserOperation: vi.fn(),
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: vi.fn(async (payload) => {
        expect(payload).toEqual({ action: "reconcile", orderId: ORDER_ID });
        return {
          ok: true,
          status: 200,
          data: {
            status: "verified",
            verified: true,
            transactionHash: TX_HASH,
            entitlement: await readEntitlement(TEST_WALLET_A),
          },
        };
      }),
    });
    expect(recovered.kind).toBe("verified");
    expect(sendTabA.mock.calls.length + sendTabB.mock.calls.length).toBe(1);
    expect(loadPendingCheckout(winningStorage, TEST_WALLET_A)).toBeNull();
  });

  it("Scenario 3: restores paid CRTVAI credit on upstream 502, deadline timeout, and AI SDK 3: error stream", async () => {
    await state.db!.query(
      "insert into public.creative_tv_agent_usage (wallet_address, used, member) values ($1, 3, false)",
      [TEST_WALLET_A],
    );
    await seedPaidCredit(TEST_WALLET_A);

    // 3a) Upstream 502 restores credit.
    const err502 = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-tv" },
      async () => NextResponse.json({ error: "Hermes 502" }, { status: 502 }),
    );
    expect(err502.status).toBe(502);
    expect((await readEntitlement(TEST_WALLET_A)).available_credits).toBe(1);

    // 3b) Stalled stream hitting shared turn deadline restores credit.
    const stalled = await withAgentTurnEntitlement(
      {
        walletAddress: TEST_WALLET_A,
        route: "creative-guide",
        executionBudgetMs: 60,
        renewIntervalMs: 5_000,
      },
      async (ctx) =>
        ctx.deferFinalize(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('0:"Partial"\n'));
              },
            }),
            { status: 200 },
          ),
        ),
    );
    await expect(drainStream(stalled)).rejects.toThrow(/deadline exceeded/i);
    expect((await readEntitlement(TEST_WALLET_A)).available_credits).toBe(1);

    // 3c) AI SDK 3: error frame inside HTTP 200 restores credit.
    const streamErr = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-guide" },
      async (ctx) =>
        ctx.deferFinalize(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('0:"Oops"\n3:"Model error"\n'));
                controller.close();
              },
            }),
            { status: 200 },
          ),
        ),
    );
    await drainStream(streamErr);
    expect((await readEntitlement(TEST_WALLET_A)).available_credits).toBe(1);

    // 3d) Finally, a healthy turn succeeds and consumes that exact restored credit.
    const okRes = await withAgentTurnEntitlement(
      { walletAddress: TEST_WALLET_A, route: "creative-guide" },
      async () => NextResponse.json({ ok: true }),
    );
    expect(okRes.status).toBe(200);
    expect((await readEntitlement(TEST_WALLET_A)).available_credits).toBe(0);
  });

  it("Scenario 4: switching wallets never exposes another user's conversation or pending receipt", () => {
    const storage = createMemoryStorage();
    const guard = new WalletRequestGuard();
    guard.switchWallet(TEST_WALLET_A);

    const walletAChat = {
      wallet: TEST_WALLET_A,
      items: [{ role: "user" as const, content: "Secret draft for Wallet A" }],
    };
    expect(saveWalletMessages(storage, TEST_WALLET_A, walletAChat)).toBe(true);
    const reqA = guard.beginChatRequest();

    // User switches to Wallet B before Wallet A's async response arrives or React flushes stale state.
    guard.switchWallet(TEST_WALLET_B);
    expect(reqA.signal.aborted).toBe(true);
    expect(reqA.isCurrent()).toBe(false);
    expect(saveWalletMessages(storage, TEST_WALLET_B, walletAChat)).toBe(false);
    expect(storage.getItem(memoryKeyForWallet(TEST_WALLET_B))).toBeNull();
    expect(loadWalletMessages(storage, TEST_WALLET_B)).toEqual({
      wallet: TEST_WALLET_B,
      items: [],
    });
    expect(loadPendingCheckout(storage, TEST_WALLET_B)).toBeNull();
  });
});
