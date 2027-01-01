import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireHumanOrVerifiedBot } from "@/lib/middleware/botIdGuard";
import { rateLimiters } from "@/lib/middleware/rateLimit";
import { evaluatePredictionDraft } from "@/lib/decision-models/prediction-gate";

const bodySchema = z.object({
  title: z.string().min(1).max(800),
  description: z.string().max(2000).optional(),
  referenceUrl: z.string().max(500).optional(),
  questionType: z
    .enum(["bool", "uint", "single-select", "multiple-select"])
    .optional(),
  outcomes: z.array(z.string().max(200)).max(32).optional(),
  category: z.string().max(64).optional(),
  closeDate: z.string().max(32).optional(),
  closeTime: z.string().max(32).optional(),
  closeDeadlineUtc: z.string().max(128).optional(),
});

/**
 * POST /api/predictions/gate
 *
 * Decision-model quality/structure check for a prediction draft.
 * Never resolves markets or picks winning outcomes.
 * TypeSafe Jev review (when configured) is free — abuse is handled by
 * BotID (humans + verified bots), rate limits, and prediction quotas.
 * Must stay in instrumentation-client protect list for browser header injection.
 */
export async function POST(request: NextRequest) {
  const botGuard = await requireHumanOrVerifiedBot("predictions-gate", request);
  if (!botGuard.allowed) return botGuard.response;
  const rl = await rateLimiters.standard(request);
  if (rl) return withPlatformApiPaymentHeaders(rl, botGuard);

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return withPlatformApiPaymentHeaders(NextResponse.json({ error: "Invalid JSON" }, { status: 400 }), botGuard);
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return withPlatformApiPaymentHeaders(NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    ), botGuard);
  }

  const decision = await evaluatePredictionDraft(parsed.data);

  return withPlatformApiPaymentHeaders(NextResponse.json({
    success: true,
    decision,
  }), botGuard);
}
