"use client";

import { useEffect, useState, type MutableRefObject, type ReactNode } from "react";
import {
  CardSummaryView,
  SignUpForCardView,
} from "@privy-io/react-auth/cards";
import {
  AlertCircle,
  Check,
  Copy,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wallet,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/use-toast";
import { usePrivyCard } from "@/lib/hooks/wallet/usePrivyCard";
import { getCardNetworkLabel } from "@/lib/sdk/privy/cards-config";
import { shortenAddress } from "@/lib/utils/utils";

export type PrivyCardPanelProps = {
  variant?: "modal" | "page";
  /** Open Send prefilled with the Privy embedded wallet as USDC recipient. */
  onTopUp?: (embeddedAddress: string) => void;
  onClose?: () => void;
  /** Lets a parent modal close an in-progress card signup when dismissed. */
  closeSignupRef?: MutableRefObject<(() => void) | null>;
};

/**
 * Full Privy Card onboarding and management view for Profile -> Finance and the AccountDropdown modal.
 */
export function PrivyCardPanel({
  variant = "page",
  onTopUp,
  onClose,
  closeSignupRef,
}: PrivyCardPanelProps) {
  const { toast } = useToast();
  const [copiedAddress, setCopiedAddress] = useState(false);

  const {
    config,
    authenticated,
    ready,
    fundingWallet,
    activeCard,
    activeCardId,
    closedCardsCount,
    hasLoaded,
    isLoading,
    isStartingSignUp,
    isSignupOpen,
    error,
    embeddedUsdcBalance,
    canSignUp,
    canTopUpFromWallet,
    refetch,
    openSignUp,
    closeSignUp,
    handleCardReplaced,
  } = usePrivyCard({ isVisible: true });

  useEffect(() => {
    if (!closeSignupRef) return;
    closeSignupRef.current = isSignupOpen ? closeSignUp : null;
    return () => {
      closeSignupRef.current = null;
    };
  }, [closeSignUp, closeSignupRef, isSignupOpen]);

  const handleCopyWallet = async () => {
    if (!fundingWallet?.address) return;
    try {
      await navigator.clipboard.writeText(fundingWallet.address);
      setCopiedAddress(true);
      toast({
        title: "Copied",
        description: "Card funding wallet address copied.",
      });
      setTimeout(() => setCopiedAddress(false), 2000);
    } catch {
      toast({
        title: "Copy failed",
        description: "Could not copy wallet address.",
        variant: "destructive",
      });
    }
  };

  const networkLabel = config.isConfigured
    ? getCardNetworkLabel(config.chainId)
    : null;
  const assetLabel = config.isConfigured ? config.asset.toUpperCase() : null;
  const isFrozen = activeCard?.status === "inactive";

  const statusBadges = (
    <div className="flex flex-wrap items-center gap-1.5">
      {config.isConfigured ? (
        <Badge variant="outline" className="text-xs font-medium">
          {assetLabel} · {networkLabel}
        </Badge>
      ) : null}
      {config.isConfigured && config.environment === "sandbox" ? (
        <Badge
          variant="outline"
          className="border-amber-500/40 bg-amber-500/10 text-xs font-medium text-amber-700 dark:text-amber-300"
        >
          Sandbox
        </Badge>
      ) : null}
      {activeCardId ? (
        <Badge
          variant={isFrozen ? "secondary" : "default"}
          className={
            isFrozen
              ? "text-xs"
              : "bg-emerald-600 text-xs text-white hover:bg-emerald-600"
          }
        >
          {isFrozen ? "Frozen" : "Active"}
        </Badge>
      ) : null}
    </div>
  );

  const toolbar = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {statusBadges}
      {config.isConfigured && authenticated && fundingWallet ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isLoading}
          onClick={() => void refetch()}
          aria-label="Refresh card status"
          className="h-8 px-2"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
        </Button>
      ) : null}
    </div>
  );

  const showTopUp = Boolean(onTopUp && canTopUpFromWallet);

  const fundingWalletStrip =
    config.isConfigured && fundingWallet ? (
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Funding wallet (Embedded)
            </span>
            <code className="rounded bg-background px-1.5 py-0.5 text-xs font-mono">
              {shortenAddress(fundingWallet.address)}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => void handleCopyWallet()}
              aria-label="Copy card funding wallet address"
            >
              {copiedAddress ? (
                <Check className="h-3.5 w-3.5 text-green-500" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>
          {embeddedUsdcBalance !== null ? (
            <p className="text-xs text-muted-foreground">
              Available balance:{" "}
              <span className="font-medium text-foreground">
                {embeddedUsdcBalance} USDC
              </span>
            </p>
          ) : !canTopUpFromWallet ? (
            <p className="text-xs text-muted-foreground">
              Fund this embedded address directly with {assetLabel} on {networkLabel}.
            </p>
          ) : null}
        </div>
        {showTopUp ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onTopUp?.(fundingWallet.address)}
            className="min-h-[36px] shrink-0"
          >
            <Wallet className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Top up USDC
          </Button>
        ) : null}
      </div>
    ) : null;

  let body: ReactNode;

  if (!config.isConfigured) {
    body = (
      <div
        role="status"
        aria-live="polite"
        data-testid="card-unavailable"
        className="space-y-1 rounded-lg border border-border bg-muted/40 p-4"
      >
        <p className="text-sm font-medium text-foreground">
          Creative Card is unavailable right now.
        </p>
        <p className="text-xs text-muted-foreground">{config.reason}</p>
      </div>
    );
  } else if (!ready) {
    body = (
      <div className="space-y-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  } else if (!authenticated) {
    body = (
      <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
        Sign in with your Creative account to apply for or manage your virtual card.
      </div>
    );
  } else if (!fundingWallet) {
    body = (
      <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-1">
        <p className="text-sm font-medium text-foreground">
          Embedded wallet required
        </p>
        <p className="text-xs text-muted-foreground">
          Your Privy embedded Ethereum wallet is not ready yet. Reload or sign back in to finish wallet setup.
        </p>
      </div>
    );
  } else if (isLoading && !hasLoaded) {
    body = (
      <div className="space-y-3" data-testid="card-loading-skeleton">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  } else if (error && !isSignupOpen) {
    body = (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>Unable to load card</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isLoading}
            onClick={() => void refetch()}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (activeCardId) {
    body = (
      <div className="min-h-[420px] w-full overflow-hidden rounded-lg border border-border bg-background">
        <CardSummaryView
          key={activeCardId}
          cardId={activeCardId}
          environment={config.environment}
          onClose={onClose}
          onReplaced={handleCardReplaced}
        />
      </div>
    );
  } else if (variant === "modal" && isSignupOpen) {
    body = (
      <div className="space-y-3" data-testid="card-signup-inline">
        <div className="flex items-center justify-between border-b border-border pb-2">
          <span className="text-sm font-medium">Card onboarding</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={closeSignUp}
          >
            Cancel signup
          </Button>
        </div>
        <SignUpForCardView />
      </div>
    );
  } else if (canSignUp) {
    body = (
      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-foreground">
              Spend {assetLabel} anywhere Visa is accepted
            </h3>
            <p className="text-sm text-muted-foreground">
              Issue a virtual debit card funded directly from your Privy embedded wallet on {networkLabel}.
            </p>
          </div>
          <ul className="space-y-2 text-xs text-muted-foreground">
            <li className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>Add to Apple Pay and Google Pay, view statements, and freeze or replace anytime.</span>
            </li>
            <li className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>Includes bank disclosures, embedded identity verification (KYC), and onchain spend approval.</span>
            </li>
          </ul>
          {config.environment === "sandbox" ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Sandbox mode: use test identity data only — do not submit real SSNs or government IDs.
            </p>
          ) : null}
          <Button
            type="button"
            onClick={() => void openSignUp()}
            disabled={isStartingSignUp}
            className="w-full min-h-[44px]"
          >
            {isStartingSignUp ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Preparing signup...
              </>
            ) : (
              <>
                <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />
                Get Creative Card
              </>
            )}
          </Button>
        </div>

        {variant === "page" ? (
          <Dialog
            open={isSignupOpen}
            onOpenChange={(open) => {
              if (!open) closeSignUp();
            }}
          >
            <DialogContent className="flex w-[95vw] max-w-[540px] max-h-[min(90dvh,780px)] flex-col overflow-hidden p-4 sm:p-6 rounded-lg">
              <DialogHeader className="shrink-0 pr-8">
                <DialogTitle>Apply for Creative Card</DialogTitle>
                <DialogDescription>
                  Complete disclosures, identity verification, and spend approval for your {networkLabel} {assetLabel} card.
                </DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
                {isSignupOpen ? <SignUpForCardView /> : null}
              </div>
            </DialogContent>
          </Dialog>
        ) : null}
      </div>
    );
  } else {
    body = null;
  }

  const historyNote =
    closedCardsCount > 0 ? (
      <p className="text-xs text-muted-foreground">
        {closedCardsCount === 1
          ? "1 previous card closed or replaced."
          : `${closedCardsCount} previous cards closed or replaced.`}
      </p>
    ) : null;

  const content = (
    <div className="space-y-4">
      {toolbar}
      {fundingWalletStrip}
      {body}
      {historyNote}
    </div>
  );

  if (variant === "modal") {
    return content;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl flex items-center gap-2">
          <CreditCard className="h-6 w-6" aria-hidden="true" />
          Creative Card
        </CardTitle>
        <CardDescription>
          Spend {config.isConfigured ? `${assetLabel} on ${networkLabel}` : "stablecoins"} directly from your Privy embedded wallet.
        </CardDescription>
      </CardHeader>
      <CardContent>{content}</CardContent>
    </Card>
  );
}
