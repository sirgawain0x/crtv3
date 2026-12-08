import { describe, expect, it } from "vitest";
import {
  ALCHEMY_DOCUMENTED_CALLS_ID,
  isWalletCallsStatusFullyReverted,
  isWalletCallsStatusKeepPending,
  isWalletCallsStatusOffchainFailure,
  isWalletCallsStatusPending,
  isWalletCallsStatusVerifyReceipts,
} from "./comment-tip-wallet-calls";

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