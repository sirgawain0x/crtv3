// @vitest-environment jsdom
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VideoReferencePicker,
  type VideoPickerItem,
} from "./VideoReferencePicker";

function Harness() {
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<VideoPickerItem | null>(null);
  return (
    <VideoReferencePicker
      value={url}
      onChangeUrl={setUrl}
      selectedVideo={selected}
      onSelectVideo={setSelected}
    />
  );
}

describe("VideoReferencePicker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("loads recent published videos on focus and lets users pick one with a clickable link", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            asset_id: "202611302216551184caa996390ef0",
            title: "All-In Episode",
            thumbnail_url: "https://example.com/thumb.jpg",
          },
        ],
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<Harness />);
      });

      const combobox = container.querySelector(
        'input[role="combobox"]'
      ) as HTMLInputElement;
      expect(combobox).not.toBeNull();

      await act(async () => {
        combobox.focus();
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/video-assets/published?limit=8&orderBy=created_at&order=desc",
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );

      const option = container.querySelector('[role="option"]') as HTMLElement;
      expect(option).not.toBeNull();
      expect(option.textContent).toContain("All-In Episode");

      await act(async () => {
        option.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, cancelable: true })
        );
      });

      const urlInput = container.querySelector(
        'input[type="url"]'
      ) as HTMLInputElement;
      expect(urlInput.value).toBe(
        "https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0"
      );

      const openLink = container.querySelector(
        'a[href="https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0"]'
      );
      expect(openLink).not.toBeNull();
      expect(openLink?.textContent).toContain("Open video");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("resets loading state and shows recent videos when clearing an in-flight search", async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/video-assets/published")) {
        return Promise.resolve(
          Response.json({
            data: [
              {
                asset_id: "202611302216551184caa996390ef0",
                title: "All-In Episode",
                thumbnail_url: "https://example.com/thumb.jpg",
              },
            ],
          })
        );
      }

      if (url.startsWith("/api/search/videos")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<Harness />);
      });

      const combobox = container.querySelector(
        'input[role="combobox"]'
      ) as HTMLInputElement;

      await act(async () => {
        combobox.focus();
      });

      expect(container.textContent).toContain("All-In Episode");

      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(combobox, "ep");
        combobox.dispatchEvent(new Event("input", { bubbles: true }));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/search/videos?q=ep&limit=8",
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
      expect(container.textContent).toContain("Searching videos…");

      const clearButton = container.querySelector(
        'button[aria-label="Clear video search"]'
      ) as HTMLButtonElement;
      expect(clearButton).not.toBeNull();

      await act(async () => {
        clearButton.click();
      });

      expect(container.textContent).not.toContain("Loading videos…");
      expect(container.textContent).not.toContain("Searching videos…");
      expect(container.textContent).toContain("All-In Episode");

      await act(async () => {
        combobox.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        combobox.blur();
      });
      await act(async () => {
        combobox.focus();
      });

      expect(container.textContent).not.toContain("Loading videos…");
      expect(container.textContent).not.toContain("Searching videos…");
      expect(container.textContent).toContain("All-In Episode");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
