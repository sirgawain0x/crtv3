"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { useGetCardsForUser, useSignUpForCard } from "@privy-io/react-auth/cards";
import type { Address } from "viem";
import { getErc20Balance } from "@/lib/viem";
import {
  USDC_TOKEN_ADDRESSES,
  USDC_TOKEN_DECIMALS,
} from "@/lib/contracts/USDCToken";
import { formatTokenBalance } from "@/lib/utils/format-token-balance";
import {
  getPrivyCardConfig,
  getPrivyCardFundingWallet,
  selectOpenCard,
  supportsBaseUsdcSendTopUp,
  type PrivyCardEnvironment,
  type PrivyCardRecord,
} from "@/lib/sdk/privy/cards-config";

const MAX_CARD_PAGES = 25;
const CARD_PAGE_SIZE = 20;

export type UsePrivyCardOptions = {
  isVisible?: boolean;
};

/**
 * Coordinates Privy Card discovery, signup lifecycle, and Base USDC funding wallet state.
 */
export function usePrivyCard(options: UsePrivyCardOptions = {}) {
  const { isVisible = true } = options;
  const { authenticated, ready, user } = usePrivy();
  const { getCardsForUser } = useGetCardsForUser();
  const { signUp, close, isOpen } = useSignUpForCard();

  const config = useMemo(() => getPrivyCardConfig(), []);
  const fundingWallet = useMemo(
    () => getPrivyCardFundingWallet(user?.linkedAccounts ?? []),
    [user?.linkedAccounts],
  );

  const [cards, setCards] = useState<PrivyCardRecord[]>([]);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isStartingSignUp, setIsStartingSignUp] = useState(false);
  const [isLocalSignupActive, setIsLocalSignupActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [embeddedUsdcBalance, setEmbeddedUsdcBalance] = useState<string | null>(
    null,
  );

  const getCardsForUserRef = useRef(getCardsForUser);
  getCardsForUserRef.current = getCardsForUser;

  const fetchSeqRef = useRef(0);
  const dismissedByUserRef = useRef(false);
  const userId = user?.id ?? null;

  useEffect(() => {
    fetchSeqRef.current += 1;
    setCards([]);
    setActiveCardId(null);
    setHasLoaded(false);
    setIsLoading(false);
    setIsStartingSignUp(false);
    setIsLocalSignupActive(false);
    setError(null);
    setEmbeddedUsdcBalance(null);
  }, [authenticated, userId]);

  const fetchAllCards = useCallback(
    async (environment: PrivyCardEnvironment): Promise<PrivyCardRecord[]> => {
      const first = await getCardsForUserRef.current({
        environment,
        limit: CARD_PAGE_SIZE,
      });
      const allCards: PrivyCardRecord[] = [...first.data];
      let cursor = first.next_cursor;
      let pages = 1;

      while (cursor && pages < MAX_CARD_PAGES) {
        const page = await getCardsForUserRef.current({
          environment,
          limit: CARD_PAGE_SIZE,
          cursor,
        });
        allCards.push(...page.data);
        cursor = page.next_cursor;
        pages += 1;
      }

      return allCards;
    },
    [],
  );

  const fetchMainnetUsdcBalance = useCallback(
    async (address: string): Promise<string | null> => {
      if (!config.isConfigured || config.chainId !== "eip155:8453") {
        return null;
      }
      try {
        const balance = await getErc20Balance({
          token: USDC_TOKEN_ADDRESSES.base as Address,
          owner: address as Address,
        });
        return formatTokenBalance(balance, USDC_TOKEN_DECIMALS);
      } catch {
        return null;
      }
    },
    [config],
  );

  const refetch = useCallback(
    async (refetchOptions?: { preserveCardId?: string }) => {
      if (!ready || !authenticated || !config.isConfigured || !fundingWallet) {
        return;
      }

      const seq = ++fetchSeqRef.current;
      setIsLoading(true);
      setError(null);

      try {
        const [allCards, usdcBalance] = await Promise.all([
          fetchAllCards(config.environment),
          fetchMainnetUsdcBalance(fundingWallet.address),
        ]);

        if (fetchSeqRef.current !== seq) return;

        const openCard = selectOpenCard(allCards, {
          walletId: fundingWallet.walletId,
          chainId: config.chainId,
          asset: config.asset,
        });
        const preservedId = refetchOptions?.preserveCardId;
        const preservedIsClosed = preservedId
          ? allCards.some(
              (card) =>
                card.id === preservedId &&
                card.status !== "active" &&
                card.status !== "inactive",
            )
          : false;

        setCards(allCards);
        setActiveCardId(
          openCard?.id ?? (preservedId && !preservedIsClosed ? preservedId : null),
        );
        setHasLoaded(true);
        setEmbeddedUsdcBalance(usdcBalance);
      } catch (err) {
        if (fetchSeqRef.current !== seq) return;
        // Preserve error and avoid treating a failed list fetch as an empty card list.
        setError(
          err instanceof Error ? err.message : "Could not load your card status.",
        );
      } finally {
        if (fetchSeqRef.current === seq) {
          setIsLoading(false);
        }
      }
    },
    [
      authenticated,
      config,
      fetchAllCards,
      fetchMainnetUsdcBalance,
      fundingWallet,
      ready,
    ],
  );

  useEffect(() => {
    if (
      !isVisible ||
      !ready ||
      !authenticated ||
      !config.isConfigured ||
      !fundingWallet?.walletId
    ) {
      return;
    }
    void refetch();
  }, [
    authenticated,
    config.isConfigured,
    fundingWallet?.walletId,
    isVisible,
    ready,
    refetch,
  ]);

  const closeSignUp = useCallback(() => {
    dismissedByUserRef.current = true;
    setIsLocalSignupActive(false);
    close();
  }, [close]);

  const openSignUp = useCallback(async () => {
    if (
      !config.isConfigured ||
      !authenticated ||
      !fundingWallet ||
      isStartingSignUp
    ) {
      return;
    }

    setError(null);
    setIsStartingSignUp(true);
    dismissedByUserRef.current = false;

    try {
      const existingCards = await fetchAllCards(config.environment);
      const existingOpen = selectOpenCard(existingCards, {
        walletId: fundingWallet.walletId,
        chainId: config.chainId,
        asset: config.asset,
      });

      setCards(existingCards);
      setHasLoaded(true);

      if (existingOpen) {
        setActiveCardId(existingOpen.id);
        return;
      }

      setIsLocalSignupActive(true);

      const signUpResult =
        config.environment === "production"
          ? await signUp({
              environment: "production",
              walletId: fundingWallet.walletId,
              chainId: config.chainId,
              asset: config.asset,
              spendApproval: config.spendApproval!,
            })
          : await signUp({
              environment: "sandbox",
              walletId: fundingWallet.walletId,
              chainId: config.chainId,
              asset: config.asset,
            });

      setIsLocalSignupActive(false);
      setActiveCardId(signUpResult.id);
      void refetch({ preserveCardId: signUpResult.id });
    } catch (err) {
      setIsLocalSignupActive(false);
      if (dismissedByUserRef.current) {
        dismissedByUserRef.current = false;
        return;
      }
      setError(
        err instanceof Error ? err.message : "Could not open card signup.",
      );
    } finally {
      setIsStartingSignUp(false);
    }
  }, [
    authenticated,
    config,
    fetchAllCards,
    fundingWallet,
    isStartingSignUp,
    refetch,
    signUp,
  ]);

  const handleCardReplaced = useCallback(
    (newCardId: string) => {
      setActiveCardId(newCardId);
      void refetch({ preserveCardId: newCardId });
    },
    [refetch],
  );

  const activeCard = useMemo(
    () =>
      activeCardId
        ? cards.find((card) => card.id === activeCardId) ?? null
        : null,
    [activeCardId, cards],
  );

  const closedCardsCount = useMemo(
    () =>
      cards.filter(
        (card) =>
          (!fundingWallet || card.wallet_id === fundingWallet.walletId) &&
          (card.status === "canceled" || card.status === "replaced"),
      ).length,
    [cards, fundingWallet],
  );

  const canSignUp =
    config.isConfigured &&
    authenticated &&
    Boolean(fundingWallet) &&
    hasLoaded &&
    !error &&
    !activeCardId;

  const canTopUpFromWallet = supportsBaseUsdcSendTopUp(config);

  return {
    config,
    authenticated,
    ready,
    fundingWallet,
    cards,
    activeCard,
    activeCardId,
    closedCardsCount,
    hasLoaded,
    isLoading,
    isStartingSignUp,
    isSignupOpen: isOpen && isLocalSignupActive,
    error,
    embeddedUsdcBalance,
    canSignUp,
    canTopUpFromWallet,
    refetch,
    openSignUp,
    closeSignUp,
    handleCardReplaced,
  };
}
