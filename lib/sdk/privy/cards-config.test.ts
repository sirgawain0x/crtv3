import { describe, expect, it } from "vitest";
import type { LinkedAccountWithMetadata } from "@privy-io/react-auth";
import {
  BASE_OUSD_ADDRESS,
  getCardNetworkLabel,
  getPrivyCardConfig,
  getPrivyCardFundingWallet,
  selectOpenCard,
  supportsBaseUsdcSendTopUp,
  type PrivyCardRecord,
} from "./cards-config";
import { USDC_TOKEN_ADDRESSES } from "@/lib/contracts/USDCToken";

describe("getPrivyCardConfig", () => {
  it("defaults to Base Sepolia USDC sandbox in development when env vars are unset", () => {
    expect(getPrivyCardConfig({ NODE_ENV: "development" })).toEqual({
      isConfigured: true,
      environment: "sandbox",
      chainId: "eip155:84532",
      asset: "usdc",
    });
  });

  it("stays unconfigured in production when NEXT_PUBLIC_PRIVY_CARD_ENV is unset", () => {
    const config = getPrivyCardConfig({ NODE_ENV: "production" });
    expect(config.isConfigured).toBe(false);
  });

  it("disables cards when NEXT_PUBLIC_PRIVY_CARD_ENABLED=false", () => {
    const config = getPrivyCardConfig({
      NODE_ENV: "development",
      NEXT_PUBLIC_PRIVY_CARD_ENABLED: "false",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox",
    });
    expect(config.isConfigured).toBe(false);
  });

  it("never includes spendApproval in sandbox even if spender env var is set", () => {
    const config = getPrivyCardConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox",
      NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS:
        "0x1111111111111111111111111111111111111111",
    });
    expect(config).toEqual({
      isConfigured: true,
      environment: "sandbox",
      chainId: "eip155:84532",
      asset: "usdc",
    });
    expect("spendApproval" in config).toBe(false);
  });

  it("requires a valid spender address in production", () => {
    const missing = getPrivyCardConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
    });
    expect(missing.isConfigured).toBe(false);

    const invalid = getPrivyCardConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: "not-an-address",
    });
    expect(invalid.isConfigured).toBe(false);
  });

  it("defaults stablecoinAddress to Base mainnet USDC in production and supports custom override", () => {
    const spender = "0x2222222222222222222222222222222222222222";
    const prodDefault = getPrivyCardConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: spender,
    });
    expect(prodDefault).toEqual({
      isConfigured: true,
      environment: "production",
      chainId: "eip155:8453",
      asset: "usdc",
      spendApproval: {
        stablecoinAddress: USDC_TOKEN_ADDRESSES.base,
        spenderAddress: spender,
      },
    });

    const customStablecoin = "0x3333333333333333333333333333333333333333";
    const prodCustom = getPrivyCardConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: spender,
      NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS: customStablecoin,
    });
    expect(prodCustom).toEqual({
      isConfigured: true,
      environment: "production",
      chainId: "eip155:8453",
      asset: "usdc",
      spendApproval: {
        stablecoinAddress: customStablecoin,
        spenderAddress: spender,
      },
    });
  });

  it("validates chain and asset combinations", () => {
    expect(
      getPrivyCardConfig({
        NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox",
        NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:84532",
        NEXT_PUBLIC_PRIVY_CARD_ASSET: "ousd",
      }).isConfigured,
    ).toBe(false);

    expect(
      getPrivyCardConfig({
        NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox",
        NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:42431",
        NEXT_PUBLIC_PRIVY_CARD_ASSET: "ousd",
      }),
    ).toEqual({
      isConfigured: true,
      environment: "sandbox",
      chainId: "eip155:42431",
      asset: "ousd",
    });

    expect(
      getPrivyCardConfig({
        NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox",
        NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:42431",
        NEXT_PUBLIC_PRIVY_CARD_ASSET: "pathusd",
      }).isConfigured,
    ).toBe(true);

    const baseOusd = getPrivyCardConfig({
      NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
      NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:8453",
      NEXT_PUBLIC_PRIVY_CARD_ASSET: "ousd",
      NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS:
        "0x2222222222222222222222222222222222222222",
    });
    expect(baseOusd).toEqual({
      isConfigured: true,
      environment: "production",
      chainId: "eip155:8453",
      asset: "ousd",
      spendApproval: {
        stablecoinAddress: BASE_OUSD_ADDRESS,
        spenderAddress: "0x2222222222222222222222222222222222222222",
      },
    });
  });
});

