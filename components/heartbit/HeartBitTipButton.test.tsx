// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockUseSmartAccountClient,
  mockUseHeartBit,
  mockUseVideoTip,
  mockFetchBalances,
  mockSendTip,
  mockUseWalletAuth,
  mockGetErc20Balance,
  mockReadContract,
  mockFetch,
  mockToastMessage,
  mockToastSuccess,
  mockToastWarning,
  mockToastError,
} = vi.hoisted(() => ({
  mockUseSmartAccountClient: vi.fn(),
  mockUseHeartBit: vi.fn(),
  mockUseVideoTip: vi.fn(),
  mockFetchBalances: vi.fn(),
  mockSendTip: vi.fn(),
  mockUseWalletAuth: vi.fn(),
  mockGetErc20Balance: vi.fn(),
  mockReadContract: vi.fn(),
  mockFetch: vi.fn(),
  mockToastMessage: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastWarning: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("@/lib/wallet/react", () => ({
  useSmartAccountClient: () => mockUseSmartAccountClient(),
}));

vi.mock("@/components/heartbit/HeartBitProvider", () => ({
  useHeartBit: () => mockUseHeartBit(),
}));

vi.mock("@/lib/hooks/video/useVideoTip", () => ({
  useVideoTip: (opts?: unknown) => mockUseVideoTip(opts),
}));

vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => mockUseWalletAuth(),
}));

vi.mock("@/lib/contracts/CampaignStickers", () => ({
  CAMPAIGN_STICKERS_ADDRESS: "0x4444444444444444444444444444444444444444",
  campaignStickersAbi: [],
}));

vi.mock("@/lib/viem", () => ({
  getErc20Balance: (args: unknown) => mockGetErc20Balance(args),
}));

vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({
    readContract: mockReadContract,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    message: mockToastMessage,
    success: mockToastSuccess,
    warning: mockToastWarning,
    error: mockToastError,
  },
}));

