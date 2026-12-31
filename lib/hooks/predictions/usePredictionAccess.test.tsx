// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LOCK_ADDRESSES } from "@/lib/sdk/unlock/services";

(global as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = "0x1111111111111111111111111111111111111111";
const ADMIN = "0xdE4b0371BBa20602685916ceeE5B22025a811734";

vi.mock("@/lib/hooks/accountkit/useWalletStatus", () => ({
  useWalletStatus: vi.fn(),
}));

vi.mock("@/lib/hooks/unlock/useMembershipVerification", () => ({
  useMembershipVerification: vi.fn(),
}));

import { useWalletStatus } from "@/lib/hooks/accountkit/useWalletStatus";
import { useMembershipVerification } from "@/lib/hooks/unlock/useMembershipVerification";
import {
  PREDICTION_BET_BLOCK_MESSAGE,
  PREDICTION_BLOCK_MESSAGE,
  usePredictionAccess,
} from "./usePredictionAccess";

function membership(address: string, isValid = true) {
  return {
    name: "BASE_CREATIVE_PASS" as const,
    address: address as `0x${string}`,
    isValid,
    lock: null,
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function renderAccessHook() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const resultRef: { current: ReturnType<typeof usePredictionAccess> | null } = {
    current: null,
  };

  function HookWrapper() {
    resultRef.current = usePredictionAccess();
    return null;
  }

  await act(async () => {
    root?.render(React.createElement(HookWrapper));
  });

  return resultRef;
}

describe("usePredictionAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useWalletStatus).mockReturnValue({
      isConnected: true,
      isLoadingClient: false,
      signerReady: true,
      hasSmartAccount: true,
      walletAddress: USER,
      smartAccountAddress: USER,
      user: null,
      smartAccountClient: null,
    } as unknown as ReturnType<typeof useWalletStatus>);
    vi.mocked(useMembershipVerification).mockReturnValue({
      isVerified: true,
      hasMembership: false,
      isLoading: false,
      error: null,
      membershipDetails: [],
      refetch: vi.fn(),
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  it("allows Brand pass only holders to create and bet", async () => {
    vi.mocked(useMembershipVerification).mockReturnValue({
      isVerified: true,
      hasMembership: true,
      isLoading: false,
      error: null,
      membershipDetails: [membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3)],
      refetch: vi.fn(),
    });

    const ref = await renderAccessHook();
    expect(ref.current?.canCreatePrediction).toBe(true);
    expect(ref.current?.canBetOnPrediction).toBe(true);
    expect(ref.current?.isBrandTier).toBe(true);
    expect(ref.current?.isCreatorTier).toBe(false);
    expect(ref.current?.isBlockedTier).toBe(false);
    expect(ref.current?.isCreateBlockedTier).toBe(false);
    expect(ref.current?.isBetBlockedTier).toBe(false);
    expect(ref.current?.blockReason).toBeNull();
    expect(ref.current?.betBlockReason).toBeNull();
  });

  it("allows dual Brand and Creator pass holders to create while keeping betting blocked", async () => {
    vi.mocked(useMembershipVerification).mockReturnValue({
      isVerified: true,
      hasMembership: true,
      isLoading: false,
      error: null,
      membershipDetails: [
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS),
        membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS_3),
      ],
      refetch: vi.fn(),
    });

    const ref = await renderAccessHook();
    expect(ref.current?.canCreatePrediction).toBe(true);
    expect(ref.current?.canBetOnPrediction).toBe(false);
    expect(ref.current?.isBrandTier).toBe(true);
    expect(ref.current?.isCreatorTier).toBe(true);
    expect(ref.current?.isBlockedTier).toBe(false);
    expect(ref.current?.isCreateBlockedTier).toBe(false);
    expect(ref.current?.isBetBlockedTier).toBe(true);
    expect(ref.current?.blockReason).toBeNull();
    expect(ref.current?.betBlockReason).toBe(PREDICTION_BET_BLOCK_MESSAGE);
  });

  it("blocks non-admin Creator pass only holders from creating and betting", async () => {
    vi.mocked(useMembershipVerification).mockReturnValue({
      isVerified: true,
      hasMembership: true,
      isLoading: false,
      error: null,
      membershipDetails: [membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS)],
      refetch: vi.fn(),
    });

    const ref = await renderAccessHook();
    expect(ref.current?.canCreatePrediction).toBe(false);
    expect(ref.current?.canBetOnPrediction).toBe(false);
    expect(ref.current?.isCreatorTier).toBe(true);
    expect(ref.current?.isBrandTier).toBe(false);
    expect(ref.current?.isBlockedTier).toBe(true);
    expect(ref.current?.isCreateBlockedTier).toBe(true);
    expect(ref.current?.isBetBlockedTier).toBe(true);
    expect(ref.current?.blockReason).toBe(PREDICTION_BLOCK_MESSAGE);
    expect(ref.current?.betBlockReason).toBe(PREDICTION_BET_BLOCK_MESSAGE);
  });

  it("allows platform admin even with Creator pass only", async () => {
    vi.mocked(useWalletStatus).mockReturnValue({
      isConnected: true,
      isLoadingClient: false,
      signerReady: true,
      hasSmartAccount: true,
      walletAddress: ADMIN,
      smartAccountAddress: ADMIN,
      user: null,
      smartAccountClient: null,
    } as unknown as ReturnType<typeof useWalletStatus>);
    vi.mocked(useMembershipVerification).mockReturnValue({
      isVerified: true,
      hasMembership: true,
      isLoading: false,
      error: null,
      membershipDetails: [membership(LOCK_ADDRESSES.BASE_CREATIVE_PASS)],
      refetch: vi.fn(),
    });

    const ref = await renderAccessHook();
    expect(ref.current?.canCreatePrediction).toBe(true);
    expect(ref.current?.canBetOnPrediction).toBe(true);
    expect(ref.current?.isAdmin).toBe(true);
    expect(ref.current?.blockReason).toBeNull();
    expect(ref.current?.betBlockReason).toBeNull();
  });
});
