// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const EOA = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const SCA = "0x1111111111111111111111111111111111111111";

const mocks = vi.hoisted(() => ({
  primaryAddress: undefined as string | undefined,
}));

const nudgeProps = vi.hoisted(() => ({
  address: undefined as string | null | undefined,
}));

vi.mock("./wallet/funding/ZeroBalanceFundingNudge", () => ({
  ZeroBalanceFundingNudge: (props: { address?: string | null }) => {
    nudgeProps.address = props.address;
    return <div data-testid="zero-balance-nudge" />;
  },
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

vi.mock("@/context/context", () => ({
  SITE_LOGO: "/logo.png",
  SITE_NAME: "Test",
  SITE_ORG: "Test Org",
  SITE_PRODUCT: "Test Product",
}));

vi.mock("@/lib/wallet/react", () => ({
  useAuthModal: () => ({ openAuthModal: vi.fn() }),
  useUser: () => ({ address: EOA, type: "sca" }),
  useChain: () => ({
    chain: { id: 8453, name: "Base", nativeCurrency: { symbol: "ETH" } },
    setChain: vi.fn(),
    isSettingChain: false,
  }),
}));

vi.mock("@/lib/hooks/accountkit/useSmartWalletDisplayAddress", () => ({
  useSmartWalletDisplayAddress: () => ({
    primaryAddress: mocks.primaryAddress,
    signerAddress: EOA,
    displayAddress: mocks.primaryAddress ?? EOA,
    walletLabel: "Smart",
    client: { transport: { request: vi.fn().mockResolvedValue("0x1") } },
  }),
}));

vi.mock("@/hooks/useUnifiedLogout", () => ({
  useUnifiedLogout: () => vi.fn(),
}));
vi.mock("@/lib/context/MembershipContext", () => ({
  useMembershipContext: () => ({
    isVerified: false,
    hasMembership: false,
    membershipDetails: null,
  }),
}));
vi.mock("@/lib/hooks/metokens/useMeTokensSupabase", () => ({
  useMeTokensSupabase: () => ({ userMeToken: null, loading: false }),
}));
vi.mock("@/lib/hooks/metokens/useMeTokenHoldings", () => ({
  useMeTokenHoldings: () => ({ holdings: [], loading: false }),
}));
vi.mock("@/components/ui/hydration-safe", () => ({
  HydrationSafe: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("./ThemeToggle/toggleComponent", () => ({ default: () => null }));
vi.mock("./wallet/balance/TokenBalance", () => ({ TokenBalance: () => null }));
vi.mock("./wallet/balance/MeTokenBalances", () => ({ MeTokenBalances: () => null }));
vi.mock("./wallet/earn/EarnSection", () => ({ EarnSection: () => null }));
vi.mock("./account-dropdown/AccountDropdown", () => ({
  AccountDropdown: React.forwardRef(() => null),
}));
vi.mock("./account-dropdown/MobileLensSection", () => ({ MobileLensSection: () => null }));
vi.mock("./NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("./account-dropdown/MembershipSection", () => ({ MembershipSection: () => null }));
vi.mock("@/components/ui/select", () => ({ ChainSelect: () => null }));
vi.mock("@/components/navbar/AnimatedMenuIcon", () => ({ AnimatedMenuIcon: () => null }));
vi.mock("@/components/navbar/CreativePlatformAppsDrawer", () => ({
  CreativePlatformAppsDrawer: () => null,
}));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetClose: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetDescription: () => null,
  SheetHeader: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetTitle: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("ethereum-blockies-base64", () => ({ default: () => "data:image/png;base64,test" }));

import Navbar from "./Navbar";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.primaryAddress = undefined;
  nudgeProps.address = undefined;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Navbar ZeroBalanceFundingNudge address", () => {
  it("passes no address until primaryAddress resolves (does not fall back to EOA)", async () => {
    await act(async () => {
      root.render(<Navbar />);
    });
    expect(nudgeProps.address).toBeUndefined();

    mocks.primaryAddress = SCA;
    await act(async () => {
      root.render(<Navbar />);
    });
    expect(nudgeProps.address).toBe(SCA);
    expect(nudgeProps.address).not.toBe(EOA);
  });
});