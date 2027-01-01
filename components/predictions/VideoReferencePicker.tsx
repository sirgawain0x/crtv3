"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Check, ExternalLink, Film, Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  buildCreativeTvVideoUrl,
  getReferenceLinkPresentation,
} from "@/lib/predictions/question-formatting";
import { cn } from "@/lib/utils/utils";

export type VideoPickerItem = {
  assetId: string;
  title: string;
  thumbnailUrl?: string | null;
  url: string;
  href: string;
};

interface PublishedVideoRow {
  asset_id?: string | null;
  playback_id?: string | null;
  title?: string | null;
  thumbnail_url?: string | null;
}

interface SearchVideoResult {
  id: string;
  assetId?: string;
  playbackId?: string;
  title: string;
  thumbnailUrl?: string;
  href: string;
  url: string;
}

export interface VideoReferencePickerProps {
  value: string;
  onChangeUrl: (url: string) => void;
  onSelectVideo: (video: VideoPickerItem | null) => void;
  selectedVideo: VideoPickerItem | null;
  disabled?: boolean;
}

function mapPublishedRow(row: PublishedVideoRow): VideoPickerItem | null {
  const assetId = row.asset_id?.trim();
  if (!assetId) return null;
  const url = buildCreativeTvVideoUrl(assetId);
  if (!url) return null;
  return {
    assetId,
    title: row.title?.trim() || "Untitled video",
    thumbnailUrl: row.thumbnail_url ?? null,
    url,
    href: `/discover/${encodeURIComponent(assetId)}`,
  };
}

function mapSearchResult(row: SearchVideoResult): VideoPickerItem | null {
  const assetId = row.assetId?.trim() || row.playbackId?.trim();
  if (!assetId || !row.url) return null;
  return {
    assetId,
    title: row.title?.trim() || "Untitled video",
    thumbnailUrl: row.thumbnailUrl ?? null,
    url: row.url,
    href: row.href,
  };
}

