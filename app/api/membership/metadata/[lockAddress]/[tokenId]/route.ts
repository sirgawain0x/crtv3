import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { buildMembershipTokenMetadata } from "@/lib/access/membership-metadata";

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, s-maxage=3600",
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ lockAddress: string; tokenId: string }> },
) {
  const { lockAddress, tokenId } = await params;

  if (!isAddress(lockAddress)) {
    return NextResponse.json(
      { error: "Invalid lock address" },
      { status: 400 },
    );
  }

  if (!/^\d+$/.test(tokenId)) {
    return NextResponse.json(
      { error: "Invalid token ID" },
      { status: 400 },
    );
  }

  const metadata = buildMembershipTokenMetadata({ lockAddress, tokenId });
  return NextResponse.json(metadata, { status: 200, headers: CACHE_HEADERS });
}
