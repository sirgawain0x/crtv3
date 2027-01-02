import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getVideoAssetByAssetId: vi.fn(),
  fetchAssetId: vi.fn(),
  resolveVideoProviderId: vi.fn(),
  videoDetails: vi.fn(),
  activePredictionsStripServer: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock("@/services/video-assets", () => ({
  getVideoAssetByAssetId: mocks.getVideoAssetByAssetId,
}));

vi.mock("@/app/api/livepeer/actions", () => ({
  fetchAssetId: mocks.fetchAssetId,
}));

vi.mock("@/lib/video-provider/config", async () => {
  const actual = await vi.importActual<typeof import("@/lib/video-provider/config")>(
    "@/lib/video-provider/config",
  );
  return {
    ...actual,
    resolveVideoProviderId: mocks.resolveVideoProviderId,
    resolveVodProviderId: mocks.resolveVideoProviderId,
  };
});

vi.mock("@/lib/utils/logger", () => ({
  logger: {
    error: mocks.loggerError,
    warn: mocks.loggerWarn,
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@/components/Videos/VideoDetails", () => ({
  default: (props: unknown) => {
    mocks.videoDetails(props);
    return null;
  },
}));

vi.mock("./ActivePredictionsStripServer", () => ({
  ActivePredictionsStripServer: (props: unknown) => {
    mocks.activePredictionsStripServer(props);
    return null;
  },
}));

vi.mock("@/components/Videos/VideoViewMetrics", () => ({ default: () => null }));
vi.mock("@/components/Videos/VideoCommentsWrapper", () => ({ VideoCommentsWrapper: () => null }));
vi.mock("@/components/Videos/VideoShareButton", () => ({ VideoShareButton: () => null }));
vi.mock("@/components/heartbit/VideoHeartBitSection", () => ({ VideoHeartBitSection: () => null }));
vi.mock("@/components/Videos/BuyIPButton", () => ({ BuyIPButton: () => null }));
vi.mock("@/components/Videos/CreatorMessageButton", () => ({ CreatorMessageButton: () => null }));
vi.mock("@/components/Videos/VideoEditButton", () => ({ VideoEditButton: () => null }));
vi.mock("@/components/Videos/VideoSplitDistributeButton", () => ({ VideoSplitDistributeButton: () => null }));
vi.mock("@/components/Videos/RemixInPixelsButton", () => ({ RemixInPixelsButton: () => null }));
vi.mock("@/components/Videos/AddToMixtapeButton", () => ({ AddToMixtapeButton: () => null }));
vi.mock("@/components/Videos/VideoPredictButton", () => ({ VideoPredictButton: () => null }));
vi.mock("@/components/dear-creative/NewsletterSignupStrip", () => ({ NewsletterSignupStrip: () => null }));
vi.mock("react-markdown", () => ({ default: ({ children }: { children?: React.ReactNode }) => children ?? null }));
vi.mock("remark-gfm", () => ({ default: () => {} }));
vi.mock("next/link", () => ({ default: ({ children }: { children?: React.ReactNode }) => children ?? null }));

import VideoDetailsPage from "./page";
import VideoDetails from "@/components/Videos/VideoDetails";
import { ActivePredictionsStripServer } from "./ActivePredictionsStripServer";

const FRAMEWORKS_DB_ROW = {
  id: 184,
  asset_id: "202611302216551184caa996390ef0",
  playback_id: "3Cb9ULEpslGuygzS",
  title: "All In (Music Video)",
  status: "published",
  creator_id: "0x1111111111111111111111111111111111111111",
  thumbnail_url: "https://example.test/thumb.jpg",
  requires_metoken: false,
  metoken_price: null,
  subtitles: null,
  views_count: 12,
  story_ip_registered: false,
};

const LIVEPEER_DB_ROW = {
  ...FRAMEWORKS_DB_ROW,
  id: 185,
  asset_id: "46a86190-5553-45cc-baca-45d821b54cc3",
  playback_id: "46a8lp1234567890",
};

function findElementProps(
  node: React.ReactNode,
  predicate: (el: React.ReactElement) => boolean,
): Record<string, unknown> | undefined {
  if (!node) return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementProps(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (React.isValidElement(node)) {
    if (predicate(node)) {
      return node.props as Record<string, unknown>;
    }
    const props = node.props as { children?: React.ReactNode };
    return findElementProps(props.children, predicate);
  }
  return undefined;
}

describe("app/discover/[id]/page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips fetchAssetId in frameworks mode and passes DB asset and videoRowId", async () => {
    mocks.resolveVideoProviderId.mockReturnValue("frameworks");
    mocks.getVideoAssetByAssetId.mockResolvedValue(FRAMEWORKS_DB_ROW);

    const tree = await VideoDetailsPage({
      params: Promise.resolve({ id: FRAMEWORKS_DB_ROW.asset_id }),
    });

    expect(mocks.getVideoAssetByAssetId).toHaveBeenCalledWith(FRAMEWORKS_DB_ROW.asset_id);
    expect(mocks.fetchAssetId).not.toHaveBeenCalled();

    const detailsProps = findElementProps(tree, (el) => el.type === VideoDetails);
    expect(detailsProps).toMatchObject({
      videoProvider: "frameworks",
      asset: {
        id: FRAMEWORKS_DB_ROW.asset_id,
        name: FRAMEWORKS_DB_ROW.title,
        playbackId: FRAMEWORKS_DB_ROW.playback_id,
      },
    });

    const predictionsProps = findElementProps(
      tree,
      (el) => el.type === ActivePredictionsStripServer,
    );
    expect(predictionsProps).toMatchObject({
      videoAssetId: FRAMEWORKS_DB_ROW.asset_id,
      videoRowId: FRAMEWORKS_DB_ROW.id,
    });
  });

  it("calls fetchAssetId in parallel in livepeer mode and passes through returned asset with playbackPolicy", async () => {
    mocks.resolveVideoProviderId.mockReturnValue("livepeer");
    mocks.getVideoAssetByAssetId.mockResolvedValue(LIVEPEER_DB_ROW);
    const livepeerAsset = {
      id: LIVEPEER_DB_ROW.asset_id,
      name: "Livepeer Title",
      playbackId: LIVEPEER_DB_ROW.playback_id,
      playbackPolicy: { type: "webhook", webhookContext: { creatorAddress: LIVEPEER_DB_ROW.creator_id } },
    };
    mocks.fetchAssetId.mockResolvedValue({ asset: livepeerAsset });

    const tree = await VideoDetailsPage({
      params: Promise.resolve({ id: LIVEPEER_DB_ROW.asset_id }),
    });

    expect(mocks.getVideoAssetByAssetId).toHaveBeenCalledWith(LIVEPEER_DB_ROW.asset_id);
    expect(mocks.fetchAssetId).toHaveBeenCalledWith(LIVEPEER_DB_ROW.asset_id);

    const detailsProps = findElementProps(tree, (el) => el.type === VideoDetails);
    expect(detailsProps).toMatchObject({
      videoProvider: "livepeer",
      asset: livepeerAsset,
    });
  });

  it("overrides videoProvider to bunny when the DB row has provider='bunny'", async () => {
    mocks.resolveVideoProviderId.mockReturnValue("frameworks");
    const bunnyRow = {
      ...FRAMEWORKS_DB_ROW,
      provider: "bunny",
      bunny_video_id: "bunny-guid-42",
      playback_id: "bunny-guid-42",
    };
    mocks.getVideoAssetByAssetId.mockResolvedValue(bunnyRow);

    const tree = await VideoDetailsPage({
      params: Promise.resolve({ id: bunnyRow.asset_id }),
    });

    expect(mocks.fetchAssetId).not.toHaveBeenCalled();
    const detailsProps = findElementProps(tree, (el) => el.type === VideoDetails);
    expect(detailsProps).toMatchObject({
      videoProvider: "bunny",
      asset: {
        id: bunnyRow.asset_id,
        playbackId: "bunny-guid-42",
      },
    });
  });

  it("respects rollback when provider='frameworks' even if bunny_video_id is still present", async () => {
    mocks.resolveVideoProviderId.mockReturnValue("bunny");
    const rolledBackRow = {
      ...FRAMEWORKS_DB_ROW,
      provider: "frameworks",
      bunny_video_id: "bunny-guid-42",
    };
    mocks.getVideoAssetByAssetId.mockResolvedValue(rolledBackRow);

    const tree = await VideoDetailsPage({
      params: Promise.resolve({ id: rolledBackRow.asset_id }),
    });

    const detailsProps = findElementProps(tree, (el) => el.type === VideoDetails);
    expect(detailsProps).toMatchObject({
      videoProvider: "frameworks",
      asset: {
        id: rolledBackRow.asset_id,
        playbackId: rolledBackRow.playback_id,
      },
    });
  });
});
