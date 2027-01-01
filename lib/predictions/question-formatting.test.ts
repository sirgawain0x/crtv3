import { describe, expect, it } from "vitest";
import {
  buildCreativeTvVideoUrl,
  CHALLENGE_TIMEOUT_OPTIONS,
  DEFAULT_CHALLENGE_TIMEOUT_SECONDS,
  extractCreativeTvVideoAssetId,
  extractReferenceUrlFromText,
  formatSelfContainedQuestionText,
  formatUtcDeadline,
  getReferenceLinkPresentation,
  resolveLinkedVideoAssetId,
} from "./question-formatting";

describe("Reality.eth question formatting & challenge timing", () => {
  it("defaults challenge timeout to fixed 24h and includes 48h option", () => {
    expect(DEFAULT_CHALLENGE_TIMEOUT_SECONDS).toBe(86_400);
    expect(CHALLENGE_TIMEOUT_OPTIONS.some((o) => o.seconds === 172_800)).toBe(true);
  });

  it("formats UTC deadlines unambiguously", () => {
    const jan1_2027_utc = Date.UTC(2027, 0, 1, 0, 0, 0) / 1000;
    expect(formatUtcDeadline(jan1_2027_utc)).toBe("January 1, 2027, 00:00 UTC");
  });

  it("appends Creative TV video link and UTC deadline idempotently", () => {
    const jan1_2027_utc = Date.UTC(2027, 0, 1, 0, 0, 0) / 1000;
    const videoUrl = buildCreativeTvVideoUrl("video-123");
    expect(videoUrl).toBe("https://tv.creativeplatform.xyz/discover/video-123");

    const formatted = formatSelfContainedQuestionText({
      title: "Will this video have at least 3 comments on Creative TV?",
      sourceUrl: videoUrl,
      deadlineUnixSeconds: jan1_2027_utc,
    });
    expect(formatted).toBe(
      "Will this video have at least 3 comments on Creative TV (https://tv.creativeplatform.xyz/discover/video-123) before January 1, 2027, 00:00 UTC?"
    );

    expect(
      formatSelfContainedQuestionText({
        title: formatted,
        sourceUrl: videoUrl,
        deadlineUnixSeconds: jan1_2027_utc,
      })
    ).toBe(formatted);
  });

  it("still embeds the exact selected deadline when URL contains /utc/, title says UTC, or deadline changes", () => {
    const jan1_2027_utc = Date.UTC(2027, 0, 1, 0, 0, 0) / 1000;
    const feb2_2027_utc = Date.UTC(2027, 1, 2, 12, 30, 0) / 1000;

    // URL containing /utc/ must not suppress the deadline.
    const withUtcUrl = formatSelfContainedQuestionText({
      title: "Will this video reach 10 comments?",
      sourceUrl: "https://example.com/utc/video",
      deadlineUnixSeconds: jan1_2027_utc,
    });
    expect(withUtcUrl).toBe(
      "Will this video reach 10 comments (https://example.com/utc/video) before January 1, 2027, 00:00 UTC?"
    );

    // Changing the deadline replaces the previously generated suffix cleanly.
    const updatedDeadline = formatSelfContainedQuestionText({
      title: withUtcUrl,
      sourceUrl: "https://example.com/utc/video",
      deadlineUnixSeconds: feb2_2027_utc,
    });
    expect(updatedDeadline).toBe(
      "Will this video reach 10 comments (https://example.com/utc/video) before February 2, 2027, 12:30 UTC?"
    );

    // Generic "UTC" mention in title still embeds the exact formatted deadline.
    const withGenericUtc = formatSelfContainedQuestionText({
      title: "Will this video trend before Sunday UTC?",
      sourceUrl: "https://tv.creativeplatform.xyz/discover/video-123",
      deadlineUnixSeconds: jan1_2027_utc,
    });
    expect(withGenericUtc).toBe(
      "Will this video trend before Sunday UTC (https://tv.creativeplatform.xyz/discover/video-123) before January 1, 2027, 00:00 UTC?"
    );
  });

  it("extracts Creative TV video asset IDs and embedded reference URLs cleanly", () => {
    const questionText =
      "Will the Creative TV video linked in the reference reach at least 50 total views (https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0) before January 2, 2027, 04:59 UTC?";

    const extracted = extractReferenceUrlFromText(questionText);
    expect(extracted).toBe(
      "https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0"
    );
    expect(extractCreativeTvVideoAssetId(extracted)).toBe(
      "202611302216551184caa996390ef0"
    );
    expect(extractCreativeTvVideoAssetId("https://example.com/discover/123")).toBeNull();

    const presentation = getReferenceLinkPresentation(extracted);
    expect(presentation).toEqual({
      url: "https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0",
      internalHref: "/discover/202611302216551184caa996390ef0",
      isCreativeTvVideo: true,
      label: "Watch linked video",
    });

    const external = getReferenceLinkPresentation("https://mixtape.creativeplatform.xyz/app/m/madness");
    expect(external).toEqual({
      url: "https://mixtape.creativeplatform.xyz/app/m/madness",
      internalHref: null,
      isCreativeTvVideo: false,
      label: "View reference link",
    });
  });

  it("resolves linked video asset ID from the active selection or reference URL before fallback", () => {
    // Embedded on video A, user picks video B via picker -> links to B
    expect(
      resolveLinkedVideoAssetId({
        selectedVideoAssetId: "video-b",
        selectedVideoUrl: "https://tv.creativeplatform.xyz/discover/video-b",
        referenceUrl: "https://tv.creativeplatform.xyz/discover/video-b",
        fallbackVideoAssetId: "video-a",
      })
    ).toBe("video-b");

    // Embedded on video A, user pastes video C's Creative TV URL -> links to C
    expect(
      resolveLinkedVideoAssetId({
        referenceUrl: "https://tv.creativeplatform.xyz/discover/video-c",
        fallbackVideoAssetId: "video-a",
      })
    ).toBe("video-c");

    // Embedded on video A, user replaces URL with external URL -> does not fall back to A
    expect(
      resolveLinkedVideoAssetId({
        referenceUrl: "https://example.com/article",
        fallbackVideoAssetId: "video-a",
      })
    ).toBeUndefined();

    // Embedded on video A, leaves default video A URL (or empty referenceUrl) -> links to A
    expect(
      resolveLinkedVideoAssetId({
        referenceUrl: "https://tv.creativeplatform.xyz/discover/video-a",
        fallbackVideoAssetId: "video-a",
      })
    ).toBe("video-a");
    expect(
      resolveLinkedVideoAssetId({
        referenceUrl: "",
        fallbackVideoAssetId: "video-a",
      })
    ).toBe("video-a");

    // Standalone creator picks opaque non-UUID video ID
    expect(
      resolveLinkedVideoAssetId({
        selectedVideoAssetId: "202611302216551184caa996390ef0",
        selectedVideoUrl:
          "https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0",
        referenceUrl:
          "https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0",
      })
    ).toBe("202611302216551184caa996390ef0");

    // Rejects malformed asset IDs in pasted /discover/ URLs
    expect(
      extractCreativeTvVideoAssetId("https://tv.creativeplatform.xyz/discover/not.valid")
    ).toBeNull();
  });
});
