'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { processDataStream } from 'ai';
import { Trash2 } from 'lucide-react';
import { formatUnits } from 'viem';
import { useWalletAuth } from '@/lib/auth/useWalletAuth';
import { useSendUserOperation, useSmartAccountClient } from '@/lib/wallet/react';
import {
  CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT,
  CREATIVE_TV_FREE_STARTER_TURNS,
  CREATIVE_TV_TURN_PRICE_USD,
  CRTVAI_TOPUP_USDC_UNITS,
  buildCrtvaiCheckoutCalls,
  type CrtvaiQuote,
} from '@/lib/agent/crtvai-config';
import { logger } from '@/lib/utils/logger';

interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
}

const MEMORY_KEY_PREFIX = 'creative-guide:memory:';
const MAX_MEMORY = 12;

/** Matches BOTID_DENIED_CODE from lib/middleware/botIdGuard (keep client-safe). */
const BOTID_DENIED = 'BOTID_DENIED';

const SESSION_VERIFY_ERROR =
  "Couldn't verify this session. Refresh and try again.";

function memoryKeyForWallet(address: string): string {
  return `${MEMORY_KEY_PREFIX}${address.toLowerCase()}`;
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

/**
 * CreativeGuideChat — unified Creative TV assistant widget.
 * - FAQs and upload walkthrough are free (wallet auth only).
 * - Full Hermes `creative-tv` turns include 3 free starter turns per verified
 *   wallet, then $0.05 worth of CRTVAI via explicit user-controlled checkout.
 * - Browser chat history is strictly scoped per verified wallet address.
 */
export function CreativeGuideChat({
  onRevealDropzone,
}: {
  onRevealDropzone?: (steps: string[]) => void;
}) {
  const router = useRouter();
  const { address, getAuthHeaders, getCachedAuthHeaders, isReady } = useWalletAuth();
  const { client: accountKitClient } = useSmartAccountClient({});
  const { sendUserOperationAsync, isSendingUserOperation } = useSendUserOperation({
    client: accountKitClient || undefined,
    waitForTxn: true,
  });

  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [steps, setSteps] = useState<string[] | null>(null);
  const [remainingFree, setRemainingFree] = useState<number | null>(null);
  const [availableCredits, setAvailableCredits] = useState<number | null>(null);
  const [needsCheckout, setNeedsCheckout] = useState(false);
  const [pendingMessages, setPendingMessages] = useState<ChatMsg[] | null>(null);
  const [quote, setQuote] = useState<CrtvaiQuote | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutMessage, setCheckoutMessage] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const hydratedForWallet = useRef<string | null>(null);

  // Scope chat memory strictly to the currently connected wallet and clear
  // in-memory state immediately on account switch or disconnect.
  useEffect(() => {
    const walletKey = address ? address.toLowerCase() : null;
    hydratedForWallet.current = walletKey;
    setSteps(null);
    setNeedsCheckout(false);
    setPendingMessages(null);
    setQuote(null);
    setCheckoutMessage('');
    setRemainingFree(null);
    setAvailableCredits(null);

    if (!walletKey) {
      setMessages([]);
      return;
    }

    try {
      const raw = localStorage.getItem(memoryKeyForWallet(walletKey));
      if (!raw) {
        setMessages([]);
        return;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter(
            (m): m is ChatMsg =>
              Boolean(m) &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string',
          )
          .slice(-MAX_MEMORY);
        setMessages(clean);
      } else {
        setMessages([]);
      }
    } catch {
      setMessages([]);
    }
  }, [address]);

  useEffect(() => {
    const walletKey = address ? address.toLowerCase() : null;
    if (!walletKey || hydratedForWallet.current !== walletKey) return;
    if (messages.length === 0) return;
    try {
      localStorage.setItem(
        memoryKeyForWallet(walletKey),
        JSON.stringify(messages.slice(-MAX_MEMORY)),
      );
    } catch {
      /* ignore */
    }
  }, [address, messages]);

  // Refresh entitlement status lazily only if the user already has a cached
  // signature — never trigger a surprise wallet prompt on mount.
  useEffect(() => {
    if (!open || !address) return;
    const cached = getCachedAuthHeaders();
    if (!cached) return;

    let cancelled = false;
    fetch(CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cached },
      body: JSON.stringify({ action: 'status' }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (typeof data.remainingFree === 'number') setRemainingFree(data.remainingFree);
        if (typeof data.availableCredits === 'number') setAvailableCredits(data.availableCredits);
      })
      .catch(() => {
        /* non-fatal */
      });

    return () => {
      cancelled = true;
    };
  }, [open, address, getCachedAuthHeaders]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, busy, needsCheckout, quote]);

  const updateEntitlementFromHeaders = useCallback((res: Response) => {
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
  }, []);

  const clearChat = useCallback(() => {
    if (busy || checkoutBusy || isSendingUserOperation) return;
    setMessages([]);
    setSteps(null);
    setInput('');
    setNeedsCheckout(false);
    setPendingMessages(null);
    setQuote(null);
    setCheckoutMessage('');
    if (address) {
      try {
        localStorage.removeItem(memoryKeyForWallet(address));
      } catch {
        /* ignore */
      }
    }
  }, [address, busy, checkoutBusy, isSendingUserOperation]);

  const walletGateMessage = useCallback((): string | null => {
    if (!address) return 'Connect your wallet to use Creative Guide.';
    if (!isReady) return 'Your wallet is still initializing — try again in a moment.';
    return null;
  }, [address, isReady]);

  const makeRequest = useCallback(
    async (payload: object) => {
      const gate = walletGateMessage();
      if (gate) throw new Error(gate);

      const headers = await getAuthHeaders();
      return fetch('/api/agent/creative-guide', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
    },
    [getAuthHeaders, walletGateMessage],
  );

  const handleResponse = useCallback(
    async (res: Response, historySent: ChatMsg[]): Promise<boolean> => {
      updateEntitlementFromHeaders(res);

      if (res.status === 402) {
        const data = await res.json().catch(() => ({}));
        if (data?.code === 'CRTVAI_PAYMENT_REQUIRED') {
          setNeedsCheckout(true);
          setPendingMessages(historySent);
          setCheckoutMessage(
            `Free starter turns used. Purchase 1 CRTVAI turn ($${CREATIVE_TV_TURN_PRICE_USD} eq.) to continue.`,
          );
          return true;
        }
        setMessages((m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${data.error ?? 'Payment required'}` },
        ]);
        return true;
      }

      const contentType = res.headers.get('content-type') ?? '';

      if (contentType.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        if (data?.type === 'canned' && data?.content) {
          setMessages((m) => [...m, { role: 'assistant', content: data.content }]);
          if (data.action?.steps) {
            setSteps(data.action.steps);
            onRevealDropzone?.(data.action.steps);
          }
        } else if (!res.ok) {
          setMessages((m) => [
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
        setMessages((m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${formatGuideError(e)}` },
        ]);
        return true;
      }

      setNeedsCheckout(false);
      setPendingMessages(null);
      setQuote(null);
      setCheckoutMessage('');

      let acc = '';
      setMessages((m) => [...m, { role: 'assistant', content: '' }]);
      await processDataStream({
        stream: res.body,
        onTextPart: (text) => {
          acc += text;
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { role: 'assistant', content: acc };
            return copy;
          });
        },
        onErrorPart: (error) => {
          const message = typeof error === 'string' ? error : 'Stream error';
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { role: 'assistant', content: `⚠️ ${message}` };
            return copy;
          });
        },
      });
      return true;
    },
    [onRevealDropzone, updateEntitlementFromHeaders],
  );

  const sendHistory = useCallback(
    async (history: ChatMsg[]) => {
      setBusy(true);
      try {
        const res = await makeRequest({ messages: history });
        await handleResponse(res, history);
      } catch (err) {
        logger.warn('[CreativeGuideChat] chat error:', err);
        setMessages((m) => [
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
        setBusy(false);
      }
    },
    [makeRequest, handleResponse],
  );

  const send = useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || busy || checkoutBusy || isSendingUserOperation) return;

      const gate = walletGateMessage();
      if (gate) {
        setMessages((m) => [...m, { role: 'assistant', content: `⚠️ ${gate}` }]);
        return;
      }

      const next = [...messages, { role: 'user' as const, content }];
      setMessages(next);
      setInput('');
      await sendHistory(next);
    },
    [
      messages,
      busy,
      checkoutBusy,
      isSendingUserOperation,
      walletGateMessage,
      sendHistory,
    ],
  );

  const runCheckout = useCallback(
    async (action: 'quote' | 'pay' | 'mint') => {
      if (checkoutBusy || isSendingUserOperation) return;
      const gate = walletGateMessage();
      if (gate) {
        setCheckoutMessage(gate);
        return;
      }

      setCheckoutBusy(true);
      setCheckoutMessage('');

      try {
        const headers = await getAuthHeaders();

        if (action === 'quote') {
          const res = await fetch(CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ action: 'quote' }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Could not load CRTVAI quote.');
          setQuote(data as CrtvaiQuote);
          return;
        }

        if (!quote) {
          throw new Error('Refresh the CRTVAI price quote first.');
        }
        if (Date.now() >= quote.expires * 1000) {
          setQuote(null);
          throw new Error('Quote expired. Refresh the CRTVAI price.');
        }
        if (!accountKitClient) {
          throw new Error('Smart account wallet is not ready yet.');
        }

        const isTopUp = action === 'mint';
        setCheckoutMessage(
          isTopUp ? 'Minting CRTVAI with 1 USDC on Base…' : 'Sending CRTVAI on Base…',
        );

        const op = await sendUserOperationAsync({
          uo: buildCrtvaiCheckoutCalls(quote, isTopUp),
        });

        if (isTopUp) {
          setQuote(null);
          setCheckoutMessage('Top-up confirmed. Refresh quote to pay for your turn.');
          return;
        }

        setCheckoutMessage('Verifying your CRTVAI transfer…');
        const verifyRes = await fetch(CREATIVE_TV_AGENT_CHECKOUT_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({
            action: 'verify',
            orderId: quote.id,
            transactionHash: op.hash,
          }),
        });
        const verifyData = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok || !verifyData.verified) {
          throw new Error(verifyData.error || 'Transfer verification failed.');
        }

        if (typeof verifyData.entitlement?.remainingFree === 'number') {
          setRemainingFree(verifyData.entitlement.remainingFree);
        }
        if (typeof verifyData.entitlement?.availableCredits === 'number') {
          setAvailableCredits(verifyData.entitlement.availableCredits);
        }

        const toRetry = pendingMessages;
        setNeedsCheckout(false);
        setPendingMessages(null);
        setQuote(null);
        setCheckoutMessage('');

        if (toRetry && toRetry.length > 0) {
          await sendHistory(toRetry);
        }
      } catch (err) {
        logger.warn('[CreativeGuideChat] checkout error:', err);
        setCheckoutMessage(
          err instanceof Error ? err.message.slice(0, 180) : 'Checkout failed. Please retry.',
        );
      } finally {
        setCheckoutBusy(false);
      }
    },
    [
      checkoutBusy,
      isSendingUserOperation,
      walletGateMessage,
      getAuthHeaders,
      quote,
      accountKitClient,
      sendUserOperationAsync,
      pendingMessages,
      sendHistory,
    ],
  );

  const startUpload = useCallback(async () => {
    if (busy || checkoutBusy || isSendingUserOperation) return;

    const gate = walletGateMessage();
    if (gate) {
      setMessages((m) => [...m, { role: 'assistant', content: `⚠️ ${gate}` }]);
      return;
    }

    setBusy(true);
    try {
      const res = await makeRequest({ action: 'reveal_dropzone' });
      const data = await res.json().catch(() => ({}));
      if (data?.reveal) {
        const stepsList = data.steps ?? [];
        setSteps(stepsList);
        onRevealDropzone?.(stepsList);
        router.push('/upload');
        setMessages((m) => [
          ...m,
          {
            role: 'assistant',
            content:
              "Let's get your first clip up. I've opened the upload area — " +
              'pick a video, add a title, and publish. Need the steps broken down?',
          },
        ]);
      } else {
        setMessages((m) => [
          ...m,
          { role: 'assistant', content: `⚠️ ${formatGuideError(data)}` },
        ]);
      }
    } catch (err) {
      logger.warn('[CreativeGuideChat] startUpload error:', err);
      setMessages((m) => [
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
      setBusy(false);
    }
  }, [
    busy,
    checkoutBusy,
    isSendingUserOperation,
    walletGateMessage,
    makeRequest,
    onRevealDropzone,
    router,
  ]);

  const anyBusy = busy || checkoutBusy || isSendingUserOperation;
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
          {(messages.length > 0 || steps || needsCheckout) && (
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

        {needsCheckout && (
          <div className="space-y-2 rounded-lg border bg-muted/60 p-3 text-xs">
            <p className="font-medium">Continue with CRTVAI (${CREATIVE_TV_TURN_PRICE_USD} eq.)</p>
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
                ) : hasEnoughUsdc ? (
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
              {quote ? 'Refresh CRTVAI quote' : `Get CRTVAI price ($${CREATIVE_TV_TURN_PRICE_USD} eq.)`}
            </button>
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
