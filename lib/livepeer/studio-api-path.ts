import "server-only";

import { livepeerStudioApiBaseUrl } from "@/lib/sdk/livepeer/studioAuth";

/** Same `/api/...` prefix as `livepeer-provider.ts` (`/api/stream`, `/api/asset`). */
export function livepeerStudioApiPath(suffix: string): string {
  const normalized = suffix.startsWith("/") ? suffix : `/${suffix}`;
  return `${livepeerStudioApiBaseUrl()}/api${normalized}`;
}