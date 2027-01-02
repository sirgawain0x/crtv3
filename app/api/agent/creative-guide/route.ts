import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { NextRequest, NextResponse } from 'next/server';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { streamText, tool } from 'ai';
import { z } from 'zod';
import { requireHumanOrVerifiedBot } from '@/lib/middleware/botIdGuard';
import { rateLimiters } from '@/lib/middleware/rateLimit';
import { requireWalletAuth } from '@/lib/auth/require-wallet';
import { serverLogger } from '@/lib/utils/logger';
import { UPLOAD_STEPS } from '@/lib/agent/creative-guide/canned-responses';
import {
  chatWithCreativeTv,
  isHermesCreativeTvConfigured,
  sanitizeClientMessages,
} from '@/lib/agent/hermes-creative-tv';
import {
  AGENT_HERMES_PRIMARY_BUDGET_MS,
  withAgentTurnEntitlement,
} from '@/lib/agent/crtvai-billing';
import { routeCreativeGuideMessage } from '@/lib/decision-models/creative-guide-router';

/**
 * Creative Guide — unified Creative TV assistant endpoint.
 *
 * Production guardrails:
 *  - BotId check + IP rate limiting + mandatory verified wallet signature auth
 *  - Client-supplied `system` (and any non-user/assistant) roles are stripped
 *  - Hermes memory is scoped strictly to the verified wallet (`crtv:wallet:<addr>`)
 *  - FAQ / canned intents (via Jev router or substring match) and reveal_dropzone
 *    remain FREE (wallet auth only)
 *  - Escalated turns run on the full Hermes `creative-tv` profile (no narrow
 *    onboarding prompt override) and consume 1 free starter turn (3 per wallet)
 *    or 1 verified $0.05-equivalent CRTVAI credit.
 *  - Gemini streaming fallback defers billing finalization via `ctx.deferFinalize`
 *    so turns are ONLY charged after the stream finishes cleanly with content.
 *  - External/device x402 USDC routes are completely separate and untouched.
 */

/** Used ONLY for emergency direct Gemini fallback when Hermes is unavailable. */
const FALLBACK_SYSTEM_PROMPT = `You are Creative TV, the assistant for Creative TV on the Creative Platform.
Help creators and viewers with video uploads, discovery, IP licensing, minting,
MeTokens, and Base USDC prediction markets in plain, concise language.`;

function getApiKey() {
  return process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GOOGLE_GEMINI_API_KEY;
}

function model() {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Google Gemini API key not configured');
  const google = createGoogleGenerativeAI({ apiKey });
  return google('gemini-2.0-flash');
}

