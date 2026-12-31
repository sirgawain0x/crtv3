import { LOCK_ADDRESSES } from "@/lib/sdk/unlock/services";

export type MembershipLike = {
  address: string;
  isValid: boolean;
};

function hasValidLock(
  memberships: MembershipLike[] | null | undefined,
  locks: string[]
): boolean {
  if (!memberships?.length) return false;
  const normalized = locks.map((l) => l.toLowerCase()).filter(Boolean);
  return memberships.some(
    (m) => m.isValid && normalized.includes(m.address.toLowerCase())
  );
}

/**
 * Creative Creator Pass — blocked from prediction create/bet (anti-cheat).
 */
export function hasValidCreatorPass(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return hasValidLock(memberships, [LOCK_ADDRESSES.BASE_CREATIVE_PASS]);
}

/**
 * Brand pass — allows unlimited prediction creation and Snapshot campaigns (plus admin).
 */
export function hasValidBrandPass(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return hasValidLock(memberships, [LOCK_ADDRESSES.BASE_CREATIVE_PASS_3]);
}

/**
 * Whether a wallet's memberships block it from creating predictions.
 * Creative Creator Pass holders are blocked (anti-cheat) unless they also
 * hold a valid Creative Brand Pass.
 */
export function isBlockedFromCreatingPredictions(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return hasValidCreatorPass(memberships) && !hasValidBrandPass(memberships);
}

/**
 * Whether a wallet's memberships block it from betting on predictions.
 * Any valid Creative Creator Pass holder remains blocked from betting
 * (anti-cheat), even if they also hold a Creative Brand Pass.
 */
export function isBlockedFromBettingPredictions(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return hasValidCreatorPass(memberships);
}

/**
 * Professional pass — unlimited predictions, but no live/campaign access.
 */
export function hasValidInvestorPass(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return hasValidLock(memberships, [LOCK_ADDRESSES.BASE_CREATIVE_PASS_2]);
}

/** Any paid Creative Platform pass. */
export function hasAnyValidPass(
  memberships: MembershipLike[] | null | undefined
): boolean {
  return (
    hasValidCreatorPass(memberships) ||
    hasValidBrandPass(memberships) ||
    hasValidInvestorPass(memberships)
  );
}
