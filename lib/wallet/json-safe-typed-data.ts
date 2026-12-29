/**
 * Privy's toViemAccount signs via eth_signTypedData_v4, which JSON-serializes
 * params. Convert BigInt fields to numbers/strings so signing does not throw
 * "Do not know how to serialize a BigInt".
 */
function jsonSafeTypedDataValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) &&
      value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(jsonSafeTypedDataValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = jsonSafeTypedDataValue(v);
    }
    return out;
  }
  return value;
}

export function toJsonSafeTypedData<T>(typedData: T): T {
  return jsonSafeTypedDataValue(typedData) as T;
}
