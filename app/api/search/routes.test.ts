import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockCheckBotId,
  mockRpc,
  mockVideoAssetIn,
  mockSearchMeTokens,
  mockVerifyX402PaymentFromRequest,
  mockVerifyX402AuthorizationFromRequest,
  mockSettleX402,
  mockServerLoggerError,
  mockSupabaseState,
} = vi.hoisted(() => ({
  mockCheckBotId: vi.fn(),
  mockRpc: vi.fn(),
  mockVideoAssetIn: vi.fn(),
  mockSearchMeTokens: vi.fn(),
  mockVerifyX402PaymentFromRequest: vi.fn(),
  mockVerifyX402AuthorizationFromRequest: vi.fn(),
  mockSettleX402: vi.fn(),
  mockServerLoggerError: vi.fn(),
  mockSupabaseState: { available: true },
}));

vi.mock("botid/server", () => ({
  checkBotId: (...args: unknown[]) => mockCheckBotId(...args),
}));

vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: {
    apiKey: vi.fn(async () => null),
    generous: vi.fn(async () => null),
    playbackInfo: vi.fn(async () => null),
  },
}));

vi.mock("@/lib/middleware/x402Gate", () => ({
  PLATFORM_API_CORS_HEADERS: {
    "Access-Control-Allow-Origin": "*",
  },
  buildX402PaymentRequiredResponse: vi.fn(() =>
    Response.json(
      { error: "Payment Required", accepts: [{ payTo: "0xrecipient" }] },
      { status: 402 },
    ),
  ),
  getX402PriceForResource: vi.fn(() => "10000"),
  getX402Recipient: vi.fn(() => "0xrecipient"),
  verifyX402PaymentFromRequest: (...args: unknown[]) =>
    mockVerifyX402PaymentFromRequest(...args),
  verifyX402AuthorizationFromRequest: (...args: unknown[]) =>
    mockVerifyX402AuthorizationFromRequest(...args),
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: (...args: unknown[]) => mockServerLoggerError(...args),
  },
}));

vi.mock("@/lib/sdk/supabase/service", () => ({
  get supabaseService() {
    return mockSupabaseState.available
      ? {
          rpc: (...args: unknown[]) => mockRpc(...args),
          from: () => ({
            select: () => ({
              in: (...args: unknown[]) => mockVideoAssetIn(...args),
            }),
          }),
        }
      : null;
  },
}));

vi.mock("@/lib/sdk/supabase/metokens", () => ({
  meTokenSupabaseService: {
    searchMeTokens: (...args: unknown[]) => mockSearchMeTokens(...args),
  },
}));

import {
  GET as getVideos,
  OPTIONS as optionsVideos,
} from "./videos/route";
import {
  GET as getMarket,
  OPTIONS as optionsMarket,
} from "./market/route";
import {
  GET as getPredictions,
  OPTIONS as optionsPredictions,
} from "./predictions/route";

const SEARCH_ROUTES = [
  { name: "videos", path: "/api/search/videos", get: getVideos, options: optionsVideos },
  { name: "market", path: "/api/search/market", get: getMarket, options: optionsMarket },
  {
    name: "predictions",
    path: "/api/search/predictions",
    get: getPredictions,
    options: optionsPredictions,
  },
] as const;

