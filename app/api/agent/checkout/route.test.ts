import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const OWNER = "0xcccccccccccccccccccccccccccccccccccccccc";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const TX_HASH = "0x" + "a".repeat(64);

const mocks = vi.hoisted(() => ({
  requireWalletAuth: vi.fn(),
  getEntitlement: vi.fn(),
  createQuote: vi.fn(),
  verifyPayment: vi.fn(),
  reconcilePayment: vi.fn(),
  claimSubmission: vi.fn(),
  releaseSubmission: vi.fn(),
}));

vi.mock("@/lib/middleware/botIdGuard", () => ({
  requireHumanOrVerifiedBot: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: { standard: vi.fn(async () => null) },
}));

vi.mock("@/lib/auth/require-wallet", () => ({
  requireWalletAuth: (...args: unknown[]) => mocks.requireWalletAuth(...args),
}));

vi.mock("@/lib/agent/crtvai-billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agent/crtvai-billing")>();
  return {
    ...actual,
    getWalletAgentEntitlement: (...args: unknown[]) => mocks.getEntitlement(...args),
    createCrtvaiOrderQuote: (...args: unknown[]) => mocks.createQuote(...args),
    verifyCrtvaiOrderPayment: (...args: unknown[]) => mocks.verifyPayment(...args),
    reconcileCrtvaiOrderPayment: (...args: unknown[]) => mocks.reconcilePayment(...args),
    claimCrtvaiOrderSubmission: (...args: unknown[]) => mocks.claimSubmission(...args),
    releaseCrtvaiOrderSubmission: (...args: unknown[]) => mocks.releaseSubmission(...args),
  };
});

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { POST } from "./route";

