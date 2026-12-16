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
  CardSummaryView: ({
    cardId,
    environment,
  }: {
    cardId: string;
    environment: string;
  }) => (
    <div
      data-testid="mock-card-summary"
      data-card-id={cardId}
      data-environment={environment}
    >
      CardSummaryView:{cardId}:{environment}
    </div>
  ),
  SignUpForCardView: () => (
    <div data-testid="mock-card-signup">SignUpForCardView</div>
  ),
}));

vi.mock("@/lib/viem", () => ({
  getErc20Balance: mocks.getErc20Balance,
}));

vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { PrivyCardPanel } from "./PrivyCardPanel";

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

async function renderPanel(
  props: Partial<React.ComponentProps<typeof PrivyCardPanel>> = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(<PrivyCardPanel {...props} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    container,
    rerender: async (nextProps: Partial<React.ComponentProps<typeof PrivyCardPanel>> = {}) => {
      await act(async () => {
        root.render(<PrivyCardPanel {...nextProps} />);
      });
      await act(async () => {
        await Promise.resolve();
      });
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("PrivyCardPanel", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    process.env.NEXT_PUBLIC_PRIVY_CARD_ENV = "sandbox";
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_ENABLED;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_CHAIN_ID;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_ASSET;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS;
    delete process.env.NEXT_PUBLIC_PRIVY_CARD_STABLECOIN_ADDRESS;

    mocks.isOpen = false;
    mocks.usePrivy.mockReturnValue({
      ready: true,
      authenticated: true,
      user: embeddedUser,
    });
    mocks.getCardsForUser.mockReset();
    mocks.signUp.mockReset();
    mocks.close.mockReset();
    mocks.getErc20Balance.mockReset().mockResolvedValue(2_500_000n);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("paginates getCardsForUser across cursors and renders CardSummaryView for the matching open card", async () => {
    mocks.getCardsForUser
      .mockResolvedValueOnce({
        data: [
          {
            id: "card-canceled-1",
            wallet_id: "wallet-1",
            chain_id: "eip155:84532",
            asset: "usdc",
            status: "canceled",
          },
        ],
        next_cursor: "cursor-2",
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: "card-active-2",
            wallet_id: "wallet-1",
            chain_id: "eip155:84532",
            asset: "usdc",
            status: "active",
          },
        ],
        next_cursor: null,
      });

    const { container, unmount } = await renderPanel();

    expect(mocks.getCardsForUser).toHaveBeenNthCalledWith(1, {
      environment: "sandbox",
      limit: 20,
    });
    expect(mocks.getCardsForUser).toHaveBeenNthCalledWith(2, {
      environment: "sandbox",
      limit: 20,
      cursor: "cursor-2",
    });

    const summary = container.querySelector('[data-testid="mock-card-summary"]');
    expect(summary?.getAttribute("data-card-id")).toBe("card-active-2");
    expect(summary?.getAttribute("data-environment")).toBe("sandbox");
    expect(container.textContent).toContain("1 previous card closed or replaced.");

    unmount();
  });

  it("shows error Alert and Retry on failed getCardsForUser without offering signup", async () => {
    mocks.getCardsForUser.mockRejectedValue(new Error("Network error"));

    const { container, unmount } = await renderPanel();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Network error",
    );
    expect(container.textContent).not.toContain("Get Creative Card");
    expect(
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry"),
      ),
    ).toBeDefined();

    unmount();
  });

  it("runs sandbox signup flow without spendApproval, mounts SignUpForCardView, and displays CardSummaryView on completion", async () => {
    mocks.getCardsForUser.mockResolvedValue({ data: [], next_cursor: null });

    let resolveSignUp!: (value: { id: string }) => void;
    mocks.signUp.mockImplementation(
      () =>
        new Promise<{ id: string }>((resolve) => {
          resolveSignUp = resolve;
        }),
    );

    const onTopUp = vi.fn();
    const { container, rerender, unmount } = await renderPanel({
      variant: "modal",
      onTopUp,
    });

    expect(
      Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Top up USDC"),
      ),
    ).toBeUndefined();
    expect(container.textContent).toContain(
      "Fund this embedded address directly with USDC on Base Sepolia.",
    );

    const cta = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Get Creative Card"),
    );
    expect(cta).toBeDefined();

    await act(async () => {
      cta?.click();
      await Promise.resolve();
    });

    expect(mocks.signUp).toHaveBeenCalledWith({
      environment: "sandbox",
      walletId: "wallet-1",
      chainId: "eip155:84532",
      asset: "usdc",
    });

    mocks.isOpen = true;
    await rerender({ variant: "modal" });
    expect(
      container.querySelector('[data-testid="mock-card-signup"]'),
    ).not.toBeNull();

    mocks.isOpen = false;
    await act(async () => {
      resolveSignUp({ id: "card-new-1" });
      await Promise.resolve();
    });
    await rerender({ variant: "modal" });

    const summary = container.querySelector('[data-testid="mock-card-summary"]');
    expect(summary?.getAttribute("data-card-id")).toBe("card-new-1");
    expect(summary?.getAttribute("data-environment")).toBe("sandbox");

    unmount();
  });

  it("passes production spendApproval and triggers onTopUp with embedded wallet address", async () => {
    process.env.NEXT_PUBLIC_PRIVY_CARD_ENV = "production";
    process.env.NEXT_PUBLIC_PRIVY_CARD_SPENDER_ADDRESS =
      "0x2222222222222222222222222222222222222222";

    mocks.getCardsForUser.mockResolvedValue({ data: [], next_cursor: null });
    mocks.signUp.mockResolvedValue({ id: "card-prod-1" });

    const onTopUp = vi.fn();
    const { container, unmount } = await renderPanel({
      variant: "modal",
      onTopUp,
    });

    expect(container.textContent).toContain("2.5 USDC");

    const topUpButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Top up USDC"),
    );
    await act(async () => {
      topUpButton?.click();
    });
    expect(onTopUp).toHaveBeenCalledWith(
      "0x1111111111111111111111111111111111111111",
    );

    const cta = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Get Creative Card"),
    );
    await act(async () => {
      cta?.click();
      await Promise.resolve();
    });

    expect(mocks.signUp).toHaveBeenCalledWith({
      environment: "production",
      walletId: "wallet-1",
      chainId: "eip155:8453",
      asset: "usdc",
      spendApproval: {
        stablecoinAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        spenderAddress: "0x2222222222222222222222222222222222222222",
      },
    });

    unmount();
  });
});
