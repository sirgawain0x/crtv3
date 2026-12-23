import { describe, expect, it } from "vitest";
import { resolveMixtapeEmbedUrl } from "./embed-url";

describe("resolveMixtapeEmbedUrl", () => {
  it("maps public mix slug URLs to /app/embed/m/:slug", () => {
    expect(resolveMixtapeEmbedUrl("https://mixtape.creativeplatform.xyz/app/m/madness")).toEqual({
      embedUrl: "https://mixtape.creativeplatform.xyz/app/embed/m/madness",
      openUrl: "https://mixtape.creativeplatform.xyz/app/m/madness",
      origin: "https://mixtape.creativeplatform.xyz",
    });
  });

  it("upgrades legacy air.creativeplatform.xyz station URLs", () => {
    expect(resolveMixtapeEmbedUrl("https://air.creativeplatform.xyz/app/s/chones")).toEqual({
      embedUrl: "https://mixtape.creativeplatform.xyz/app/embed/s/chones",
      openUrl: "https://mixtape.creativeplatform.xyz/app/s/chones",
      origin: "https://mixtape.creativeplatform.xyz",
    });
  });

  it("maps numeric ?mix= URLs to /app/embed/mix/:id", () => {
    expect(resolveMixtapeEmbedUrl("https://mixtape.creativeplatform.xyz/app?mix=4")).toEqual({
      embedUrl: "https://mixtape.creativeplatform.xyz/app/embed/mix/4",
      openUrl: "https://mixtape.creativeplatform.xyz/app?mix=4",
      origin: "https://mixtape.creativeplatform.xyz",
    });
  });

  it("rejects untrusted origins and non-http protocols", () => {
    expect(resolveMixtapeEmbedUrl("https://evil.example/app/m/madness")).toBeNull();
    expect(resolveMixtapeEmbedUrl("javascript:alert(1)")).toBeNull();
    expect(resolveMixtapeEmbedUrl("")).toBeNull();
  });

  it("returns null without throwing on malformed percent-encoding", () => {
    expect(resolveMixtapeEmbedUrl("https://mixtape.creativeplatform.xyz/app/m/%E0%A4%A")).toBeNull();
    expect(resolveMixtapeEmbedUrl("https://mixtape.creativeplatform.xyz/app/s/%ZZ")).toBeNull();
  });
});
