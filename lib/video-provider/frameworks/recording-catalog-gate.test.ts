import { beforeEach, describe, expect, it, vi } from "vitest";

const secure = vi.fn();
const from = vi.fn();

vi.mock("@/lib/video-provider/frameworks/vod-policy", () => ({
  secureFrameworksVod: (...args: unknown[]) => secure(...args),
}));

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: () => ({ from }),
}));

import {
  mergeFrameworksRecordingGate,
  syncFrameworksRecordingCatalogGate,
} from "./recording-catalog-gate";

describe("mergeFrameworksRecordingGate", () => {
  it("inherits parent stream gate when video row is ungated", () => {
    expect(
      mergeFrameworksRecordingGate(null, {
        creator_id: "0x1",
        playback_id: "p",
        requires_metoken: true,
        metoken_price: 2,
      }),
    ).toEqual({ requires_metoken: true, metoken_price: 2 });
  });

  it("tightens gate when an existing row already requires metoken", () => {
    expect(
      mergeFrameworksRecordingGate(
        { requires_metoken: true, metoken_price: 5 },
        {
          creator_id: "0x1",
          playback_id: "p",
          requires_metoken: true,
          metoken_price: 2,
        },
      ),
    ).toEqual({ requires_metoken: true, metoken_price: 5 });
  });
});

describe("syncFrameworksRecordingCatalogGate", () => {
  const updates: { table: string; payload: Record<string, unknown> }[] = [];
  let upsertError: { code: string } | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    secure.mockResolvedValue(undefined);
    updates.length = 0;
    upsertError = null;

    from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return { data: { status: "published", requires_metoken: false, metoken_price: null }, error: null };
          }
          return { data: null, error: null };
        }),
        upsert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
          if (upsertError) {
            return { error: upsertError };
          }
          return { error: null, data: payload };
        }),
        update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
          updates.push({ table, payload });
          return {
            eq: vi.fn().mockReturnThis(),
            then: undefined,
            async thenResolve() {
              return { error: null };
            },
          };
        }),
      };
      chain.update = vi.fn((payload: Record<string, unknown>) => {
        updates.push({ table, payload });
        return {
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: null }),
            }),
          }),
        };
      });
      return chain;
    });
  });

  it("writes the same gate values to video_assets and frameworks_vod_access", async () => {
    await syncFrameworksRecordingCatalogGate({
      assetId: "hash",
      playbackId: "play",
      parentStream: {
        creator_id: "0x" + "a".repeat(40),
        playback_id: "parent-play",
        requires_metoken: true,
        metoken_price: 3,
      },
    });

    const videoUpdate = updates.find((u) => u.table === "video_assets");
    const accessUpdate = updates.find((u) => u.table === "frameworks_vod_access");
    expect(videoUpdate?.payload.requires_metoken).toBe(true);
    expect(accessUpdate?.payload.requires_metoken).toBe(true);
    expect(videoUpdate?.payload.metoken_price).toBe(accessUpdate?.payload.metoken_price);
    expect(videoUpdate?.payload.metoken_price).toBe(3);
  });

  it("treats concurrent frameworks_vod_access insert (23505) as success and continues", async () => {
    upsertError = { code: "23505" };
    from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return { data: { status: "published", requires_metoken: false, metoken_price: null }, error: null };
          }
          if (table === "frameworks_vod_access") {
            return {
              data: {
                asset_id: "hash",
                playback_id: "play",
                creator_id: "0x" + "a".repeat(40),
                status: "published",
                requires_metoken: false,
                metoken_price: null,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }),
        upsert: vi.fn().mockResolvedValue({ error: upsertError }),
        update: vi.fn((payload: Record<string, unknown>) => {
          updates.push({ table, payload });
          return {
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({ error: null }),
              }),
            }),
          };
        }),
      };
      return chain;
    });

    await expect(
      syncFrameworksRecordingCatalogGate({
        assetId: "hash",
        playbackId: "play",
        parentStream: {
          creator_id: "0x" + "a".repeat(40),
          playback_id: "parent-play",
          requires_metoken: false,
          metoken_price: null,
        },
      }),
    ).resolves.toBeUndefined();
  });
});