export function VideoReferencePicker({
  value,
  onChangeUrl,
  onSelectVideo,
  selectedVideo,
  disabled = false,
}: VideoReferencePickerProps) {
  const listboxId = useId();
  const searchInputId = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [recentVideos, setRecentVideos] = useState<VideoPickerItem[]>([]);
  const [recentLoaded, setRecentLoaded] = useState(false);
  const [searchResults, setSearchResults] = useState<VideoPickerItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const trimmedQuery = query.trim();
  const isSearchMode = trimmedQuery.length >= 2;
  const items = isSearchMode ? searchResults : recentVideos;
  const loading = isSearchMode ? searchLoading : recentLoading;
  const loadError = isSearchMode ? searchError : recentError;

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  // Lazy-load recent published Creative TV videos on first open
  useEffect(() => {
    if (!open || recentLoaded) {
      setRecentLoading(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;

    (async () => {
      setRecentLoading(true);
      setRecentError(null);
      try {
        const res = await fetch(
          "/api/video-assets/published?limit=8&orderBy=created_at&order=desc",
          { signal: controller.signal }
        );
        if (!res.ok) {
          throw new Error("Could not load Creative TV videos");
        }
        const json = (await res.json()) as { data?: PublishedVideoRow[] };
        if (cancelled) return;
        const mapped = (json.data ?? [])
          .map(mapPublishedRow)
          .filter((item): item is VideoPickerItem => item !== null);
        setRecentVideos(mapped);
        setRecentLoaded(true);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setRecentError(
          err instanceof Error ? err.message : "Could not load videos"
        );
      } finally {
        if (!cancelled) setRecentLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      setRecentLoading(false);
    };
  }, [open, recentLoaded]);

  // Debounced search against /api/search/videos when query has >= 2 chars
  useEffect(() => {
    if (!open || !isSearchMode) {
      setSearchLoading(false);
      setSearchResults([]);
      setSearchError(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      setSearchError(null);
      try {
        const res = await fetch(
          `/api/search/videos?q=${encodeURIComponent(trimmedQuery)}&limit=8`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          throw new Error("Video search failed");
        }
        const json = (await res.json()) as { results?: SearchVideoResult[] };
        if (cancelled) return;
        const mapped = (json.results ?? [])
          .map(mapSearchResult)
          .filter((item): item is VideoPickerItem => item !== null);
        setSearchResults(mapped);
        setActiveIndex(mapped.length > 0 ? 0 : -1);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setSearchError(err instanceof Error ? err.message : "Search failed");
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
      setSearchLoading(false);
    };
  }, [open, isSearchMode, trimmedQuery]);

  const handleSelect = (item: VideoPickerItem) => {
    onSelectVideo(item);
    onChangeUrl(item.url);
    setQuery("");
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) =>
        items.length === 0 ? -1 : (prev + 1) % items.length
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) =>
        items.length === 0 ? -1 : prev <= 0 ? items.length - 1 : prev - 1
      );
      return;
    }
    if (event.key === "Enter" && activeIndex >= 0 && items[activeIndex]) {
      event.preventDefault();
      handleSelect(items[activeIndex]);
    }
  };

  const linkPresentation = getReferenceLinkPresentation(value);

  return (
    <div ref={containerRef} className="space-y-2.5">
      <div className="relative">
        <label htmlFor={searchInputId} className="sr-only">
          Search Creative TV videos
        </label>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={searchInputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && activeIndex >= 0 && items[activeIndex]
              ? `${listboxId}-option-${items[activeIndex].assetId}`
              : undefined
          }
          disabled={disabled}
          value={query}
          placeholder="Search Creative TV videos or browse recent uploads…"
          className="pl-9 pr-9"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear video search"
            onClick={() => {
              setQuery("");
              setActiveIndex(-1);
            }}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        {open && (
          <div
            id={listboxId}
            role="listbox"
            aria-label="Creative TV videos"
            className="absolute z-30 mt-1.5 max-h-72 w-full overflow-y-auto rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg"
          >
            <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {isSearchMode ? `Results for “${trimmedQuery}”` : "Recent published videos"}
            </div>

            {loading ? (
              <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{isSearchMode ? "Searching videos…" : "Loading videos…"}</span>
              </div>
            ) : loadError ? (
              <div className="px-2.5 py-2 text-xs text-destructive">
                {loadError}
              </div>
            ) : items.length === 0 ? (
              <div className="px-2.5 py-3 text-xs text-muted-foreground">
                {isSearchMode
                  ? "No matching Creative TV videos found. You can still paste any link below."
                  : "No published videos found yet."}
              </div>
            ) : (
              items.map((item, idx) => {
                const isSelected =
                  selectedVideo?.assetId === item.assetId ||
                  value.trim() === item.url;
                const isActive = idx === activeIndex;
                return (
                  <div
                    key={item.assetId}
                    id={`${listboxId}-option-${item.assetId}`}
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelect(item);
                    }}
                    className={cn(
                      "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors",
                      isSelected
                        ? "bg-primary/15 text-foreground font-medium ring-1 ring-primary/40"
                        : isActive
                          ? "bg-accent text-accent-foreground"
                          : "hover:bg-accent/70"
                    )}
                  >
                    <div className="relative h-10 w-16 shrink-0 overflow-hidden rounded bg-muted flex items-center justify-center">
                      {item.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.thumbnailUrl}
                          alt=""
                          aria-hidden="true"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Film
                          aria-hidden="true"
                          className="h-4 w-4 text-muted-foreground"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{item.title}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {item.href}
                      </div>
                    </div>
                    {isSelected && (
                      <Check
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-primary"
                      />
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {linkPresentation && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground truncate">
              {selectedVideo?.title ??
                (linkPresentation.isCreativeTvVideo
                  ? "Linked Creative TV video"
                  : "Linked reference URL")}
            </div>
            <div className="truncate text-muted-foreground">
              {linkPresentation.url}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button type="button" variant="outline" size="sm" asChild className="h-7 px-2.5 text-xs">
              <a
                href={linkPresentation.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {linkPresentation.isCreativeTvVideo ? "Open video" : "Open link"}
                <ExternalLink className="ml-1 h-3 w-3" />
              </a>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => {
                onSelectVideo(null);
                onChangeUrl("");
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      )}

      <Input
        type="url"
        disabled={disabled}
        value={value}
        placeholder="Or paste any reference URL (https://tv.creativeplatform.xyz/discover/…)"
        onChange={(e) => {
          const next = e.target.value;
          onChangeUrl(next);
          if (selectedVideo && next.trim() !== selectedVideo.url) {
            onSelectVideo(null);
          }
        }}
      />
    </div>
  );
}
