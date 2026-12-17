import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequirePlatformApiAccess,
  mockGetAllMeTokens,
  mockGetMeTokenByAddress,
  mockQueryMetokensServer,
  mockGetBulkMeTokenInfo,
  mockFetch,
} = vi.hoisted(() => ({
  mockRequirePlatformApiAccess: vi.fn(),
  mockGetAllMeTokens: vi.fn(),
  mockGetMeTokenByAddress: vi.fn(),
  mockQueryMetokensServer: vi.fn(),
  mockGetBulkMeTokenInfo: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock("@/lib/middleware/platformApiAccess", () => ({
  requirePlatformApiAccess: (...args: unknown[]) =>
    mockRequirePlatformApiAccess(...args),
}));

vi.mock("@/lib/payments/payment-response", () => ({
  withPlatformApiPaymentHeaders: vi.fn(async (res: Response) => res),
}));

vi.mock("@/lib/sdk/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) => {
      if (table === "video_assets") {
        return {
          select: () => ({
            not: () => ({
              in: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === "metoken_transactions") {
        return {
          select: () => ({
            gte: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          in: async () => ({ data: [], error: null }),
        }),
      };
    },
  })),
}));

vi.mock("@/lib/sdk/supabase/metokens", () => ({
  meTokenSupabaseService: {
    getAllMeTokens: (...args: unknown[]) => mockGetAllMeTokens(...args),
    getMeTokenByAddress: (...args: unknown[]) => mockGetMeTokenByAddress(...args),
  },
}));

vi.mock("@/lib/subgraph/query-metokens-server", () => ({
  queryMetokensServer: (...args: unknown[]) => mockQueryMetokensServer(...args),
}));

vi.mock("@/lib/utils/metokenUtils", () => ({
  getBulkMeTokenInfo: (...args: unknown[]) => mockGetBulkMeTokenInfo(...args),
}));

vi.mock("@/lib/metokens/syncMeTokenMarketData", () => ({
  isActiveMarketToken: () => true,
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET } from "./route";

describe("GET /api/market/tokens", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = mockFetch as unknown as typeof fetch;
    mockGetAllMeTokens.mockResolvedValue([]);
    mockGetMeTokenByAddress.mockResolvedValue(null);
    mockQueryMetokensServer.mockResolvedValue({
      subscribes: [{ id: "1", meToken: "0x1111111111111111111111111111111111111111" }],
    });
    mockGetBulkMeTokenInfo.mockResolvedValue({});
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
  });

  it("skips subgraph sync fallback POSTs for read-only hermes internal requests", async () => {
    mockRequirePlatformApiAccess.mockResolvedValue({
      allowed: true,
      tier: "internal",
      keyId: "hermes",
    });

    const res = await GET(new NextRequest("https://tv.creativeplatform.xyz/api/market/tokens"));
    expect(res.status).toBe(200);
    expect(mockQueryMetokensServer).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("keeps subgraph sync fallback active for non-hermes callers when fewer than 5 tokens exist", async () => {
    mockRequirePlatformApiAccess.mockResolvedValue({
      allowed: true,
      tier: "public",
    });

    const res = await GET(new NextRequest("https://tv.creativeplatform.xyz/api/market/tokens"));
    expect(res.status).toBe(200);
    expect(mockQueryMetokensServer).toHaveBeenCalledOnce();
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/metokens/sync"),
      expect.objectContaining({ method: "POST" }),
    );
  });
});
