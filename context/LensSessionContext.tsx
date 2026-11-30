'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { usePrivy, useWallets, useConnectWallet, toViemAccount } from '@privy-io/react-auth';
import { useSmartAccountClient, useUser } from '@/lib/wallet/react';
import { useWalletAuth } from '@/lib/auth/useWalletAuth';
import { useCreatorWalletAddress } from '@/lib/hooks/accountkit/useCreatorWalletAddress';
import type { SessionClient } from '@lens-protocol/client';
import type { WalletClient, Address } from 'viem';
import { createWalletClient, custom } from 'viem';
import { toast } from 'sonner';
import {
  authenticateLensAccount,
  fetchAvailableLensAccounts,
  getLensSessionAccessToken,
  isValidLensSession,
  type LensAvailableAccount,
} from '@/lib/sdk/lens/session';
import { getWalletAddressFromAuthHeaders } from '@/lib/auth/require-wallet';
import { isStaleOrbSessionError } from '@/lib/sdk/orb/session-errors';

export type LensSessionStatus = 'idle' | 'connecting' | 'selecting' | 'authenticating' | 'linked';

export type LensSessionContextValue = {
  sessionClient: SessionClient | null;
  walletClient: WalletClient | null;
  selectedAccount: LensAvailableAccount | null;
  availableAccounts: LensAvailableAccount[];
  status: LensSessionStatus;
  isConnectModalOpen: boolean;
  connectError: string | null;
  lensAccount: Address | null;
  canWrite: boolean;
  openConnectModal: () => void;
  closeConnectModal: () => void;
  clearConnectError: () => void;
  connectEmbeddedWallet: () => Promise<void>;
  connectExternalWallet: () => Promise<void>;
  selectAccount: (account: LensAvailableAccount) => Promise<void>;
  disconnect: () => void;
  syncSession: () => Promise<SessionClient | null>;
  getSessionClient: () => Promise<SessionClient>;
  /** Bumped after successful link so menus can reopen. */
  accountMenuRefreshSignal: number;
};

const LensSessionContext = createContext<LensSessionContextValue | null>(null);