function checkoutReq(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/agent/checkout", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("agent checkout POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "mainnet");
    mocks.requireWalletAuth.mockResolvedValue({ address: OWNER });
    mocks.getEntitlement.mockResolvedValue({ remainingFree: 3, availableCredits: 0, isMember: false });
    mocks.createQuote.mockResolvedValue({
      id: ORDER_ID,
      payer: OWNER,
      treasury: "0xf46F1BA19A9280F752a451d0973b047D81c63D70",
      amount: "1000000000000000000",
      balance: "2000000000000000000",
      usdcBalance: "5000000",
      mintEstimate: "20000000000000000000",
      expires: Math.floor(Date.now() / 1000) + 75,
      priceUsd: "0.05",
      tokenAddress: "0xecb695544a3d2a64d579b3828f3f60f6932f4846",
      tokenSymbol: "CRTVAI",
    });
    mocks.verifyPayment.mockResolvedValue({ verified: true });
    mocks.reconcilePayment.mockResolvedValue({ status: "pending", verified: false, expiresAt: 9999999999 });
    mocks.claimSubmission.mockResolvedValue({
      claimed: true,
      activeOrderId: ORDER_ID,
      activeState: "submitting",
      submissionToken: "44444444-4444-4444-8444-444444444444",
      reason: "claimed",
    });
    mocks.releaseSubmission.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects unauthenticated requests with 401", async () => {
    mocks.requireWalletAuth.mockRejectedValueOnce(
      Object.assign(new Error("Missing wallet auth headers"), { status: 401 }),
    );
    const res = await POST(checkoutReq({ action: "status" }));
    expect(res.status).toBe(401);
  });

  it("blocks quote and verify in default internal mode for non-allowlisted wallets while status reports billingAllowed: false", async () => {
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "");
    vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", "");

    const statusRes = await POST(checkoutReq({ action: "status" }));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      billingMode: "internal",
      billingAllowed: false,
      remainingFree: 0,
      availableCredits: 0,
    });
    expect(mocks.getEntitlement).not.toHaveBeenCalled();

    const quoteRes = await POST(checkoutReq({ action: "quote" }));
    expect(quoteRes.status).toBe(503);
    expect((await quoteRes.json()).code).toBe("CRTVAI_BILLING_INTERNAL_ONLY");
    expect(mocks.createQuote).not.toHaveBeenCalled();

    const verifyRes = await POST(
      checkoutReq({ action: "verify", orderId: ORDER_ID, transactionHash: TX_HASH }),
    );
    expect(verifyRes.status).toBe(503);
    expect(mocks.verifyPayment).not.toHaveBeenCalled();

    const reconcileRes = await POST(
      checkoutReq({ action: "reconcile", orderId: ORDER_ID }),
    );
    expect(reconcileRes.status).toBe(503);
    expect(mocks.reconcilePayment).not.toHaveBeenCalled();
  });

  it("reconciles uncertain order submissions (verified, pending, expired_unpaid, not_found)", async () => {
    const pendingRes = await POST(
      checkoutReq({ action: "reconcile", orderId: ORDER_ID }),
    );
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toMatchObject({ status: "pending", verified: false });

    mocks.reconcilePayment.mockResolvedValueOnce({
      status: "verified",
      verified: true,
      transactionHash: TX_HASH,
    });
    mocks.getEntitlement.mockResolvedValueOnce({ remainingFree: 0, availableCredits: 1, isMember: false });
    const verifiedRes = await POST(
      checkoutReq({ action: "reconcile", orderId: ORDER_ID }),
    );
    expect(verifiedRes.status).toBe(200);
    expect(await verifiedRes.json()).toMatchObject({
      status: "verified",
      verified: true,
      transactionHash: TX_HASH,
      entitlement: { availableCredits: 1 },
    });

    mocks.reconcilePayment.mockResolvedValueOnce({
      status: "expired_unpaid",
      verified: false,
      expiresAt: 1000,
    });
    const expiredRes = await POST(
      checkoutReq({ action: "reconcile", orderId: ORDER_ID }),
    );
    expect(expiredRes.status).toBe(200);
    expect(await expiredRes.json()).toMatchObject({ status: "expired_unpaid", verified: false });

    mocks.reconcilePayment.mockResolvedValueOnce({
      status: "not_found",
      verified: false,
      error: "Order not found",
    });
    const notFoundRes = await POST(
      checkoutReq({ action: "reconcile", orderId: ORDER_ID }),
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("claims and releases atomic checkout submissions and blocks concurrent attempts with 409", async () => {
    const token = "44444444-4444-4444-8444-444444444444";
    const okClaim = await POST(checkoutReq({ action: "claim", orderId: ORDER_ID }));
    expect(okClaim.status).toBe(200);
    expect(await okClaim.json()).toMatchObject({
      claimed: true,
      orderId: ORDER_ID,
      submissionToken: token,
    });

    mocks.claimSubmission.mockResolvedValueOnce({
      claimed: false,
      activeOrderId: ORDER_ID,
      activeState: "submitting",
      submissionToken: null,
      reason: "another_submission_active",
    });
    const busyClaim = await POST(checkoutReq({ action: "claim", orderId: ORDER_ID }));
    expect(busyClaim.status).toBe(409);
    expect(await busyClaim.json()).toMatchObject({
      claimed: false,
      code: "SUBMISSION_IN_PROGRESS",
      activeOrderId: ORDER_ID,
    });

    mocks.claimSubmission.mockResolvedValueOnce({
      claimed: false,
      activeOrderId: null,
      activeState: "has_credit",
      submissionToken: null,
      reason: "already_has_credit",
    });
    mocks.getEntitlement.mockResolvedValueOnce({ remainingFree: 0, availableCredits: 1, isMember: false });
    const hasCredit = await POST(checkoutReq({ action: "claim", orderId: ORDER_ID }));
    expect(hasCredit.status).toBe(200);
    expect(await hasCredit.json()).toMatchObject({
      claimed: false,
      reason: "already_has_credit",
      entitlement: { availableCredits: 1 },
    });

    const releaseRes = await POST(
      checkoutReq({ action: "release", orderId: ORDER_ID, submissionToken: token }),
    );
    expect(releaseRes.status).toBe(200);
    expect(await releaseRes.json()).toEqual({ released: true });
  });

  it("returns wallet-bound entitlement status when allowed", async () => {
    const res = await POST(checkoutReq({ action: "status" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.remainingFree).toBe(3);
    expect(data.billingAllowed).toBe(true);
    expect(data.paymentMode).toBe("mainnet");
    expect(data.topUpEnabled).toBe(false);
    expect(data.priceUsd).toBe("0.05");
    expect(data.tokenSymbol).toBe("CRTVAI");
    expect(mocks.getEntitlement).toHaveBeenCalledWith(OWNER);
  });

  it("reports paymentMode: mock and rejects non-prefixed hashes with 400 in staging mock mode", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("CREATIVE_TV_AGENT_BILLING_MODE", "internal");
    vi.stubEnv("CREATIVE_TV_AGENT_INTERNAL_WALLETS", OWNER);
    vi.stubEnv("CREATIVE_TV_AGENT_PAYMENT_ENV", "mock");
    vi.stubEnv("NEXT_PUBLIC_CREATIVE_TV_AGENT_TOPUP_ENABLED", "true");

    const statusRes = await POST(checkoutReq({ action: "status" }));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      billingMode: "internal",
      billingAllowed: true,
      paymentMode: "mock",
      topUpEnabled: false,
    });

    const verifyRes = await POST(
      checkoutReq({ action: "verify", orderId: ORDER_ID, transactionHash: TX_HASH }),
    );
    expect(verifyRes.status).toBe(400);
    expect(mocks.verifyPayment).not.toHaveBeenCalled();
  });

  it("creates a CRTVAI order quote bound to the verified wallet", async () => {
    const res = await POST(checkoutReq({ action: "quote" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(ORDER_ID);
    expect(mocks.createQuote).toHaveBeenCalledWith(OWNER);
  });

  it("verifies a matching CRTVAI transfer and returns updated entitlement", async () => {
    mocks.getEntitlement.mockResolvedValueOnce({ remainingFree: 0, availableCredits: 1, isMember: false });
    const res = await POST(
      checkoutReq({ action: "verify", orderId: ORDER_ID, transactionHash: TX_HASH }),
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.verified).toBe(true);
    expect(data.entitlement.availableCredits).toBe(1);
    expect(mocks.verifyPayment).toHaveBeenCalledWith(OWNER, {
      orderId: ORDER_ID,
      transactionHash: TX_HASH,
    });
  });

  it("returns 409 permanent error when transfer does not match the order for the authenticated wallet", async () => {
    mocks.verifyPayment.mockResolvedValueOnce({ verified: false, error: "Order not found" });
    const res = await POST(
      checkoutReq({ action: "verify", orderId: ORDER_ID, transactionHash: TX_HASH }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ verified: false, permanent: true });
  });

  it("returns 400 on malformed transaction hash", async () => {
    const res = await POST(
      checkoutReq({ action: "verify", orderId: ORDER_ID, transactionHash: "0xbad" }),
    );
    expect(res.status).toBe(400);
    expect(mocks.verifyPayment).not.toHaveBeenCalled();
  });
});
