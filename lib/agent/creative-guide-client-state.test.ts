import { describe, expect, it, vi } from "vitest";
import {
  WalletRequestGuard,
  createMockCheckoutHash,
  executeCrtvaiCheckoutStep,
  loadPendingCheckout,
  loadWalletMessages,
  memoryKeyForWallet,
  pendingCheckoutKeyForWallet,
  saveWalletMessages,
  type StorageLike,
} from "./creative-guide-client-state";
import { MOCK_CRTVAI_TX_PREFIX, type CrtvaiQuote } from "./crtvai-config";

const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";
const TREASURY = "0x9999999999999999999999999999999999999999";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const UO_HASH = ("0x" + "c".repeat(64)) as `0x${string}`;
const TX_HASH = ("0x" + "d".repeat(64)) as `0x${string}`;

const SUBMISSION_TOKEN = "44444444-4444-4444-8444-444444444444";

function claimOk() {
  return {
    ok: true,
    status: 200,
    data: { claimed: true, orderId: ORDER_ID, submissionToken: SUBMISSION_TOKEN },
  };
}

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

function sampleQuote(payer: string = WALLET_A): CrtvaiQuote {
  return {
    id: ORDER_ID,
    payer: payer as `0x${string}`,
    treasury: TREASURY as `0x${string}`,
    amount: "500000000000000000",
    balance: "1000000000000000000",
    usdcBalance: "5000000",
    mintEstimate: "10000000000000000000",
    expires: 2000,
    priceUsd: "0.05",
    tokenAddress: "0xecb695544a3d2a64d579b3828f3f60f6932f4846",
    tokenSymbol: "CRTVAI",
  };
}

