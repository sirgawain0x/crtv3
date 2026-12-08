import { serverLogger } from "@/lib/utils/logger";

export const FRAMEWORKS_WEBHOOK_SECRET_MISSING_LOG =
  "FRAMEWORKS_WEBHOOK_SECRET is not configured; rejecting FrameWorks webhook (401)";

let loggedMissingWebhookSecret = false;

export function isFrameworksWebhookSecretConfigured(): boolean {
  return Boolean(process.env.FRAMEWORKS_WEBHOOK_SECRET?.trim());
}

export function logFrameworksWebhookSecretMissingOnce(): void {
  if (loggedMissingWebhookSecret) {
    return;
  }
  loggedMissingWebhookSecret = true;
  serverLogger.error(FRAMEWORKS_WEBHOOK_SECRET_MISSING_LOG);
}

export function resetFrameworksWebhookSecretMissingLogForTests(): void {
  loggedMissingWebhookSecret = false;
}