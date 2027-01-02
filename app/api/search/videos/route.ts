import { NextRequest, NextResponse } from "next/server";
import {
  platformApiOptionsResponse,
  requirePlatformApiAccess,
} from "@/lib/middleware/platformApiAccess";
import { PLATFORM_API_CORS_HEADERS } from "@/lib/middleware/x402Gate";
import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { supabaseService } from "@/lib/sdk/supabase/service";
import { serverLogger } from "@/lib/utils/logger";

import { sanitizeAutocompleteQuery } from "@/lib/search/sanitize-autocomplete-query";
import { getSiteOrigin } from "@/lib/utils/og-image";
import { isVideoAssetId } from "@/lib/video-provider/asset-id";
import { signBunnyAssetThumbnailIfNeeded } from "@/lib/video-provider/bunny/signing";

export const OPTIONS = platformApiOptionsResponse;

export async function GET(request: NextRequest) {
  const q = sanitizeAutocompleteQuery(
    request.nextUrl.searchParams.get("q") ?? ""
  );
  const limit = Math.min(
    parseInt(request.nextUrl.searchParams.get("limit") || "8", 10) || 8,
    20
  );

  if (q.length < 2) {
    return NextResponse.json(
      { error: "Query parameter 'q' must be at least 2 characters", results: [] },
      { status: 400, headers: PLATFORM_API_CORS_HEADERS }
    );
  }

  if (!supabaseService) {
    return NextResponse.json(
      { error: "Search service unavailable" },
      { status: 503, headers: PLATFORM_API_CORS_HEADERS }
    );
  }

  const access = await requirePlatformApiAccess(request, {
    resource: "search.videos",
    deferSettlement: true,
  });
  if (!access.allowed) return access.response;

  const { data, error } = await supabaseService.rpc("autocomplete_video_assets", {
    search_query: q,
    result_limit: limit,
  });

  if (error) {
    serverLogger.error("[search.videos] query failed", { error: error.message });
    return NextResponse.json(
      { error: "Search failed" },
      { status: 500, headers: PLATFORM_API_CORS_HEADERS }
    );
  }

  const rows = (data ?? []) as Array<{
    id: number;
    title: string | null;
    thumbnail_url: string | null;
  }>;

  const assetMap = new Map<
    number,
    {
      asset_id: string | null;
      playback_id: string | null;
      provider: string | null;
      bunny_video_id: string | null;
    }
  >();
  if (rows.length > 0) {
    const ids = rows.map((row) => row.id);
    const { data: assetRows, error: assetError } = await supabaseService
      .from("video_assets")
      .select("id, asset_id, playback_id, provider, bunny_video_id")
      .in("id", ids);

    if (assetError) {
      serverLogger.error("[search.videos] asset lookup failed", {
        error: assetError.message,
      });
      return NextResponse.json(
        { error: "Search failed" },
        { status: 500, headers: PLATFORM_API_CORS_HEADERS }
      );
    }

    for (const assetRow of (assetRows ?? []) as Array<{
      id: number;
      asset_id: string | null;
      playback_id: string | null;
      provider: string | null;
      bunny_video_id: string | null;
    }>) {
      assetMap.set(assetRow.id, {
        asset_id: assetRow.asset_id ?? null,
        playback_id: assetRow.playback_id ?? null,
        provider: assetRow.provider ?? null,
        bunny_video_id: assetRow.bunny_video_id ?? null,
      });
    }
  }

  const siteOrigin = getSiteOrigin().replace(/\/+$/, "");
  const results = rows.flatMap((row) => {
    const meta = assetMap.get(row.id);
    const assetId =
      meta?.asset_id && isVideoAssetId(meta.asset_id) ? meta.asset_id : null;
    const playbackId =
      meta?.playback_id && isVideoAssetId(meta.playback_id)
        ? meta.playback_id
        : null;

    let href: string | null = null;
    if (assetId) {
      href = `/discover/${encodeURIComponent(assetId)}`;
    } else if (playbackId) {
      href = `/watch/${encodeURIComponent(playbackId)}`;
    }
    if (!href) return [];

    return [
      {
        id: String(row.id),
        ...(assetId ? { assetId } : {}),
        ...(playbackId ? { playbackId } : {}),
        title: row.title ?? "Untitled",
        thumbnailUrl: row.thumbnail_url
          ? signBunnyAssetThumbnailIfNeeded(row.thumbnail_url, {
              expectedVideoId:
                meta?.provider === "bunny" ? meta.bunny_video_id : null,
            }) ?? undefined
          : undefined,
        href,
        url: `${siteOrigin}${href}`,
      },
    ];
  });

  if (access.settlePayment) {
    const settled = await access.settlePayment();
    if (!settled.ok) return settled.response;
    return withPlatformApiPaymentHeaders(NextResponse.json({ results }), {
      paymentResponse: settled.paymentResponse,
    });
  }

  return withPlatformApiPaymentHeaders(
    NextResponse.json({ results }),
    access
  );
}
