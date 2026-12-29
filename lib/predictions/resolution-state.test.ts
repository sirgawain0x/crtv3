import { describe, expect, it } from 'vitest';
import {
  classifyIndexedPredictionStripState,
  getRealityMarketLifecycle,
  hasIndexedAnswer,
  isPredictionResolutionConfirmed,
} from './resolution-state';
const input = { finalizeTs: 0, now: 1000, isPendingArbitration: false, hasAnswer: true };
describe('prediction resolution confirmation', () => {
  it('does not mistake an indexer default answer and creation timestamp for a submitted answer', () => {
    expect(hasIndexedAnswer({ lastBond: '0', finalizeTs: null })).toBe(false);
    expect(hasIndexedAnswer({ lastBond: '1', finalizeTs: null })).toBe(true);
    expect(hasIndexedAnswer({ lastBond: '0', finalizeTs: '500' })).toBe(true);
  });
  it('does not resolve a question from an inferred expired timer or a non-participant status', () => {
    expect(isPredictionResolutionConfirmed(input)).toBe(false);
    expect(isPredictionResolutionConfirmed({ ...input, claimStatus: 'not_participant' })).toBe(false);
  });
  it('accepts an explicit elapsed finalization with an answer', () => {
    expect(isPredictionResolutionConfirmed({ ...input, finalizeTs: 500 })).toBe(true);
    expect(isPredictionResolutionConfirmed({ ...input, finalizeTs: 1500 })).toBe(false);
  });
  it('accepts a verified finalized claim status', () => {
    expect(isPredictionResolutionConfirmed({ ...input, claimStatus: 'won_withdrawable' })).toBe(true);
  });
  it('does not announce a final answer during arbitration', () => {
    expect(isPredictionResolutionConfirmed({ ...input, finalizeTs: 500, isPendingArbitration: true })).toBe(false);
  });
});

describe('getRealityMarketLifecycle', () => {
  it('locks answers while opening_ts is in the future', () => {
    expect(
      getRealityMarketLifecycle({ openingTs: 200_000, finalizeTs: 0, isPendingArbitration: false, now: 100_000 }),
    ).toMatchObject({ phase: 'scheduled', canSubmitAnswer: false, isScheduled: true });
  });

  it('keeps unanswered questions open well past opening_ts + timeout', () => {
    expect(
      getRealityMarketLifecycle({ openingTs: 1_000, finalizeTs: 0, isPendingArbitration: false, now: 500_000 }),
    ).toMatchObject({ phase: 'open', canSubmitAnswer: true, isFinalized: false });
  });

  it('keeps answered markets challengeable while finalize_ts is in the future', () => {
    expect(
      getRealityMarketLifecycle({ openingTs: 1_000, finalizeTs: 600_000, isPendingArbitration: false, now: 500_000 }),
    ).toMatchObject({ phase: 'finalizing', canSubmitAnswer: true, isFinalizing: true });
  });

  it('locks answers during Kleros arbitration even if finalize_ts elapsed', () => {
    expect(
      getRealityMarketLifecycle({ openingTs: 1_000, finalizeTs: 2_000, isPendingArbitration: true, now: 500_000 }),
    ).toMatchObject({ phase: 'arbitration', canSubmitAnswer: false, isPendingArbitration: true });
  });

  it('finalizes when finalize_ts has elapsed without arbitration', () => {
    expect(
      getRealityMarketLifecycle({ openingTs: 1_000, finalizeTs: 400_000, isPendingArbitration: false, now: 500_000 }),
    ).toMatchObject({ phase: 'finalized', canSubmitAnswer: false, isFinalized: true });
  });
});

describe('classifyIndexedPredictionStripState', () => {
  it('flags elapsed inferred expiry as needsResultCheck instead of resolved', () => {
    const state = classifyIndexedPredictionStripState({
      openingTs: 10,
      timeout: 100,
      finalizeTs: 0,
      lastBondTs: 100,
      lastBond: '1000000',
      isPendingArbitration: false,
      hasLeadingLabel: true,
      now: 500,
    });
    expect(state.isResolved).toBe(false);
    expect(state.needsResultCheck).toBe(true);
    expect(state.inferredFinalizeTs).toBe(200);
    expect(state.lifecycle.isFinalized).toBe(false);
  });

  it('marks explicit elapsed finalize_ts as resolved without needsResultCheck', () => {
    const state = classifyIndexedPredictionStripState({
      openingTs: 10,
      timeout: 100,
      finalizeTs: 200,
      lastBondTs: 100,
      lastBond: '1000000',
      isPendingArbitration: false,
      hasLeadingLabel: true,
      now: 500,
    });
    expect(state.isResolved).toBe(true);
    expect(state.needsResultCheck).toBe(false);
    expect(state.lifecycle.isFinalized).toBe(true);
  });

  it('ignores zero-bond unanswered defaults even if best_answer is present', () => {
    const state = classifyIndexedPredictionStripState({
      openingTs: 10,
      timeout: 100,
      finalizeTs: 0,
      lastBondTs: 100,
      lastBond: '0',
      isPendingArbitration: false,
      hasLeadingLabel: true,
      now: 500,
    });
    expect(state.hasAnswer).toBe(false);
    expect(state.isResolved).toBe(false);
    expect(state.needsResultCheck).toBe(false);
    expect(state.lifecycle.phase).toBe('open');
  });
});
