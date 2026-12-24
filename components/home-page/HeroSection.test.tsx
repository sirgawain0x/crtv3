/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HERO_BUTTONS, HERO_NAME } from "@/context/context";

const mocks = vi.hoisted(() => ({
  fetchSession: vi.fn(),
  retryFn: vi.fn(),
  playFn: vi.fn(),
  getErrorFn: vi.fn<() => string | null>(() => null),
  setMutedFn: vi.fn(),
  latestOnStateChange: null as
    | ((state: string, ctx?: Record<string, unknown>) => void)
    | null,
}));

vi.mock("@livepeer-frameworks/player-react/player.css", () => ({}));

vi.mock("@livepeer-frameworks/player-react", () => {
  const Player = React.forwardRef<any, any>(({ onStateChange }, ref) => {
    mocks.latestOnStateChange = onStateChange ?? null;
    const videoRef = React.useRef<HTMLVideoElement | null>(null);

    React.useImperativeHandle(ref, () => ({
      retry: mocks.retryFn,
      play: mocks.playFn,
      getError: mocks.getErrorFn,
      setMuted: mocks.setMutedFn,
      getVideoElement: () => videoRef.current,
    }));

    return (
      <div data-testid="mock-fw-sdk-player">
        <video ref={videoRef} data-testid="mock-fw-video" />
      </div>
    );
  });
  Player.displayName = "MockFrameworksPlayer";
  return { Player, PlayerManager: class {} };
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/video-provider/frameworks/playback-session", () => ({
  fetchFrameworksPlaybackSession: mocks.fetchSession,
}));

vi.mock("@/context/VideoContext", () => ({
  useVideo: () => ({
    currentPlayingId: "",
    setCurrentPlayingId: vi.fn(),
  }),
}));

vi.mock("../Player/HeroPlayer", () => ({
  HeroPlayer: () => <div data-testid="mock-livepeer-hero-player" />,
}));

vi.mock("../Player/CreativeBrandOverlay", () => ({
  CreativeBrandOverlay: () => <div data-testid="mock-brand-overlay" />,
}));

import HeroSection from "./HeroSection";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.fetchSession.mockReset();
  mocks.retryFn.mockReset();
  mocks.playFn.mockReset();
  mocks.getErrorFn.mockReset();
  mocks.getErrorFn.mockReturnValue(null);
  mocks.setMutedFn.mockReset();
  mocks.latestOnStateChange = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function pressPlay() {
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Play hero video"]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
}

describe("HeroSection", () => {
  it("waits for Play before requesting a session and leaves looping off", async () => {
    mocks.fetchSession.mockResolvedValue({ contentId: "hero-fw-id", viewerJwt: "es256.jwt" });
    await act(async () => {
      root.render(<HeroSection videoProvider="frameworks" />);
    });
    expect(mocks.fetchSession).not.toHaveBeenCalled();
    expect(container.querySelector("video")).toBeNull();
    await pressPlay();
    expect(mocks.fetchSession).toHaveBeenCalledTimes(1);
    expect(container.querySelector("video")?.loop).toBe(false);
  });

  it("does not loop fetchFrameworksPlaybackSession when gateway returns a non-public stream error", async () => {
    mocks.fetchSession.mockResolvedValue({
      contentId: "hero-fw-id",
      viewerJwt: "es256.jwt",
    });

    await act(async () => {
      root.render(<HeroSection videoProvider="frameworks" />);
    });
    await pressPlay();

    expect(mocks.fetchSession).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[data-testid="creative-frameworks-player"]'),
    ).not.toBeNull();

    await act(async () => {
      mocks.latestOnStateChange?.("gateway_error", {
        error: "This stream isn't public yet",
      });
    });

    expect(mocks.fetchSession).toHaveBeenCalledTimes(1);
    expect(mocks.retryFn).not.toHaveBeenCalled();

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("This stream isn't public yet");

    const retryBtn = alert?.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });
    expect(mocks.fetchSession).toHaveBeenCalledTimes(2);
  });

  it("preserves hero headline and CTA buttons when session fetch fails and supports manual retry", async () => {
    mocks.fetchSession
      .mockRejectedValueOnce(new Error("Playback authorization unavailable (429)"))
      .mockResolvedValueOnce({
        contentId: "hero-fw-id",
        viewerJwt: "es256.jwt",
      });

    await act(async () => {
      root.render(<HeroSection videoProvider="frameworks" />);
    });

    await pressPlay();
    expect(container.textContent).toContain(HERO_NAME.first);
    const primaryLink = Array.from(container.querySelectorAll("a")).find((a) =>
      a.textContent?.includes(HERO_BUTTONS.primary.text),
    );
    expect(primaryLink).not.toBeUndefined();

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Unable to load hero video");
    expect(alert?.textContent).toContain("Failed to load video.");

    const retryBtn = alert?.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });

    expect(mocks.fetchSession).toHaveBeenCalledTimes(2);
    expect(
      container.querySelector('[data-testid="creative-frameworks-player"]'),
    ).not.toBeNull();
  });
});
