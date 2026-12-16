import { isAddress } from "viem";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Base Safe multisig that owns Creative TV's sovereign Unlock factory & locks. */
export const BASE_UNLOCK_SAFE_OWNER =
  "0xf46F1BA19A9280F752a451d0973b047D81c63D70" as const;

/**
 * Legacy Unlock DAO Base locks deployed under the compromised Dec 2026 Base ProxyAdmin.
 * Purchases to these locks must always be refused.
 */
export const COMPROMISED_LEGACY_BASE_LOCKS = [
  "0xf7c4cd399395d80f9d61fde833849106775269c6",
  "0x13b818daf7016b302383737ba60c3a39fef231cf",
  "0x9c3744c96200a52d05a630d4aec0db707d7509be",
] as const;

const COMPROMISED_LEGACY_SET = new Set<string>(
  COMPROMISED_LEGACY_BASE_LOCKS.map((addr) => addr.toLowerCase()),
);

export function isCompromisedLegacyLock(address?: string | null): boolean {
  if (!address) return false;
  return COMPROMISED_LEGACY_SET.has(address.trim().toLowerCase());
}

function normalizeValidAddress(raw?: string | null): `0x${string}` | "" {
  const trimmed = raw?.trim();
  if (!trimmed || !isAddress(trimmed)) return "";
  const lower = trimmed.toLowerCase() as `0x${string}`;
  return lower === ZERO_ADDRESS ? "" : lower;
}

/**
 * Resolve the sovereign Base Unlock factory proxy address from env.
 * Intentionally returns "" when unset (never falls back to Unlock DAO's compromised factory).
 */
export function resolveBaseUnlockFactoryAddress(): `0x${string}` | "" {
  return normalizeValidAddress(
    process.env.NEXT_PUBLIC_BASE_UNLOCK_FACTORY_ADDRESS,
  );
}

export type SovereignLockAddresses = {
  BASE_CREATIVE_PASS: `0x${string}`;
  BASE_CREATIVE_PASS_2: `0x${string}`;
  BASE_CREATIVE_PASS_3: `0x${string}`;
};

/**
 * Resolve the 3 Creative Pass lock addresses on Base from env.
 * Falls back to the legacy constants only while env vars are unset so existing
 * read-only unit tests keep working until mainnet deployment env vars are populated.
 */
export function resolveLockAddresses(): SovereignLockAddresses {
  const creator =
    normalizeValidAddress(process.env.NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS) ||
    COMPROMISED_LEGACY_BASE_LOCKS[0];
  const pro =
    normalizeValidAddress(process.env.NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS) ||
    COMPROMISED_LEGACY_BASE_LOCKS[1];
  const brand =
    normalizeValidAddress(process.env.NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS) ||
    COMPROMISED_LEGACY_BASE_LOCKS[2];

  return {
    BASE_CREATIVE_PASS: creator,
    BASE_CREATIVE_PASS_2: pro,
    BASE_CREATIVE_PASS_3: brand,
  };
}

export const BASE_UNLOCK_FACTORY_ADDRESS = resolveBaseUnlockFactoryAddress();
export const LOCK_ADDRESSES: SovereignLockAddresses = resolveLockAddresses();

export type LockAddress = keyof SovereignLockAddresses;
export type LockAddressValue = SovereignLockAddresses[LockAddress];

/**
 * True iff our sovereign Unlock factory and all 3 distinct Base lock addresses
 * are configured via env and none point at compromised legacy locks.
 */
export function isSovereignUnlockConfigured(): boolean {
  const factory = resolveBaseUnlockFactoryAddress();
  if (!factory) return false;

  const creator = normalizeValidAddress(
    process.env.NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS,
  );
  const pro = normalizeValidAddress(
    process.env.NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS,
  );
  const brand = normalizeValidAddress(
    process.env.NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS,
  );

  if (!creator || !pro || !brand) return false;

  const lockList = [creator, pro, brand];
  if (new Set(lockList).size !== 3) return false;

  return lockList.every((addr) => !isCompromisedLegacyLock(addr));
}

export function getMembershipMetadataBaseUrl(): string {
  const rawSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const baseUrl = (
    rawSiteUrl && /^https?:\/\//i.test(rawSiteUrl)
      ? rawSiteUrl
      : "https://tv.creativeplatform.xyz"
  ).replace(/\/+$/, "");

  return `${baseUrl}/api/membership/metadata`;
}
