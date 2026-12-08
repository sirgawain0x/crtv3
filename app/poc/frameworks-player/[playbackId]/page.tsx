import type { FrameworksContentType } from "@/components/Player/CreativeFrameworksPlayer";
import { FrameworksPlayerPocClient } from "@/components/Player/FrameworksPlayerPocClient";

type FrameworksPlayerPocPageProps = {
  params: Promise<{ playbackId: string }>;
  searchParams: Promise<{ contentType?: string }>;
};

const VALID_CONTENT_TYPES = new Set<FrameworksContentType>(["vod", "live", "clip", "dvr"]);

export default async function FrameworksPlayerPocPage({
  params,
  searchParams,
}: FrameworksPlayerPocPageProps) {
  const { playbackId } = await params;
  const { contentType } = await searchParams;
  const resolvedType: FrameworksContentType =
    contentType && VALID_CONTENT_TYPES.has(contentType as FrameworksContentType)
      ? (contentType as FrameworksContentType)
      : "vod";

  return (
    <FrameworksPlayerPocClient
      playbackId={decodeURIComponent(playbackId)}
      contentType={resolvedType}
    />
  );
}
