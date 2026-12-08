import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  create: vi.fn(),
  verify: vi.fn(),
  thumb: vi.fn(),
  stream: vi.fn(),
}));

vi.mock("@/lib/middleware/botIdGuard", () => ({
  checkBotIdDeep: async () => ({ isBot: false }),
}));
vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: { strict: async () => null },
}));
vi.mock("@/lib/video-provider/config", () => ({
  resolveVideoProviderId: () => "livepeer",
}));
vi.mock("@/lib/auth/require-wallet", () => ({
  requireWalletAuthFor: m.auth,
  WalletAuthError: class extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/video-assets/livepeer-catalog-ownership", () => ({
  verifyLivepeerClipForCatalog: m.verify,
}));
vi.mock("@/lib/video-assets/server-catalog", () => ({
  createClipVideoAsset: m.create,
}));
vi.mock("@/services/livepeer-clips", () => ({
  getClipThumbnailUrl: m.thumb,
}));
vi.mock("@/services/streams", () => ({
  getStreamByPlaybackId: m.stream,
}));

import {
  LivepeerCatalogAssetNotFoundError,
  LivepeerCatalogForbiddenError,
} from "@/lib/video-assets/catalog-errors";
import { PlaybackIdBindingConflictError } from "@/lib/video-assets/catalog-errors";
import { POST } from "./route";

const owner = `0x${"a".repeat(40)}`;

const request = (body: Record<string, unknown>) =>
  new NextRequest("https://example.test/api/video-assets/clips", {
    method: "POST",
    body: JSON.stringify(body),
  });

const baseBody = {
  assetId: "clip-asset",
  playbackId: "clip-play",
  parentPlaybackId: "parent-play",
  clipStartMs: 1,
  clipEndMs: 2,
  clipperAddress: owner,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue({ address: owner });
  m.verify.mockResolvedValue({
    asset: { id: "clip-asset", playbackId: "clip-play" },
    parentPlaybackId: "parent-play",
    parentStoryIpId: "server-story-ip",
  });
  m.thumb.mockResolvedValue(null);
  m.stream.mockResolvedValue({ thumbnail_url: "thumb" });
  m.create.mockResolvedValue({ id: 1 });
});

describe("livepeer clip catalog route", () => {
  it("returns 403 for stranger claiming playback id and does not write", async () => {
    m.verify.mockRejectedValue(
      new LivepeerCatalogForbiddenError("Livepeer asset creatorId does not match authenticated clipper"),
    );
    const response = await POST(request(baseBody));
    expect(response.status).toBe(403);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("returns 404 when Livepeer asset is missing", async () => {
    m.verify.mockRejectedValue(new LivepeerCatalogAssetNotFoundError());
    expect((await POST(request(baseBody))).status).toBe(404);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("persists owner clip with Livepeer-verified identities", async () => {
    const response = await POST(request(baseBody));
    expect(response.status).toBe(200);
    expect(m.create).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: "clip-asset",
        playbackId: "clip-play",
        clipperAddress: owner,
        parentStoryIpId: "server-story-ip",
      }),
    );
  });

  it("returns 409 on playback binding conflict from catalog insert", async () => {
    m.create.mockRejectedValue(new PlaybackIdBindingConflictError());
    expect((await POST(request(baseBody))).status).toBe(409);
  });
});