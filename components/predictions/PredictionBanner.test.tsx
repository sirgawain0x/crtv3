// @vitest-environment jsdom
/* global globalThis */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    onLoad,
    className,
  }: {
    src: string;
    alt: string;
    onLoad?: () => void;
    className?: string;
  }) => <img src={src} alt={alt} className={className} onLoad={onLoad} />,
}));

import { PredictionBanner } from "./PredictionBanner";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PredictionBanner", () => {
  it("renders a loading skeleton before the optimized PNG banner loads, then reveals the image", async () => {
    await act(async () => {
      root.render(<PredictionBanner />);
    });

    expect(
      container.querySelector('[aria-label="Loading predictions banner"]'),
    ).not.toBeNull();

    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("/images/prediction_banner.png");
    expect(img.className).toContain("opacity-0");

    await act(async () => {
      img.dispatchEvent(new Event("load"));
    });

    expect(
      container.querySelector('[aria-label="Loading predictions banner"]'),
    ).toBeNull();
    expect(img.className).toContain("opacity-100");
  });
});
