'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { processDataStream } from 'ai';
import { Trash2 } from 'lucide-react';
import { formatUnits } from 'viem';
import { useWalletAuth } from '@/lib/auth/useWalletAuth';
import { useSmartAccountClient } from '@/lib/wallet/react';
import {
  CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT,
  CREATIVE_TV_FREE_STARTER_TURNS,
  CREATIVE_TV_TURN_PRICE_USD,
  CRTVAI_TOPUP_USDC_UNITS,
  MOCK_CRTVAI_TX_PREFIX,
  isAgentTopUpEnabled,
  isClientMockPaymentEnabled,
  type CrtvaiQuote,
} from '@/lib/agent/crtvai-config';
import {
  WalletRequestGuard,
  clearPendingCheckout,
  clearWalletMessages,
  createMockCheckoutHash,
  executeCrtvaiCheckoutStep,
  loadPendingCheckout,
  loadWalletMessages,
  memoryKeyForWallet,
  normalizeWalletKey,
  pendingCheckoutKeyForWallet,
  saveWalletMessages,
  type ChatMsg,
  type PendingCrtvaiCheckout,
  type StorageLike,
  type WalletScopedMessages,
} from '@/lib/agent/creative-guide-client-state';
import { logger } from '@/lib/utils/logger';

/** Matches BOTID_DENIED_CODE from lib/middleware/botIdGuard (keep client-safe). */
const BOTID_DENIED = 'BOTID_DENIED';

const SESSION_VERIFY_ERROR =
  "Couldn't verify this session. Refresh and try again.";

function getBrowserStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function formatGuideError(data: { error?: string; code?: string } | null | undefined) {
  if (data?.code === BOTID_DENIED || data?.error === 'Access denied') {
    return SESSION_VERIFY_ERROR;
  }
  return data?.error ?? 'Agent error';
}

function formatTokenShort(wei: string, decimals = 18): string {
  const num = Number(formatUnits(BigInt(wei), decimals));
  if (!Number.isFinite(num)) return formatUnits(BigInt(wei), decimals);
  return num >= 10 ? num.toFixed(2) : num >= 1 ? num.toFixed(3) : num.toFixed(4);
}

