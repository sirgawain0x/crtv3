import type { UserClaimStatus } from './claim-status';

export type RealityMarketPhase =
  | 'scheduled'
  | 'open'
  | 'finalizing'
  | 'arbitration'
  | 'finalized';

export type RealityMarketLifecycle = {
  phase: RealityMarketPhase;
  canSubmitAnswer: boolean;
  isScheduled: boolean;
  isFinalizing: boolean;
  isPendingArbitration: boolean;
  isFinalized: boolean;
};

/**
 * Computes Reality.eth market lifecycle strictly from `opening_ts`, `finalize_ts`,
 * and `is_pending_arbitration` — NEVER from `opening_ts + timeout`, because
 * unanswered questions remain open indefinitely and every new answer resets `finalize_ts`.
 */
export function getRealityMarketLifecycle(input: {
  openingTs: number;
  finalizeTs: number;
  isPendingArbitration: boolean;
  isResolved?: boolean;
  now: number;
}): RealityMarketLifecycle {
  if (input.isPendingArbitration) {
    return {
      phase: 'arbitration',
      canSubmitAnswer: false,
      isScheduled: false,
      isFinalizing: false,
      isPendingArbitration: true,
      isFinalized: false,
    };
  }
  if (
    Boolean(input.isResolved) ||
    (Number.isFinite(input.finalizeTs) && input.finalizeTs > 0 && input.finalizeTs <= input.now)
  ) {
    return {
      phase: 'finalized',
      canSubmitAnswer: false,
      isScheduled: false,
      isFinalizing: false,
      isPendingArbitration: false,
      isFinalized: true,
    };
  }
  if (Number.isFinite(input.openingTs) && input.openingTs > input.now) {
    return {
      phase: 'scheduled',
      canSubmitAnswer: false,
      isScheduled: true,
      isFinalizing: false,
      isPendingArbitration: false,
      isFinalized: false,
    };
  }
  if (Number.isFinite(input.finalizeTs) && input.finalizeTs > input.now) {
    return {
      phase: 'finalizing',
      canSubmitAnswer: true,
      isScheduled: false,
      isFinalizing: true,
      isPendingArbitration: false,
      isFinalized: false,
    };
  }
  return {
    phase: 'open',
    canSubmitAnswer: true,
    isScheduled: false,
    isFinalizing: false,
    isPendingArbitration: false,
    isFinalized: false,
  };
}

export function hasIndexedAnswer(input: { lastBond: unknown; finalizeTs: unknown }): boolean {
  try {
    return BigInt(String(input.lastBond ?? 0)) > 0n || BigInt(String(input.finalizeTs ?? 0)) > 0n;
  } catch {
    return false;
  }
}

/** An estimated expiry is not confirmation that an oracle has a final answer. */
export function isPredictionResolutionConfirmed(input: {
  finalizeTs: number;
  now: number;
  isPendingArbitration: boolean;
  hasAnswer: boolean;
  claimStatus?: UserClaimStatus;
}): boolean {
  if (input.isPendingArbitration) return false;
  if (input.claimStatus && input.claimStatus !== 'not_participant') return true;
  return input.hasAnswer && Number.isFinite(input.finalizeTs) &&
    input.finalizeTs > 0 && input.finalizeTs <= input.now;
}
