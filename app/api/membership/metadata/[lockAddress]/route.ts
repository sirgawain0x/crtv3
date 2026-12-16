import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { buildMembershipTokenMetadata } from "@/lib/access/membership-metadata";

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, s-maxage=3600",
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ lockAddress: string }> },
) {
  const { lockAddress } = await params;

  if (!isAddress(lockAddress)) {
    return NextResponse.json(
      { error: "Invalid lock address" },
      { status: 400 },
    );
  }

  const metadata = buildMembershipTokenMetadata({ lockAddress });
  return NextResponse.json(metadata, { status: 200, headers: CACHE_HEADERS });
}
