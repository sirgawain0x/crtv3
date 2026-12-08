import { normalizeEnvSecret } from "@/lib/sdk/livepeer/studioAuth";
import { resolveVideoProviderId } from "@/lib/video-provider/config";
import { serverLogger } from "@/lib/utils/logger";

export const LIVEPEER_WEBHOOK_SECRET_MISSING_LOG =
  "LIVEPEER_WEBHOOK_SECRET is not configured; rejecting Livepeer webhook (401)";

let loggedMissingWebhookSecret = false;

export function isLivepeerWebhookSecretConfigured(): boolean {
  return Boolean(normalizeEnvSecret(process.env.LIVEPEER_WEBHOOK_SECRET));
}

/** Logs once per process when inbound Livepeer webhooks cannot be verified. */
export function logLivepeerWebhookSecretMissingOnce(): void {
  if (loggedMissingWebhookSecret) {
    return;
  }
  loggedMissingWebhookSecret = true;
  serverLogger.error(LIVEPEER_WEBHOOK_SECRET_MISSING_LOG);
}

/** Test helper — reset missing-secret log dedupe. */
export function resetLivepeerWebhookSecretMissingLogForTests(): void {
  loggedMissingWebhookSecret = false;
}

/** Server startup diagnosability when VIDEO_PROVIDER is livepeer (default). */
export function warnLivepeerWebhookSecretAtStartup(): void {
  if (resolveVideoProviderId() !== "livepeer") {
    return;
  }
  if (isLivepeerWebhookSecretConfigured()) {
    return;
  }
  logLivepeerWebhookSecretMissingOnce();
}