export async function POST(req: NextRequest) {
  const botGuard = await requireHumanOrVerifiedBot('creative-guide', req);
  if (!botGuard.allowed) return botGuard.response;

  const rl = await rateLimiters.standard(req);
  if (rl) return withPlatformApiPaymentHeaders(rl, botGuard);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }),
      botGuard,
    );
  }

  let verifiedAddress: string;
  try {
    const wallet = await requireWalletAuth(req);
    verifiedAddress = wallet.address;
  } catch (err) {
    const status = err instanceof Error && 'status' in err ? (err as { status: number }).status : 401;
    const message = err instanceof Error ? err.message : 'Wallet authentication required';
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: message }, { status }),
      botGuard,
    );
  }

  // Free path: reveal upload dropzone (wallet auth only).
  if (body?.action === 'reveal_dropzone') {
    serverLogger.info('[CreativeGuide] reveal_dropzone for', verifiedAddress);
    return withPlatformApiPaymentHeaders(
      NextResponse.json({
        reveal: true,
        steps: UPLOAD_STEPS,
        addressPresent: Boolean(verifiedAddress),
      }),
      botGuard,
    );
  }

  // Strip client-supplied `system` (and any non-user/assistant) roles strictly.
  const messages = sanitizeClientMessages(body?.messages);
  if (messages.length === 0) {
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: 'No messages provided' }, { status: 400 }),
      botGuard,
    );
  }

  // Free path: FAQ / canned responses (Jev routing -> substring fallback).
  const lastUserMessage = messages
    .slice()
    .reverse()
    .find((m) => m.role === 'user');
  const userText = lastUserMessage?.content ?? '';

  const canned = userText
    ? await routeCreativeGuideMessage(userText)
    : { escalate: true as const, source: 'substring' as const };

  if (!canned.escalate && canned.content) {
    serverLogger.debug(
      '[CreativeGuide] canned response used for:',
      verifiedAddress,
      'source=',
      canned.source,
    );
    return withPlatformApiPaymentHeaders(
      NextResponse.json({
        type: 'canned',
        content: canned.content,
        action: canned.action,
        source: canned.source,
      }),
      botGuard,
    );
  }

  // Ensure at least one provider is configured before reserving an entitlement.
  if (!isHermesCreativeTvConfigured() && !getApiKey()) {
    return withPlatformApiPaymentHeaders(
      NextResponse.json(
        { error: 'Creative TV assistant is not configured' },
        { status: 503 },
      ),
      botGuard,
    );
  }

  // Paid / starter-allowance path: reserve entitlement bound to verifiedAddress.
  const response = await withAgentTurnEntitlement(
    { walletAddress: verifiedAddress, route: 'creative-guide', signal: req.signal },
    async (ctx) => {
      if (isHermesCreativeTvConfigured()) {
        try {
          const hermesTimeoutMs = getApiKey()
            ? Math.min(AGENT_HERMES_PRIMARY_BUDGET_MS, ctx.remainingBudgetMs())
            : ctx.remainingBudgetMs();
          // Pass sanitized user/assistant messages directly with NO narrow
          // onboarding SYSTEM_PROMPT override so Hermes runs the full
          // `creative-tv` profile with wallet-scoped memory.
          const res = await chatWithCreativeTv(messages, {
            user: verifiedAddress,
            signal: ctx.signal,
            timeoutMs: hermesTimeoutMs,
          });

          return new Response(`0:${JSON.stringify(res.content)}\n`, {
            status: 200,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Vercel-AI-Data-Stream': 'v1',
            },
          });
        } catch (error) {
          serverLogger.error('[CreativeGuide] Hermes creative-tv error:', error);
          if (ctx.signal.aborted || ctx.remainingBudgetMs() <= 1_000) {
            return NextResponse.json(
              { error: 'Creative TV assistant timed out' },
              { status: 504 },
            );
          }
          if (!getApiKey()) {
            const message =
              error instanceof Error ? error.message : 'Creative Guide response failed';
            return NextResponse.json({ error: message }, { status: 502 });
          }
        }
      }

      if (ctx.signal.aborted || ctx.remainingBudgetMs() <= 1_000) {
        return NextResponse.json(
          { error: 'Creative TV assistant timed out' },
          { status: 504 },
        );
      }

      if (!getApiKey()) {
        return NextResponse.json(
          { error: 'Google Gemini API key not configured' },
          { status: 500 },
        );
      }

      try {
        const result = streamText({
          model: model(),
          system: FALLBACK_SYSTEM_PROMPT,
          messages,
          maxSteps: 4,
          abortSignal: ctx.signal,
          tools: {
            explain_upload_flow: tool({
              description: 'Explain the clip upload flow in plain language.',
              parameters: z.object({}),
              execute: async () => ({ steps: UPLOAD_STEPS }),
            }),
            get_upload_status: tool({
              description:
                "Summarize the user's current upload readiness from their wallet address.",
              parameters: z.object({ address: z.string().optional() }),
              execute: async ({ address }) => ({
                addressPresent: Boolean(address),
                nextStep: address
                  ? 'Choose a video file and add its details.'
                  : 'Connect your wallet first.',
              }),
            }),
          },
        });

        const streamResponse = result.toDataStreamResponse({
          getErrorMessage: (err) =>
            err instanceof Error ? err.message : 'Creative Guide stream error',
        });

        // Defer billing finalization until the stream completes cleanly.
        return ctx.deferFinalize(streamResponse);
      } catch (error) {
        serverLogger.error('[CreativeGuide] streamText error:', error);
        const message =
          error instanceof Error ? error.message : 'Creative Guide response failed';
        return NextResponse.json({ error: message }, { status: 500 });
      }
    },
  );

  return withPlatformApiPaymentHeaders(response, botGuard);
}
