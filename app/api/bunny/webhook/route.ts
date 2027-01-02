import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  bunnyStreamLibraryId,
  bunnyStreamReadOnlyApiKey,
} from "@/lib/video-provider/config";
import { isVideoAssetId } from "@/lib/video-provider/asset-id";
import {
  BUNNY_REST_VIDEO_STATUS,
  bunnyWebhookStatusLabel,
  getBunnyVideo,
  isBunnyWebhookPlayableStatus,
  resolveBunnyVideoThumbnailUrl,
} from "@/lib/video-provider/bunny/api";
import { createServiceClient } from "@/lib/sdk/supabase/service";
import { serverLogger } from "@/lib/utils/logger";

export const dynamic = "force-dynamic";

type BunnyWebhookPayload = {
  VideoLibraryId?: number | string;
  VideoGuid?: string;
  Status?: number;
  EventId?: string;
};

const HEX_SHA256_REGEX = /^[0-9a-f]{64}$/i;

function verifyBunnyStreamSignature(
  req: NextRequest,
  rawBytes: Buffer,
  readOnlyApiKey: string,
): boolean {
  const version = req.headers.get("x-bunnystream-signature-version")?.trim();
  const algorithm = req.headers
    .get("x-bunnystream-signature-algorithm")
    ?.trim()
    .toLowerCase();
  const signature = req.headers.get("x-bunnystream-signature")?.trim();

  if (version !== "v1" || algorithm !== "hmac-sha256") {
    return false;
  }
  if (!signature || !HEX_SHA256_REGEX.test(signature)) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", readOnlyApiKey)
    .update(rawBytes)
    .digest();
  const provided = Buffer.from(signature.toLowerCase(), "hex");
  if (expected.length !== provided.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, provided);
}

async function recordReceipt(
  supabase: ReturnType<typeof createServiceClient>,
  eventKey: string,
  videoGuid: string,
  status: number,
): Promise<boolean> {
  const { error } = await supabase.from("bunny_webhook_receipts").insert({
    event_key: eventKey,
    video_guid: videoGuid,
    status,
  });
  if (error) {
    // Postgres unique_violation means a concurrent retry recorded this event first.
    if (error.code === "23505") {
      return false;
    }
    serverLogger.error("[bunny webhook] Failed to record receipt", {
      eventKey,
      videoGuid,
      error: error.message,
    });
    throw new Error("Receipt persistence failed");
  }
  return true;
}

/**
 * Bunny Stream webhook handler.
 * Verifies the raw request body HMAC-SHA256 signature using the library's
 * Read-Only API Key, deduplicates deliveries via `bunny_webhook_receipts`,
 * ignores non-playable/out-of-order events, and on playable webhook codes
 * (3 Finished, 4 ResolutionFinished) fetches authoritative REST metadata to
 * backfill duration and empty thumbnail_url without overwriting existing values.
 */
