import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetPublishedVideoAssets = vi.fn();

vi.mock("@/services/video-assets", () => ({
  getPublishedVideoAssets: (...args: unknown[]) =>
    mockGetPublishedVideoAssets(...args),
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: { error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

vi.mock("@/lib/middleware/platformApiAccess", () => ({
  requirePlatformApiAccess: vi.fn(async () => ({ allowed: true, tier: "public" })),
  platformApiOptionsResponse: vi.fn(() => new Response(null, { status: 200 })),
}));

vi.mock("@/lib/payments/payment-response", () => ({
  withPlatformApiPaymentHeaders: (response: Response) => response,
}));

import { GET } from "./route";

describe("GET /api/video-assets/published", () => {
  beforeEach(() => {
    mockGetPublishedVideoAssets.mockResolvedValue({
      data: [],
      total: 0,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("forwards the trending sort to the service", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/api/video-assets/published?orderBy=trending&order=desc&limit=11",
      ),
    );

    expect(response.status).toBe(200);
    expect(mockGetPublishedVideoAssets).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: "trending", limit: 11 }),
    );
  });

  it("rejects an unknown sort field instead of passing it to the database", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/api/video-assets/published?orderBy=drop_table",
      ),
    );

    expect(response.status).toBe(400);
    expect(mockGetPublishedVideoAssets).not.toHaveBeenCalled();
  });
});
