import {
  frameworksApiToken,
  frameworksGraphqlUrl,
} from "./config";
import { VideoProviderNotConfiguredError } from "./errors";

type GraphqlResponse<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

async function readHttpBody(res: Response): Promise<string> {
  if (typeof res.text === "function") {
    return res.text();
  }
  if (typeof res.json === "function") {
    const parsed = await res.json();
    return parsed != null ? JSON.stringify(parsed) : "";
  }
  return "";
}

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

  const rawText = await readHttpBody(res);
  let body: GraphqlResponse<T> = {};
  if (rawText) {
    try {
      body = JSON.parse(rawText) as GraphqlResponse<T>;
    } catch {
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          throw new Error(
            `FrameWorks GraphQL request failed (transient): ${res.status} invalid JSON body`,
          );
        }
        throw new Error(`FrameWorks GraphQL HTTP ${res.status}`);
      }
      throw new Error("FrameWorks GraphQL returned invalid JSON");
    }
  }

  if (!res.ok) {
    const message =
      body.errors?.map((e) => e.message).join("; ") ||
      `FrameWorks GraphQL HTTP ${res.status}`;
    if (res.status === 429 || res.status >= 500) {
      throw new Error(`FrameWorks GraphQL request failed (transient): ${res.status} ${message}`);
    }
    throw new Error(message);
  }

  if (body.errors?.length) {
    const message = body.errors.map((e) => e.message).join("; ");
    throw new Error(message);
  }
  if (!body.data) {
    throw new Error("FrameWorks GraphQL returned empty data");
  }
  return body.data;
}