import { MEMBERSHIP_TIERS } from "@/lib/access/membership-tiers";
import { resolveLockAddresses } from "@/lib/sdk/unlock/config";

export interface MembershipMetadataAttribute {
  trait_type: string;
  value: string | number;
}

export interface MembershipTokenMetadata {
  name: string;
  description: string;
  image: string;
  external_url: string;
  attributes: MembershipMetadataAttribute[];
}

function resolveSiteOrigin(siteUrl?: string): string {
  const raw = siteUrl?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const origin =
    raw && /^https?:\/\//i.test(raw) ? raw : "https://tv.creativeplatform.xyz";
  return origin.replace(/\/+$/, "");
}

function resolveTierForLock(lockAddress: string) {
  const lower = lockAddress.toLowerCase();
  const dynamicAddresses = resolveLockAddresses();
  const orderedDynamic = [
    dynamicAddresses.BASE_CREATIVE_PASS.toLowerCase(),
    dynamicAddresses.BASE_CREATIVE_PASS_2.toLowerCase(),
    dynamicAddresses.BASE_CREATIVE_PASS_3.toLowerCase(),
  ];

  const dynamicIndex = orderedDynamic.indexOf(lower);
  if (dynamicIndex >= 0 && MEMBERSHIP_TIERS[dynamicIndex]) {
    return MEMBERSHIP_TIERS[dynamicIndex];
  }

  return MEMBERSHIP_TIERS.find((tier) => tier.address.toLowerCase() === lower);
}

/**
 * Build ERC-721 metadata JSON for Creative TV's self-hosted Unlock passes.
 * Served directly by `/api/membership/metadata/[lockAddress]/[tokenId]`.
 */
export function buildMembershipTokenMetadata({
  lockAddress,
  tokenId,
  siteUrl,
}: {
  lockAddress: string;
  tokenId?: string;
  siteUrl?: string;
}): MembershipTokenMetadata {
  const origin = resolveSiteOrigin(siteUrl);
  const tier = resolveTierForLock(lockAddress);
  const normalizedTokenId =
    tokenId && tokenId !== "0" ? tokenId : undefined;

  const baseName = tier?.name ?? "Creative Membership Pass";
  const name = normalizedTokenId ? `${baseName} #${normalizedTokenId}` : baseName;
  const description = tier
    ? `${tier.name} (${tier.priceLabel}) on Creative TV — Base network membership pass granting ${tier.features.join(", ")}.`
    : "Creative TV membership pass on Base network.";

  const attributes: MembershipMetadataAttribute[] = [
    { trait_type: "Tier", value: baseName },
    ...(tier ? [{ trait_type: "Price (USD)", value: tier.price }] : []),
    { trait_type: "Network", value: "Base" },
    { trait_type: "Chain ID", value: 8453 },
    ...(normalizedTokenId
      ? [{ trait_type: "Token ID", value: normalizedTokenId }]
      : []),
  ];

  return {
    name,
    description,
    image: `${origin}/images/Creative_TV_Logo.png`,
    external_url: `${origin}/memberships`,
    attributes,
  };
}
