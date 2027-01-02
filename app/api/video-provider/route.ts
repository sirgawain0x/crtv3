import { NextResponse } from "next/server";
import {
  resolveVideoProviderId,
  resolveVodProviderId,
} from "@/lib/video-provider/config";

/**
 * Public, cacheable video-provider flag for client components (e.g. the
 * Discover grid) that cannot read server env. The provider is observable
 * page behavior, so this carries no auth gate.
 */
export async function GET() {
  return NextResponse.json(
    {
      provider: resolveVideoProviderId(),
      vodProvider: resolveVodProviderId(),
    },
    {
      headers: {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
      },
    },
  );
}
