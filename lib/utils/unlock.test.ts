import { describe, expect, it } from "vitest";
import { LOCK_ADDRESSES } from "@/lib/sdk/unlock/services";
import {
  generateCheckoutUrlWithReferrer,
  getDefaultPaywallConfig,
  getUnlockPaywallCheckoutUrl,
} from "./unlock";

const REFERRER = "0x1111111111111111111111111111111111111111" as const;

describe("unlock checkout helpers when membership checkout is enabled", () => {
  it("returns hosted Unlock checkout URLs with optional referrer and redirect", () => {
    expect(getUnlockPaywallCheckoutUrl()).toBe(
      "https://app.unlock-protocol.com/checkout?id=fce0c0fb-2c39-4912-807f-e5f64a9276e0",
    );
    expect(getUnlockPaywallCheckoutUrl(REFERRER)).toContain(
      `referrer=${REFERRER}`,
    );

    const url = generateCheckoutUrlWithReferrer(REFERRER);
    expect(url.startsWith("https://app.unlock-protocol.com/checkout?paywallConfig=")).toBe(true);
    expect(url).toContain(`referrerAddress=${REFERRER}`);

    const urlWithRedirect = generateCheckoutUrlWithReferrer(
      REFERRER,
      "https://example.com",
    );
    expect(urlWithRedirect.startsWith("https://app.unlock-protocol.com/checkout?paywallConfig=")).toBe(true);
    expect(urlWithRedirect).toContain(`referrerAddress=${REFERRER}`);
    expect(urlWithRedirect).toContain("redirectUri=https%3A%2F%2Fexample.com");
  });

  it("keeps default paywall lock config for read-only callers", () => {
    const config = getDefaultPaywallConfig();
    expect(Object.keys(config.locks)).toEqual(
      expect.arrayContaining([
        LOCK_ADDRESSES.BASE_CREATIVE_PASS,
        LOCK_ADDRESSES.BASE_CREATIVE_PASS_2,
        LOCK_ADDRESSES.BASE_CREATIVE_PASS_3,
      ]),
    );
  });
});