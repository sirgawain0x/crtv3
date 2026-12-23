"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { resolveMixtapeEmbedUrl } from "@/lib/mixtape/embed-url";
import { cn } from "@/lib/utils";

type MixtapeEmbedProps = {
  url: string;
  title?: string;
  className?: string;
  minHeight?: number;
};

export function MixtapeEmbed({
  url,
  title = "Creative Mixtape player",
  className,
  minHeight = 460,
}: MixtapeEmbedProps) {
  const resolved = useMemo(() => resolveMixtapeEmbedUrl(url), [url]);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(minHeight);

  useEffect(() => {
    setHeight(minHeight);
  }, [minHeight, resolved?.embedUrl]);

  useEffect(() => {
    if (!resolved) return;
    const onMessage = (event: MessageEvent) => {
      if (
        !iframeRef.current?.contentWindow ||
        event.source !== iframeRef.current.contentWindow
      ) {
        return;
      }
      if (event.origin !== resolved.origin) return;
      const data = event.data as { type?: string; height?: unknown } | null;
      if (data?.type !== "mixtape:embed:height") return;
      const next = Number(data.height);
      if (Number.isFinite(next) && next >= 240 && next <= 2400) {
        setHeight(Math.ceil(next));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [resolved]);

  if (!resolved) return null;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-black/90",
        className,
      )}
    >
      <iframe
        ref={iframeRef}
        title={title}
        src={resolved.embedUrl}
        style={{ height: `${height}px` }}
        className="w-full border-0"
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
      />
    </div>
  );
}