export function LensSessionProvider({ children }: { children: React.ReactNode }) {
  const [sessionClient, setSessionClient] = useState<SessionClient | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<LensAvailableAccount | null>(null);
  const [availableAccounts, setAvailableAccounts] = useState<LensAvailableAccount[]>([]);
  const [activeSigner, setActiveSigner] = useState<WalletClient | null>(null);
  const [status, setStatus] = useState<LensSessionStatus>('idle');
  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [accountMenuRefreshSignal, setAccountMenuRefreshSignal] = useState(0);
  const [linkedWalletAddress, setLinkedWalletAddress] = useState<Address | null>(null);

  const { client: embeddedClient, address: embeddedAddress } = useSmartAccountClient();
  const { connectWallet } = useConnectWallet();
  const { wallets } = useWallets();
  const user = useUser();
  const { creatorAddress: walletAddress } = useCreatorWalletAddress();
  const { getAuthHeaders } = useWalletAuth();

  const appWalletAddress = (walletAddress ?? embeddedAddress ?? user?.address) as Address | undefined;

  const lensAccount = useMemo(() => {
    if (!selectedAccount) return null;
    return selectedAccount.address as Address;
  }, [selectedAccount]);

  const canWrite = useMemo(() => {
    return status === 'linked' && !!sessionClient && !!selectedAccount;
  }, [status, sessionClient, selectedAccount]);

  const bumpAccountMenuRefresh = useCallback(() => {
    setAccountMenuRefreshSignal((n) => n + 1);
  }, []);

  const clearSession = useCallback(
    (options?: { notify?: boolean }) => {
      setSessionClient(null);
      setSelectedAccount(null);
      setAvailableAccounts([]);
      setActiveSigner(null);
      setStatus('idle');
      setConnectError(null);
      setLinkedWalletAddress(null);
      if (options?.notify !== false) {
        toast.info('Your Lens session ended. Connect again to post and interact.');
      }
    },
    [],
  );

  const disconnect = useCallback(() => {
    clearSession();
    toast.success('Disconnected from Lens');
  }, [clearSession]);

  // Clear session when the Creative TV wallet or identity changes.
  useEffect(() => {
    if (!linkedWalletAddress) return;
    const current = (appWalletAddress ?? '').toLowerCase();
    const linked = linkedWalletAddress.toLowerCase();
    if (current && current !== linked) {
      clearSession();
    }
  }, [appWalletAddress, linkedWalletAddress, clearSession]);

  const persistLink = useCallback(
    async (session: SessionClient) => {
      const accessToken = await getLensSessionAccessToken(session);
      if (!accessToken || !appWalletAddress) {
        setStatus('selecting');
        return;
      }

      try {
        const authHeaders = await getAuthHeaders();
        const ownerAddress =
          getWalletAddressFromAuthHeaders(authHeaders) || appWalletAddress.toLowerCase();

        const res = await fetch('/api/creator-profiles/link-lens', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({
            accessToken,
            owner_address: ownerAddress,
            lens_account_id: selectedAccount?.address,
          }),
        });

        const json = await res.json();

        if (!res.ok) {
          throw new Error(json.error || `Link failed (${res.status})`);
        }

        setLinkedWalletAddress(ownerAddress as Address);
        setStatus('linked');
        bumpAccountMenuRefresh();
        toast.success('Lens profile connected');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to link Lens profile';
        setConnectError(message);
        toast.error(message);
        setStatus('selecting');
      }
    },
    [appWalletAddress, getAuthHeaders, selectedAccount, bumpAccountMenuRefresh],
  );

  const authenticateWithAccount = useCallback(
    async (account: LensAvailableAccount, signer: WalletClient) => {
      setStatus('authenticating');
      setConnectError(null);
      try {
        const session = await authenticateLensAccount(signer, account);
        const valid = await isValidLensSession(session);
        if (!valid) {
          throw new Error('Lens session is not valid');
        }
        setSelectedAccount(account);
        setSessionClient(session);
        await persistLink(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Lens authentication failed';
        setConnectError(message);
        setStatus('selecting');
        toast.error(message);
      }
    },
    [persistLink],
  );

  const loadAvailableAccounts = useCallback(
    async (signer: WalletClient) => {
      setActiveSigner(signer);
      const addresses = await signer.getAddresses();
      const signerAddress = addresses[0];
      if (!signerAddress) {
        throw new Error('Cannot determine signer address');
      }
      const accounts = await fetchAvailableLensAccounts(signerAddress);
      setAvailableAccounts(accounts);
      return accounts;
    },
    [],
  );

  const selectAccount = useCallback(
    async (account: LensAvailableAccount) => {
      if (!activeSigner) {
        setConnectError('Wallet signer not available');
        return;
      }
      await authenticateWithAccount(account, activeSigner);
    },
    [activeSigner, authenticateWithAccount],
  );

  const connectEmbeddedWallet = useCallback(async () => {
    if (!embeddedClient) {
      setConnectError('Connect your Creative TV wallet first.');
      return;
    }
    setConnectError(null);
    setStatus('connecting');
    try {
      const accounts = await loadAvailableAccounts(embeddedClient as unknown as WalletClient);
      if (accounts.length === 0) {
        setStatus('idle');
        setConnectError('No Lens profile found for this wallet. Connect another wallet.');
        return;
      }
      setStatus('selecting');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load Lens accounts';
      setConnectError(message);
      setStatus('idle');
      toast.error(message);
    }
  }, [embeddedClient, loadAvailableAccounts]);

  const connectExternalWallet = useCallback(async () => {
    setConnectError(null);
    setStatus('connecting');
    try {
      await connectWallet();
      // After connectWallet resolves, wallets array updates and the effect below picks it up.
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to connect wallet';
      setConnectError(message);
      setStatus('idle');
      toast.error(message);
    }
  }, [connectWallet]);

  // When a new external wallet is connected, build a signer and load its Lens accounts.
  useEffect(() => {
    if (status !== 'connecting') return;

    const externalWallet = wallets.find(
      (w) => w.walletClientType !== 'privy' && w.address !== embeddedAddress?.toLowerCase(),
    );
    if (!externalWallet) return;

    let cancelled = false;
    void (async () => {
      try {
        const account = await toViemAccount({ wallet: externalWallet });
        const signer = createWalletClient({
          account: account as any,
          chain: embeddedClient?.chain,
          transport: custom({
            request: async ({ method, params }) => {
              // @ts-expect-error privy wallet connector exposes request
              return externalWallet.request(method, params);
            },
          }),
        });

        const accounts = await loadAvailableAccounts(signer as WalletClient);
        if (cancelled) return;
        if (accounts.length === 0) {
          setStatus('idle');
          setConnectError('No Lens profile found for this wallet. Connect another wallet.');
          return;
        }
        setStatus('selecting');
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Failed to use external wallet';
        setConnectError(message);
        setStatus('idle');
        toast.error(message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [wallets, embeddedAddress, embeddedClient?.chain, status, loadAvailableAccounts]);

  const openConnectModal = useCallback(() => {
    setConnectError(null);
    setIsConnectModalOpen(true);
  }, []);

  const closeConnectModal = useCallback(() => {
    setIsConnectModalOpen(false);
    if (status === 'selecting' && !sessionClient) {
      setStatus('idle');
    }
  }, [status, sessionClient]);

  const syncSession = useCallback(async () => {
    if (!sessionClient) return null;
    const valid = await isValidLensSession(sessionClient);
    if (valid) return sessionClient;
    clearSession({ notify: false });
    return null;
  }, [sessionClient, clearSession]);

  const getSessionClient = useCallback(async () => {
    if (!sessionClient) {
      throw new Error('Connect your Lens profile to interact on Lens');
    }
    const synced = await syncSession();
    if (!synced) {
      throw new Error('Your Lens session expired. Connect again.');
    }
    return synced;
  }, [sessionClient, syncSession]);

  // Listen for logout / wallet disconnect.
  useEffect(() => {
    const handler = () => {
      clearSession({ notify: false });
    };
    if (typeof window === 'undefined') return;
    window.addEventListener('crtv:wallet-disconnected', handler);
    return () => window.removeEventListener('crtv:wallet-disconnected', handler);
  }, [clearSession]);

  const value = useMemo<LensSessionContextValue>(
    () => ({
      sessionClient,
      walletClient: activeSigner,
      selectedAccount,
      availableAccounts,
      status,
      isConnectModalOpen,
      connectError,
      lensAccount,
      canWrite,
      openConnectModal,
      closeConnectModal,
      clearConnectError: () => setConnectError(null),
      connectEmbeddedWallet,
      connectExternalWallet,
      selectAccount,
      disconnect,
      syncSession,
      getSessionClient,
      accountMenuRefreshSignal,
    }),
    [
      sessionClient,
      activeSigner,
      selectedAccount,
      availableAccounts,
      status,
      isConnectModalOpen,
      connectError,
      lensAccount,
      canWrite,
      openConnectModal,
      closeConnectModal,
      connectEmbeddedWallet,
      connectExternalWallet,
      selectAccount,
      disconnect,
      syncSession,
      getSessionClient,
      accountMenuRefreshSignal,
    ],
  );

  return (
    <LensSessionContext.Provider value={value}>{children}</LensSessionContext.Provider>
  );
}

export function useLensSession(): LensSessionContextValue {
  const ctx = useContext(LensSessionContext);
  if (!ctx) {
    throw new Error('useLensSession must be used within LensSessionProvider');
  }
  return ctx;
}
