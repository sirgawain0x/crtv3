"use client";

import { MixtapeEmbed } from "@/components/mixtape/MixtapeEmbed";
import { useHackBetaSettings } from "@/lib/hooks/hack-beta/useHackBetaSettings";
import {
  DEFAULT_MIXTAPE_ORIGIN,
  resolveMixtapeEmbedUrl,
} from "@/lib/mixtape/embed-url";
import { cn } from "@/lib/utils";

const DEFAULT_CHONES_STATION_URL = `${DEFAULT_MIXTAPE_ORIGIN}/app/s/chones`;

type HackBetaPlaylistEmbedProps = {
  className?: string;
};

export function HackBetaPlaylistEmbed({ className }: HackBetaPlaylistEmbedProps) {
  const { mixtapePlaylistUrl } = useHackBetaSettings();
  const activeUrl = mixtapePlaylistUrl?.trim() || DEFAULT_CHONES_STATION_URL;
  const resolved = resolveMixtapeEmbedUrl(activeUrl);
  const openUrl = resolved?.openUrl ?? DEFAULT_CHONES_STATION_URL;

  return (
    <section
      aria-labelledby="hack-beta-playlist-heading"
      className={cn("space-y-3", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="hack-beta-playlist-heading"
          className="text-lg font-semibold text-foreground"
        >
          After Party Playlist
        </h2>
        <a
          href={openUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          Open playlist
        </a>
      </div>
      <MixtapeEmbed
        url={activeUrl}
        title="Chones After Party Playlist"
        minHeight={480}
      />
    </section>
  );
}
