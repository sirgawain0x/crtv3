import type { VideoProviderId } from "@/lib/video-provider/config";
import { resolveVideoProviderId } from "@/lib/video-provider/config";

/** How the recording asset was loaded before catalog verification. */
export type RecordingCatalogProvenance = "livepeer-studio" | "frameworks-provider";

export function recordingCatalogProvenanceForProvider(
  providerId: VideoProviderId,
): RecordingCatalogProvenance {
  return providerId === "frameworks" ? "frameworks-provider" : "livepeer-studio";
}

/** Provenance for assets returned by `getVideoProvider().assets.get` in this process. */
export function recordingCatalogProvenanceForActiveProvider(): RecordingCatalogProvenance {
  return recordingCatalogProvenanceForProvider(resolveVideoProviderId());
}