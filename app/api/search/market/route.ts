import { NextRequest, NextResponse } from "next/server";
import {
  platformApiOptionsResponse,
  requirePlatformApiAccess,
} from "@/lib/middleware/platformApiAccess";
import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { meTokenSupabaseService } from "@/lib/sdk/supabase/metokens";

import { sanitizeAutocompleteQuery } from "@/lib/search/sanitize-autocomplete-query";

export const OPTIONS = platformApiOptionsResponse;

export async function GET(request: NextRequest) {
  const access = await requirePlatformApiAccess(request, {
    resource: "search.market",
  });
  if (!access.allowed) return access.response;

  const q = sanitizeAutocompleteQuery(
    request.nextUrl.searchParams.get("q") ?? ""
  );
  const limit = Math.min(
    parseInt(request.nextUrl.searchParams.get("limit") || "8", 10) || 8,
    20
  );

  if (q.length < 2) {
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ results: [] }),
      access
    );
  }

  try {
    const tokens = await meTokenSupabaseService.searchMeTokens(q, limit);
    const results = tokens.map((t) => ({
      address: t.address,
      name: t.name ?? t.symbol ?? "Token",
      symbol: t.symbol ?? "",
      type: "metoken" as const,
      href: `/market?search=${encodeURIComponent(t.symbol ?? t.name ?? "")}`,
    }));
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ results }),
      access
    );
  } catch (e) {
    return withPlatformApiPaymentHeaders(
      NextResponse.json(
        { error: e instanceof Error ? e.message : "Search failed" },
        { status: 500 }
      ),
      access
    );
  }
}
