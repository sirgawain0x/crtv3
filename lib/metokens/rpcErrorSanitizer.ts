export type StockVaultRpcMethod =
  | 'eth_getBlockByNumber'
  | 'eth_blockNumber'
  | 'eth_getLogs'
  | 'unknown';

export interface SanitizedRpcError {
  method: StockVaultRpcMethod;
  httpStatus?: number;
  rpcCode?: number;
}

const ALLOWED_METHODS = new Set<StockVaultRpcMethod>([
  'eth_getBlockByNumber',
  'eth_blockNumber',
  'eth_getLogs',
]);

const MAX_CAUSE_DEPTH = 8;

function toAllowedMethod(value: unknown): StockVaultRpcMethod | undefined {
  if (typeof value !== 'string') return undefined;
  return ALLOWED_METHODS.has(value as StockVaultRpcMethod)
    ? (value as StockVaultRpcMethod)
    : undefined;
}

function toHttpStatus(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value >= 100 && value <= 599 ? value : undefined;
}

function toFiniteInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value)
    ? value
    : undefined;
}

function extractRpcCodeFromDetails(details: unknown): number | undefined {
  if (typeof details !== 'string') return undefined;
  const trimmed = details.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const nestedError = parsed.error as Record<string, unknown> | undefined;
    const nestedCode = toFiniteInt(nestedError?.code);
    if (nestedCode !== undefined) return nestedCode;
    if (parsed.jsonrpc !== undefined) {
      return toFiniteInt(parsed.code);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extracts strictly bounded, non-sensitive diagnostics from RPC/HTTP errors.
 * Only allows allowlisted method names, numeric HTTP status codes (100..599),
 * and numeric JSON-RPC error codes—never endpoint URLs, headers, or raw messages.
 */
export function extractSanitizedRpcError(
  err: unknown,
  fallbackMethod?: StockVaultRpcMethod
): SanitizedRpcError {
  let method = toAllowedMethod(fallbackMethod);
  let httpStatus: number | undefined;
  let rpcCode: number | undefined;

  const seen = new Set<unknown>();
  let current: unknown = err;
  let depth = 0;

  while (
    current &&
    typeof current === 'object' &&
    depth < MAX_CAUSE_DEPTH &&
    !seen.has(current)
  ) {
    seen.add(current);
    const record = current as Record<string, unknown>;

    if (method === undefined) {
      const body = record.body as Record<string, unknown> | undefined;
      method = toAllowedMethod(body?.method);
    }

    if (httpStatus === undefined) {
      const response = record.response as Record<string, unknown> | undefined;
      httpStatus =
        toHttpStatus(record.status) ??
        toHttpStatus(record.statusCode) ??
        toHttpStatus(response?.status);
    }

    if (rpcCode === undefined) {
      const nestedError = record.error as Record<string, unknown> | undefined;
      const nestedData = record.data as Record<string, unknown> | undefined;
      rpcCode =
        toFiniteInt(record.code) ??
        toFiniteInt(nestedError?.code) ??
        toFiniteInt(nestedData?.code) ??
        extractRpcCodeFromDetails(record.details);
    }

    current = record.cause;
    depth += 1;
  }

  return {
    method: method ?? 'unknown',
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(rpcCode !== undefined ? { rpcCode } : {}),
  };
}

export function formatSanitizedRpcError(info: SanitizedRpcError): string {
  return `method=${info.method} httpStatus=${info.httpStatus ?? 'none'} rpcCode=${info.rpcCode ?? 'none'}`;
}
