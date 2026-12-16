import type {
  LinkedAccountWithMetadata,
  WalletWithMetadata,
} from "@privy-io/react-auth";
import { USDC_TOKEN_ADDRESSES } from "@/lib/contracts/USDCToken";

export type PrivyCardEnvironment = "sandbox" | "production";
export type PrivyCardAsset = "usdc" | "pathusd" | "ousd";

export type PrivyCardRecord = {
  id: string;
  wallet_id: string;
  chain_id: string;
  asset: string;
  status: string;
  last4?: string | null;
  balance_formatted?: string | null;
};

export type PrivyCardFundingWallet = {
  walletId: string;
  address: string;
};

export type PrivyCardSpendApproval = {
  stablecoinAddress: string;
  spenderAddress: string;
};

export type PrivyCardConfig =
  | {
      isConfigured: true;
      environment: PrivyCardEnvironment;
      chainId: string;
      asset: PrivyCardAsset;
      spendApproval?: PrivyCardSpendApproval;
    }
  | {
      isConfigured: false;
      reason: string;
    };

export type PrivyCardEnvInput = {
  NODE_ENV?: string;
  NEXT_PUBLIC_PRIVY_CARD_ENABLED?: string;
  NEXT_PUBLIC_PRIVY_CARD_ENV?: string;
  NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID?: string;
  NEXT_PUBLIC_PRIVY_CARD_ASSET?: string;
  NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS?: string;
  NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS?: string;
};

export const DEFAULT_SANDBOX_CHAIN_ID = "eip155:84532";
export const DEFAULT_PRODUCTION_CHAIN_ID = "eip155:8453";
export const DEFAULT_CARD_ASSET: PrivyCardAsset = "usdc";
export const BASE_OUSD_ADDRESS = "0xB2000000000000000000002fEb517dFeC7415344";
export const ETHEREUM_OUSD_ADDRESS = "0x9f6F3991D525015a6F8CaF062C83b62fD3AC4436";
export const TEMPO_OUSD_ADDRESS = "0x20c0000000000000000000006a37DA5C996874BE";

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const VALID_ASSETS = new Set<PrivyCardAsset>(["usdc", "pathusd", "ousd"]);

const SANDBOX_CHAIN_ASSETS: Record<string, readonly PrivyCardAsset[]> = {
  "eip155:42431": ["ousd", "pathusd"], // Tempo Moderato
  "eip155:84532": ["usdc"], // Base Sepolia
  "eip155:11155111": ["usdc"], // Ethereum Sepolia
  "eip155:11155420": ["usdc"], // OP Sepolia
  "eip155:80002": ["usdc"], // Polygon Amoy
  "eip155:421614": ["usdc"], // Arbitrum Sepolia
  "eip155:43113": ["usdc"], // Avalanche Fuji
};

const PRODUCTION_CHAIN_ASSETS: Record<string, readonly PrivyCardAsset[]> = {
  "eip155:4217": ["ousd", "pathusd"], // Tempo
  "eip155:1": ["ousd", "usdc"], // Ethereum
  "eip155:8453": ["ousd", "usdc"], // Base
  "eip155:10": ["usdc"], // Optimism
  "eip155:137": ["usdc"], // Polygon
  "eip155:42161": ["usdc"], // Arbitrum
  "eip155:43114": ["usdc"], // Avalanche C-Chain
};

const CARD_NETWORK_LABELS: Record<string, string> = {
  "eip155:8453": "Base",
  "eip155:84532": "Base Sepolia",
  "eip155:1": "Ethereum",
  "eip155:11155111": "Ethereum Sepolia",
  "eip155:10": "Optimism",
  "eip155:11155420": "OP Sepolia",
  "eip155:137": "Polygon",
  "eip155:80002": "Polygon Amoy",
  "eip155:42161": "Arbitrum",
  "eip155:421614": "Arbitrum Sepolia",
  "eip155:43114": "Avalanche",
  "eip155:43113": "Avalanche Fuji",
  "eip155:4217": "Tempo",
  "eip155:42431": "Tempo Moderato",
};

function readDefaultClientEnv(): PrivyCardEnvInput {
  // Static property reads are required so Next.js inlines NEXT_PUBLIC_* vars in client bundles.
  return {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_PRIVY_CARD_ENABLED: process.env.NEXT_PUBLIC_PRIVY_CARD_ENABLED,
    NEXT_PUBLIC_PRIVY_CARD_ENV: process.env.NEXT_PUBLIC_PRIVY_CARD_ENV,
    NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: process.env.NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID,
    NEXT_PUBLIC_PRIVY_CARD_ASSET: process.env.NEXT_PUBLIC_PRIVY_CARD_ASSET,
    NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS:
      process.env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS,
    NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS:
      process.env.NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS,
  };
}

function getDefaultStablecoinAddress(
  chainId: string,
  asset: PrivyCardAsset,
): string | undefined {
  if (chainId === "eip155:8453" && asset === "usdc") {
    return USDC_TOKEN_ADDRESSES.base;
  }
  if (chainId === "eip155:8453" && asset === "ousd") {
    return BASE_OUSD_ADDRESS;
  }
  if (chainId === "eip155:1" && asset === "ousd") {
    return ETHEREUM_OUSD_ADDRESS;
  }
  if (chainId === "eip155:4217" && asset === "ousd") {
    return TEMPO_OUSD_ADDRESS;
  }
  return undefined;
}

