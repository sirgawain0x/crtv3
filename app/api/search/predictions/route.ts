import { NextRequest, NextResponse } from "next/server";
import {
  platformApiOptionsResponse,
  requirePlatformApiAccess,
} from "@/lib/middleware/platformApiAccess";
import { PLATFORM_API_CORS_HEADERS } from "@/lib/middleware/x402Gate";
import { withPlatformApiPaymentHeaders } from "@/lib/payments/payment-response";
import { supabaseService } from "@/lib/sdk/supabase/service";

import { sanitizeAutocompleteQuery } from "@/lib/search/sanitize-autocomplete-query";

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
    resource: "search.predictions",
  });
  if (!access.allowed) return access.response;

  const { data, error } = await supabaseService.rpc(
    "autocomplete_prediction_creations",
    {
      search_query: q,
      result_limit: limit,
    }
  );

  if (error) {
    return withPlatformApiPaymentHeaders(
      NextResponse.json({ error: error.message }, { status: 500 }),
      access
    );
  }

  const results = (data ?? [])
    .filter((row: { question_id: string | null }) => row.question_id)
    .map(
      (row: {
        question_id: string;
        title: string | null;
        category: string | null;
      }) => ({
        questionId: row.question_id,
        title: row.title ?? "Prediction",
        category: row.category ?? undefined,
        href: `/predict/${row.question_id}`,
      })
    );

  return withPlatformApiPaymentHeaders(
    NextResponse.json({ results }),
    access
  );
}