describe("creative-guide client state isolation & checkout recovery", () => {
  it("never saves Wallet A messages under Wallet B key during account switch effect ordering", () => {
    const storage = createMemoryStorage();
    const walletAState = {
      wallet: WALLET_A,
      items: [{ role: "user" as const, content: "Wallet A private strategy" }],
    };

    expect(saveWalletMessages(storage, WALLET_A, walletAState)).toBe(true);
    expect(storage.getItem(memoryKeyForWallet(WALLET_A))).toContain("private strategy");

    // Simulate React switching active wallet to B before stale state flushes.
    const leaked = saveWalletMessages(storage, WALLET_B, walletAState);
    expect(leaked).toBe(false);
    expect(storage.getItem(memoryKeyForWallet(WALLET_B))).toBeNull();
    expect(loadWalletMessages(storage, WALLET_B)).toEqual({
      wallet: WALLET_B,
      items: [],
    });
  });

  it("aborts and invalidates in-flight requests immediately when switching wallets", () => {
    const guard = new WalletRequestGuard();
    guard.switchWallet(WALLET_A);

    const chatReqA = guard.beginChatRequest();
    const checkoutReqA = guard.beginCheckoutRequest();
    expect(chatReqA.isCurrent()).toBe(true);
    expect(checkoutReqA.isCurrent()).toBe(true);

    guard.switchWallet(WALLET_B);
    expect(chatReqA.signal.aborted).toBe(true);
    expect(chatReqA.isCurrent()).toBe(false);
    expect(checkoutReqA.signal.aborted).toBe(true);
    expect(checkoutReqA.isCurrent()).toBe(false);

    const chatReqB = guard.beginChatRequest();
    expect(chatReqB.wallet).toBe(WALLET_B);
    expect(chatReqB.isCurrent()).toBe(true);
  });

  it("persists uoHash and txHash before verification timeout, blocks duplicate Pay, and recovers same receipt on resume", async () => {
    const storage = createMemoryStorage();
    const sendUserOperation = vi.fn(async () => ({ hash: UO_HASH }));
    const waitForUserOperationTransaction = vi.fn(async () => TX_HASH);
    const postCheckout = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") return claimOk();
      if (payload.action === "release") return { ok: true, status: 200, data: {} };
      if (postCheckout.mock.calls.filter((c) => c[0].action === "verify").length === 1) {
        throw new Error("timeout");
      }
      return {
        ok: true,
        status: 200,
        data: {
          verified: true,
          entitlement: { remainingFree: 0, availableCredits: 1, isMember: false },
        },
      };
    });

    const firstAttempt = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(firstAttempt.kind).toBe("verification_pending");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);

    // Receipt survives reload and is strictly isolated to Wallet A.
    const persistedA = loadPendingCheckout(storage, WALLET_A);
    expect(persistedA).toMatchObject({
      wallet: WALLET_A,
      orderId: ORDER_ID,
      uoHash: UO_HASH,
      transactionHash: TX_HASH,
      topUp: false,
    });
    expect(loadPendingCheckout(storage, WALLET_B)).toBeNull();

    // Attempting to pay again while pending is blocked without sending another UO.
    const blockedPay = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: persistedA,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });
    expect(blockedPay.kind).toBe("blocked_pending");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);

    // Resume recovers and verifies the exact persisted orderId + txHash with 0 new payments.
    const resumed = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: persistedA,
      storage,
      isCurrent: () => true,
      nowMs: 1_005_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(resumed.kind).toBe("verified");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);
    expect(waitForUserOperationTransaction).toHaveBeenCalledTimes(1);
    expect(postCheckout).toHaveBeenLastCalledWith({
      action: "verify",
      orderId: ORDER_ID,
      transactionHash: TX_HASH,
    });
    expect(storage.getItem(pendingCheckoutKeyForWallet(WALLET_A))).toBeNull();
  });

  it("recovers transactionHash from persisted uoHash after a confirmation timeout without re-sending", async () => {
    const storage = createMemoryStorage();
    const sendUserOperation = vi.fn(async () => ({ hash: UO_HASH }));
    const waitForUserOperationTransaction = vi
      .fn()
      .mockRejectedValueOnce(new Error("bundler timeout"))
      .mockResolvedValueOnce(TX_HASH);
    const postCheckout = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") return claimOk();
      return {
        ok: true,
        status: 200,
        data: {
          verified: true,
          entitlement: { remainingFree: 0, availableCredits: 1, isMember: false },
        },
      };
    });

    const first = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(first.kind).toBe("verification_pending");
    const persisted = loadPendingCheckout(storage, WALLET_A);
    expect(persisted?.uoHash).toBe(UO_HASH);
    expect(persisted?.transactionHash).toBeUndefined();

    const resumed = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: persisted,
      storage,
      isCurrent: () => true,
      nowMs: 1_005_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(resumed.kind).toBe("verified");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);
    expect(waitForUserOperationTransaction).toHaveBeenNthCalledWith(2, {
      hash: UO_HASH,
    });
    expect(postCheckout).toHaveBeenCalledWith({
      action: "verify",
      orderId: ORDER_ID,
      transactionHash: TX_HASH,
    });
  });

  it("persists submitting intent before sendUserOperation, blocks duplicate pay on lost response, and reconciles on-chain", async () => {
    const storage = createMemoryStorage();
    const sendUserOperation = vi.fn(async () => {
      // Confirm intent was ALREADY saved before the wallet call even finished.
      const savedBeforeReturn = loadPendingCheckout(storage, WALLET_A);
      expect(savedBeforeReturn).toMatchObject({
        wallet: WALLET_A,
        orderId: ORDER_ID,
        status: "submitting",
      });
      throw new Error("Bundler response lost after broadcast");
    });
    const waitForUserOperationTransaction = vi.fn();
    const postCheckout = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") return claimOk();
      if (payload.action === "release") return { ok: true, status: 200, data: {} };
      return { ok: true, status: 200, data: { status: "pending", verified: false } };
    });

    const first = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(first.kind).toBe("verification_pending");
    const persisted = loadPendingCheckout(storage, WALLET_A);
    expect(persisted?.status).toBe("submitting");
    expect(persisted?.uoHash).toBeUndefined();

    // Retry pay is blocked without sending another payment.
    const blocked = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: persisted,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });
    expect(blocked.kind).toBe("blocked_pending");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);

    // Reconcile pending keeps the receipt persisted.
    const stillPending = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: persisted,
      storage,
      isCurrent: () => true,
      nowMs: 1_005_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });
    expect(stillPending.kind).toBe("verification_pending");
    expect(loadPendingCheckout(storage, WALLET_A)).not.toBeNull();

    // Reconcile verified clears receipt with zero new sendUserOperation calls.
    postCheckout.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        status: "verified",
        verified: true,
        entitlement: { remainingFree: 0, availableCredits: 1, isMember: false },
      },
    });
    const verified = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: persisted,
      storage,
      isCurrent: () => true,
      nowMs: 1_010_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });
    expect(verified.kind).toBe("verified");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);
    expect(postCheckout).toHaveBeenLastCalledWith({
      action: "reconcile",
      orderId: ORDER_ID,
    });
    expect(loadPendingCheckout(storage, WALLET_A)).toBeNull();
  });

  it("clears submitting intent on definite user rejection (4001) or expired_unpaid reconciliation", async () => {
    const storage = createMemoryStorage();
    const rejectedSend = vi.fn(async () => {
      throw Object.assign(new Error("User rejected the request"), { code: 4001 });
    });
    const releaseSpy = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") return claimOk();
      return { ok: true, status: 200, data: { released: true } };
    });
    const rejected = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation: rejectedSend,
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: releaseSpy,
    });
    expect(rejected.kind).toBe("error");
    expect(loadPendingCheckout(storage, WALLET_A)).toBeNull();
    expect(releaseSpy).toHaveBeenCalledWith({
      action: "release",
      orderId: ORDER_ID,
      submissionToken: SUBMISSION_TOKEN,
    });

    const expiredPending = {
      wallet: WALLET_A,
      orderId: ORDER_ID,
      status: "submitting" as const,
      topUp: false,
      amount: "500000000000000000",
      expires: 2000,
      createdAt: 1_000_000,
    };
    const expiredRes = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: expiredPending,
      storage,
      isCurrent: () => true,
      nowMs: 3_000_000,
      sendUserOperation: vi.fn(),
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: vi.fn(async () => ({
        ok: true,
        status: 200,
        data: { status: "expired_unpaid", verified: false },
      })),
    });
    expect(expiredRes.kind).toBe("error");
    expect(loadPendingCheckout(storage, WALLET_A)).toBeNull();
  });

  it("preserves paid receipt across 401 expired login without marking permanentError", async () => {
    const storage = createMemoryStorage();
    const sendUserOperation = vi.fn(async () => ({ hash: UO_HASH }));
    const waitForUserOperationTransaction = vi.fn(async () => TX_HASH);
    let verifyCalls = 0;
    const postCheckout = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === "claim") return claimOk();
      verifyCalls += 1;
      if (verifyCalls === 1) {
        return {
          ok: false,
          status: 401,
          data: { error: "Auth signature is too old" },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          verified: true,
          entitlement: { remainingFree: 0, availableCredits: 1, isMember: false },
        },
      };
    });

    const first = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });

    expect(first.kind).toBe("auth_expired");
    const persisted = loadPendingCheckout(storage, WALLET_A);
    expect(persisted?.transactionHash).toBe(TX_HASH);
    expect(persisted?.permanentError).toBeUndefined();

    // After re-auth, resume verifies the exact same receipt with zero new payments.
    const resumed = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "resume",
      quote: null,
      pending: persisted,
      storage,
      isCurrent: () => true,
      nowMs: 1_005_000,
      sendUserOperation,
      waitForUserOperationTransaction,
      postCheckout,
    });
    expect(resumed.kind).toBe("verified");
    expect(sendUserOperation).toHaveBeenCalledTimes(1);
    expect(loadPendingCheckout(storage, WALLET_A)).toBeNull();
  });

  it("blocks payment completely if saving pending intent fails (quota error, unavailable storage, or read-back mismatch)", async () => {
    const throwingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    const silentDropStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        // Silently drops write so read-back fails.
      },
      removeItem: () => {},
    };

    for (const badStorage of [null, throwingStorage, silentDropStorage]) {
      const sendUserOperation = vi.fn(async () => ({ hash: UO_HASH }));
      const postCheckout = vi.fn(async (payload: Record<string, unknown>) => {
        if (payload.action === "claim") return claimOk();
        return { ok: true, status: 200, data: { released: true } };
      });
      const res = await executeCrtvaiCheckoutStep({
        wallet: WALLET_A,
        action: "pay",
        quote: sampleQuote(WALLET_A),
        pending: null,
        storage: badStorage,
        isCurrent: () => true,
        nowMs: 1_000_000,
        sendUserOperation,
        waitForUserOperationTransaction: vi.fn(),
        postCheckout,
      });
      expect(res).toMatchObject({
        kind: "error",
        code: "STORAGE_PERSISTENCE_FAILED",
      });
      expect(sendUserOperation).not.toHaveBeenCalled();
      expect(postCheckout).toHaveBeenCalledWith({
        action: "release",
        orderId: ORDER_ID,
        submissionToken: SUBMISSION_TOKEN,
      });
    }
  });

  it("prevents double payment and quote refresh across two simultaneous tabs sharing storage", async () => {
    const sharedStorage = createMemoryStorage();
    let resolveTabASend!: (val: { hash: string }) => void;
    let tabASendStarted!: () => void;
    const sendStartedPromise = new Promise<void>((resolve) => {
      tabASendStarted = resolve;
    });
    const sendTabA = vi.fn(() => {
      tabASendStarted();
      return new Promise<{ hash: string }>((resolve) => {
        resolveTabASend = resolve;
      });
    });
    const sendTabB = vi.fn(async () => ({ hash: UO_HASH }));
    const postQuoteTabB = vi.fn();

    const tabAPromise = executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage: sharedStorage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation: sendTabA,
      waitForUserOperationTransaction: vi.fn(async () => TX_HASH),
      postCheckout: vi.fn(async (payload: Record<string, unknown>) => {
        if (payload.action === "claim") return claimOk();
        return {
          ok: true,
          status: 200,
          data: { verified: true },
        };
      }),
    });

    await sendStartedPromise;

    // While Tab A's wallet prompt is in-flight, Tab B (with stale pending: null) tries to pay AND quote.
    const tabBPay = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "pay",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage: sharedStorage,
      isCurrent: () => true,
      nowMs: 1_000_100,
      sendUserOperation: sendTabB,
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: vi.fn(),
    });
    const tabBQuote = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "quote",
      quote: null,
      pending: null,
      storage: sharedStorage,
      isCurrent: () => true,
      nowMs: 1_000_150,
      sendUserOperation: sendTabB,
      waitForUserOperationTransaction: vi.fn(),
      postCheckout: postQuoteTabB,
    });

    expect(tabBPay.kind).toBe("blocked_pending");
    expect(tabBQuote.kind).toBe("blocked_pending");
    expect(sendTabB).not.toHaveBeenCalled();
    expect(postQuoteTabB).not.toHaveBeenCalled();

    // Now Tab A completes cleanly.
    resolveTabASend({ hash: UO_HASH });
    const tabARes = await tabAPromise;
    expect(tabARes.kind).toBe("verified");
    expect(sendTabA).toHaveBeenCalledTimes(1);
    expect(loadPendingCheckout(sharedStorage, WALLET_A)).toBeNull();
  });

  it("blocks $1 top-up minting with TOPUP_DISABLED by default and creates prefixed mock hashes", async () => {
    const storage = createMemoryStorage();
    const sendUserOperation = vi.fn();
    const postCheckout = vi.fn();

    const res = await executeCrtvaiCheckoutStep({
      wallet: WALLET_A,
      action: "mint",
      quote: sampleQuote(WALLET_A),
      pending: null,
      storage,
      isCurrent: () => true,
      nowMs: 1_000_000,
      sendUserOperation,
      waitForUserOperationTransaction: vi.fn(),
      postCheckout,
    });

    expect(res).toMatchObject({
      kind: "error",
      code: "TOPUP_DISABLED",
    });
    expect(sendUserOperation).not.toHaveBeenCalled();
    expect(postCheckout).not.toHaveBeenCalled();
    expect(loadPendingCheckout(storage, WALLET_A)).toBeNull();

    const mockHash = createMockCheckoutHash();
    expect(mockHash.startsWith(MOCK_CRTVAI_TX_PREFIX)).toBe(true);
    expect(mockHash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
