import { describe, expect, it } from 'vitest';
import {
  HttpRequestError,
  InvalidParamsRpcError,
  RpcRequestError,
  TimeoutError,
} from 'viem';
import {
  extractSanitizedRpcError,
  formatSanitizedRpcError,
} from './rpcErrorSanitizer';

describe('rpcErrorSanitizer', () => {
  it('extracts allowlisted method, HTTP status, and JSON-RPC error code from viem HttpRequestError without leaking URL, credentials, or raw message', () => {
    const err = new HttpRequestError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      headers: { Authorization: 'Bearer SECRET_TOKEN' },
      body: { method: 'eth_getBlockByNumber', params: ['finalized', false] },
      status: 403,
      details: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: {
          code: -32600,
          message: 'Unspecified origin not on whitelist.',
        },
      }),
    });

    const extracted = extractSanitizedRpcError(err, 'eth_getBlockByNumber');
    expect(extracted).toEqual({
      method: 'eth_getBlockByNumber',
      httpStatus: 403,
      rpcCode: -32600,
    });

    const formatted = formatSanitizedRpcError(extracted);
    expect(formatted).toBe(
      'method=eth_getBlockByNumber httpStatus=403 rpcCode=-32600'
    );
    expect(formatted).not.toContain('SUPER_SECRET_KEY');
    expect(formatted).not.toContain('SECRET_TOKEN');
    expect(formatted).not.toContain('alchemy.com');
    expect(formatted).not.toContain('Unspecified origin');
  });

  it('extracts JSON-RPC code and body.method from wrapped RpcRequestError cause chain without leaking URL', () => {
    const httpCause = new HttpRequestError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      body: { method: 'eth_getLogs' },
      status: 400,
    });
    const rpcErr = new RpcRequestError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      body: { method: 'eth_getLogs' },
      error: { code: -32602, message: 'Log response size exceeded secret limit' },
    });
    const wrappedWithHttpCause = new InvalidParamsRpcError(
      Object.assign(rpcErr, { cause: httpCause })
    );

    const extractedFromChain = extractSanitizedRpcError(wrappedWithHttpCause);
    expect(extractedFromChain).toEqual({
      method: 'eth_getLogs',
      httpStatus: 400,
      rpcCode: -32602,
    });

    const rpcOnly = new InvalidParamsRpcError(
      new RpcRequestError({
        url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
        body: { method: 'eth_getLogs' },
        error: { code: -32602, message: 'Log response size exceeded secret limit' },
      })
    );
    const extractedWithFallback = extractSanitizedRpcError(
      rpcOnly,
      'eth_getLogs'
    );
    expect(extractedWithFallback).toEqual({
      method: 'eth_getLogs',
      rpcCode: -32602,
    });
    expect(extractedWithFallback.httpStatus).toBeUndefined();

    const formatted = formatSanitizedRpcError(extractedWithFallback);
    expect(formatted).toBe('method=eth_getLogs httpStatus=none rpcCode=-32602');
    expect(formatted).not.toContain('SUPER_SECRET_KEY');
    expect(formatted).not.toContain('Log response size');
  });

  it('handles TimeoutError and plain Errors with URL/secret messages without leaking', () => {
    const timeoutErr = new TimeoutError({
      url: 'https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY',
      body: { method: 'eth_getBlockByNumber' },
    });
    expect(extractSanitizedRpcError(timeoutErr, 'eth_getBlockByNumber')).toEqual({
      method: 'eth_getBlockByNumber',
    });
    expect(
      formatSanitizedRpcError(
        extractSanitizedRpcError(timeoutErr, 'eth_getBlockByNumber')
      )
    ).toBe('method=eth_getBlockByNumber httpStatus=none rpcCode=none');

    const plainErr = new Error(
      'fetch failed: https://rpc.example/SUPER_SECRET_KEY?token=SECRET_TOKEN'
    );
    const sanitizedPlain = extractSanitizedRpcError(plainErr, 'eth_blockNumber');
    expect(sanitizedPlain).toEqual({ method: 'eth_blockNumber' });
    const formattedPlain = formatSanitizedRpcError(sanitizedPlain);
    expect(formattedPlain).toBe(
      'method=eth_blockNumber httpStatus=none rpcCode=none'
    );
    expect(formattedPlain).not.toContain('SUPER_SECRET_KEY');
    expect(formattedPlain).not.toContain('SECRET_TOKEN');
  });

  it('terminates cleanly on cyclic cause chains and falls back to unknown for non-allowlisted methods', () => {
    const a: Record<string, unknown> = {
      body: { method: 'https://secret.rpc.example/SECRET_KEY' },
      status: 502,
    };
    const b: Record<string, unknown> = { cause: a, code: -32000 };
    a.cause = b;

    const extracted = extractSanitizedRpcError(a);
    expect(extracted).toEqual({
      method: 'unknown',
      httpStatus: 502,
      rpcCode: -32000,
    });
    expect(formatSanitizedRpcError(extracted)).toBe(
      'method=unknown httpStatus=502 rpcCode=-32000'
    );
  });
});
