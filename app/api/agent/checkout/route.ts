import { NextRequest, NextResponse } from "next/server";
import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { requireHumanOrVerifiedBot } from "@/lib/middleware/botIdGuard";
import { rateLimiters } from "@/lib/middleware/rateLimit";
import { requireWalletAuth } from "@/lib/auth/require-wallet";
import { serverLogger } from "@/lib/utils/logger";
import {
  CREATIVE_TV_FREE_STARTER_TURNS,
  CREATIVE_TV_TURN_PRICE_USD,
  CRTVAI_TOKEN_ADDRESS,
  MOCK_CRTVAI_TX_PREFIX,
  isAgentTopUpEnabled,
} from "@/lib/agent/crtvai-config";
import {
  AgentBillingError,
  agentBillingInternalOnlyResponse,
  claimCrtvaiOrderSubmission,
  createCrtvaiOrderQuote,
  getAgentBillingMode,
  getAgentPaymentEnv,
  getWalletAgentEntitlement,
  isAgentBillingAllowedForWallet,
  isAgentMockPaymentMode,
  reconcileCrtvaiOrderPayment,
  releaseCrtvaiOrderSubmission,
  verifyCrtvaiOrderPayment,
} from "@/lib/agent/crtvai-billing";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export async function POST(req: NextRequest) {
  const botGuard = await requireHumanOrVerifiedBot("agent-checkout", req);
  if (!botGuard.allowed) return botGuard.response;

  const rl = await rateLimiters.standard(req);
  if (rl) return withPlatformApiPaymentHeaders(rl, botGuard);

  let verifiedAddress: string;
  try {
    const wallet = await requireWalletAuth(req);
    verifiedAddress = wallet.address;
  } catch (err) {
    const status =
      err instanceof Error && "status" in err ? (err as { status: number }).status : 401;
    const message =
      err instanceof Error ? err.message : "Wallet authentication required";
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: message }, { status }),
      botGuard,
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
      botGuard,
    );
  }

  try {
    const action = typeof body.action === "string" ? body.action.trim() : "";
    const billingMode = getAgentBillingMode();
    const billingAllowed = isAgentBillingAllowedForWallet(verifiedAddress);

    if (action === "status") {
      const entitlement = billingAllowed
        ? await getWalletAgentEntitlement(verifiedAddress)
        : { remainingFree: 0, availableCredits: 0, isMember: false };
      return withPlatformApiPaymentHeaders(
        NextResponse.json({
          ...entitlement,
          billingMode,
          billingAllowed,
          paymentMode: getAgentPaymentEnv(),
          topUpEnabled: !isAgentMockPaymentMode() && isAgentTopUpEnabled(),
          priceUsd: CREATIVE_TV_TURN_PRICE_USD,
          freeStarterTurns: CREATIVE_TV_FREE_STARTER_TURNS,
          tokenSymbol: "CRTVAI",
          tokenAddress: CRTVAI_TOKEN_ADDRESS,
        }),
        botGuard,
      );
    }

    if (!billingAllowed) {
      return withPlatformApiPaymentHeaders(
        agentBillingInternalOnlyResponse(),
        botGuard,
      );
    }

    if (action === "quote") {
      const quote = await createCrtvaiOrderQuote(verifiedAddress);
      return withPlatformApiPaymentHeaders(NextResponse.json(quote), botGuard);
    }

    const orderId =
      typeof body.orderId === "string"
        ? body.orderId.trim()
        : typeof body.id === "string"
          ? body.id.trim()
          : "";
    const transactionHash =
      typeof body.transactionHash === "string"
        ? body.transactionHash.trim()
        : typeof body.hash === "string"
          ? body.hash.trim()
          : "";

    if (action === "claim" && UUID_RE.test(orderId)) {
      const claimed = await claimCrtvaiOrderSubmission(verifiedAddress, orderId);
      if (claimed.claimed) {
        return withPlatformApiPaymentHeaders(
          NextResponse.json({
            claimed: true,
            orderId,
            submissionToken: claimed.submissionToken,
          }),
          botGuard,
        );
      }
      if (claimed.reason === "already_has_credit") {
        const entitlement = await getWalletAgentEntitlement(verifiedAddress);
        return withPlatformApiPaymentHeaders(
          NextResponse.json({
            claimed: false,
            reason: claimed.reason,
            entitlement,
          }),
          botGuard,
        );
      }
      const inProgress =
        claimed.reason === "already_submitting" ||
        claimed.reason === "another_submission_active";
      return withPlatformApiPaymentHeaders(
        NextResponse.json(
          {
            claimed: false,
            activeOrderId: claimed.activeOrderId,
            reason: claimed.reason,
            ...(inProgress
              ? {
                  code: "SUBMISSION_IN_PROGRESS",
                  error:
                    "A CRTVAI payment is already in progress for your wallet. Resume verification instead of paying again.",
                }
              : { error: "Order cannot be claimed for submission." }),
          },
          { status: 409 },
        ),
        botGuard,
      );
    }

    const submissionToken =
      typeof body.submissionToken === "string" ? body.submissionToken.trim() : "";

    if (
      action === "release" &&
      UUID_RE.test(orderId) &&
      UUID_RE.test(submissionToken)
    ) {
      const released = await releaseCrtvaiOrderSubmission(
        verifiedAddress,
        orderId,
        submissionToken,
      );
      return withPlatformApiPaymentHeaders(NextResponse.json({ released }), botGuard);
    }

    if (action === "reconcile" && UUID_RE.test(orderId)) {
      const reconciled = await reconcileCrtvaiOrderPayment(verifiedAddress, orderId);
      if (reconciled.status === "not_found") {
        return withPlatformApiPaymentHeaders(
          NextResponse.json(reconciled, { status: 404 }),
          botGuard,
        );
      }
      if (reconciled.status === "verified") {
        const entitlement = await getWalletAgentEntitlement(verifiedAddress);
        return withPlatformApiPaymentHeaders(
          NextResponse.json({ ...reconciled, entitlement }),
          botGuard,
        );
      }
      return withPlatformApiPaymentHeaders(NextResponse.json(reconciled), botGuard);
    }

    if (
      (action === "verify" || !action) &&
      UUID_RE.test(orderId) &&
      TX_HASH_RE.test(transactionHash)
    ) {
      if (
        isAgentMockPaymentMode() &&
        !transactionHash.toLowerCase().startsWith(MOCK_CRTVAI_TX_PREFIX)
      ) {
        return withPlatformApiPaymentHeaders(
          NextResponse.json(
            {
              error: `Mock payment mode requires a receipt hash starting with ${MOCK_CRTVAI_TX_PREFIX}`,
            },
            { status: 400 },
          ),
          botGuard,
        );
      }

      const verification = await verifyCrtvaiOrderPayment(verifiedAddress, {
        orderId,
        transactionHash,
      });

      if (!verification.verified) {
        return withPlatformApiPaymentHeaders(
          NextResponse.json(
            {
              verified: false,
              permanent: true,
              error:
                verification.error ??
                "Transfer did not match the order for your wallet.",
            },
            { status: 409 },
          ),
          botGuard,
        );
      }

      const entitlement = await getWalletAgentEntitlement(verifiedAddress);
      return withPlatformApiPaymentHeaders(
        NextResponse.json({
          verified: true,
          alreadyVerified: Boolean(verification.alreadyVerified),
          entitlement,
        }),
        botGuard,
      );
    }

    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: "Invalid checkout action or proof" }, { status: 400 }),
      botGuard,
    );
  } catch (err) {
    if (err instanceof AgentBillingError) {
      return withPlatformApiPaymentHeaders(
        NextResponse.json(
          {
            error: err.message,
            ...(err.code ? { code: err.code } : {}),
            ...(err.activeOrderId ? { activeOrderId: err.activeOrderId } : {}),
          },
          { status: err.status },
        ),
        botGuard,
      );
    }
    const kind = err instanceof Error ? err.name : "Unknown";
    serverLogger.warn("[agent-checkout] unexpected error", { kind });
    return withPlatformApiPaymentHeaders(
      NextResponse.json(
        { error: "Unable to complete checkout request. Please retry." },
        { status: 503 },
      ),
      botGuard,
    );
  }
}
