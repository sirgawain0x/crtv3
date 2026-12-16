/**
 * Reversible kill-switch for Unlock Creator / Professional / Brand pass checkout.
 * Set to `true` only after sovereign Base locks are deployed, verified on Basescan,
 * configured in env (`isSovereignUnlockConfigured()`), and smoke-tested (see docs/base-unlock-deployment.md).
 */
export const MEMBERSHIP_CHECKOUT_ENABLED = true;

export const MEMBERSHIP_CHECKOUT_PAUSED_MESSAGE =
  "Membership checkout is temporarily paused.";

export function isMembershipCheckoutEnabled(): boolean {
  return MEMBERSHIP_CHECKOUT_ENABLED;
}