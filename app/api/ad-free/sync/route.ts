import { NextResponse } from "next/server";
import { getPrivyClient } from "@/lib/sdk/privy/client";
import {
  buildAdFreeSetCookieHeader,
  hasActiveCreativePass,
} from "@/lib/adsense/ad-free";

export const dynamic = "force-dynamic";

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token || null;
}

export async function POST(request: Request) {
  const token = extractBearerToken(request);
  if (!token) {
    return NextResponse.json(
      { error: "Missing authorization token" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const addresses = new Set<string>();
  try {
    const privy = getPrivyClient();
    const claims = await privy.utils().auth().verifyAccessToken(token);
    const user = await privy.users()._get(claims.user_id);

    for (const account of user.linked_accounts ?? []) {
      const rec = account as { type?: unknown; address?: unknown };
      if (
        (rec.type === "wallet" || rec.type === "smart_wallet") &&
        typeof rec.address === "string" &&
        EVM_ADDRESS_RE.test(rec.address)
      ) {
        addresses.add(rec.address.toLowerCase());
      }
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid authorization token" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const body = (await request.json().catch(() => null)) as {
    smartAccountAddress?: unknown;
  } | null;
  if (
    typeof body?.smartAccountAddress === "string" &&
    EVM_ADDRESS_RE.test(body.smartAccountAddress.trim())
  ) {
    addresses.add(body.smartAccountAddress.trim().toLowerCase());
  }

  const result = await hasActiveCreativePass(Array.from(addresses));
  return NextResponse.json(result, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Set-Cookie": buildAdFreeSetCookieHeader(request, result.adFree),
    },
  });
}

export async function DELETE(request: Request) {
  return NextResponse.json(
    { adFree: false, tier: null },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": buildAdFreeSetCookieHeader(request, false),
      },
    }
  );
}
