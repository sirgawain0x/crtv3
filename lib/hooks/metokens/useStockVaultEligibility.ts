'use client';

import { useCallback, useRef, useState } from 'react';
import { useWalletAuth, type AuthHeaders } from '@/lib/auth/useWalletAuth';

interface EligibilityCheck {
  wallet: string;
  authHeaders: AuthHeaders | null;
  error: string | null;
}

export function useStockVaultEligibility() {
  const { address, isReady, getAuthHeaders } = useWalletAuth();
  const [result, setResult] = useState<EligibilityCheck | null>(null);
  const [checkingWallet, setCheckingWallet] = useState<string | null>(null);
  const latestCheck = useRef(0);
  const currentAddress = useRef(address);
  currentAddress.current = address;

  const authorizeExposure = useCallback(async (expectedWallet: string): Promise<boolean> => {
    const wallet = expectedWallet.toLowerCase();
    if (!isReady || currentAddress.current !== wallet) return false;

    const sequence = ++latestCheck.current;
    const isCurrent = () => latestCheck.current === sequence && currentAddress.current === wallet;
    setCheckingWallet(wallet);

    try {
      const authHeaders = await getAuthHeaders();
      if (!isCurrent() || authHeaders['X-Wallet-Address'].toLowerCase() !== wallet) return false;

      const response = await fetch('/api/metokens/stock-vault/eligibility', {
        headers: authHeaders,
        cache: 'no-store',
      });
      if (!isCurrent()) return false;
      if (response.status !== 204) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error ?? 'Stock Vault eligibility could not be verified.');
      }

      setResult({ wallet, authHeaders, error: null });
      return true;
    } catch (error) {
      if (isCurrent()) {
        setResult({
          wallet,
          authHeaders: null,
          error: error instanceof Error ? error.message : 'Stock Vault eligibility could not be verified.',
        });
      }
      return false;
    } finally {
      if (latestCheck.current === sequence) setCheckingWallet(null);
    }
  }, [getAuthHeaders, isReady]);

  const activeResult = isReady && result?.wallet === address ? result : null;
  return {
    authHeaders: activeResult?.authHeaders ?? null,
    isChecking: !!address && checkingWallet === address,
    canCheck: isReady && !!address,
    error: activeResult?.error ?? null,
    checkEligibility: () => address ? authorizeExposure(address) : Promise.resolve(false),
    authorizeExposure,
  };
}
