import type { ComponentProps } from 'react';
import type { Src } from '@livepeer/react';
import type * as Player from '@livepeer/react/player';
import { frameworksHlsDiagnostics } from './hls-diagnostics';

export type PlayerHlsConfig = NonNullable<ComponentProps<typeof Player.Video>['hlsConfig']>;

type LoadPolicy = NonNullable<PlayerHlsConfig['manifestLoadPolicy']>['default'];
type RetryPolicy = NonNullable<LoadPolicy['errorRetry']>;
type LoaderResponseArg = Parameters<NonNullable<RetryPolicy['shouldRetry']>>[3];

export function isVerifiedFrameworksHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.frameworks.network') &&
      !parsed.username &&
      !parsed.password &&
      (!parsed.port || parsed.port === '443')
    );
  } catch {
    return false;
  }
}

export function isFrameworksPlaybackSources(
  sources: Src[] | null | undefined,
): boolean {
  return Boolean(
    sources?.some(
      (source) => typeof source?.src === 'string' && isVerifiedFrameworksHost(source.src),
    ),
  );
}

export function extractFrameworksProviderTokens(
  sources: Src[] | null | undefined,
): Set<string> {
  const tokens = new Set<string>();
  if (!sources) return tokens;

  for (const source of sources) {
    if (typeof source?.src !== 'string' || !isVerifiedFrameworksHost(source.src)) {
      continue;
    }
    try {
      const parsed = new URL(source.src);
      for (const token of parsed.searchParams.getAll('tkn')) {
        if (token) tokens.add(token);
      }
    } catch {
      // Ignore malformed source entries; isVerifiedFrameworksHost already guards URL parsing.
    }
  }

  return tokens;
}

/**
 * Remove duplicate `tkn` parameters appended by the Livepeer Player SDK on verified FrameWorks
 * URLs while preserving the provider-issued `tkn`, `fwjwt`, and all other query parameters.
 */
export function normalizeFrameworksHlsUrl(
  rawUrl: string,
  providerTokens?: ReadonlySet<string>,
): string {
  if (!isVerifiedFrameworksHost(rawUrl)) {
    return rawUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const tknValues = parsed.searchParams.getAll('tkn');
  if (tknValues.length <= 1) {
    return rawUrl;
  }

  const keptTkn =
    (providerTokens?.size
      ? tknValues.find((value) => providerTokens.has(value))
      : undefined) ?? tknValues[0];

  const nextParams = new URLSearchParams();
  let emittedTkn = false;

  for (const [key, value] of parsed.searchParams.entries()) {
    if (key === 'tkn') {
      if (!emittedTkn) {
        nextParams.append('tkn', keptTkn);
        emittedTkn = true;
      }
      continue;
    }
    nextParams.append(key, value);
  }

  parsed.search = nextParams.toString();
  return parsed.toString();
}

export function shouldRetryFrameworksHlsRequest(
  retryConfig: RetryPolicy | null | undefined,
  retryCount: number,
  isTimeout: boolean,
  loaderResponse: LoaderResponseArg,
): boolean {
  if (!retryConfig || retryCount >= retryConfig.maxNumRetry) {
    return false;
  }

  const status = loaderResponse?.code;

  // Never retry client/auth denials (401/403/4xx).
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return false;
  }

  if (isTimeout) {
    return true;
  }

  // Retry transient server errors including HTTP 503.
  if (typeof status === 'number' && status >= 500 && status < 600) {
    return true;
  }

  if (status === 0 && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }

  return false;
}

export type BuildFrameworksHlsConfigOptions = {
  manifestTimeoutMs?: number;
  enableDiagnostics?: boolean;
  baseConfig?: PlayerHlsConfig;
};

/**
 * Build an `hlsConfig` for FrameWorks HLS playback without altering Livepeer-hosted URLs or
 * Livepeer header authentication.
 */
export function buildFrameworksHlsConfig(
  sources: Src[] | null | undefined,
  options?: BuildFrameworksHlsConfigOptions,
): PlayerHlsConfig | undefined {
  if (!isFrameworksPlaybackSources(sources)) {
    return options?.baseConfig;
  }

  const providerTokens = extractFrameworksProviderTokens(sources);
  const diagnosticsEnabled =
    options?.enableDiagnostics ??
    (typeof window !== 'undefined' &&
      window.location.hostname === 'staging.tv.creativeplatform.xyz');
  const diagnostics = diagnosticsEnabled
    ? frameworksHlsDiagnostics(sources ?? [])
    : undefined;
  const manifestTimeoutMs = options?.manifestTimeoutMs ?? 30_000;
  const baseXhrSetup = options?.baseConfig?.xhrSetup;

  const manifestRetry: RetryPolicy = {
    maxNumRetry: 3,
    retryDelayMs: 1000,
    maxRetryDelayMs: 8000,
    backoff: 'exponential',
    shouldRetry: shouldRetryFrameworksHlsRequest,
  };

  const playlistRetry: RetryPolicy = {
    maxNumRetry: 2,
    retryDelayMs: 1000,
    maxRetryDelayMs: 6000,
    backoff: 'exponential',
    shouldRetry: shouldRetryFrameworksHlsRequest,
  };

  const fragRetry: RetryPolicy = {
    maxNumRetry: 3,
    retryDelayMs: 1000,
    maxRetryDelayMs: 8000,
    backoff: 'exponential',
    shouldRetry: shouldRetryFrameworksHlsRequest,
  };

  const xhrSetup: NonNullable<PlayerHlsConfig['xhrSetup']> = async (xhr, url) => {
    const normalizedUrl = normalizeFrameworksHlsUrl(url, providerTokens);
    if (normalizedUrl !== url && !xhr.readyState) {
      xhr.open('GET', normalizedUrl, true);
    }

    if (baseXhrSetup) {
      await baseXhrSetup(xhr, normalizedUrl);
    }

    if (diagnostics?.xhrSetup) {
      diagnostics.xhrSetup(xhr, normalizedUrl);
    }
  };

  return {
    ...options?.baseConfig,
    manifestLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: Math.min(manifestTimeoutMs, 15_000),
        maxLoadTimeMs: manifestTimeoutMs,
        timeoutRetry: manifestRetry,
        errorRetry: manifestRetry,
      },
    },
    playlistLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 15_000,
        maxLoadTimeMs: 20_000,
        timeoutRetry: playlistRetry,
        errorRetry: playlistRetry,
      },
    },
    fragLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 15_000,
        maxLoadTimeMs: 20_000,
        timeoutRetry: fragRetry,
        errorRetry: fragRetry,
      },
    },
    xhrSetup,
  };
}
