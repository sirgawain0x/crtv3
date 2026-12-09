// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockUseUser,
  mockOpenAuthModal,
  mockUseWalletAuth,
  mockUseXmtpClient,
  mockReadContract,
} = vi.hoisted(() => ({
  mockUseUser: vi.fn(),
  mockOpenAuthModal: vi.fn(),
  mockUseWalletAuth: vi.fn(),
  mockUseXmtpClient: vi.fn(),
  mockReadContract: vi.fn(),
}));

vi.mock("@/lib/wallet/react", () => ({
  useUser: () => mockUseUser(),
  useAuthModal: () => ({ openAuthModal: mockOpenAuthModal }),
}));

vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => mockUseWalletAuth(),
}));

vi.mock("@/lib/hooks/xmtp/useXmtpClient", () => ({
  useXmtpClient: () => mockUseXmtpClient(),
}));

vi.mock("@/lib/viem", () => ({
  publicClient: {
    readContract: (args: unknown) => mockReadContract(args),
  },
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    children,
  }: {
    open: boolean;
    children: React.ReactNode;
  }) => (open ? <div data-testid="creator-message-dialog">{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

import { CreatorMessageButton } from "./CreatorMessageButton";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  mockUseUser.mockReturnValue({
    address: "0x1111111111111111111111111111111111111111",
  });
  mockUseWalletAuth.mockReturnValue({
    address: "0x1111111111111111111111111111111111111111",
  });
  mockUseXmtpClient.mockReturnValue({
    client: null,
    isLoading: false,
    error: null,
  });
  mockReadContract.mockResolvedValue(2000000000000000000n);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CreatorMessageButton lazy XMTP and balance check", () => {
  it("does not initialize XMTP or read balanceOf on mount while dialog is closed", async () => {
    await act(async () => {
      root.render(
        <CreatorMessageButton
          creatorAddress="0x2222222222222222222222222222222222222222"
          meTokenAddress="0x3333333333333333333333333333333333333333"
          meTokenSymbol="CRTV"
        />,
      );
    });

    expect(mockUseXmtpClient).not.toHaveBeenCalled();
    expect(mockReadContract).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="creator-message-dialog"]'),
    ).toBeNull();
  });

  it("initializes XMTP and reads balanceOf when Message is clicked", async () => {
    await act(async () => {
      root.render(
        <CreatorMessageButton
          creatorAddress="0x2222222222222222222222222222222222222222"
          meTokenAddress="0x3333333333333333333333333333333333333333"
          meTokenSymbol="CRTV"
        />,
      );
    });

    const msgButton = container.querySelector(
      'button[aria-label="Message creator"]',
    ) as HTMLButtonElement;
    expect(msgButton).not.toBeNull();

    await act(async () => {
      msgButton.click();
    });

    expect(
      container.querySelector('[data-testid="creator-message-dialog"]'),
    ).not.toBeNull();
    expect(mockUseXmtpClient).toHaveBeenCalled();
    expect(mockReadContract).toHaveBeenCalledTimes(1);
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: "0x3333333333333333333333333333333333333333",
        functionName: "balanceOf",
        args: ["0x1111111111111111111111111111111111111111"],
      }),
    );
    expect(container.textContent).toContain("2 CRTV");
  });
});
