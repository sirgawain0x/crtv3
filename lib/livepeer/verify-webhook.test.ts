import { createHmac } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({
  error: vi.fn(),
}));

vi.mock("@/lib/utils/logger", () => ({
  serverLogger: logger,
}));

describe("verifyLivepeerWebhookSignature", () => {
  beforeEach(() => {
    vi.resetModules();
    logger.error.mockReset();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const { resetLivepeerWebhookSecretMissingLogForTests } = await import(
      "./livepeer-webhook-secret"
    );
    resetLivepeerWebhookSecretMissingLogForTests();
  });

  it("rejects when LIVEPEER_WEBHOOK_SECRET is unset and logs once", async () => {
    vi.stubEnv("LIVEPEER_WEBHOOK_SECRET", "");
    const { verifyLivepeerWebhookSignature } = await import("./verify-webhook");
    const { LIVEPEER_WEBHOOK_SECRET_MISSING_LOG } = await import(
      "./livepeer-webhook-secret"
    );

    expect(
      verifyLivepeerWebhookSignature('{"event":"test"}', "t=1,v1=abc"),
    ).toBe(false);
    expect(
      verifyLivepeerWebhookSignature('{"event":"test2"}', "t=2,v1=def"),
    ).toBe(false);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(LIVEPEER_WEBHOOK_SECRET_MISSING_LOG);
  });

  it("rejects when signature header is missing", async () => {
    vi.stubEnv("LIVEPEER_WEBHOOK_SECRET", "test-secret");
    const { verifyLivepeerWebhookSignature } = await import("./verify-webhook");
    expect(verifyLivepeerWebhookSignature("{}", null)).toBe(false);
  });

  it("accepts a valid v1 signature", async () => {
    vi.stubEnv("LIVEPEER_WEBHOOK_SECRET", "test-secret");
    const body = '{"event":"asset.ready"}';
    const timestamp = "1700000000";
    const sig = createHmac("sha256", "test-secret")
      .update(`${timestamp}.${body}`)
      .digest("hex");
    const { verifyLivepeerWebhookSignature } = await import("./verify-webhook");
    expect(
      verifyLivepeerWebhookSignature(body, `t=${timestamp},v1=${sig}`),
    ).toBe(true);
  });
});