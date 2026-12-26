import { encodeFunctionData, type Abi, type Address } from "viem";
import PublicLockV15Json from "@unlock-protocol/contracts/dist/abis/PublicLock/PublicLockV15.json";

/**
 * Build public purchase calldata for the sovereign Base membership locks.
 * Purchase-hook data is intentionally empty: buyer contact information must
 * never be included in an onchain transaction, even as encoded bytes.
 */
export function encodeMembershipPurchase(
  price: bigint,
  buyer: Address,
  referrer: Address,
) {
  return encodeFunctionData({
    abi: PublicLockV15Json.abi as Abi,
    functionName: "purchase",
    args: [[price], [buyer], [referrer], [buyer], ["0x"]],
  });
}
