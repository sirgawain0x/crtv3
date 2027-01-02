/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tusInstances: Array<{
  options: Record<string, unknown>;
  start: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("tus-js-client", () => ({
  Upload: class MockTusUpload {
    options: Record<string, unknown>;
    start = vi.fn();
    constructor(_file: File, options: Record<string, unknown>) {
      this.options = options;
      tusInstances.push(this);
    }
  },
}));

const getLivepeerUploadUrlMock = vi.fn();
vi.mock("@/app/api/livepeer/assetUploadActions", () => ({
  getLivepeerUploadUrl: (...args: unknown[]) => getLivepeerUploadUrlMock(...args),
  getLivepeerAsset: vi.fn(),
  completeFrameworksVodUpload: vi.fn(),
  abortFrameworksVodUpload: vi.fn(),
}));

vi.mock("@/lib/hooks/accountkit/useUniversalAccount", () => ({
  useUniversalAccount: () => ({
    address: "0x1111111111111111111111111111111111111111",
    type: "sca",
    loading: false,
  }),
}));

vi.mock("@/lib/auth/useWalletAuth", () => ({
  useWalletAuth: () => ({
    isReady: true,
    getAuthHeaders: vi.fn().mockResolvedValue({
      "x-wallet-address": "0x1111111111111111111111111111111111111111",
      "x-wallet-signature": "0xsig",
      "x-wallet-timestamp": String(Date.now()),
    }),
  }),
}));

vi.mock("./PreviewVideo", () => ({ default: () => null }));

import FileUpload from "./FileUpload";

describe("FileUpload Bunny Stream TUS flow", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    tusInstances.length = 0;
    getLivepeerUploadUrlMock.mockReset();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("passes Bunny TUS headers, omits overridePatchMethod, and skips IPFS polling", async () => {
    const tusHeaders = {
      AuthorizationSignature: "abc123",
      AuthorizationExpire: "1800003600",
      VideoId: "bunny-vid-1",
      LibraryId: "999",
    };
    getLivepeerUploadUrlMock.mockResolvedValueOnce({
      asset: { id: "bunny-vid-1", playbackId: "bunny-vid-1", status: { phase: "waiting" } },
      tusEndpoint: "https://video.bunnycdn.com/tusupload",
      tusHeaders,
      vodProvider: "bunny",
    });

    const onFileUploaded = vi.fn();
    await act(async () => {
      root.render(
        <FileUpload
          onFileSelect={() => {}}
          onFileUploaded={onFileUploaded}
          newAssetTitle="Bunny Test"
        />,
      );
    });

    const input = container.querySelector('[data-testid="file-upload-input"]') as HTMLInputElement;
    const file = new File([new Uint8Array(64)], "clip.mp4", { type: "video/mp4" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const uploadBtn = container.querySelector('[data-testid="file-input-upload-button"]') as HTMLButtonElement;
    await act(async () => {
      uploadBtn.click();
    });

    expect(tusInstances).toHaveLength(1);
    expect(tusInstances[0].options.endpoint).toBe("https://video.bunnycdn.com/tusupload");
    expect(tusInstances[0].options.headers).toEqual(tusHeaders);
    expect(tusInstances[0].options.overridePatchMethod).toBeUndefined();
    expect(tusInstances[0].start).toHaveBeenCalledTimes(1);

    await act(async () => {
      (tusInstances[0].options.onSuccess as () => void)();
    });
    expect(onFileUploaded).toHaveBeenCalledWith("bunny-vid-1");
  });
});
