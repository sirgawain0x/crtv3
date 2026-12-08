'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { useSmartAccountClient } from '@/lib/wallet/react';

export type StockVaultAuthHeaders = { Authorization: string };
export type StockVaultInviteStatus = 'requested' | 'approved' | 'rejected' | 'revoked';
type EligibilitySession = { userId: string };

interface EligibilityCheck {
  session: EligibilitySession;
  authHeaders: StockVaultAuthHeaders | null;
  inviteStatus: StockVaultInviteStatus | null;
  canRequestAccess: boolean;
  error: string | null;
}

export function useStockVaultEligibility() {
  const { ready, authenticated, user, getAccessToken } = usePrivy();
  const { client } = useSmartAccountClient();
  const userId = ready && authenticated ? user?.id : undefined;
  const session = useMemo(() => (userId ? { userId } : null), [userId]);
  const [result, setResult] = useState<EligibilityCheck | null>(null);
  const [checkingSession, setCheckingSession] = useState<EligibilitySession | null>(null);
  const [requestingSession, setRequestingSession] = useState<EligibilitySession | null>(null);
  const latestCheck = useRef(0);
  const currentSession = useRef(session);
  const currentWallet = useRef<string | undefined>(undefined);
  currentSession.current = session;
  currentWallet.current = client?.account.address.toLowerCase();

  const checkEligibility = useCallback(async (expectedWallet?: string): Promise<boolean> => {
    const wallet = expectedWallet?.toLowerCase();
    const matchesContext = () =>
      currentSession.current === session && (wallet === undefined || currentWallet.current === wallet);
    if (!session || !matchesContext()) return false;

    const sequence = ++latestCheck.current;
    const isCurrent = () => latestCheck.current === sequence && matchesContext();
    setCheckingSession(session);

    try {
      const token = await getAccessToken();
      if (!isCurrent()) return false;
      if (!token) throw new Error('Sign in with Privy to check Stock Vault eligibility.');

      const authHeaders = { Authorization: `Bearer ${token}` };
      const response = await fetch('/api/metokens/stock-vault/eligibility', {
        headers: authHeaders,
        cache: 'no-store',
      });
      if (!isCurrent()) return false;
      if (response.status !== 204) {
        const body = await response.json().catch(() => null);
        setResult({
          session,
          authHeaders: null,
          inviteStatus:
            typeof body?.inviteStatus === 'string'
              ? (body.inviteStatus as StockVaultInviteStatus)
              : null,
          canRequestAccess: Boolean(body?.canRequestAccess),
          error: body?.error ?? 'Stock Vault eligibility could not be verified.',
        });
        return false;
      }

      setResult({
        session,
        authHeaders,
        inviteStatus: 'approved',
        canRequestAccess: false,
        error: null,
      });
      return true;
    } catch (error) {
      if (isCurrent()) {
        setResult({
          session,
          authHeaders: null,
          inviteStatus: null,
          canRequestAccess: false,
          error: error instanceof Error ? error.message : 'Stock Vault eligibility could not be verified.',
        });
      }
      return false;
    } finally {
      if (latestCheck.current === sequence) setCheckingSession(null);
    }
  }, [getAccessToken, session]);

  const requestAccess = useCallback(async (meTokenAddress?: string): Promise<boolean> => {
    const matchesContext = () => currentSession.current === session;
    if (!session || !matchesContext()) return false;

    const sequence = ++latestCheck.current;
    const isCurrent = () => latestCheck.current === sequence && matchesContext();
    setRequestingSession(session);

    try {
      const token = await getAccessToken();
      if (!isCurrent()) return false;
      if (!token) throw new Error('Sign in with Privy to request Stock Vault pilot access.');

      const authHeaders = { Authorization: `Bearer ${token}` };
      const response = await fetch('/api/metokens/stock-vault/eligibility/request', {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(meTokenAddress ? { meTokenAddress } : {}),
        cache: 'no-store',
      });
      if (!isCurrent()) return false;

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setResult({
          session,
          authHeaders: null,
          inviteStatus:
            typeof body?.inviteStatus === 'string'
              ? (body.inviteStatus as StockVaultInviteStatus)
              : null,
          canRequestAccess: false,
          error: body?.error ?? 'Unable to submit Stock Vault pilot request.',
        });
        return false;
      }

      if (body?.inviteStatus === 'approved') {
        setResult({
          session,
          authHeaders,
          inviteStatus: 'approved',
          canRequestAccess: false,
          error: null,
        });
        return true;
      }

      setResult({
        session,
        authHeaders: null,
        inviteStatus: 'requested',
        canRequestAccess: false,
        error: null,
      });
      return true;
    } catch (error) {
      if (isCurrent()) {
        setResult({
          session,
          authHeaders: null,
          inviteStatus: null,
          canRequestAccess: false,
          error: error instanceof Error ? error.message : 'Unable to submit Stock Vault pilot request.',
        });
      }
      return false;
    } finally {
      if (latestCheck.current === sequence) setRequestingSession(null);
    }
  }, [getAccessToken, session]);

  const activeResult = session && result?.session === session ? result : null;
  return {
    authHeaders: activeResult?.authHeaders ?? null,
    isChecking: !!session && checkingSession === session,
    isRequesting: !!session && requestingSession === session,
    canCheck: !!session,
    canRequestAccess: activeResult?.canRequestAccess ?? false,
    inviteStatus: activeResult?.inviteStatus ?? null,
    error: activeResult?.error ?? null,
    checkEligibility: () => checkEligibility(),
    requestAccess,
    authorizeExposure: checkEligibility,
  };
}
