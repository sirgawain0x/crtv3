// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mocks = vi.hoisted(() => ({
  usePrivy: vi.fn(),
  getCardsForUser: vi.fn(),
  signUp: vi.fn(),
  close: vi.fn(),
  isOpen: false,
  getErc20Balance: vi.fn(),
}));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: mocks.usePrivy,
}));

vi.mock("@privy-io/react-auth/cards", () => ({
  useGetCardsForUser: () => ({ getCardsForUser: mocks.getCardsForUser }),
  useSignUpForCard: () => ({
    signUp: mocks.signUp,
    close: mocks.close,
    isOpen: mocks.isOpen,
  }),
  CardSummaryView: () => null,
  SignUpForCardView: () => null,
}));

vi.mock("@/lib/viem", () => ({
  getErc20Balance: mocks.getErc20Balance,
}));

import { CardSection } from "./CardSection";

const embeddedUser = {
  id: "did:privy:user-1",
  linkedAccounts: [
    {
      type: "wallet",
      walletClientType: "privy",
      connectorType: "embedded",
      chainType: "ethereum",
      id: "wallet-1",
      address: "0x1111111111111111111111111111111111111111",
    },
  ],
};

async function renderCardSection(
  props: Partial<React.ComponentProps<typeof CardSection>> = {},
) {
  const onOpenCard = props.onOpenCard ?? vi.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <CardSection isVisible onOpenCard={onOpenCard} onTopUp={props.onTopUp} />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    container,
    onOpenCard,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("CardSection", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    process.env.NEXT_PUBLIC_PRIVY_CARD_ENV = "sandbox";
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_ENABLED;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_ASSET;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS;

    mocks.usePrivy.mockReturnValue({
      ready: true,
      authenticated: true,
      user: embeddedUser,
    });
    mocks.getCardsForUser.mockReset();
    mocks.signUp.mockReset();
    mocks.close.mockReset();
    mocks.getErc20Balance.mockReset().mockResolvedValue(0n);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("shows unavailable state when cards are disabled", async () => {
    process.env.NEXT_PUBLIC_PRIVY_CARD_ENABLED = "false";
    const { container, unmount } = await renderCardSection();

    expect(
      container.querySelector('[data-testid="card-unavailable"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Card unavailable right now");
    expect(container.textContent).not.toContain("Get Creative Card");

    unmount();
  });

  it("shows error and Retry without offering signup when getCardsForUser fails, then recovers", async () => {
    mocks.getCardsForUser
      .mockRejectedValueOnce(new Error("Privy API timeout"))
      .mockResolvedValueOnce({ data: [], next_cursor: null });

    const { container, unmount } = await renderCardSection();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Privy API timeout",
    );
    expect(container.textContent).not.toContain("Get Creative Card");

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Retry"),
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Get Creative Card");

    unmount();
  });

  it("hides Top up in sandbox mode and shows Active badge, Manage card, and Top up in production Base USDC", async () => {
    mocks.getCardsForUser.mockResolvedValue({
      data: [
        {
          id: "card-active-1",
          wallet_id: "wallet-1",
          chain_id: "eip155:84532",
          asset: "usdc",
          status: "active",
          last4: "4242",
        },
      ],
      next_cursor: null,
    });

    const onOpenCard = vi.fn();
    const onTopUp = vi.fn();
    const sandboxRender = await renderCardSection({
      onOpenCard,
      onTopUp,
    });

    expect(sandboxRender.container.textContent).toContain("Active");
    expect(sandboxRender.container.textContent).toContain("4242");
    expect(
      Array.from(sandboxRender.container.querySelectorAll("button")).find(
        (btn) => btn.textContent?.includes("Top up"),
      ),
    ).toBeUndefined();
    sandboxRender.unmount();

    process.env.NEXT_PUBLIC_PRIVY_CARD_ENV = "production";
    process.env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS =
      "0x2222222222222222222222222222222222222222";
    mocks.getCardsForUser.mockResolvedValue({
      data: [
        {
          id: "card-active-prod",
          wallet_id: "wallet-1",
          chain_id: "eip155:8453",
          asset: "usdc",
          status: "active",
          last4: "8888",
        },
      ],
      next_cursor: null,
    });

    const prodRender = await renderCardSection({
      onOpenCard,
      onTopUp,
    });

    const manageButton = Array.from(
      prodRender.container.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.includes("Manage card"));
    const topUpButton = Array.from(
      prodRender.container.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.includes("Top up"));

    expect(topUpButton).toBeDefined();

    await act(async () => {
      manageButton?.click();
      topUpButton?.click();
    });

    expect(onOpenCard).toHaveBeenCalledTimes(1);
    expect(onTopUp).toHaveBeenCalledWith(
      "0x1111111111111111111111111111111111111111",
    );

    prodRender.unmount();
  });

  it("shows Frozen badge for inactive cards", async () => {
    mocks.getCardsForUser.mockResolvedValue({
      data: [
        {
          id: "card-frozen-1",
          wallet_id: "wallet-1",
          chain_id: "eip155:84532",
          asset: "usdc",
          status: "inactive",
        },
      ],
      next_cursor: null,
    });

    const { container, unmount } = await renderCardSection();

    expect(container.textContent).toContain("Frozen");
    expect(container.textContent).toContain("Manage card");

    unmount();
  });

  it("shows Get Creative Card CTA when user has no open cards and calls onOpenCard", async () => {
    mocks.getCardsForUser.mockResolvedValue({
      data: [
        {
          id: "card-old",
          wallet_id: "wallet-1",
          chain_id: "eip155:84532",
          asset: "usdc",
          status: "canceled",
        },
      ],
      next_cursor: null,
    });

    const onOpenCard = vi.fn();
    const { container, unmount } = await renderCardSection({ onOpenCard });

    const cta = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Get Creative Card"),
    );
    expect(cta).toBeDefined();

    await act(async () => {
      cta?.click();
    });
    expect(onOpenCard).toHaveBeenCalledTimes(1);

    unmount();
  });
});
