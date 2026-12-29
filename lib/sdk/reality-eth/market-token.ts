import { formatUnits, parseUnits, type Address } from "viem";

export const REALITY_USDC = "0xFA4fCBb87e21Ab77CcdfA4D513247DEA2be95321" as const;
export const REALITY_ETH = "0x2F39f464d16402Ca3D8527dA89617b73DE2F60e8" as const;
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const REALITY_ETH_KLEROS_USDC_BASE =
  "0x6116E64366A1D70A270235f31C8Ff29012E58812" as const;
export type MarketToken = "USDC" | "ETH";

export type UsdcBondTierId = "casual" | "creator" | "brand";

export const USDC_BOND_TIERS: ReadonlyArray<{
  id: UsdcBondTierId;
  label: string;
  rangeLabel: string;
  minBondUsdc: string;
  minBondUnits: bigint;
  description: string;
}> = [
  {
    id: "casual",
    label: "Casual ($1 min)",
    rangeLabel: "$1–$10 USDC",
    minBondUsdc: "1",
    minBondUnits: 1_000_000n,
    description: "Casual community participation",
  },
  {
    id: "creator",
    label: "Creator ($10 min)",
    rangeLabel: "$10–$100 USDC",
    minBondUsdc: "10",
    minBondUnits: 10_000_000n,
    description: "Competitive creator markets",
  },
  {
    id: "brand",
    label: "Brand ($100 min)",
    rangeLabel: "$100–$1,000+ USDC",
    minBondUsdc: "100",
    minBondUnits: 100_000_000n,
    description: "Brand campaigns and escalated challenges",
  },
];

export function marketToken(contract?: string): MarketToken {
  return contract?.toLowerCase() === REALITY_USDC.toLowerCase() ? "USDC" : "ETH";
}

export function marketAddress(token: MarketToken): Address {
  return token === "USDC" ? REALITY_USDC : REALITY_ETH;
}

export function formatMarketAmount(amount: bigint, token: MarketToken) {
  return formatUnits(amount, token === "USDC" ? 6 : 18);
}

export function parseUsdc(input: string) {
  if (!/^\d+(?:\.\d{1,6})?$/.test(input)) {
    throw new Error("Enter a non-negative USDC amount with up to six decimal places.");
  }
  return parseUnits(input, 6);
}

export function buildRealityDappQuestionUrl(
  questionId: string,
  contract: Address = REALITY_USDC,
  chainId = 8453,
): string {
  const cleanId = questionId.trim();
  return `https://reality.eth.link/app/index.html#!/network/${chainId}/contract/${contract}/question/${contract}-${cleanId}`;
}
