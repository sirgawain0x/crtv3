import "server-only";

import { isLinkedWalletCompanion } from "@/lib/utils/linked-identity";

/**
 * True when Livepeer creatorId matches the authenticated wallet or its linked
 * EOA/smart-account pair (CREATE2 prediction only — no client-supplied mapping).
 */
export async function livepeerCreatorMatchesCaller(
  callerAddress: string,
  creatorIdOnAsset: string,
): Promise<boolean> {
  const caller = callerAddress.toLowerCase();
  const creator = creatorIdOnAsset.toLowerCase();
  if (caller === creator) {
    return true;
  }
  return isLinkedWalletCompanion(callerAddress, creatorIdOnAsset);
}