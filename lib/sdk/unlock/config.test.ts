import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BASE_UNLOCK_SAFE_OWNER,
  COMPROMISED_LEGACY_BASE_LOCKS,
  getMembershipMetadataBaseUrl,
  isCompromisedLegacyLock,
  isSovereignUnlockConfigured,
  resolveBaseUnlockFactoryAddress,
  resolveLockAddresses,
} from "./config";

const NEW_FACTORY = "0x1000000000000000000000000000000000000001";
const NEW_CREATOR = "0x2000000000000000000000000000000000000002";
const NEW_PRO = "0x3000000000000000000000000000000000000003";
const NEW_BRAND = "0x4000000000000000000000000000000000000004";

describe("sovereign Unlock config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("identifies compromised legacy Base locks case-insensitively", () => {
    expect(BASE_UNLOCK_SAFE_OWNER).toBe(
      "0xf46F1BA19A9280F752a451d0973b047D81c63D70",
    );
    for (const lock of COMPROMISED_LEGACY_BASE_LOCKS) {
      expect(isCompromisedLegacyLock(lock)).toBe(true);
      expect(isCompromisedLegacyLock(lock.toUpperCase())).toBe(true);
    }
    expect(isCompromisedLegacyLock(NEW_CREATOR)).toBe(false);
    expect(isCompromisedLegacyLock(null)).toBe(false);
  });

  it("returns empty factory and not configured when env vars are unset", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_UNLOCK_FACTORY_ADDRESS", "");
    vi.stubEnv("NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS", "");
    vi.stubEnv("NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS", "");
    vi.stubEnv("NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS", "");

    expect(resolveBaseUnlockFactoryAddress()).toBe("");
    expect(isSovereignUnlockConfigured()).toBe(false);
    expect(resolveLockAddresses()).toEqual({
      BASE_CREATIVE_PASS: COMPROMISED_LEGACY_BASE_LOCKS[0],
      BASE_CREATIVE_PASS_2: COMPROMISED_LEGACY_BASE_LOCKS[1],
      BASE_CREATIVE_PASS_3: COMPROMISED_LEGACY_BASE_LOCKS[2],
    });
  });

  it("reports configured only when factory and 3 distinct non-legacy locks are valid", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_UNLOCK_FACTORY_ADDRESS", NEW_FACTORY);
    vi.stubEnv("NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS", NEW_CREATOR);
    vi.stubEnv("NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS", NEW_PRO);
    vi.stubEnv("NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS", NEW_BRAND);

    expect(resolveBaseUnlockFactoryAddress()).toBe(NEW_FACTORY);
    expect(resolveLockAddresses()).toEqual({
      BASE_CREATIVE_PASS: NEW_CREATOR,
      BASE_CREATIVE_PASS_2: NEW_PRO,
      BASE_CREATIVE_PASS_3: NEW_BRAND,
    });
    expect(isSovereignUnlockConfigured()).toBe(true);
  });

  it("rejects compromised legacy locks, zero address, or duplicate locks", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_UNLOCK_FACTORY_ADDRESS", NEW_FACTORY);
    vi.stubEnv(
      "NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS",
      COMPROMISED_LEGACY_BASE_LOCKS[0],
    );
    vi.stubEnv("NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS", NEW_PRO);
    vi.stubEnv("NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS", NEW_BRAND);
    expect(isSovereignUnlockConfigured()).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS", NEW_PRO);
    expect(isSovereignUnlockConfigured()).toBe(false);

    vi.stubEnv(
      "NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS",
      "0x0000000000000000000000000000000000000000",
    );
    expect(isSovereignUnlockConfigured()).toBe(false);
  });

  it("builds self-hosted metadata base URL from NEXT_PUBLIC_SITE_URL with canonical fallback", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect(getMembershipMetadataBaseUrl()).toBe(
      "https://tv.creativeplatform.xyz/api/membership/metadata",
    );

    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://staging.tv.creativeplatform.xyz/");
    expect(getMembershipMetadataBaseUrl()).toBe(
      "https://staging.tv.creativeplatform.xyz/api/membership/metadata",
    );
  });
});
