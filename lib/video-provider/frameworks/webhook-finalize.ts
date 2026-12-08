import { finalizeStreamRecordings } from "@/services/livestream-recordings";
import type { FrameworksWebhookEvent } from "@/lib/video-provider/frameworks/handle-frameworks-webhook";
import { FrameworksWebhookRetryableError } from "@/lib/video-provider/frameworks/webhook-errors";
import { toFrameworksStreamNodeId } from "@/lib/video-provider/frameworks/stream-id";

export function frameworksWebhookEventRequiresFinalize(eventType: string): boolean {
  return eventType === "stream.idle";
}

export function resolveFrameworksWebhookStreamNodeId(
  data: Record<string, unknown>,
): string | null {
  const raw = data.streamId;
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  return toFrameworksStreamNodeId(trimmed);
}

/**
 * Idempotent finalize after receipt commit (safe on webhook duplicate redelivery).
 */
export async function finalizeFrameworksWebhookEvent(
  event: FrameworksWebhookEvent,
): Promise<void> {
  if (!frameworksWebhookEventRequiresFinalize(event.type)) {
    return;
  }

  const streamId = resolveFrameworksWebhookStreamNodeId(event.data);
  if (!streamId) {
    throw new FrameworksWebhookRetryableError(
      "Finalize-bearing webhook is missing streamId",
    );
  }

  const result = await finalizeStreamRecordings(streamId);
  if (result.error) {
    throw new FrameworksWebhookRetryableError(result.error);
  }
}