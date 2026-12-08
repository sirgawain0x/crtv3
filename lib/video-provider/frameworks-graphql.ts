import {
  frameworksApiToken,
  frameworksGraphqlUrl,
} from "./config";
import { VideoProviderNotConfiguredError } from "./errors";

type GraphqlResponse<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

export async function frameworksGraphqlRequest<T>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const token = frameworksApiToken();
  if (!token) {
    throw new VideoProviderNotConfiguredError("frameworks");
  }

  const res = await fetch(frameworksGraphqlUrl(), {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });

  const body = (await res.json()) as GraphqlResponse<T>;
  if (!res.ok || body.errors?.length) {
    const message =
      body.errors?.map((e) => e.message).join("; ") ||
      `FrameWorks GraphQL HTTP ${res.status}`;
    if (res.status === 429 || res.status >= 500) {
      throw new Error(`FrameWorks GraphQL request failed (transient): ${res.status} ${message}`);
    }
    throw new Error(message);
  }
  if (!body.data) {
    throw new Error("FrameWorks GraphQL returned empty data");
  }
  return body.data;
}
