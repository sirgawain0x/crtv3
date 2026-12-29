import { describe, expect, it } from "vitest";
import {
  buildCreativeTvVideoUrl,
  CHALLENGE_TIMEOUT_OPTIONS,
  DEFAULT_CHALLENGE_TIMEOUT_SECONDS,
  formatSelfContainedQuestionText,
  formatUtcDeadline,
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
});
