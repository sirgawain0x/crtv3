import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingleMock = vi.fn();
const requireWalletAuthMock = vi.fn();
const checkMeTokenAccessMock = vi.fn();
const resolveVerifiedViewerAddressesMock = vi.fn();

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          or: () => ({
            maybeSingle: maybeSingleMock,
          }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/auth/require-wallet", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/require-wallet")>(
    "@/lib/auth/require-wallet",
  );
  return {
    ...actual,
    requireWalletAuth: (...args: unknown[]) => requireWalletAuthMock(...args),
  };
});

vi.mock("@/lib/utils/metoken-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/utils/metoken-access")>(
    "@/lib/utils/metoken-access",
  );
  return {
    ...actual,
    checkMeTokenAccess: (...args: unknown[]) => checkMeTokenAccessMock(...args),
  };
});

vi.mock("@/lib/utils/linked-identity", () => ({
  resolveVerifiedViewerAddresses: (...args: unknown[]) =>
    resolveVerifiedViewerAddressesMock(...args),
}));

import { WalletAuthError } from "@/lib/auth/require-wallet";
import { resolveAuthorizedBunnyPlayback } from "./playback";

describe("resolveAuthorizedBunnyPlayback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BUNNY_STREAM_LIBRARY_ID", "999");
    vi.stubEnv("BUNNY_STREAM_API_KEY", "secret");
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "tok-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns null when playbackId is not a Bunny VOD row", async () => {
    maybeSingleMock.mockResolvedValueOnce({ data: null, error: null });
    const res = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "some-frameworks-id",
    );
    expect(res).toBeNull();
  });

  it("returns signed HLS playlist with private no-store for published public video", async () => {
    maybeSingleMock.mockResolvedValueOnce({
      data: {
        id: 1,
        asset_id: "asset-1",
        playback_id: "bunny-guid-1",
        bunny_video_id: "bunny-guid-1",
        creator_id: "0xabc",
        status: "published",
        requires_metoken: false,
        metoken_price: null,
        provider: "bunny",
      },
      error: null,
    });

    const res = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "bunny-guid-1",
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("Cache-Control")).toBe("private, no-store");
    const json = await res?.json();
    expect(json.type).toBe("vod");
    expect(json.meta.source[0].url).toContain("https://vz-demo.b-cdn.net/bcdn_token=HS256-");
    expect(json.meta.source[0].url).toContain("/bunny-guid-1/playlist.m3u8");
  });

  it("requires creator wallet for draft video", async () => {
    maybeSingleMock.mockResolvedValueOnce({
      data: {
        id: 2,
        asset_id: "asset-2",
        playback_id: "bunny-guid-2",
        bunny_video_id: "bunny-guid-2",
        creator_id: "0xcreator",
        status: "draft",
        requires_metoken: false,
        metoken_price: null,
        provider: "bunny",
      },
      error: null,
    });
    requireWalletAuthMock.mockRejectedValueOnce(
      new WalletAuthError("Missing wallet auth headers"),
    );

    const res = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "bunny-guid-2",
    );
    expect(res?.status).toBe(403);
    const body = await res?.json();
    expect(body.code).toBe("METOKEN_REQUIRED");
  });

  it("enforces MeToken gate on published gated video", async () => {
    const gatedRow = {
      id: 3,
      asset_id: "asset-3",
      playback_id: "bunny-guid-3",
      bunny_video_id: "bunny-guid-3",
      creator_id: "0xcreator",
      status: "published",
      requires_metoken: true,
      metoken_price: 5,
      provider: "bunny",
    };

    maybeSingleMock.mockResolvedValueOnce({ data: gatedRow, error: null });
    requireWalletAuthMock.mockResolvedValueOnce({ address: "0xviewer" });
    resolveVerifiedViewerAddressesMock.mockResolvedValueOnce(["0xviewer"]);
    checkMeTokenAccessMock.mockResolvedValueOnce({
      allowed: false,
      reason: "insufficient_balance",
      meTokenAddress: "0xtoken",
      symbol: "TEST",
      requiredFormatted: "5",
      balanceFormatted: "1",
    });

    const denied = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "bunny-guid-3",
    );
    expect(denied?.status).toBe(403);

    maybeSingleMock.mockResolvedValueOnce({ data: gatedRow, error: null });
    requireWalletAuthMock.mockResolvedValueOnce({ address: "0xviewer" });
    resolveVerifiedViewerAddressesMock.mockResolvedValueOnce(["0xviewer"]);
    checkMeTokenAccessMock.mockResolvedValueOnce({ allowed: true });

    const allowed = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "bunny-guid-3",
    );
    expect(allowed?.status).toBe(200);
  });

  it("fails closed with 503 on gated or draft videos when BUNNY_STREAM_TOKEN_KEY is unset", async () => {
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "");

    maybeSingleMock.mockResolvedValueOnce({
      data: {
        id: 4,
        asset_id: "asset-4",
        playback_id: "legacy-pb-id",
        bunny_video_id: "bunny-guid-4",
        creator_id: "0xcreator",
        status: "published",
        requires_metoken: true,
        metoken_price: 5,
        provider: "bunny",
      },
      error: null,
    });
    requireWalletAuthMock.mockResolvedValueOnce({ address: "0xviewer" });
    resolveVerifiedViewerAddressesMock.mockResolvedValueOnce(["0xviewer"]);
    checkMeTokenAccessMock.mockResolvedValueOnce({ allowed: true });

    const res = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "legacy-pb-id",
    );
    expect(res?.status).toBe(503);
    expect(res?.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res?.json()).toMatchObject({ code: "BUNNY_SIGNING_NOT_CONFIGURED" });
  });

  it("looks up by preserved legacy playback_id and signs the bunny_video_id playlist", async () => {
    maybeSingleMock.mockResolvedValueOnce({
      data: {
        id: 5,
        asset_id: "asset-5",
        playback_id: "legacy-fw-pb-123",
        bunny_video_id: "bunny-guid-5",
        creator_id: "0xcreator",
        status: "published",
        requires_metoken: false,
        metoken_price: null,
        provider: "bunny",
      },
      error: null,
    });

    const res = await resolveAuthorizedBunnyPlayback(
      new NextRequest("https://tv.creativeplatform.xyz/api/internal/playback-info"),
      "legacy-fw-pb-123",
    );
    expect(res?.status).toBe(200);
    const json = await res?.json();
    expect(json.meta.source[0].url).toContain("token_path=%2Fbunny-guid-5%2F");
    expect(json.meta.source[0].url).toContain("/bunny-guid-5/playlist.m3u8");
  });
});
