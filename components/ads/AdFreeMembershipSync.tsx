"use client";

import { useEffect, useRef } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { useMembershipContext } from "@/lib/context/MembershipContext";

const AD_FREE_COOKIE_RE = /(?:^|;\s*)crtv_ad_free=1(?:;|$)/;

/**
 * Syncs the shared `.creativeplatform.xyz` `crtv_ad_free` cookie against
 * Creative TV's sovereign Unlock Protocol passes on Base Mainnet.
 */
export function AdFreeMembershipSync() {
  const { ready, authenticated, user, getAccessToken } = usePrivy();
  const { walletAddress, hasMembership, isLoading } = useMembershipContext();
  const lastSyncKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return;

    if (!authenticated || !user?.id) {
      lastSyncKeyRef.current = null;
      if (AD_FREE_COOKIE_RE.test(document.cookie)) {
        void fetch("/api/ad-free/sync", {
          method: "DELETE",
          credentials: "same-origin",
        }).catch(() => undefined);
      }
      return;
    }

    if (isLoading) return;
    const syncKey = `${user.id}:${walletAddress ?? ""}:${hasMembership ? "1" : "0"}`;
    if (lastSyncKeyRef.current === syncKey) return;
    lastSyncKeyRef.current = syncKey;

    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        if (!token || cancelled) return;
        await fetch("/api/ad-free/sync", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            smartAccountAddress: walletAddress ?? undefined,
          }),
          credentials: "same-origin",
        });
      } catch {
        // Non-fatal: keep normal experience on transient error.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, authenticated, user?.id, walletAddress, hasMembership, isLoading, getAccessToken]);

  return null;
}
