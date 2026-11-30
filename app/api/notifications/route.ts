import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireWalletAuth, WalletAuthError } from "@/lib/auth/require-wallet";
import { rateLimiters } from "@/lib/middleware/rateLimit";
import { serverLogger } from "@/lib/utils/logger";
import { allowedPushEndpoint, pushSubscriptionInput } from "@/lib/push-policy";
import {
  notificationInbox, markNotificationRead, subscribePush, unsubscribePush,
  pushDeviceStatus, testPush,
} from "@/lib/notifications";

export const runtime = "nodejs";
const privateHeaders = { "Cache-Control": "private, no-store" };
const endpoint = z.string().max(4096).refine(allowedPushEndpoint);
const actionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), id: z.string().min(1).max(128).optional() }),
  z.object({ action: z.literal("push-subscribe"), subscription: pushSubscriptionInput }),
  z.object({ action: z.literal("push-unsubscribe"), endpoint }),
  z.object({ action: z.literal("push-status"), endpoint }),
  z.object({ action: z.literal("push-test"), endpoint }),
]);

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: privateHeaders });
}

function errorResponse(error: unknown) {
  if (error instanceof WalletAuthError) return response({ error: error.message }, error.status);
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return response({ error: "Invalid notification request." }, 400);
  }
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  if (code === "PGRST205" || code === "42P01" ||
      (error instanceof Error && error.message === "Notification storage is not configured.")) {
    serverLogger.error("Notification storage setup is incomplete.");
    return response({ error: "Your wallet is verified, but the notification inbox is not set up yet. Please try again later." }, 503);
  }
  serverLogger.error("Notification request failed:", error);
  return response({ error: "Notifications are temporarily unavailable. Please retry." }, 500);
}

// Legacy owner hints can never override the verified wallet.
function ownerMismatch(request: NextRequest, address: string, bodyOwner?: unknown) {
  const owners = [request.headers.get("x-user-id"), request.nextUrl.searchParams.get("ownerId"), bodyOwner];
  return owners.some((owner) => owner != null && (typeof owner !== "string" || owner.toLowerCase() !== address));
}

export async function GET(request: NextRequest) {
  try {
    const { address } = await requireWalletAuth(request);
    if (ownerMismatch(request, address)) return response({ error: "Account does not match the verified wallet." }, 403);
    return response(await notificationInbox(address));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { address } = await requireWalletAuth(request);
    const body: unknown = await request.json();
    const bodyOwner = body && typeof body === "object" && "ownerId" in body ? body.ownerId : undefined;
    if (ownerMismatch(request, address, bodyOwner)) return response({ error: "Account does not match the verified wallet." }, 403);
    const input = actionInput.parse(body);
    if (input.action === "push-subscribe" || input.action === "push-test") {
      const limited = await rateLimiters.standard(request);
      if (limited) {
        limited.headers.set("Cache-Control", privateHeaders["Cache-Control"]);
        return limited;
      }
    }
    switch (input.action) {
      case "read": return response(await markNotificationRead(address, input.id));
      case "push-subscribe": return response(await subscribePush(address, input.subscription));
      case "push-unsubscribe": return response(await unsubscribePush(address, input.endpoint));
      case "push-status": return response(await pushDeviceStatus(address, input.endpoint));
      case "push-test": return response(await testPush(address, input.endpoint));
    }
  } catch (error) {
    return errorResponse(error);
  }
}