export async function POST(req: NextRequest) {
  const readOnlyApiKey = bunnyStreamReadOnlyApiKey();
  if (!readOnlyApiKey) {
    serverLogger.error("[bunny webhook] BUNNY_STREAM_READ_ONLY_API_KEY is not configured");
    return NextResponse.json(
      { error: "Webhook verification is not configured" },
      { status: 503 },
    );
  }

  const rawBytes = Buffer.from(await req.arrayBuffer());
  if (!verifyBunnyStreamSignature(req, rawBytes, readOnlyApiKey)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: BunnyWebhookPayload;
  try {
    payload = JSON.parse(rawBytes.toString("utf8")) as BunnyWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const configuredLibraryId = bunnyStreamLibraryId();
  if (
    !configuredLibraryId ||
    payload.VideoLibraryId == null ||
    String(payload.VideoLibraryId) !== configuredLibraryId
  ) {
    return NextResponse.json({ error: "Invalid video library" }, { status: 403 });
  }

  const videoGuid = payload.VideoGuid?.trim();
  if (!videoGuid || !isVideoAssetId(videoGuid)) {
    return NextResponse.json({ error: "Invalid VideoGuid" }, { status: 400 });
  }

  if (typeof payload.Status !== "number" || !Number.isInteger(payload.Status)) {
    return NextResponse.json({ error: "Invalid Status" }, { status: 400 });
  }

  const eventKey =
    payload.EventId?.trim() ||
    crypto.createHash("sha256").update(rawBytes).digest("hex");

  try {
    const supabase = createServiceClient();
    const { data: existingReceipt, error: receiptError } = await supabase
      .from("bunny_webhook_receipts")
      .select("event_key")
      .eq("event_key", eventKey)
      .maybeSingle();

    if (receiptError) {
      serverLogger.error("[bunny webhook] Failed to check webhook receipt", {
        eventKey,
        videoGuid,
        error: receiptError.message,
      });
      return NextResponse.json({ error: "Database error" }, { status: 500 });
    }

    if (existingReceipt) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    if (!isBunnyWebhookPlayableStatus(payload.Status)) {
      await recordReceipt(supabase, eventKey, videoGuid, payload.Status);
      return NextResponse.json({
        received: true,
        status: bunnyWebhookStatusLabel(payload.Status),
      });
    }

    const video = await getBunnyVideo(videoGuid);
    if (!video) {
      serverLogger.warn("[bunny webhook] Video not found on Bunny Stream", {
        videoGuid,
        webhookStatus: payload.Status,
      });
      await recordReceipt(supabase, eventKey, videoGuid, payload.Status);
      return NextResponse.json({ received: true, found: false });
    }

    const { data: row, error: fetchError } = await supabase
      .from("video_assets")
      .select("id, duration, thumbnail_url")
      .eq("bunny_video_id", videoGuid)
      .maybeSingle();

    if (fetchError) {
      serverLogger.error("[bunny webhook] Failed to load video_assets row", {
        videoGuid,
        error: fetchError.message,
      });
      return NextResponse.json({ error: "Database error" }, { status: 500 });
    }

    if (!row) {
      await recordReceipt(supabase, eventKey, videoGuid, payload.Status);
      return NextResponse.json({ received: true, matched: false });
    }

    const updates: {
      duration?: number;
      thumbnail_url?: string;
      updated_at: string;
    } = {
      updated_at: new Date().toISOString(),
    };

    const existingDuration =
      typeof row.duration === "number" && Number.isFinite(row.duration)
        ? row.duration
        : 0;
    const authoritativeLength =
      typeof video.length === "number" &&
      Number.isFinite(video.length) &&
      video.length > 0
        ? Math.round(video.length)
        : 0;

    if (
      authoritativeLength > 0 &&
      (existingDuration <= 0 || video.status === BUNNY_REST_VIDEO_STATUS.FINISHED)
    ) {
      updates.duration = authoritativeLength;
    }

    const hasThumbnail = Boolean(
      typeof row.thumbnail_url === "string" && row.thumbnail_url.trim(),
    );
    if (!hasThumbnail) {
      // Always store the canonical unsigned Bunny URL; reads sign on demand.
      const thumbUrl = resolveBunnyVideoThumbnailUrl(video);
      if (thumbUrl) {
        updates.thumbnail_url = thumbUrl;
      }
    }

    const updated =
      updates.duration !== undefined || updates.thumbnail_url !== undefined;
    if (updated) {
      const { error: updateError } = await supabase
        .from("video_assets")
        .update(updates)
        .eq("id", row.id);

      if (updateError) {
        serverLogger.error("[bunny webhook] Failed to update video_assets row", {
          videoGuid,
          error: updateError.message,
        });
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }
    }

    await recordReceipt(supabase, eventKey, videoGuid, payload.Status);

    return NextResponse.json({
      received: true,
      matched: true,
      updated,
    });
  } catch (err) {
    serverLogger.error("[bunny webhook] Unexpected error", {
      videoGuid,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
