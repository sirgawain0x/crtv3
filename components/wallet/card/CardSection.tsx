"use client";

import { CreditCard, RefreshCw, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePrivyCard } from "@/lib/hooks/wallet/usePrivyCard";
import { getCardNetworkLabel } from "@/lib/sdk/privy/cards-config";

export type CardSectionProps = {
  isVisible?: boolean;
  onOpenCard: () => void;
  /** Open Send prefilled with the Privy embedded wallet as USDC recipient. */
  onTopUp?: (embeddedAddress: string) => void;
};

/**
 * Compact Privy Card summary entry for the AccountDropdown and mobile navigation drawer.
 */
export function CardSection({
  isVisible = true,
  onOpenCard,
  onTopUp,
}: CardSectionProps) {
  const {
    config,
    authenticated,
    ready,
    fundingWallet,
    activeCard,
    activeCardId,
    hasLoaded,
    isLoading,
    error,
    canSignUp,
    canTopUpFromWallet,
    refetch,
  } = usePrivyCard({ isVisible });

  const showTopUp = Boolean(onTopUp && canTopUpFromWallet);

  const isFrozen = activeCard?.status === "inactive";
  const networkLabel = config.isConfigured
    ? getCardNetworkLabel(config.chainId)
    : null;
  const assetLabel = config.isConfigured ? config.asset.toUpperCase() : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium text-gray-500">
          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
          Card
        </span>
        <div className="flex items-center gap-1.5">
          {config.isConfigured && config.environment === "sandbox" ? (
            <Badge
              variant="outline"
              className="border-amber-500/40 bg-amber-500/10 text-[10px] font-medium text-amber-700 dark:text-amber-300"
            >
              Sandbox
            </Badge>
          ) : null}
          {activeCardId ? (
            <Badge
              variant={isFrozen ? "secondary" : "default"}
              className={
                isFrozen
                  ? "text-[10px]"
                  : "bg-emerald-600 text-[10px] text-white hover:bg-emerald-600"
              }
            >
              {isFrozen ? "Frozen" : "Active"}
            </Badge>
          ) : null}
        </div>
      </div>

      {!config.isConfigured ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="card-unavailable"
          className="space-y-1 rounded-md border border-border bg-muted/40 p-2"
        >
          <p className="text-sm font-medium text-foreground">
            Card unavailable right now
          </p>
          <p className="text-xs text-muted-foreground">{config.reason}</p>
        </div>
      ) : !ready || (isLoading && !hasLoaded) ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-9 w-2/3" />
        </div>
      ) : !authenticated ? (
        <p className="text-xs text-muted-foreground">
          Sign in to access your Creative virtual card.
        </p>
      ) : !fundingWallet ? (
        <p className="text-xs text-muted-foreground">
          Embedded wallet not ready yet. Try again in a moment.
        </p>
      ) : error ? (
        <div className="space-y-1">
          <p role="alert" className="text-xs text-red-500">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isLoading}
            onClick={() => void refetch()}
            className="h-8 px-2"
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      ) : activeCardId ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {assetLabel} · {networkLabel}
            {activeCard?.last4 ? ` · •••• ${activeCard.last4}` : ""}
          </p>
          <div className={showTopUp ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenCard}
              className="min-h-[36px] flex items-center justify-center gap-1.5"
            >
              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
              Manage card
            </Button>
            {showTopUp ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onTopUp?.(fundingWallet.address)}
                className="min-h-[36px] flex items-center justify-center gap-1.5"
              >
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                Top up
              </Button>
            ) : null}
          </div>
        </div>
      ) : canSignUp ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Spend {networkLabel} {assetLabel} with a Creative virtual card.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenCard}
            className="w-full min-h-[36px] flex items-center justify-center gap-1.5"
          >
            <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
            Get Creative Card
          </Button>
        </div>
      ) : null}
    </div>
  );
}
