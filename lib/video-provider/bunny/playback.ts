import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/sdk/supabase/service";
import { requireWalletAuth, WalletAuthError } from "@/lib/auth/require-wallet";
import {
  checkMeTokenAccess,
  isMeTokenGateActive,
} from "@/lib/utils/metoken-access";
import { resolveVerifiedViewerAddresses } from "@/lib/utils/linked-identity";
import { isVideoAssetId } from "../asset-id";
import { bunnyStreamTokenKey } from "../config";
import { buildBunnyPlaylistUrl } from "./signing";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export type BunnyVideoAccessRow = {
  id: number;
  asset_id: string;
  playback_id: string | null;
  bunny_video_id: string | null;
  creator_id: string | null;
  status: string | null;
  requires_metoken: boolean | null;
  metoken_price: number | null;
  provider: string | null;
};

export async function findBunnyVideoAsset(
  playbackId: string,
): Promise<BunnyVideoAccessRow | null> {
  if (!isVideoAssetId(playbackId)) return null;
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("video_assets")
    .select(
      "id, asset_id, playback_id, bunny_video_id, creator_id, status, requires_metoken, metoken_price, provider",
    )
    .eq("provider", "bunny")
    .or(`playback_id.eq.${playbackId},bunny_video_id.eq.${playbackId},asset_id.eq.${playbackId}`)
    .maybeSingle();

  if (error) {
    throw new Error("Bunny playback lookup unavailable");
  }
  return (data as BunnyVideoAccessRow | null) ?? null;
}

/**
 * Authorize and build a signed Bunny Stream HLS playback-info response.
 * Returns null when playbackId does not belong to a Bunny VOD row so callers
 * can fall through to FrameWorks/Livepeer (e.g. live streams or unmigrated VODs).
 */
export async function resolveAuthorizedBunnyPlayback(
  req: NextRequest,
  playbackId: string,
  companionAddress?: string,
): Promise<NextResponse | null> {
  const row = await findBunnyVideoAsset(playbackId);
  if (!row) return null;

  if (row.status === "draft") {
    try {
      const viewer = await requireWalletAuth(req);
      if (viewer.address.toLowerCase() !== row.creator_id?.toLowerCase()) {
        return NextResponse.json(
          { error: "Playback not found", code: "PLAYBACK_NOT_FOUND" },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
    } catch (err) {
      if (!(err instanceof WalletAuthError)) throw err;
      return NextResponse.json(
        {
          code: "METOKEN_REQUIRED",
          connectWallet: true,
          signingRequired: true,
          message: "Verify the creator wallet to preview this upload",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  } else if (!row.status || !["published", "minted"].includes(row.status)) {
    return NextResponse.json(
      { error: "Playback not found", code: "PLAYBACK_NOT_FOUND" },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  } else if (isMeTokenGateActive(row.requires_metoken, row.metoken_price)) {
    const requiredAmount =
      row.metoken_price === undefined ? null : row.metoken_price;
    if (!row.creator_id) {
      return NextResponse.json(
        { message: "Stream creator not found" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    let verifiedViewerAddress: string;
    try {
      const verified = await requireWalletAuth(req);
      verifiedViewerAddress = verified.address;
    } catch (err) {
      if (err instanceof WalletAuthError) {
        const missingHeaders = err.message.includes("Missing wallet auth headers");
        const signingRejected =
          !missingHeaders &&
          (err.message.includes("Invalid wallet signature") ||
            err.message.includes("too old"));
        return NextResponse.json(
          {
            code: "METOKEN_REQUIRED",
            connectWallet: missingHeaders,
            signingRequired: signingRejected,
            creatorAddress: row.creator_id,
            required: requiredAmount == null ? null : String(requiredAmount),
            message: missingHeaders
              ? "Connect your wallet to verify MeToken balance"
              : err.message,
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      throw err;
    }

    const viewerAddresses = await resolveVerifiedViewerAddresses(
      verifiedViewerAddress,
      companionAddress,
    );
    const access = await checkMeTokenAccess({
      viewerAddresses,
      creatorAddress: row.creator_id,
      requiredAmount,
    });

    if (!access.allowed) {
      return NextResponse.json(
        {
          code: "METOKEN_REQUIRED",
          connectWallet: access.reason === "no_viewer_address",
          meTokenAddress: access.meTokenAddress,
          symbol: access.symbol,
          required: access.requiredFormatted,
          balance: access.balanceFormatted,
          creatorAddress: row.creator_id,
          message:
            access.reason === "no_viewer_address"
              ? "Connect your wallet to verify MeToken balance"
              : "Insufficient MeToken balance to watch this stream",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  }

  const bunnyGuid = row.bunny_video_id?.trim() || row.playback_id?.trim();
  if (!bunnyGuid || !isVideoAssetId(bunnyGuid)) {
    return NextResponse.json(
      { error: "Playback not found", code: "PLAYBACK_NOT_FOUND" },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const isGatedOrDraft =
    row.status === "draft" ||
    isMeTokenGateActive(row.requires_metoken, row.metoken_price);

  if (isGatedOrDraft && !bunnyStreamTokenKey()) {
    return NextResponse.json(
      {
        error: "Signed playback is not configured",
        code: "BUNNY_SIGNING_NOT_CONFIGURED",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const playlistUrl = buildBunnyPlaylistUrl(bunnyGuid, {
    expiresInSeconds: 3600,
    requireSigned: isGatedOrDraft,
  });

  return NextResponse.json(
    {
      type: "vod",
      meta: {
        source: [
          {
            hrn: "HLS (TS)",
            type: "html5/application/vnd.apple.mpegurl",
            url: playlistUrl,
          },
        ],
      },
    },
    { headers: NO_STORE_HEADERS },
  );
}