describe("getPrivyCardFundingWallet", () => {
  it("resolves the Privy embedded Ethereum wallet and ignores external or Solana wallets", () => {
    const accounts = [
      {
        type: "wallet",
        walletClientType: "metamask",
        connectorType: "injected",
        chainType: "ethereum",
        id: "ext-1",
        address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      {
        type: "wallet",
        walletClientType: "privy",
        connectorType: "embedded",
        chainType: "solana",
        id: "sol-1",
        address: "So11111111111111111111111111111111111111112",
      },
      {
        type: "wallet",
        walletClientType: "privy",
        connectorType: "embedded",
        chainType: "ethereum",
        id: null,
        address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
      {
        type: "wallet",
        walletClientType: "privy",
        connectorType: "embedded",
        chainType: "ethereum",
        id: "emb-eth-1",
        address: "0xcccccccccccccccccccccccccccccccccccccccc",
      },
    ] as unknown as LinkedAccountWithMetadata[];

    expect(getPrivyCardFundingWallet(accounts)).toEqual({
      walletId: "emb-eth-1",
      address: "0xcccccccccccccccccccccccccccccccccccccccc",
    });
  });
});

describe("selectOpenCard", () => {
  const baseCard = {
    wallet_id: "emb-eth-1",
    chain_id: "eip155:84532",
    asset: "usdc",
  };

  it("picks newest active or inactive card matching wallet, chain, and asset while skipping closed cards", () => {
    const cards: PrivyCardRecord[] = [
      { ...baseCard, id: "card-canceled", status: "canceled" },
      { ...baseCard, id: "card-replaced", status: "replaced" },
      {
        wallet_id: "other-wallet",
        chain_id: "eip155:84532",
        asset: "usdc",
        id: "card-other-wallet",
        status: "active",
      },
      { ...baseCard, id: "card-frozen", status: "inactive" },
      { ...baseCard, id: "card-older-active", status: "active" },
    ];

    expect(
      selectOpenCard(cards, {
        walletId: "emb-eth-1",
        chainId: "eip155:84532",
        asset: "usdc",
      })?.id,
    ).toBe("card-frozen");
  });

  it("returns null when all matching cards are canceled or replaced", () => {
    const cards: PrivyCardRecord[] = [
      { ...baseCard, id: "card-1", status: "canceled" },
      { ...baseCard, id: "card-2", status: "replaced" },
    ];

    expect(
      selectOpenCard(cards, {
        walletId: "emb-eth-1",
        chainId: "eip155:84532",
        asset: "usdc",
      }),
    ).toBeNull();
  });
});

describe("getCardNetworkLabel", () => {
  it("maps known CAIP-2 IDs to readable labels", () => {
    expect(getCardNetworkLabel("eip155:8453")).toBe("Base");
    expect(getCardNetworkLabel("eip155:84532")).toBe("Base Sepolia");
    expect(getCardNetworkLabel("eip155:99999")).toBe("eip155:99999");
  });
});

describe("supportsBaseUsdcSendTopUp", () => {
  const spender = "0x2222222222222222222222222222222222222222";

  it("returns true only for production Base mainnet USDC", () => {
    expect(
      supportsBaseUsdcSendTopUp(
        getPrivyCardConfig({
          NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
          NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: spender,
        }),
      ),
    ).toBe(true);
  });

  it("returns false for sandbox, non-Base chains, or non-USDC assets", () => {
    expect(
      supportsBaseUsdcSendTopUp(
        getPrivyCardConfig({ NEXT_PUBLIC_PRIVY_CARD_ENV: "sandbox" }),
      ),
    ).toBe(false);

    expect(
      supportsBaseUsdcSendTopUp(
        getPrivyCardConfig({
          NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
          NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:8453",
          NEXT_PUBLIC_PRIVY_CARD_ASSET: "ousd",
          NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: spender,
        }),
      ),
    ).toBe(false);

    expect(
      supportsBaseUsdcSendTopUp(
        getPrivyCardConfig({
          NEXT_PUBLIC_PRIVY_CARD_ENV: "production",
          NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID: "eip155:42161",
          NEXT_PUBLIC_PRIVY_CARD_ASSET: "usdc",
          NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS: spender,
          NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS:
            "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        }),
      ),
    ).toBe(false);
  });
});
