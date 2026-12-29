import { encodeFunctionData, erc20Abi, parseAbi, type Address } from "viem";
import type { UserOperationCall } from "@/lib/wallet/smart-wallet-client";

/** Base mainnet addresses matching Creative Pixels / Mixtape CRTVAI checkout. */
export const CRTVAI_TOKEN_ADDRESS =
  "0xecb695544a3d2a64d579b3828f3f60f6932f4846" as const;
export const METOKENS_DIAMOND_ADDRESS =
  "0xba5502db2ac2cbff189965e991c07109b14eb3f5" as const;
export const METOKENS_VAULT_ADDRESS =
  "0xd4b3f4d2c44feba751f30e19d7e1047a29ee085d" as const;
export const BASE_USDC_ADDRESS =
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;

export const METOKENS_USDC_HUB_ID = 2n;

export const CREATIVE_TV_FREE_STARTER_TURNS = 3;
/** $0.05 USDC (6 decimals) converted to CRTVAI via the live bonding curve. */
export const CREATIVE_TV_TURN_PRICE_USDC_UNITS = 50_000n;
export const CREATIVE_TV_TURN_PRICE_USD = "0.05";
/** 1.00 USDC top-up mint option for users low on CRTVAI. */
export const CRTVAI_TOPUP_USDC_UNITS = 1_000_000n;

export const CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT = "/api/agent/checkout";

export type AgentPaymentEnv = "mainnet" | "mock";

export const MOCK_CRTVAI_TX_PREFIX = "0xface0000" as const;
export const MOCK_CRTVAI_ORDER_AMOUNT = "500000000000000000" as const;
export const MOCK_CRTVAI_BALANCE = "10000000000000000000" as const;

export function isAgentTopUpEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_CREATIVE_TV_AGENT_TOPUP_ENABLED?.trim().toLowerCase() ===
    "true"
  );
}

export function isClientMockPaymentEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_CREATIVE_TV_AGENT_PAYMENT_ENV?.trim().toLowerCase() ===
    "mock"
  );
}

export const CRTVAI_CURVE_ABI = parseAbi([
  "function calculateMeTokensMinted(address meToken, uint256 assetsDeposited) view returns (uint256)",
  "function mint(address meToken, uint256 assetsDeposited, address recipient)",
  "function getHubInfo(uint256 hubId) view returns ((uint256 startTime, uint256 endTime, uint256 endCooldown, uint256 refundRatio, uint256 targetRefundRatio, address owner, address vault, address asset, bool updating, bool reconfigure, bool active) hubInfo)",
]);

export type CrtvaiQuote = {
  id: string;
  payer: Address;
  treasury: Address;
  amount: string;
  balance: string;
  usdcBalance: string;
  mintEstimate: string;
  expires: number;
  priceUsd: string;
  tokenAddress: Address;
  tokenSymbol: "CRTVAI";
  paymentMode?: AgentPaymentEnv;
  topUpEnabled?: boolean;
};

export type AgentEntitlement = {
  remainingFree: number;
  availableCredits: number;
  isMember: boolean;
};

/**
 * Builds user-controlled smart-account UserOperation calls for either:
 *  - paying the quoted CRTVAI amount to treasury (`topUp: false`), or
 *  - minting CRTVAI with 1 USDC on the MeTokens Diamond (`topUp: true`).
 */
export function buildCrtvaiCheckoutCalls(
  quote: CrtvaiQuote,
  topUp: boolean,
): UserOperationCall[] {
  if (!topUp) {
    return [
      {
        target: CRTVAI_TOKEN_ADDRESS,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [quote.treasury, BigInt(quote.amount)],
        }),
        value: 0n,
      },
    ];
  }

  return [
    {
      target: BASE_USDC_ADDRESS,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [METOKENS_VAULT_ADDRESS, CRTVAI_TOPUP_USDC_UNITS],
      }),
      value: 0n,
    },
    {
      target: METOKENS_DIAMOND_ADDRESS,
      data: encodeFunctionData({
        abi: CRTVAI_CURVE_ABI,
        functionName: "mint",
        args: [CRTVAI_TOKEN_ADDRESS, CRTVAI_TOPUP_USDC_UNITS, quote.payer],
      }),
      value: 0n,
    },
  ];
}
