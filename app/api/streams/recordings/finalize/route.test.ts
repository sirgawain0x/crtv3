import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bot: vi.fn(),
  rate: vi.fn(),
  auth: vi.fn(),
  linked: vi.fn(),
  from: vi.fn(),
  finalize: vi.fn(),
}));

vi.mock("@/lib/middleware/botIdGuard", () => ({
  requireHumanOrVerifiedBot: mocks.bot,
}));

vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: { standard: mocks.rate },
}));

vi.mock("@/lib/auth/require-wallet", () => ({
  requireWalletAuth: mocks.auth,
  WalletAuthError: class extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock("@/lib/utils/linked-identity", () => ({
  isPermittedSigner: mocks.linked,
}));

vi.mock("@/lib/sdk/supabase/service", () => ({
  createServiceClient: vi.fn(async () => ({ from: mocks.from })),
}));

vi.mock("@/services/livestream-recordings", () => ({
  finalizeStreamRecordings: mocks.finalize,
}));

import { POST } from "./route";

const owner = "0x" + "a".repeat(40);
const stranger = "0x" + "b".repeat(40);

describe("POST /api/streams/recordings/finalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bot.mockResolvedValue({ allowed: true });
    mocks.rate.mockResolvedValue(null);
    mocks.linked.mockResolvedValue(false);
    mocks.finalize.mockResolvedValue({ created: 1, skipped: 0 });
    mocks.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { creator_id: owner, stream_id: "stream-1" },
        error: null,
      }),
    });
  });

  function request(body: unknown, caller = owner) {
    mocks.auth.mockResolvedValue({ address: caller });
    return POST(
      new NextRequest("https://example.invalid/api/streams/recordings/finalize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  it("returns 403 when caller does not own the stream", async () => {
    const response = await request({ streamId: "stream-1" }, stranger);
    expect(response.status).toBe(403);
    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it("finalizes recordings for the stream owner", async () => {
    const response = await request({ streamId: "stream-1" }, owner);
    expect(response.status).toBe(200);
    expect(mocks.finalize).toHaveBeenCalledWith("stream-1");
  });
});