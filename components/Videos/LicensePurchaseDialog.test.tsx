// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetBalance,
  mockReadContract,
  mockFetch,
} = vi.hoisted(() => ({
  mockGetBalance: vi.fn(),
  mockReadContract: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => ({
    getAuthHeaders: vi.fn().mockResolvedValue({}),
    address: "0x1111111111111111111111111111111111111111",
  }),
}));

vi.mock("@/lib/wallet/react", () => ({
  useAuthModal: () => ({ openAuthModal: vi.fn() }),
  useUser: () => ({ address: "0x1111111111111111111111111111111111111111" }),
  useSmartAccountClient: () => ({
    client: { account: { address: "0x1111111111111111111111111111111111111111" } },
  }),
}));

vi.mock("@/components/songchain/HallidayOnramp", () => ({
  HallidayOnramp: () => null,
}));

vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({
    getBalance: mockGetBalance,
    readContract: mockReadContract,
  }),
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    children,
  }: {
    open: boolean;
    children: React.ReactNode;
  }) => (open ? <div data-testid="license-dialog">{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

import { LicensePurchaseDialog } from "./LicensePurchaseDialog";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  mockGetBalance.mockResolvedValue(1000000000000000000n);
  mockReadContract.mockResolvedValue(0n);
  mockFetch.mockResolvedValue(
    new Response(
      JSON.stringify({
        terms: {
          transferable: true,
          commercialUse: true,
          commercialAttribution: true,
          commercialRevShare: "10",
          derivativesAllowed: true,
          derivativesAttribution: true,
          derivativesReciprocal: false,
          defaultMintingFee: "0",
          currency: "0x2D5f054a607D8FFD00cA0AFd350094AeddA31A14",
          expiration: "0",
          uri: "",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("LicensePurchaseDialog deferred RPC reads", () => {
  it("makes zero Story RPC or license-terms requests while closed, then loads when opened", async () => {
    await act(async () => {
      root.render(
        <LicensePurchaseDialog
          ipId="0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
          licenseTermsId="1"
          videoTitle="Test Video"
          open={false}
          onOpenChange={() => {}}
        />,
      );
    });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
    expect(mockReadContract).not.toHaveBeenCalled();

    await act(async () => {
      root.render(
        <LicensePurchaseDialog
          ipId="0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
          licenseTermsId="1"
          videoTitle="Test Video"
          open={true}
          onOpenChange={() => {}}
        />,
      );
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/story/license-terms?ipId=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&licenseTermsId=1",
    );
    expect(mockGetBalance).toHaveBeenCalledTimes(1);
    expect(mockReadContract).toHaveBeenCalledTimes(1);
  });
});
