import { describe, expect, it } from "vitest";
import {
  MEMBERSHIP_CHECKOUT_ENABLED,
  MEMBERSHIP_CHECKOUT_PAUSED_MESSAGE,
  isMembershipCheckoutEnabled,
} from "./membership-checkout";

describe("membership-checkout", () => {
  it("enables checkout for sovereign Base locks", () => {
    expect(MEMBERSHIP_CHECKOUT_ENABLED).toBe(true);
    expect(isMembershipCheckoutEnabled()).toBe(true);
  });

  it("exposes a short paused message", () => {
    expect(MEMBERSHIP_CHECKOUT_PAUSED_MESSAGE).toMatch(/temporarily paused/i);
  });
});