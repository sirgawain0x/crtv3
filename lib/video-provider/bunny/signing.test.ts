import crypto from "node:crypto";
import { describe, expect, it, afterEach, vi } from "vitest";
import {
  buildBunnyPlaylistUrl,
  buildBunnyThumbnailUrl,
  isBunnyPlaybackUrl,
  signBunnyAssetThumbnailIfNeeded,
  signBunnyCdnUrl,
  signBunnyThumbnailUrl,
  signBunnyTusUpload,
} from "./signing";

describe("Bunny Stream signing and URL helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs TUS upload headers with SHA-256 hex digest", () => {
    const libraryId = "12345";
    const apiKey = "secret-api-key";
    const videoId = "vid-abc-123";
    const expiresAt = 1800000000;

    const headers = signBunnyTusUpload({ libraryId, apiKey, videoId, expiresAt });
    const expected = crypto
      .createHash("sha256")
      .update(`${libraryId}${apiKey}${expiresAt}${videoId}`)
      .digest("hex");

    expect(headers).toEqual({
      AuthorizationSignature: expected,
      AuthorizationExpire: String(expiresAt),
      VideoId: videoId,
      LibraryId: libraryId,
    });
  });

  it("generates Bunny V2 HS256 directory token matching the official algorithm", () => {
    const securityKey = "pull-zone-token-key";
    const rawUrl = "https://vz-abc123.b-cdn.net/vid-123/playlist.m3u8";
    const expiresAt = 1800003600;
    const pathAllowed = "/vid-123/";

    const signed = signBunnyCdnUrl(rawUrl, securityKey, {
      isDirectory: true,
      pathAllowed,
      expiresAt,
    });

    const expectedDigest = crypto
      .createHmac("sha256", securityKey)
      .update(pathAllowed)
      .update(String(expiresAt))
      .update(Buffer.alloc(0))
      .update(`token_path=${pathAllowed}`)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    expect(signed).toBe(
      `https://vz-abc123.b-cdn.net/bcdn_token=HS256-${expectedDigest}&token_path=${encodeURIComponent(pathAllowed)}&expires=${expiresAt}/vid-123/playlist.m3u8`,
    );
  });

  it("returns unsigned playlist URL when no token key is configured", () => {
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "https://vz-demo.b-cdn.net/");
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "");

    expect(buildBunnyPlaylistUrl("guid-001")).toBe(
      "https://vz-demo.b-cdn.net/guid-001/playlist.m3u8",
    );
  });

  it("signs playlist URL with directory scope when token key is configured", () => {
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "my-token-key");

    const url = buildBunnyPlaylistUrl("guid-001", { expiresAt: 1800003600 });
    expect(url).toContain("/bcdn_token=HS256-");
    expect(url).toContain("token_path=%2Fguid-001%2F");
    expect(url).toContain("&expires=1800003600/guid-001/playlist.m3u8");
  });

  it("builds thumbnail URLs and detects Bunny playback hosts", () => {
    expect(buildBunnyThumbnailUrl("guid-1", "vz-demo.b-cdn.net")).toBe(
      "https://vz-demo.b-cdn.net/guid-1/thumbnail.jpg",
    );
    expect(isBunnyPlaybackUrl("https://vz-abc.b-cdn.net/vid/playlist.m3u8")).toBe(true);
    expect(
      isBunnyPlaybackUrl("https://media.creativeplatform.xyz/vid/playlist.m3u8", "media.creativeplatform.xyz"),
    ).toBe(true);
    expect(isBunnyPlaybackUrl("https://foghorn.frameworks.network/play/abc/hls/index.m3u8")).toBe(
      false,
    );
  });

  it("throws when requireSigned is true and BUNNY_STREAM_TOKEN_KEY is missing", () => {
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "vz-demo.b-cdn.net");
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "");

    expect(() =>
      buildBunnyPlaylistUrl("guid-001", { requireSigned: true }),
    ).toThrow("BUNNY_TOKEN_KEY_MISSING");
  });

  it("signs Bunny thumbnails with file-scoped tokens and leaves IPFS/Grove URLs untouched", () => {
    vi.stubEnv("BUNNY_STREAM_CDN_HOSTNAME", "media.creativeplatform.xyz");
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "thumb-token-key");

    const signedThumb = signBunnyThumbnailUrl(
      "https://vz-demo.b-cdn.net/guid-1/thumbnail.jpg",
      { expiresAt: 1800003600 },
    );
    expect(signedThumb).toContain(
      "https://vz-demo.b-cdn.net/guid-1/thumbnail.jpg?token=HS256-",
    );
    expect(signedThumb).toContain("&expires=1800003600");
    expect(signedThumb).not.toContain("token_path");
    expect(signedThumb).not.toContain("/bcdn_token=");

    const groveUrl = "https://api.grove.storage/ipfs/abc123";
    expect(signBunnyAssetThumbnailIfNeeded(groveUrl)).toBe(groveUrl);

    const customHostThumb = "https://media.creativeplatform.xyz/guid-1/thumb.jpg";
    expect(
      signBunnyAssetThumbnailIfNeeded(customHostThumb, { expiresAt: 1800003600 }),
    ).toContain("?token=HS256-");
  });
});
