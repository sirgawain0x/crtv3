import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { NextRequest, NextResponse } from "next/server";
import { requireHumanOrVerifiedBot } from "@/lib/middleware/botIdGuard";
import { rateLimiters } from "@/lib/middleware/rateLimit";
import { requireWalletAuth, WalletAuthError } from "@/lib/auth/require-wallet";
import { isPermittedSigner } from "@/lib/utils/linked-identity";
import { createServiceClient } from "@/lib/sdk/supabase/service";
import { finalizeStreamRecordings } from "@/services/livestream-recordings";
import { serverLogger } from "@/lib/utils/logger";

export async function POST(request: NextRequest) {
  const botCheck = await requireHumanOrVerifiedBot("stream-recordings-finalize", request);
  if (!botCheck.allowed) {
    return botCheck.response;
  }

  const rl = await rateLimiters.standard(request);
  if (rl) return withPlatformApiPaymentHeaders(rl, botCheck);

  let body: { streamId?: string };
  try {
    body = await request.json();
  } catch {
    return withPlatformApiPaymentHeaders(NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }), botCheck);
  }

  const { streamId } = body ?? {};
  if (!streamId?.trim()) {
    return withPlatformApiPaymentHeaders(NextResponse.json(
      { error: "streamId is required" },
      { status: 400 }
    ), botCheck);
  }

  try {
    const { address: caller } = await requireWalletAuth(request);
    const database = await createServiceClient();
    const { data: stream, error: lookupError } = await database
      .from("streams")
      .select("creator_id, stream_id")
      .eq("stream_id", streamId.trim())
      .maybeSingle();
    if (lookupError) {
      throw new Error("Stream lookup failed");
    }
    if (!stream) {
      return withPlatformApiPaymentHeaders(
        NextResponse.json({ error: "Stream not found" }, { status: 404 }),
        botCheck,
      );
    }
    const owner = stream.creator_id.toLowerCase();
    if (
      caller !== owner &&
      !(await isPermittedSigner(owner, caller)) &&
      !(await isPermittedSigner(caller, owner))
    ) {
      return withPlatformApiPaymentHeaders(
        NextResponse.json({ error: "Not authorized to modify this stream" }, { status: 403 }),
        botCheck,
      );
    }

    const result = await finalizeStreamRecordings(streamId.trim());
    return withPlatformApiPaymentHeaders(NextResponse.json(result), botCheck);
  } catch (e: unknown) {
    if (e instanceof WalletAuthError) {
      return withPlatformApiPaymentHeaders(
        NextResponse.json({ error: e.message }, { status: e.status }),
        botCheck,
      );
    }
    serverLogger.error("Failed to finalize stream recordings:", e);
    const message = e instanceof Error ? e.message : "Failed to finalize recordings";
    return withPlatformApiPaymentHeaders(NextResponse.json({ error: message }, { status: 500 }), botCheck);
  }
}