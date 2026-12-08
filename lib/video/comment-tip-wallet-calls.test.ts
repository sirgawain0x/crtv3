import { describe, expect, it } from "vitest";
import {
  ALCHEMY_DOCUMENTED_CALLS_ID,
  isWalletCallsStatusConfirmed,
  isWalletCallsStatusFailure,
  isWalletCallsStatusPending,
} from "./comment-tip-wallet-calls";

describe("wallet_getCallsStatus status codes", () => {
  it("classifies documented pending, confirmed and failure codes", () => {
    expect(isWalletCallsStatusPending(100)).toBe(true);
    expect(isWalletCallsStatusConfirmed(200)).toBe(true);
    expect(isWalletCallsStatusFailure(400)).toBe(true);
    expect(isWalletCallsStatusFailure(500)).toBe(true);
    expect(isWalletCallsStatusPending(200)).toBe(false);
  });

  it("exposes the documented 64-byte-style calls ID example", () => {
    expect(ALCHEMY_DOCUMENTED_CALLS_ID).toMatch(/^0x[0-9a-f]{128}$/i);
  });
});