vi.mock("@/components/ui/dropdown-menu", () => {
  const Ctx = React.createContext<{ open: boolean; toggle: () => void }>({
    open: false,
    toggle: () => {},
  });
  return {
    DropdownMenu: ({
      children,
      onOpenChange,
    }: {
      children: React.ReactNode;
      onOpenChange?: (open: boolean) => void;
    }) => {
      const [open, setOpen] = React.useState(false);
      const toggle = () => {
        const next = !open;
        setOpen(next);
        onOpenChange?.(next);
      };
      return <Ctx.Provider value={{ open, toggle }}>{children}</Ctx.Provider>;
    },
    DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => {
      const { toggle } = React.useContext(Ctx);
      return (
        <div data-testid="sticker-menu-trigger" onClick={toggle}>
          {children}
        </div>
      );
    },
    DropdownMenuContent: ({ children }: { children: React.ReactNode }) => {
      const { open } = React.useContext(Ctx);
      return open ? <div data-testid="sticker-menu-content">{children}</div> : null;
    },
    DropdownMenuItem: ({
      children,
      onClick,
    }: {
      children: React.ReactNode;
      onClick?: () => void;
    }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
  };
});

import { HeartBitTipButton } from "./HeartBitTipButton";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  if (!HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = () => {};
  }
  if (!HTMLElement.prototype.hasPointerCapture) {
    HTMLElement.prototype.hasPointerCapture = () => false;
  }
  if (!HTMLElement.prototype.releasePointerCapture) {
    HTMLElement.prototype.releasePointerCapture = () => {};
  }

  mockUseSmartAccountClient.mockReturnValue({
    address: "0x1111111111111111111111111111111111111111",
  });
  mockUseHeartBit.mockReturnValue({
    mintHeartBit: vi.fn().mockResolvedValue(null),
  });
  mockSendTip.mockResolvedValue({ txHash: "0xhash" });
  mockUseVideoTip.mockReturnValue({
    sendTip: mockSendTip,
    isTipping: false,
    balances: { ETH: "0", USDC: "0", DAI: "0", USDS: "0", GHO: "0" },
    fetchBalances: mockFetchBalances,
  });
  mockUseWalletAuth.mockReturnValue({
    getAuthHeaders: vi.fn().mockResolvedValue({}),
  });
  mockGetErc20Balance.mockResolvedValue(0n);
  mockReadContract.mockResolvedValue([2n]);

  mockFetch.mockImplementation(async (url: unknown) => {
    const rawUrl = String(url);
    if (rawUrl.startsWith("/api/stickers/tips")) {
      return new Response(JSON.stringify({ tips: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (rawUrl.startsWith("/api/stickers/list")) {
      return new Response(
        JSON.stringify({
          stickers: [
            {
              token_id: 1,
              ipfs_hash: "QmSticker",
              name: "Gold Heart",
              image_uri: null,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderButton() {
  await act(async () => {
    root.render(
      <HeartBitTipButton
        videoId="vid-1"
        creatorAddress="0x2222222222222222222222222222222222222222"
      />,
    );
  });
}

describe("HeartBitTipButton lazy RPC loading", () => {
  it("defers token balances, prices, USDC balance, and sticker balanceOfBatch on mount", async () => {
    await renderButton();

    expect(mockUseVideoTip).toHaveBeenCalledWith({ autoFetchPrices: false });
    expect(mockFetchBalances).not.toHaveBeenCalled();
    expect(mockGetErc20Balance).not.toHaveBeenCalled();
    expect(mockReadContract).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/stickers/tips?videoId=vid-1&wallet=0x1111111111111111111111111111111111111111",
    );
    expect(mockFetch).not.toHaveBeenCalledWith("/api/stickers/list");
  });

  it("loads sticker inventory and calls balanceOfBatch once when sticker dropdown is opened", async () => {
    await renderButton();

    const trigger = container.querySelector('[data-testid="sticker-menu-trigger"]') as HTMLElement;
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger.click();
    });

    expect(mockFetch).toHaveBeenCalledWith("/api/stickers/list");
    expect(mockReadContract).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Gold Heart");

    // Close and reopen without changing address -> no duplicate RPC call
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      trigger.click();
    });
    expect(mockReadContract).toHaveBeenCalledTimes(1);
  });

  it("refreshes balance on crtv:wallet-funded and unblocks tipping after Add Funds", async () => {
    vi.useFakeTimers();
    mockGetErc20Balance
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(10_000_000n);

    await renderButton();

    const tipButton = container.querySelector(
      'button[aria-label="Hold to tip USDC — tip as much as you want"]',
    ) as HTMLButtonElement;

    const pressHoldRelease = async (holdMs: number) => {
      await act(async () => {
        tipButton.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(holdMs);
      });
      await act(async () => {
        tipButton.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
    };

    await pressHoldRelease(1100);
    expect(mockSendTip).not.toHaveBeenCalled();
    expect(mockGetErc20Balance).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event("crtv:wallet-funded"));
      await Promise.resolve();
    });
    expect(mockGetErc20Balance).toHaveBeenCalledTimes(2);

    mockToastMessage.mockClear();
    await pressHoldRelease(1100);
    expect(mockSendTip).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("does not hard-block pointer down when cached balance is $0", async () => {
    mockGetErc20Balance.mockResolvedValue(0n);
    await renderButton();

    const tipButton = container.querySelector(
      'button[aria-label="Hold to tip USDC — tip as much as you want"]',
    ) as HTMLButtonElement;

    await act(async () => {
      tipButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      tipButton.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      await Promise.resolve();
    });
    expect(mockGetErc20Balance).toHaveBeenCalledTimes(1);

    mockToastMessage.mockClear();
    await act(async () => {
      tipButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(mockToastMessage).not.toHaveBeenCalled();
  });

  it("runs a targeted USDC check on tip release and offers Add Funds when balance is $0", async () => {
    await renderButton();

    const tipButton = container.querySelector(
      'button[aria-label="Hold to tip USDC — tip as much as you want"]',
    ) as HTMLButtonElement;
    expect(tipButton).not.toBeNull();

    await act(async () => {
      tipButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    await act(async () => {
      tipButton.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });

    expect(mockGetErc20Balance).toHaveBeenCalledTimes(1);
    expect(mockToastMessage).toHaveBeenCalledWith(
      "Add USDC to tip — need at least $0.01",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Add Funds" }),
      }),
    );
    expect(mockSendTip).not.toHaveBeenCalled();
    expect(mockFetchBalances).not.toHaveBeenCalled();
  });
});
