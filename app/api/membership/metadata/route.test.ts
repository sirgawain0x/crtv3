import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as getCollectionMetadata } from "./[lockAddress]/route";
import { GET as getTokenMetadata } from "./[lockAddress]/[tokenId]/route";

const NEW_CREATOR = "0x2000000000000000000000000000000000000002";
const NEW_PRO = "0x3000000000000000000000000000000000000003";
const NEW_BRAND = "0x4000000000000000000000000000000000000004";
const UNKNOWN_LOCK = "0x5000000000000000000000000000000000000005";

describe("GET /api/membership/metadata", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns tier-specific ERC-721 metadata for all 3 configured locks without Unlock Labs URLs", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS", NEW_CREATOR);
    vi.stubEnv("NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS", NEW_PRO);
    vi.stubEnv("NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS", NEW_BRAND);

    const cases = [
      { lock: NEW_CREATOR, expectedTier: "Creative Creator Pass", price: "10" },
      { lock: NEW_PRO, expectedTier: "Creative Professional Pass", price: "100" },
      { lock: NEW_BRAND, expectedTier: "Creative Brand Pass", price: "1000" },
    ];

    for (const c of cases) {
      const res = await getTokenMetadata(
        new NextRequest(`https://tv.creativeplatform.xyz/api/membership/metadata/${c.lock}/42`),
        { params: Promise.resolve({ lockAddress: c.lock, tokenId: "42" }) },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("public");
      const body = await res.json();
      expect(body.name).toBe(`${c.expectedTier} #42`);
      expect(body.image).toBe("https://tv.creativeplatform.xyz/images/Creative_TV_Logo.png");
      expect(body.external_url).toBe("https://tv.creativeplatform.xyz/memberships");
      expect(body.attributes).toEqual(
        expect.arrayContaining([
          { trait_type: "Tier", value: c.expectedTier },
          { trait_type: "Price (USD)", value: c.price },
          { trait_type: "Chain ID", value: 8453 },
          { trait_type: "Token ID", value: "42" },
        ]),
      );
      expect(JSON.stringify(body)).not.toContain("unlock-protocol.com");
    }
  });

  it("handles omitted tokenId and tokenId=0 as collection-level metadata", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS", NEW_CREATOR);

    const collectionRes = await getCollectionMetadata(
      new NextRequest(`https://tv.creativeplatform.xyz/api/membership/metadata/${NEW_CREATOR}`),
      { params: Promise.resolve({ lockAddress: NEW_CREATOR }) },
    );
    expect(collectionRes.status).toBe(200);
    const collectionBody = await collectionRes.json();
    expect(collectionBody.name).toBe("Creative Creator Pass");

    const zeroRes = await getTokenMetadata(
      new NextRequest(`https://tv.creativeplatform.xyz/api/membership/metadata/${NEW_CREATOR}/0`),
      { params: Promise.resolve({ lockAddress: NEW_CREATOR, tokenId: "0" }) },
    );
    expect(zeroRes.status).toBe(200);
    const zeroBody = await zeroRes.json();
    expect(zeroBody.name).toBe("Creative Creator Pass");
  });

  it("returns generic Creative Membership Pass metadata for unknown valid lock addresses", async () => {
    const res = await getTokenMetadata(
      new NextRequest(`https://tv.creativeplatform.xyz/api/membership/metadata/${UNKNOWN_LOCK}/7`),
      { params: Promise.resolve({ lockAddress: UNKNOWN_LOCK, tokenId: "7" }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("Creative Membership Pass #7");
    expect(body.image).toBe("https://tv.creativeplatform.xyz/images/Creative_TV_Logo.png");
  });

  it("returns 400 for invalid lock addresses or non-numeric token IDs", async () => {
    const badLockRes = await getCollectionMetadata(
      new NextRequest("https://tv.creativeplatform.xyz/api/membership/metadata/not-an-address"),
      { params: Promise.resolve({ lockAddress: "not-an-address" }) },
    );
    expect(badLockRes.status).toBe(400);

    const badTokenRes = await getTokenMetadata(
      new NextRequest(`https://tv.creativeplatform.xyz/api/membership/metadata/${NEW_CREATOR}/abc`),
      { params: Promise.resolve({ lockAddress: NEW_CREATOR, tokenId: "abc" }) },
    );
    expect(badTokenRes.status).toBe(400);
  });
});
