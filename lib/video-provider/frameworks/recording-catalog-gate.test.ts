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
  strictestRecordingGateFromSources,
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

  it("picks stricter video_assets gate over looser access row", () => {
    expect(
      strictestRecordingGateFromSources(
        {
          creator_id: "0x1",
          playback_id: "p",
          requires_metoken: false,
          metoken_price: null,
        },
        { requires_metoken: true, metoken_price: 10 },
        { requires_metoken: false, metoken_price: null },
      ),
    ).toEqual({ requires_metoken: true, metoken_price: 10 });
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
  const inserts: Record<string, unknown>[] = [];
  let insertError: { code: string } | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    secure.mockResolvedValue(undefined);
    updates.length = 0;
    insertError = null;
    inserts.length = 0;

    from.mockImplementation((table: string) => {
      let accessReads = 0;
      const accessRow = {
        asset_id: "hash",
        playback_id: "play",
        creator_id: "0x" + "a".repeat(40),
        status: "published",
        requires_metoken: false,
        metoken_price: null,
      };
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return { data: { status: "published", requires_metoken: false, metoken_price: null }, error: null };
          }
          accessReads += 1;
          return {
            data: accessReads > 1 || inserts.length > 0 ? accessRow : null,
            error: null,
          };
        }),
        insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
          inserts.push(payload);
          if (insertError) {
            return { error: insertError };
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

  it("does not overwrite playback authority status when a row already exists", async () => {
    from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return {
              data: { status: "published", requires_metoken: false, metoken_price: null },
              error: null,
            };
          }
          return {
            data: {
              asset_id: "hash",
              playback_id: "play",
              creator_id: "0x" + "a".repeat(40),
              status: "archived",
              requires_metoken: false,
              metoken_price: null,
            },
            error: null,
          };
        }),
        insert: vi.fn(),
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

    await syncFrameworksRecordingCatalogGate({
      assetId: "hash",
      playbackId: "play",
      parentStream: {
        creator_id: "0x" + "a".repeat(40),
        playback_id: "parent-play",
        requires_metoken: false,
        metoken_price: null,
      },
    });

    expect(inserts).toHaveLength(0);
    const accessUpdate = updates.find((u) => u.table === "frameworks_vod_access");
    expect(accessUpdate?.payload.status).toBeUndefined();
    expect(accessUpdate?.payload).toEqual({
      requires_metoken: false,
      metoken_price: null,
    });
  });

  it("writes stricter video_assets gate to frameworks_vod_access when access row is looser", async () => {
    from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return {
              data: { status: "published", requires_metoken: true, metoken_price: 10 },
              error: null,
            };
          }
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
        }),
        insert: vi.fn(),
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

    await syncFrameworksRecordingCatalogGate({
      assetId: "hash",
      playbackId: "play",
      parentStream: {
        creator_id: "0x" + "a".repeat(40),
        playback_id: "parent-play",
        requires_metoken: false,
        metoken_price: null,
      },
    });

    const videoUpdate = updates.find((u) => u.table === "video_assets");
    const accessUpdate = updates.find((u) => u.table === "frameworks_vod_access");
    expect(videoUpdate?.payload).toMatchObject({
      requires_metoken: true,
      metoken_price: 10,
    });
    expect(accessUpdate?.payload).toMatchObject({
      requires_metoken: true,
      metoken_price: 10,
    });
  });

  it("treats concurrent frameworks_vod_access insert (23505) as success and continues", async () => {
    insertError = { code: "23505" };
    let accessReads = 0;
    const racedRow = {
      asset_id: "hash",
      playback_id: "play",
      creator_id: "0x" + "a".repeat(40),
      status: "published",
      requires_metoken: false,
      metoken_price: null,
    };
    from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(async () => {
          if (table === "video_assets") {
            return { data: { status: "published", requires_metoken: false, metoken_price: null }, error: null };
          }
          if (table === "frameworks_vod_access") {
            accessReads += 1;
            if (accessReads === 1) {
              return { data: null, error: null };
            }
            return { data: racedRow, error: null };
          }
          return { data: null, error: null };
        }),
        insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
          inserts.push(payload);
          return { error: insertError };
        }),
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

    expect(inserts).toHaveLength(1);
  });
});