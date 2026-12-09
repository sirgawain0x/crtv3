import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALCHEMY_DOCUMENTED_CALLS_ID,
  fetchWalletCallsStatus,
  isWalletCallsStatusFullyReverted,
  isWalletCallsStatusKeepPending,
  isWalletCallsStatusOffchainFailure,
  isWalletCallsStatusPending,
  isWalletCallsStatusVerifyReceipts,
} from "./comment-tip-wallet-calls";

const alchemyKeyMocks = vi.hoisted(() => ({
  getAlchemyApiKey: vi.fn(() => "server-private-key"),
}));

vi.mock("@/lib/web3/alchemy-key", () => ({
  getAlchemyApiKey: alchemyKeyMocks.getAlchemyApiKey,
}));

describe("wallet_getCallsStatus status codes (EIP-5792)", () => {
  it("classifies pending, verify-receipts, full revert, and keep-pending codes", () => {
    expect(isWalletCallsStatusPending(100)).toBe(true);
    expect(isWalletCallsStatusVerifyReceipts(200)).toBe(true);
    expect(isWalletCallsStatusVerifyReceipts(600)).toBe(true);
    expect(isWalletCallsStatusOffchainFailure(400)).toBe(true);
    expect(isWalletCallsStatusFullyReverted(500)).toBe(true);
    expect(isWalletCallsStatusKeepPending(100)).toBe(true);
    expect(isWalletCallsStatusKeepPending(400)).toBe(true);
    expect(isWalletCallsStatusKeepPending(700)).toBe(true);
    expect(isWalletCallsStatusKeepPending(undefined)).toBe(true);
    expect(isWalletCallsStatusKeepPending(500)).toBe(false);
    expect(isWalletCallsStatusKeepPending(200)).toBe(false);
    expect(isWalletCallsStatusFullyReverted(400)).toBe(false);
  });

  it("exposes the documented 64-byte-style calls ID example", () => {
    expect(ALCHEMY_DOCUMENTED_CALLS_ID).toMatch(/^0x[0-9a-f]{128}$/i);
  });
});

describe("fetchWalletCallsStatus", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ result: { id: ALCHEMY_DOCUMENTED_CALLS_ID, status: 100 } }),
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    alchemyKeyMocks.getAlchemyApiKey.mockReset();
    alchemyKeyMocks.getAlchemyApiKey.mockReturnValue("server-private-key");
  });

  it("resolves the Alchemy API key through the runtime resolver", async () => {
    alchemyKeyMocks.getAlchemyApiKey.mockReturnValue("public-fallback-key");
    await fetchWalletCallsStatus(ALCHEMY_DOCUMENTED_CALLS_ID);
    expect(alchemyKeyMocks.getAlchemyApiKey).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      "https://api.g.alchemy.com/v2/public-fallback-key",
      expect.objectContaining({ method: "POST" }),
    );
  });
});