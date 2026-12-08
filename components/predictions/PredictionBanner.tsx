"use client";

import { useState } from "react";
import Image from "next/image";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function PredictionBanner() {
  const [loaded, setLoaded] = useState(false);

  return (
    <div className="relative mb-8 h-44 w-full overflow-hidden rounded-lg bg-muted">
      {!loaded ? (
        <Skeleton
          aria-label="Loading predictions banner"
          className="absolute inset-0 h-full w-full rounded-none"
        />
      ) : null}
      <Image
        src="/images/prediction_banner.png"
        alt="The best way to predict the future is to create it."
        fill
        sizes="100vw"
        priority
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
        className={cn(
          "object-cover transition-opacity duration-300",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}