describe("search autocomplete routes platform API access", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.PLATFORM_API_ACCESS_ENABLED = "true";
    process.env.CREATIVE_PLATFORM_INTERNAL_API_KEYS = "hermes:test_secret";
    process.env.X402_API_RECIPIENT = "0x31ee83aef931a1af321c505053040e98545a5614";
    mockSupabaseState.available = true;

    mockCheckBotId.mockResolvedValue({
      isHuman: true,
      isBot: false,
      isVerifiedBot: false,
      bypassed: false,
    });
    mockVerifyX402PaymentFromRequest.mockResolvedValue({
      ok: false,
      error: "Missing payment proof",
    });
    mockVerifyX402AuthorizationFromRequest.mockResolvedValue({
      ok: false,
      error: "Missing payment proof",
    });
    mockSettleX402.mockResolvedValue({
      ok: true,
      paymentResponse: "settled_receipt_b64",
    });
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === "autocomplete_video_assets") {
        return {
          data: [{ id: 42, title: "Creative Clip", thumbnail_url: "https://example.com/thumb.png" }],
          error: null,
        };
      }
      if (fn === "autocomplete_prediction_creations") {
        return {
          data: [{ question_id: "0xq1", title: "Will CRTV ship?", category: "crypto" }],
          error: null,
        };
      }
      return { data: [], error: null };
    });
    mockVideoAssetIn.mockResolvedValue({
      data: [{ id: 42, asset_id: "asset-uuid-42", playback_id: "pb-42" }],
      error: null,
    });
    mockSearchMeTokens.mockResolvedValue([
      { address: "0xtoken", name: "Creative Coin", symbol: "CRTV" },
    ]);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it.each(SEARCH_ROUTES)(
    "allows internal Bearer key on $name without calling BotID and marks response non-cacheable",
    async ({ path, get }) => {
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { Authorization: "Bearer test_secret" },
      });
      const res = await get(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(mockCheckBotId).not.toHaveBeenCalled();

      const body = await res.json();
      expect(Array.isArray(body.results)).toBe(true);
      expect(body.results).toHaveLength(1);
    },
  );

  it.each(SEARCH_ROUTES)(
    "denies unauthenticated non-browser caller on $name with 402",
    async ({ path, get }) => {
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`);
      const res = await get(req);
      expect(res.status).toBe(402);
      expect(mockCheckBotId).not.toHaveBeenCalled();
    },
  );

  it.each(SEARCH_ROUTES)(
    "preserves verified same-origin browser access on $name",
    async ({ path, get }) => {
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { "Sec-Fetch-Site": "same-origin" },
      });
      const res = await get(req);
      expect(res.status).toBe(200);
      expect(mockCheckBotId).toHaveBeenCalledWith({
        advancedOptions: { checkLevel: "basic" },
      });
    },
  );

  it.each(SEARCH_ROUTES)(
    "rejects short or missing query on $name with 400 before BotID or x402 verification/settlement",
    async ({ path, get }) => {
      for (const suffix of ["", "?q=a"]) {
        const req = new NextRequest(`https://tv.creativeplatform.xyz${path}${suffix}`, {
          headers: { "PAYMENT-SIGNATURE": "fake_sig" },
        });
        const res = await get(req);
        expect(res.status).toBe(400);
        expect(mockVerifyX402AuthorizationFromRequest).not.toHaveBeenCalled();
        expect(mockVerifyX402PaymentFromRequest).not.toHaveBeenCalled();
        expect(mockSettleX402).not.toHaveBeenCalled();
        expect(mockCheckBotId).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    { name: "videos", path: "/api/search/videos", get: getVideos },
    { name: "predictions", path: "/api/search/predictions", get: getPredictions },
  ])(
    "returns 503 on $name when supabaseService is unavailable before BotID or x402 verification/settlement",
    async ({ path, get }) => {
      mockSupabaseState.available = false;
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { "PAYMENT-SIGNATURE": "fake_sig" },
      });
      const res = await get(req);
      expect(res.status).toBe(503);
      expect(mockVerifyX402AuthorizationFromRequest).not.toHaveBeenCalled();
      expect(mockVerifyX402PaymentFromRequest).not.toHaveBeenCalled();
      expect(mockSettleX402).not.toHaveBeenCalled();
      expect(mockCheckBotId).not.toHaveBeenCalled();
    },
  );

  it.each(SEARCH_ROUTES)(
    "settles x402 payment after successful query on $name and attaches PAYMENT-RESPONSE",
    async ({ path, get }) => {
      mockVerifyX402AuthorizationFromRequest.mockResolvedValueOnce({
        ok: true,
        settle: mockSettleX402,
      });
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { "PAYMENT-SIGNATURE": "valid_sig" },
      });
      const res = await get(req);
      expect(res.status).toBe(200);
      expect(mockSettleX402).toHaveBeenCalledOnce();
      expect(res.headers.get("PAYMENT-RESPONSE")).toBe("settled_receipt_b64");
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    },
  );

  it.each(SEARCH_ROUTES)(
    "does NOT settle x402 payment and returns generic 500 error when DB fails on $name",
    async ({ name, path, get }) => {
      mockVerifyX402AuthorizationFromRequest.mockResolvedValueOnce({
        ok: true,
        settle: mockSettleX402,
      });
      if (name === "market") {
        mockSearchMeTokens.mockRejectedValueOnce(new Error("secret internal postgres error"));
      } else {
        mockRpc.mockResolvedValueOnce({
          data: null,
          error: { message: "secret internal supabase relation error" },
        });
      }
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { "PAYMENT-SIGNATURE": "valid_sig" },
      });
      const res = await get(req);
      expect(res.status).toBe(500);
      expect(mockSettleX402).not.toHaveBeenCalled();
      expect(mockServerLoggerError).toHaveBeenCalledOnce();
      const body = await res.json();
      expect(body).toEqual({ error: "Search failed" });
    },
  );

  it.each(SEARCH_ROUTES)(
    "returns 402 without results when deferred x402 settlement fails on $name",
    async ({ path, get }) => {
      mockSettleX402.mockResolvedValueOnce({
        ok: false,
        error: "Payment settlement not confirmed",
      });
      mockVerifyX402AuthorizationFromRequest.mockResolvedValueOnce({
        ok: true,
        settle: mockSettleX402,
      });
      const req = new NextRequest(`https://tv.creativeplatform.xyz${path}?q=creative`, {
        headers: { "PAYMENT-SIGNATURE": "valid_sig" },
      });
      const res = await get(req);
      expect(res.status).toBe(402);
      const body = await res.json();
      expect(body.results).toBeUndefined();
    },
  );

  it.each(SEARCH_ROUTES)(
    "handles OPTIONS preflight on $name",
    async ({ options }) => {
      const res = options();
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    },
  );

  it("returns canonical assetId / playbackId / absolute playback url instead of numeric row id", async () => {
    const req = new NextRequest("https://tv.creativeplatform.xyz/api/search/videos?q=creative", {
      headers: { Authorization: "Bearer test_secret" },
    });
    const res = await getVideos(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toEqual([
      {
        id: "42",
        assetId: "asset-uuid-42",
        playbackId: "pb-42",
        title: "Creative Clip",
        thumbnailUrl: "https://example.com/thumb.png",
        href: "/discover/asset-uuid-42",
        url: "https://tv.creativeplatform.xyz/discover/asset-uuid-42",
      },
    ]);
  });

  it("falls back to /watch/<playbackId> when asset_id is null and drops unplayable rows", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        { id: 101, title: "Playback Only", thumbnail_url: null },
        { id: 102, title: "Broken Row", thumbnail_url: null },
      ],
      error: null,
    });
    mockVideoAssetIn.mockResolvedValueOnce({
      data: [
        { id: 101, asset_id: null, playback_id: "pb-101" },
        { id: 102, asset_id: null, playback_id: null },
      ],
      error: null,
    });

    const req = new NextRequest("https://tv.creativeplatform.xyz/api/search/videos?q=play", {
      headers: { Authorization: "Bearer test_secret" },
    });
    const res = await getVideos(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toEqual([
      {
        id: "101",
        playbackId: "pb-101",
        title: "Playback Only",
        href: "/watch/pb-101",
        url: "https://tv.creativeplatform.xyz/watch/pb-101",
      },
    ]);
  });

  it("does NOT settle x402 payment when video_assets lookup fails", async () => {
    mockVerifyX402AuthorizationFromRequest.mockResolvedValueOnce({
      ok: true,
      settle: mockSettleX402,
    });
    mockVideoAssetIn.mockResolvedValueOnce({
      data: null,
      error: { message: "secret internal asset table error" },
    });
    const req = new NextRequest("https://tv.creativeplatform.xyz/api/search/videos?q=creative", {
      headers: { "PAYMENT-SIGNATURE": "valid_sig" },
    });
    const res = await getVideos(req);
    expect(res.status).toBe(500);
    expect(mockSettleX402).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ error: "Search failed" });
  });
});