/**
 * Resolves and validates the active Privy Card configuration from environment variables.
 */
export function getPrivyCardConfig(
  env: PrivyCardEnvInput = readDefaultClientEnv(),
): PrivyCardConfig {
  const enabledFlag = env.NEXT_PUBLIC_PRIVY_CARD_ENABLED?.trim().toLowerCase();
  if (enabledFlag === "false") {
    return {
      isConfigured: false,
      reason: "Cards are disabled in this environment.",
    };
  }

  const rawEnv = env.NEXT_PUBLIC_PRIVY_CARD_ENV?.trim().toLowerCase();
  let environment: PrivyCardEnvironment;
  if (rawEnv === "sandbox" || rawEnv === "production") {
    environment = rawEnv;
  } else if (!rawEnv && env.NODE_ENV === "development") {
    environment = "sandbox";
  } else if (rawEnv) {
    return {
      isConfigured: false,
      reason: `Unsupported NEXT_PUBLIC_PRIVY_CARD_ENV: ${rawEnv}.`,
    };
  } else {
    return {
      isConfigured: false,
      reason: "Cards are not configured in this environment.",
    };
  }

  const chainId =
    env.NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID?.trim() ||
    (environment === "sandbox"
      ? DEFAULT_SANDBOX_CHAIN_ID
      : DEFAULT_PRODUCTION_CHAIN_ID);

  if (!chainId.startsWith("eip155:")) {
    return {
      isConfigured: false,
      reason: `Unsupported card network ${chainId}. Only EVM (eip155) chains are supported.`,
    };
  }

  const rawAsset = (
    env.NEXT_PUBLIC_PRIVY_CARD_ASSET?.trim().toLowerCase() || DEFAULT_CARD_ASSET
  ) as PrivyCardAsset;

  if (!VALID_ASSETS.has(rawAsset)) {
    return {
      isConfigured: false,
      reason: `Unsupported card asset: ${rawAsset}.`,
    };
  }

  const allowedAssets =
    environment === "sandbox"
      ? (SANDBOX_CHAIN_ASSETS[chainId] ?? ["usdc"])
      : (PRODUCTION_CHAIN_ASSETS[chainId] ?? ["usdc"]);

  if (!allowedAssets.includes(rawAsset)) {
    return {
      isConfigured: false,
      reason: `Asset "${rawAsset}" is not supported on ${getCardNetworkLabel(chainId)} (${environment}).`,
    };
  }

  if (environment === "sandbox") {
    // Sandbox uses Privy's built-in testnet targets and rejects caller-supplied spendApproval.
    return {
      isConfigured: true,
      environment,
      chainId,
      asset: rawAsset,
    };
  }

  const spenderAddress = env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS?.trim();
  if (!spenderAddress || !EVM_ADDRESS_RE.test(spenderAddress)) {
    return {
      isConfigured: false,
      reason:
        "Missing or invalid NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS for production cards.",
    };
  }

  const stablecoinAddress =
    env.NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS?.trim() ||
    getDefaultStablecoinAddress(chainId, rawAsset);

  if (!stablecoinAddress || !EVM_ADDRESS_RE.test(stablecoinAddress)) {
    return {
      isConfigured: false,
      reason:
        "Missing or invalid NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS for production cards.",
    };
  }

  return {
    isConfigured: true,
    environment,
    chainId,
    asset: rawAsset,
    spendApproval: {
      stablecoinAddress,
      spenderAddress,
    },
  };
}

/**
 * Extracts the Privy embedded Ethereum wallet ID and address used to fund a card.
 */
export function getPrivyCardFundingWallet(
  accounts: readonly LinkedAccountWithMetadata[],
): PrivyCardFundingWallet | null {
  const embedded = accounts.find(
    (account): account is WalletWithMetadata =>
      account.type === "wallet" &&
      account.walletClientType === "privy" &&
      account.connectorType === "embedded" &&
      account.chainType === "ethereum" &&
      Boolean(account.id) &&
      Boolean(account.address),
  );

  if (!embedded?.id || !embedded.address) {
    return null;
  }

  return {
    walletId: embedded.id,
    address: embedded.address,
  };
}

/**
 * Selects the newest open (`active` or `inactive`) card matching the wallet, chain, and asset.
 * Canceled and replaced cards are preserved in history only and never returned as open.
 */
export function selectOpenCard<T extends PrivyCardRecord>(
  cards: readonly T[],
  target: {
    walletId: string;
    chainId: string;
    asset: string;
  },
): T | null {
  return (
    cards.find(
      (card) =>
        card.wallet_id === target.walletId &&
        card.chain_id === target.chainId &&
        card.asset.toLowerCase() === target.asset.toLowerCase() &&
        (card.status === "active" || card.status === "inactive"),
    ) ?? null
  );
}

/** Returns a human-readable network label for a CAIP-2 card chain ID. */
export function getCardNetworkLabel(chainId: string): string {
  return CARD_NETWORK_LABELS[chainId] ?? chainId;
}

/**
 * Returns true only when the active card configuration matches the existing
 * Creative Account Send flow (Base mainnet USDC).
 */
export function supportsBaseUsdcSendTopUp(config: PrivyCardConfig): boolean {
  return (
    config.isConfigured &&
    config.environment === "production" &&
    config.chainId === "eip155:8453" &&
    config.asset === "usdc"
  );
}
