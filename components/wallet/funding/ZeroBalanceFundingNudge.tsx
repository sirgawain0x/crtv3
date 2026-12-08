"use client";

import { useEffect, useState } from "react";
import { Wallet, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  fetchWalletTokenBalances,
  type WalletTokenBalances,
} from "@/lib/sdk/alchemy/wallet-balances";
import { logger } from "@/lib/utils/logger";

export interface ZeroBalanceFundingNudgeProps {
  address?: string | null;
  chainId?: number | null;
  onFund: () => void;
}

const BASE_CHAIN_ID = 8453;
const memoryCache = new Map<string, string>();

function readSessionValue(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const stored = window.sessionStorage.getItem(key);
      if (stored !== null) return stored;
    }
  } catch {
    // Fall back to in-memory cache when sessionStorage is restricted.
  }
  return memoryCache.get(key) ?? null;
}

function writeSessionValue(key: string, value: string): void {
  memoryCache.set(key, value);
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage write errors and keep in-memory cache.
  }
}

export function resetZeroBalanceNudgeMemoryCacheForTests(): void {
  memoryCache.clear();
}

export function isWalletBalanceEmpty(balances: WalletTokenBalances): boolean {
  const entries = [
    balances.ETH,
    balances.USDC,
    balances.DAI,
    balances.USDS,
    balances.GHO,
  ];
  if (entries.some((value) => value === null)) {
    return false;
  }
  return entries.every((value) => value === 0n);
}

export function ZeroBalanceFundingNudge({
  address,
  chainId,
  onFund,
}: ZeroBalanceFundingNudgeProps) {
  const normalizedAddress = address?.trim().toLowerCase() || null;
  const isBaseSupported = chainId == null || chainId === BASE_CHAIN_ID;
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!normalizedAddress || !isBaseSupported) {
      setVisible(false);
      return;
    }

    const dismissedKey = `crtv:funding-nudge-dismissed:${normalizedAddress}`;
    const statusKey = `crtv:funding-nudge-status:${normalizedAddress}`;

    if (readSessionValue(dismissedKey) === "1") {
      setVisible(false);
      return;
    }

    const cachedStatus = readSessionValue(statusKey);
    if (cachedStatus === "funded") {
      setVisible(false);
      return;
    }
    if (cachedStatus === "empty") {
      setVisible(true);
      return;
    }

    let cancelled = false;

    void fetchWalletTokenBalances(normalizedAddress)
      .then((balances) => {
        if (cancelled) return;
        const tokenBalances = [
          balances.ETH,
          balances.USDC,
          balances.DAI,
          balances.USDS,
          balances.GHO,
        ];
        const allRead = tokenBalances.every((value) => value !== null);
        const anyPositive = tokenBalances.some(
          (value) => value !== null && value > 0n,
        );

        if (anyPositive) {
          writeSessionValue(statusKey, "funded");
          setVisible(false);
          return;
        }

        if (allRead && isWalletBalanceEmpty(balances)) {
          writeSessionValue(statusKey, "empty");
          setVisible(true);
          return;
        }

        setVisible(false);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.debug("ZeroBalanceFundingNudge balance check failed:", err);
        setVisible(false);
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedAddress, isBaseSupported]);

  useEffect(() => {
    if (!normalizedAddress) return;
    const statusKey = `crtv:funding-nudge-status:${normalizedAddress}`;
    const handleWalletFunded = () => {
      writeSessionValue(statusKey, "funded");
      setVisible(false);
    };
    window.addEventListener("crtv:wallet-funded", handleWalletFunded);
    return () => {
      window.removeEventListener("crtv:wallet-funded", handleWalletFunded);
    };
  }, [normalizedAddress]);

  if (!visible || !normalizedAddress) {
    return null;
  }

  const handleDismiss = () => {
    writeSessionValue(`crtv:funding-nudge-dismissed:${normalizedAddress}`, "1");
    setVisible(false);
  };

  return (
    <div
      role="region"
      aria-label="Wallet funding reminder"
      className="border-b border-amber-500/20 bg-amber-500/10 text-foreground"
    >
      <div className="container mx-auto flex items-center justify-between gap-3 px-4 py-2 text-xs sm:px-6 sm:text-sm">
        <div className="flex min-w-0 items-center gap-2">
          <Wallet className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
          <span className="truncate">
            Your wallet balance is $0. Add funds to tip creators, collect
            MeTokens, or unlock gated drops.
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" size="sm" onClick={onFund}>
            Add Funds
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="Dismiss funding reminder"
            onClick={handleDismiss}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
