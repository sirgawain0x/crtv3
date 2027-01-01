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
});
