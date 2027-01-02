/**
 * Base PAYG eth_getLogs must remain below the 10,000-block inclusive limit.
 * Leave headroom for provider-specific range rules and share a cap across callers.
 */
export const RPC_LOG_MAX_BLOCKS = 8_000n;

export function clampLogChunkSize(requested: bigint): bigint {
  if (requested <= 0n) return 1n;
  return requested > RPC_LOG_MAX_BLOCKS ? RPC_LOG_MAX_BLOCKS : requested;
}

/** Inclusive range, including genesis if the chain has fewer blocks. */
export function recentLogRange(toBlock: bigint, requested: bigint) {
  const span = clampLogChunkSize(requested);
  return {
    fromBlock: toBlock >= span - 1n ? toBlock - span + 1n : 0n,
    toBlock,
  };
}
