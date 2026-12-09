import "server-only";

import { livepeerStudioApiPath } from "@/lib/livepeer/studio-api-path";
import { resolveLivepeerStudioAuthToken } from "@/lib/sdk/livepeer/studioAuth";
import type { StreamSession } from "@/lib/video-provider/types";

function authHeaders(): HeadersInit {
  const token = resolveLivepeerStudioAuthToken();
  if (!token) {
    throw new Error("LIVEPEER_NOT_CONFIGURED");
  }
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

/**
 * GET /api/session/{id} — Livepeer Studio OpenAPI (`getSession`); Session.parentId is the parent stream.
 * @see https://docs.livepeer.org/api-reference/session/get
 */
export function livepeerSessionRequestUrl(sessionId: string): string {
  const trimmed = sessionId.trim();
  return livepeerStudioApiPath(`/session/${encodeURIComponent(trimmed)}`);
}

export async function getLivepeerSessionOrNull(
  sessionId: string,
): Promise<StreamSession | null> {
  const trimmed = sessionId.trim();
  if (!trimmed || trimmed.length > 128) {
    return null;
  }

  const res = await fetch(livepeerSessionRequestUrl(trimmed), {
    headers: authHeaders(),
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to fetch Livepeer session: ${res.status} ${text}`);
  }

  const data = (await res.json()) as Record<string, unknown>;
  const session = (data.session as StreamSession | undefined) ?? (data as StreamSession);
  if (!session?.id) {
    return { ...session, id: trimmed };
  }
  return session;
}