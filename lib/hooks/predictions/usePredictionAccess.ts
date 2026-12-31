"use client";

import { useMemo } from "react";
import { isPlatformAdmin } from "@/lib/access/platform-admin";
import {
  hasValidCreatorPass,
  hasValidBrandPass,
  isBlockedFromCreatingPredictions,
  isBlockedFromBettingPredictions,
} from "@/lib/access/creator-membership";
import { useMembershipVerification } from "@/lib/hooks/unlock/useMembershipVerification";
import { useWalletStatus } from "@/lib/hooks/accountkit/useWalletStatus";

export const PREDICTION_BLOCK_MESSAGE =
  "Creator memberships cannot create or bet on predictions — this keeps markets fair for fans.";

export const PREDICTION_BET_BLOCK_MESSAGE =
  "Creator memberships cannot bet on predictions — this keeps markets fair for fans.";

export function usePredictionAccess() {
  const { isConnected, walletAddress, smartAccountAddress } = useWalletStatus();
  const { membershipDetails, isLoading } = useMembershipVerification();

  const address = smartAccountAddress || walletAddress;

  const isAdmin = isPlatformAdmin(address);
  const isCreatorTier = hasValidCreatorPass(membershipDetails);
  const isBrandTier = hasValidBrandPass(membershipDetails);
  // Creator-only holders cannot create; any Creator Pass holder cannot bet.
  const isCreateBlockedTier = isBlockedFromCreatingPredictions(membershipDetails);
  const isBetBlockedTier = isBlockedFromBettingPredictions(membershipDetails);
  // Backwards-compatible alias for creation surfaces (CreatePrediction.tsx).
  const isBlockedTier = isCreateBlockedTier;

  const canCreatePrediction = useMemo(() => {
    if (!isConnected || !address) return false;
    if (isAdmin) return true;
    if (isCreateBlockedTier) return false;
    return true;
  }, [isConnected, address, isAdmin, isCreateBlockedTier]);

  const canBetOnPrediction = useMemo(() => {
    if (!isConnected || !address) return false;
    if (isAdmin) return true;
    if (isBetBlockedTier) return false;
    return true;
  }, [isConnected, address, isAdmin, isBetBlockedTier]);

  const blockReason =
    isAdmin || !isCreateBlockedTier ? null : PREDICTION_BLOCK_MESSAGE;
  const betBlockReason =
    isAdmin || !isBetBlockedTier ? null : PREDICTION_BET_BLOCK_MESSAGE;

  return {
    canCreatePrediction,
    canBetOnPrediction,
    isAdmin,
    isCreatorTier,
    isBrandTier,
    isBlockedTier,
    isCreateBlockedTier,
    isBetBlockedTier,
    blockReason,
    betBlockReason,
    isLoading,
    isConnected,
    address,
  };
}
