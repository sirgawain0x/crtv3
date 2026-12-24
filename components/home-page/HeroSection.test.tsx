/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HeroSection from "./HeroSection";

const context = vi.hoisted(() => ({
  currentPlayingId: "",
  setCurrentPlayingId: vi.fn(),
}));
vi.mock("@/context/VideoContext", () => ({ useVideo: () => context }));

let root: Root;
let container: HTMLDivElement;
let video: HTMLVideoElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  context.currentPlayingId = "";
  container = document.createElement("div");
  root = createRoot(container);
  act(() => root.render(<HeroSection />));
  video = container.querySelector("video")!;
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("plays the local intro directly on tap without autoplay or looping", () => {
  expect(video.getAttribute("src")).toBe("/creative-intro.mp4");
  expect(video.preload).toBe("none");
  expect(video.autoplay).toBe(false);
  expect(video.loop).toBe(false);
  expect(video.playsInline).toBe(true);
  const play = vi.spyOn(video, "play").mockResolvedValue();
  act(() => container.querySelector("button")!.click());
  expect(play).toHaveBeenCalledOnce();
  act(() => { video.dispatchEvent(new Event("play")); });
  expect(video.controls).toBe(true);
  expect(container.querySelector("button")).toBeNull();
});

it("pauses when another video starts", () => {
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
  context.currentPlayingId = "another-video";
  act(() => root.render(<HeroSection />));
  expect(pause).toHaveBeenCalledOnce();
});

it("offers manual recovery on a media error", () => {
  const load = vi.spyOn(video, "load").mockImplementation(() => {});
  act(() => { video.dispatchEvent(new Event("error")); });
  expect(load).not.toHaveBeenCalled();
  act(() => container.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(load).toHaveBeenCalledOnce();
  expect(container.querySelector('[aria-label="Play hero video"]')).toBeTruthy();
});