function shortenHash(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/**
 * CreativeGuideChat — unified Creative TV assistant widget.
 * - FAQs and upload walkthrough are free (wallet auth only).
 * - Full Hermes `creative-tv` turns include 3 free starter turns per verified
 *   wallet, then $0.05 worth of CRTVAI via explicit user-controlled checkout.
 * - All state, storage writes, and async responses are strictly bound to the
 *   originating verified wallet and aborted/discarded on account switch.
 * - Pending checkout operation/transaction hashes are persisted before
 *   confirmation/verification so timeouts recover the same receipt instead of
 *   ever prompting a duplicate payment.
 */
export function CreativeGuideChat({
  onRevealDropzone,
}: {
  onRevealDropzone?: (steps: string[]) => void;
}) {
  const router = useRouter();
  const {
    address,
    getAuthHeaders,
    getCachedAuthHeaders,
    clearAuthCache,
    isReady,
  } = useWalletAuth();
  const { client: accountKitClient } = useSmartAccountClient({});
  const walletKey = normalizeWalletKey(address);

  const guardRef = useRef<WalletRequestGuard>(new WalletRequestGuard());
  const checkoutLockRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [scopedMessages, setScopedMessages] = useState<WalletScopedMessages>({
    wallet: null,
    items: [],
  });
  const [steps, setSteps] = useState<string[] | null>(null);
  const [remainingFree, setRemainingFree] = useState<number | null>(null);
  const [availableCredits, setAvailableCredits] = useState<number | null>(null);
  const [needsCheckout, setNeedsCheckout] = useState(false);
  const [pendingMessages, setPendingMessages] = useState<ChatMsg[] | null>(null);
  const [pendingCheckout, setPendingCheckout] =
    useState<PendingCrtvaiCheckout | null>(null);
  const [quote, setQuote] = useState<CrtvaiQuote | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutMessage, setCheckoutMessage] = useState('');

  // Always show only messages explicitly belonging to the active wallet.
  const messages = scopedMessages.wallet === walletKey ? scopedMessages.items : [];

  const updateMessagesForWallet = useCallback(
    (targetWallet: string, updater: (prev: ChatMsg[]) => ChatMsg[]) => {
      setScopedMessages((prev) => {
        const base = prev.wallet === targetWallet ? prev.items : [];
        return { wallet: targetWallet, items: updater(base) };
      });
    },
    [],
  );

  // Switch wallet epoch, abort all in-flight requests, and hydrate strictly
  // wallet-scoped messages + any pending checkout receipt.
  useEffect(() => {
    guardRef.current.switchWallet(walletKey);
    const storage = getBrowserStorage();

    setSteps(null);
    setBusy(false);
    setCheckoutBusy(false);
    checkoutLockRef.current = false;
    setPendingMessages(null);
    setQuote(null);
    setRemainingFree(null);
    setAvailableCredits(null);

    const nextMessages = loadWalletMessages(storage, walletKey);
    setScopedMessages(nextMessages);

    const recoveredPending = loadPendingCheckout(storage, walletKey);
    setPendingCheckout(recoveredPending);
    if (recoveredPending) {
      setNeedsCheckout(true);
      setCheckoutMessage(
        recoveredPending.permanentError
          ? recoveredPending.permanentError
          : 'You have a pending CRTVAI payment. Resume verification without paying again.',
      );
    } else {
      setNeedsCheckout(false);
      setCheckoutMessage('');
    }
  }, [walletKey]);

  // Persist ONLY when `scopedMessages.wallet` strictly matches `walletKey`.
  useEffect(() => {
    saveWalletMessages(getBrowserStorage(), walletKey, scopedMessages);
  }, [walletKey, scopedMessages]);

  // Synchronize pending checkout receipts and chat memory across browser tabs.
  useEffect(() => {
    if (typeof window === 'undefined' || !walletKey) return;
    const checkoutKey = pendingCheckoutKeyForWallet(walletKey);
    const memoryKey = memoryKeyForWallet(walletKey);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== checkoutKey && event.key !== memoryKey) {
        return;
      }
      const storage = getBrowserStorage();
      if (event.key === null || event.key === checkoutKey) {
        const synced = loadPendingCheckout(storage, walletKey);
        setPendingCheckout(synced);
        if (synced) {
          setNeedsCheckout(true);
          setCheckoutMessage(
            synced.permanentError ??
              'A payment is in progress or pending verification in another tab. Use Resume verification without paying again.',
          );
        }
      }
      if ((event.key === null || event.key === memoryKey) && !busy) {
        setScopedMessages(loadWalletMessages(storage, walletKey));
      }
    };

    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [walletKey, busy]);

  // Cleanup on unmount: abort any in-flight requests.
  useEffect(() => {
    const guard = guardRef.current;
    return () => {
      guard.abortAll();
    };
  }, []);

  // Refresh entitlement status lazily only if the user already has a cached
  // signature — never trigger a surprise wallet prompt on mount.
  useEffect(() => {
    if (!open || !walletKey) return;
    const cached = getCachedAuthHeaders();
    if (!cached) return;

    const controller = new AbortController();
    const requestWallet = walletKey;

    fetch(CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cached },
      body: JSON.stringify({ action: 'status' }),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || guardRef.current.getWallet() !== requestWallet || !data) {
          return;
        }
        if (data.billingAllowed === false) {
          setRemainingFree(null);
          setAvailableCredits(null);
          return;
        }
        if (typeof data.remainingFree === 'number') setRemainingFree(data.remainingFree);
        if (typeof data.availableCredits === 'number') setAvailableCredits(data.availableCredits);
      })
      .catch(() => {
        /* non-fatal / aborted */
      });

    return () => {
      controller.abort();
    };
  }, [open, walletKey, getCachedAuthHeaders]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, busy, needsCheckout, quote, pendingCheckout]);

  const updateEntitlementFromHeaders = useCallback(
    (res: Response, isCurrent: () => boolean) => {
      if (!isCurrent()) return;
      const rem = res.headers.get('X-AI-Remaining');
      const credits = res.headers.get('X-AI-Credits');
      if (rem !== null && rem !== '') {
        const n = Number(rem);
        if (Number.isFinite(n)) setRemainingFree(n);
      }
      if (credits !== null && credits !== '') {
        const n = Number(credits);
        if (Number.isFinite(n)) setAvailableCredits(n);
      }
    },
    [],
  );

  const clearChat = useCallback(() => {
    if (busy || checkoutBusy || !walletKey) return;
    setScopedMessages({ wallet: walletKey, items: [] });
    setSteps(null);
    setInput('');
    if (!pendingCheckout) {
      setNeedsCheckout(false);
      setCheckoutMessage('');
    }
    setPendingMessages(null);
    setQuote(null);
    clearWalletMessages(getBrowserStorage(), walletKey);
  }, [walletKey, busy, checkoutBusy, pendingCheckout]);

  const walletGateMessage = useCallback((): string | null => {
    if (!walletKey) return 'Connect your wallet to use Creative Guide.';
    if (!isReady) return 'Your wallet is still initializing — try again in a moment.';
    return null;
  }, [walletKey, isReady]);

  const makeRequest = useCallback(
    async (payload: object, signal: AbortSignal, isCurrent: () => boolean) => {
      const gate = walletGateMessage();
      if (gate) throw new Error(gate);

      const headers = await getAuthHeaders();
      if (!isCurrent()) {
        throw new DOMException('Wallet changed', 'AbortError');
      }
      return fetch('/api/agent/creative-guide', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload),
        signal,
      });
    },
    [getAuthHeaders, walletGateMessage],
  );

  const handleResponse = useCallback(
    async (
      res: Response,
      historySent: ChatMsg[],
      targetWallet: string,
      isCurrent: () => boolean,
    ): Promise<boolean> => {
      if (!isCurrent()) return false;
      updateEntitlementFromHeaders(res, isCurrent);

      if (res.status === 402) {
        const data = await res.json().catch(() => ({}));
        if (!isCurrent()) return false;
        if (data?.code === 'CRTVAI_PAYMENT_REQUIRED') {
          setNeedsCheckout(true);
          setPendingMessages(historySent);
          setCheckoutMessage(
            `Free starter turns used. Purchase 1 CRTVAI turn ($${CREATIVE_TV_TURN_PRICE_USD} eq.) to continue.`,
          );
          return true;
        }
        updateMessagesForWallet(targetWallet, (m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${data.error ?? 'Payment required'}` },
        ]);
        return true;
      }

      const contentType = res.headers.get('content-type') ?? '';

      if (contentType.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        if (!isCurrent()) return false;
        if (data?.type === 'canned' && data?.content) {
          updateMessagesForWallet(targetWallet, (m) => [
            ...m,
            { role: 'assistant', content: data.content },
          ]);
          if (data.action?.steps) {
            setSteps(data.action.steps);
            onRevealDropzone?.(data.action.steps);
          }
        } else if (!res.ok) {
          updateMessagesForWallet(targetWallet, (m) => [
            ...m,
            { role: 'assistant', content: `⚠️ ${formatGuideError(data)}` },
          ]);
        } else {
          throw new Error('Unexpected response shape');
        }
        return true;
      }

      if (!res.ok || !res.body) {
        const e = await res.json().catch(() => ({}));
        if (!isCurrent()) return false;
        updateMessagesForWallet(targetWallet, (m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${formatGuideError(e)}` },
        ]);
        return true;
      }

      setNeedsCheckout(false);
      setPendingMessages(null);
      setQuote(null);
      if (!pendingCheckout) {
        setCheckoutMessage('');
      }

      let acc = '';
      updateMessagesForWallet(targetWallet, (m) => [
        ...m,
        { role: 'assistant', content: '' },
      ]);

      await processDataStream({
        stream: res.body,
        onTextPart: (text) => {
          if (!isCurrent()) return;
          acc += text;
          updateMessagesForWallet(targetWallet, (m) => {
            if (m.length === 0) return m;
            const copy = [...m];
            copy[copy.length - 1] = { role: 'assistant', content: acc };
            return copy;
          });
        },
        onErrorPart: (error) => {
          if (!isCurrent()) return;
          const message = typeof error === 'string' ? error : 'Stream error';
          updateMessagesForWallet(targetWallet, (m) => {
            if (m.length === 0) return m;
            const copy = [...m];
            copy[copy.length - 1] = { role: 'assistant', content: `⚠️ ${message}` };
            return copy;
          });
        },
      });
      return true;
    },
    [
      onRevealDropzone,
      pendingCheckout,
      updateEntitlementFromHeaders,
      updateMessagesForWallet,
    ],
  );

  const sendHistory = useCallback(
    async (history: ChatMsg[], targetWallet: string) => {
      const req = guardRef.current.beginChatRequest();
      if (req.wallet !== targetWallet) return;

      setBusy(true);
      try {
        const res = await makeRequest({ messages: history }, req.signal, req.isCurrent);
        if (!req.isCurrent()) return;
        await handleResponse(res, history, targetWallet, req.isCurrent);
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return;
        logger.warn('[CreativeGuideChat] chat error:', err);
        updateMessagesForWallet(targetWallet, (m) => [
          ...m,
          {
            role: 'assistant',
            content:
              err instanceof Error
                ? `⚠️ ${err.message}`
                : '⚠️ Could not reach Creative TV.',
          },
        ]);
      } finally {
        if (req.isCurrent()) {
          setBusy(false);
        }
      }
    },
    [makeRequest, handleResponse, updateMessagesForWallet],
  );

  const send = useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || busy || checkoutBusy) return;

      const gate = walletGateMessage();
      if (gate || !walletKey) {
        if (walletKey) {
          updateMessagesForWallet(walletKey, (m) => [
            ...m,
            { role: 'assistant', content: `⚠️ ${gate}` },
          ]);
        }
        return;
      }

      const next: ChatMsg[] = [...messages, { role: 'user', content }];
      setScopedMessages({ wallet: walletKey, items: next });
      setInput('');
      await sendHistory(next, walletKey);
    },
    [
      messages,
      busy,
      checkoutBusy,
      walletGateMessage,
      walletKey,
      updateMessagesForWallet,
      sendHistory,
    ],
  );

  const runCheckout = useCallback(
    async (action: 'quote' | 'pay' | 'mint' | 'resume') => {
      if (checkoutLockRef.current || checkoutBusy) return;
      const gate = walletGateMessage();
      if (gate || !walletKey) {
        setCheckoutMessage(gate ?? 'Connect your wallet first.');
        return;
      }
      const isMockPending = Boolean(
        pendingCheckout?.uoHash?.startsWith(MOCK_CRTVAI_TX_PREFIX) ||
          isClientMockPaymentEnabled(),
      );
      const isMockPay =
        action === 'pay' &&
        quote?.paymentMode === 'mock' &&
        isClientMockPaymentEnabled();
      const useMockSigner =
        isMockPay || (action === 'resume' && isMockPending);

      if ((action === 'pay' || action === 'mint') && !useMockSigner && !accountKitClient) {
        setCheckoutMessage('Smart account wallet is not ready yet.');
        return;
      }
      if (
        action === 'resume' &&
        pendingCheckout &&
        pendingCheckout.uoHash &&
        !pendingCheckout.transactionHash &&
        !useMockSigner &&
        !accountKitClient
      ) {
        setCheckoutMessage('Smart account wallet is not ready yet.');
        return;
      }

      checkoutLockRef.current = true;
      const req = guardRef.current.beginCheckoutRequest();
      const targetWallet = walletKey;
      setCheckoutBusy(true);
      setCheckoutMessage('');

      try {
        const headers = await getAuthHeaders();
        if (!req.isCurrent()) return;

        const result = await executeCrtvaiCheckoutStep({
          wallet: targetWallet,
          action,
          quote,
          pending: pendingCheckout,
          storage: getBrowserStorage(),
          isCurrent: req.isCurrent,
          postCheckout: async (payload) => {
            try {
              const res = await fetch(CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...headers },
                body: JSON.stringify(payload),
                signal: req.signal,
              });
              const data = await res.json().catch(() => ({}));
              return { ok: res.ok, status: res.status, data };
            } catch (err) {
              if (isAbortError(err)) throw err;
              return { ok: false, status: 0, data: { error: 'Network timeout while verifying transfer.' } };
            }
          },
          sendUserOperation: async ({ uo }) => {
            if (useMockSigner) {
              return { hash: createMockCheckoutHash() };
            }
            if (!accountKitClient) throw new Error('Smart account wallet is not ready yet.');
            return accountKitClient.sendUserOperation({ uo });
          },
          waitForUserOperationTransaction: async ({ hash }) => {
            if (useMockSigner) {
              return hash.startsWith(MOCK_CRTVAI_TX_PREFIX)
                ? (hash as `0x${string}`)
                : createMockCheckoutHash();
            }
            if (!accountKitClient) throw new Error('Smart account wallet is not ready yet.');
            return accountKitClient.waitForUserOperationTransaction({ hash });
          },
          onPendingChange: (nextPending) => {
            if (!req.isCurrent()) return;
            setPendingCheckout(nextPending);
          },
          onStatusMessage: (msg) => {
            if (!req.isCurrent()) return;
            setCheckoutMessage(msg);
          },
        });

        if (!req.isCurrent() || result.kind === 'stale') return;

        if (result.kind === 'quoted') {
          setQuote(result.quote);
          return;
        }
        if (result.kind === 'blocked_pending') {
          setPendingCheckout(result.pending);
          setCheckoutMessage(result.message);
          return;
        }
        if (result.kind === 'topup_confirmed') {
          setQuote(null);
          setCheckoutMessage(result.message);
          return;
        }
        if (result.kind === 'auth_expired') {
          clearAuthCache();
          setPendingCheckout(result.pending);
          setCheckoutMessage(result.message);
          return;
        }
        if (result.kind === 'verification_pending' || result.kind === 'permanent_error') {
          setPendingCheckout(result.pending);
          setCheckoutMessage(result.message);
          return;
        }
        if (result.kind === 'error') {
          if (action === 'pay' || action === 'mint') {
            setQuote(null);
          }
          setCheckoutMessage(result.message);
          return;
        }
        if (result.kind === 'verified') {
          if (typeof result.entitlement?.remainingFree === 'number') {
            setRemainingFree(result.entitlement.remainingFree);
          }
          if (typeof result.entitlement?.availableCredits === 'number') {
            setAvailableCredits(result.entitlement.availableCredits);
          }
          const toRetry = pendingMessages;
          setNeedsCheckout(false);
          setPendingMessages(null);
          setQuote(null);
          setCheckoutMessage('');

          if (toRetry && toRetry.length > 0) {
            await sendHistory(toRetry, targetWallet);
          }
        }
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return;
        logger.warn('[CreativeGuideChat] checkout error:', err);
        setCheckoutMessage(
          err instanceof Error ? err.message.slice(0, 180) : 'Checkout failed. Please retry.',
        );
      } finally {
        checkoutLockRef.current = false;
        if (req.isCurrent()) {
          setCheckoutBusy(false);
        }
      }
    },
    [
      checkoutBusy,
      walletGateMessage,
      walletKey,
      accountKitClient,
      getAuthHeaders,
      clearAuthCache,
      quote,
      pendingCheckout,
      pendingMessages,
      sendHistory,
    ],
  );

  const dismissPermanentPending = useCallback(() => {
    if (!walletKey || checkoutBusy) return;
    clearPendingCheckout(getBrowserStorage(), walletKey);
    setPendingCheckout(null);
    setQuote(null);
    setCheckoutMessage('');
  }, [walletKey, checkoutBusy]);

  const startUpload = useCallback(async () => {
    if (busy || checkoutBusy) return;

    const gate = walletGateMessage();
    if (gate || !walletKey) return;

    const req = guardRef.current.beginChatRequest();
    const targetWallet = walletKey;
    setBusy(true);
    try {
      const res = await makeRequest(
        { action: 'reveal_dropzone' },
        req.signal,
        req.isCurrent,
      );
      if (!req.isCurrent()) return;
      const data = await res.json().catch(() => ({}));
      if (!req.isCurrent()) return;
      if (data?.reveal) {
        const stepsList = data.steps ?? [];
        setSteps(stepsList);
        onRevealDropzone?.(stepsList);
        router.push('/upload');
        updateMessagesForWallet(targetWallet, (m) => [
          ...m,
          {
            role: 'assistant',
            content:
              "Let's get your first clip up. I've opened the upload area — " +
              'pick a video, add a title, and publish. Need the steps broken down?',
          },
        ]);
      } else {
        updateMessagesForWallet(targetWallet, (m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${formatGuideError(data)}` },
        ]);
      }
    } catch (err) {
      if (isAbortError(err) || !req.isCurrent()) return;
      logger.warn('[CreativeGuideChat] startUpload error:', err);
      updateMessagesForWallet(targetWallet, (m) => [
        ...m,
        {
          role: 'assistant',
          content:
            err instanceof Error
              ? `⚠️ ${err.message}`
              : '⚠️ Could not reach Creative TV.',
        },
      ]);
    } finally {
      if (req.isCurrent()) {
        setBusy(false);
      }
    }
  }, [
    busy,
    checkoutBusy,
    walletGateMessage,
    walletKey,
    makeRequest,
    onRevealDropzone,
    router,
    updateMessagesForWallet,
  ]);

  const anyBusy = busy || checkoutBusy;
  const allowTopUp = Boolean(quote?.topUpEnabled ?? isAgentTopUpEnabled());
  const isMockNoticeVisible =
    quote?.paymentMode === 'mock' ||
    Boolean(pendingCheckout?.uoHash?.startsWith(MOCK_CRTVAI_TX_PREFIX));
  const hasEnoughCrtvai =
    quote !== null && BigInt(quote.balance) >= BigInt(quote.amount);
  const hasEnoughUsdc =
    quote !== null && BigInt(quote.usdcBalance) >= CRTVAI_TOPUP_USDC_UNITS;

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-50 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-lg"
        aria-label="Open Creative Guide"
      >
        📺 Creative Guide
      </button>
    );
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 flex h-[30rem] w-80 flex-col rounded-xl border bg-background shadow-2xl">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex flex-col">
          <span className="text-sm font-semibold">📺 Creative TV AI</span>
          {(remainingFree !== null || availableCredits !== null) && (
            <span className="text-[10px] text-muted-foreground">
              {remainingFree ?? 0} free · {availableCredits ?? 0} CRTVAI credits
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {(messages.length > 0 || steps || (needsCheckout && !pendingCheckout)) && (
            <button
              type="button"
              onClick={clearChat}
              disabled={anyBusy}
              className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
              aria-label="Clear chat"
              title="Clear chat"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-xs text-muted-foreground"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 space-y-2 overflow-y-auto p-3 text-sm">
        {messages.length === 0 && (
          <p className="text-muted-foreground">
            Hi — I&apos;m the Creative TV assistant. Upload help and FAQs are free.
            Full AI turns include {CREATIVE_TV_FREE_STARTER_TURNS} free starter turns
            per wallet, then ${CREATIVE_TV_TURN_PRICE_USD} worth of CRTVAI per turn.
          </p>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={
              m.role === 'user' ? 'text-right' : 'text-left text-foreground'
            }
          >
            <span
              className={
                'inline-block rounded-lg px-3 py-2 ' +
                (m.role === 'user'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted')
              }
            >
              {m.content || '…'}
            </span>
          </div>
        ))}

        {steps && (
          <ol className="list-decimal space-y-1 rounded-lg bg-muted p-3 text-xs">
            {steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        )}

        {(needsCheckout || pendingCheckout) && (
          <div className="space-y-2 rounded-lg border bg-muted/60 p-3 text-xs">
            {isMockNoticeVisible && (
              <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                Staging Mock Payment — no real Base funds will be spent.
              </p>
            )}
            {pendingCheckout ? (
              <>
                <p className="font-medium">Pending CRTVAI receipt</p>
                <p className="text-[11px] text-muted-foreground">
                  {pendingCheckout.transactionHash
                    ? `Tx: ${shortenHash(pendingCheckout.transactionHash)}`
                    : pendingCheckout.uoHash
                      ? `Operation: ${shortenHash(pendingCheckout.uoHash)}`
                      : `Submission pending check · Order: ${shortenHash(pendingCheckout.orderId)}`}
                </p>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => runCheckout('resume')}
                  className="w-full rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
                >
                  Resume verification (no new payment)
                </button>
                {pendingCheckout.permanentError && (
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={dismissPermanentPending}
                    className="w-full rounded-md border bg-background px-3 py-1.5 font-medium disabled:opacity-50"
                  >
                    Dismiss failed receipt
                  </button>
                )}
              </>
            ) : (
              <>
                <p className="font-medium">
                  Continue with CRTVAI (${CREATIVE_TV_TURN_PRICE_USD} eq.)
                </p>
                {quote ? (
                  <>
                    <p className="text-muted-foreground">
                      Balance: {formatTokenShort(quote.usdcBalance, 6)} USDC ·{' '}
                      {formatTokenShort(quote.balance)} CRTVAI
                    </p>
                    {hasEnoughCrtvai ? (
                      <button
                        type="button"
                        disabled={anyBusy}
                        onClick={() => runCheckout('pay')}
                        className="w-full rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
                      >
                        Pay {formatTokenShort(quote.amount)} CRTVAI &amp; continue
                      </button>
                    ) : allowTopUp && hasEnoughUsdc ? (
                      <button
                        type="button"
                        disabled={anyBusy}
                        onClick={() => runCheckout('mint')}
                        className="w-full rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
                      >
                        Mint ~{formatTokenShort(quote.mintEstimate)} CRTVAI (1 USDC)
                      </button>
                    ) : (
                      <p className="text-muted-foreground">
                        Fund Base USDC or CRTVAI in{' '}
                        <Link href="/market" className="underline">
                          Market
                        </Link>{' '}
                        or{' '}
                        <Link href="/send" className="underline">
                          Wallet
                        </Link>{' '}
                        to continue.
                      </p>
                    )}
                  </>
                ) : null}
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => runCheckout('quote')}
                  className="w-full rounded-md border bg-background px-3 py-1.5 font-medium disabled:opacity-50"
                >
                  {quote
                    ? 'Refresh CRTVAI quote'
                    : `Get CRTVAI price ($${CREATIVE_TV_TURN_PRICE_USD} eq.)`}
                </button>
              </>
            )}
            {checkoutMessage && (
              <p role="status" className="text-[11px] text-muted-foreground">
                {checkoutMessage}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="border-t p-2">
        <button
          onClick={startUpload}
          disabled={anyBusy}
          className="mb-2 w-full rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
        >
          ▶️ Start my first upload
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
          className="flex gap-2"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Creative TV…"
            className="flex-1 rounded-md border bg-background px-2 py-1 text-xs outline-none"
          />
          <button
            type="submit"
            disabled={anyBusy}
            className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
