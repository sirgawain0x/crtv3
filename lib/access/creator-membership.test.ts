import { describe, expect, it } from "vitest";
import { LOCK_ADDRESSES } from "@/lib/sdk/unlock/services";
import {
  isBlockedFromBettingPredictions,
  isBlockedFromCreatingPredictions,
} from "./creator-membership";

function membership(address: string, isValid = true) {
  return { address, isValid };
}

describe("isBlockedFromCreatingPredictions", () => {
  it("returns false for empty or undefined memberships", () => {
    expect(isBlockedFromCreatingPredictions(undefined)).toBe(false);
    expect(isBlockedFromCreatingPredictions(null)).toBe(false);
    expect(isBlockedFromCreatingPredictions([])).toBe(false);
  });

  it("returns true for Creator pass only", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS),
      ])
    ).toBe(true);
  });

  it("returns false for Professional pass only", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_2),
      ])
    ).toBe(false);
  });

  it("returns false for Brand pass only", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3),
      ])
    ).toBe(false);
  });

  it("returns false when holding both Creator and Brand passes", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS),
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3),
      ])
    ).toBe(false);
  });

  it("returns false for expired/invalid Creator pass", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS, false),
      ])
    ).toBe(false);
  });

  it("returns true for valid Creator pass with expired Brand pass", () => {
    expect(
      isBlockedFromCreatingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS, true),
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3, false),
      ])
    ).toBe(true);
  });
});

describe("isBlockedFromBettingPredictions", () => {
  it("returns false for empty or undefined memberships", () => {
    expect(isBlockedFromBettingPredictions(undefined)).toBe(false);
    expect(isBlockedFromBettingPredictions(null)).toBe(false);
    expect(isBlockedFromBettingPredictions([])).toBe(false);
  });

  it("returns true for Creator pass only", () => {
    expect(
      isBlockedFromBettingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS),
      ])
    ).toBe(true);
  });

  it("returns false for Professional pass only", () => {
    expect(
      isBlockedFromBettingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_2),
      ])
    ).toBe(false);
  });

  it("returns false for Brand pass only", () => {
    expect(
      isBlockedFromBettingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3),
      ])
    ).toBe(false);
  });

  it("keeps dual Creator and Brand pass holders blocked from betting", () => {
    expect(
      isBlockedFromBettingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS),
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3),
      ])
    ).toBe(true);
  });

  it("returns false for expired/invalid Creator pass", () => {
    expect(
      isBlockedFromBettingPredictions([
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS, false),
      ])
    ).toBe(false);
  });
});
