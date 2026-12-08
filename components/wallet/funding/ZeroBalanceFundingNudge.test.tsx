// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWalletTokenBalances } = vi.hoisted(() => ({
  mockFetchWalletTokenBalances: vi.fn(),
}));

vi.mock("@/lib/sdk/alchemy/wallet-balances", () => ({
  fetchWalletTokenBalances: (address: string) =>
    mockFetchWalletTokenBalances(address),
}));

import {
  ZeroBalanceFundingNudge,
  resetZeroBalanceNudgeMemoryCacheForTests,
} from "./ZeroBalanceFundingNudge";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  resetZeroBalanceNudgeMemoryCacheForTests();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  mockFetchWalletTokenBalances.mockResolvedValue({
    ETH: 0n,
    USDC: 0n,
    DAI: 0n,
    USDS: 0n,
    GHO: 0n,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderNudge(
  props: Partial<React.ComponentProps<typeof ZeroBalanceFundingNudge>> = {},
) {
  const onFund = props.onFund ?? vi.fn();
  await act(async () => {
    root.render(
      <ZeroBalanceFundingNudge
        address="0xAbCdEf0123456789012345678901234567890123"
        chainId={8453}
        onFund={onFund}
        {...props}
      />,
    );
  });
  return onFund;
}

describe("ZeroBalanceFundingNudge", () => {
  it("does nothing when disconnected or on non-Base chains", async () => {
    await renderNudge({ address: null });
    expect(mockFetchWalletTokenBalances).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");

    await renderNudge({ chainId: 84532 });
    expect(mockFetchWalletTokenBalances).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("shows nudge once when all balances are zero and triggers Add Funds", async () => {
    const onFund = vi.fn();
    await renderNudge({ onFund });

    expect(mockFetchWalletTokenBalances).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Your wallet balance is $0");

    const addFundsBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Add Funds",
    );
    expect(addFundsBtn).toBeDefined();
    await act(async () => {
      addFundsBtn!.click();
    });
    expect(onFund).toHaveBeenCalledTimes(1);

    // Remounting in the same session reuses cached "empty" without re-fetching
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await renderNudge({ onFund });
    expect(mockFetchWalletTokenBalances).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Your wallet balance is $0");
  });

  it("stays hidden when wallet has funds and caches funded state for the session", async () => {
    mockFetchWalletTokenBalances.mockResolvedValueOnce({
      ETH: 0n,
      USDC: 1000000n,
      DAI: 0n,
      USDS: 0n,
      GHO: 0n,
    });

    await renderNudge();
    expect(mockFetchWalletTokenBalances).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await renderNudge();
    expect(mockFetchWalletTokenBalances).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");
  });

  it("stays hidden if balance read fails (all null) without falsely caching empty", async () => {
    mockFetchWalletTokenBalances.mockResolvedValueOnce({
      ETH: null,
      USDC: null,
      DAI: null,
      USDS: null,
      GHO: null,
    });

    await renderNudge();
    expect(container.textContent).toBe("");
    expect(
      window.sessionStorage.getItem(
        "crtv:funding-nudge-status:0xabcdef0123456789012345678901234567890123",
      ),
    ).toBeNull();
  });

  it("stays hidden on partial read failures without falsely caching empty", async () => {
    mockFetchWalletTokenBalances.mockResolvedValueOnce({
      ETH: 0n,
      USDC: null,
      DAI: 0n,
      USDS: 0n,
      GHO: 0n,
    });

    await renderNudge();
    expect(container.textContent).toBe("");
    expect(
      window.sessionStorage.getItem(
        "crtv:funding-nudge-status:0xabcdef0123456789012345678901234567890123",
      ),
    ).toBeNull();
  });

  it("caches funded on partial read when another token has a positive balance", async () => {
    mockFetchWalletTokenBalances.mockResolvedValueOnce({
      ETH: null,
      USDC: 1000000n,
      DAI: null,
      USDS: null,
      GHO: null,
    });

    await renderNudge();
    expect(container.textContent).toBe("");
    expect(
      window.sessionStorage.getItem(
        "crtv:funding-nudge-status:0xabcdef0123456789012345678901234567890123",
      ),
    ).toBe("funded");
  });

  it("persists dismissal in sessionStorage and hides immediately on crtv:wallet-funded", async () => {
    await renderNudge();
    expect(container.textContent).toContain("Your wallet balance is $0");

    const dismissBtn = container.querySelector(
      'button[aria-label="Dismiss funding reminder"]',
    ) as HTMLButtonElement;
    expect(dismissBtn).not.toBeNull();
    await act(async () => {
      dismissBtn.click();
    });
    expect(container.textContent).toBe("");

    // Re-mounting after dismiss makes 0 RPC calls and stays hidden
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await renderNudge();
    expect(mockFetchWalletTokenBalances).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");

    // Reset dismissal and test crtv:wallet-funded event
    window.sessionStorage.clear();
    resetZeroBalanceNudgeMemoryCacheForTests();
    await renderNudge({
      address: "0x9999999999999999999999999999999999999999",
    });
    expect(container.textContent).toContain("Your wallet balance is $0");

    await act(async () => {
      window.dispatchEvent(new Event("crtv:wallet-funded"));
    });
    expect(container.textContent).toBe("");
    expect(
      window.sessionStorage.getItem(
        "crtv:funding-nudge-status:0x9999999999999999999999999999999999999999",
      ),
    ).toBe("funded");
  });
});
